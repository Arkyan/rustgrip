//! Live database sessions: one small pool for introspection plus one dedicated
//! connection per session for the console, so `USE`, `SET`, transactions and
//! temp tables behave like in a real terminal session.

use std::time::{Duration, Instant};

use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use futures_util::TryStreamExt;
use rust_decimal::Decimal;
use serde::Serialize;
use serde_json::Value;
use sqlx::mysql::{MySqlConnectOptions, MySqlConnection, MySqlPool, MySqlPoolOptions, MySqlQueryResult, MySqlRow};
use sqlx::postgres::{PgConnectOptions, PgConnection, PgPool, PgPoolOptions, PgQueryResult, PgRow};
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection, SqlitePool, SqlitePoolOptions, SqliteQueryResult, SqliteRow};
use sqlx::{AssertSqlSafe, Column, Database, Either, Executor, Row, TypeInfo};
use tokio::sync::Mutex;

use crate::config::{ConnectionConfig, DbKind};
use crate::error::{Error, Result};
use crate::tunnel::Tunnel;

/// Rows kept per result set. The rest is drained but not sent to the UI.
const MAX_ROWS: usize = 10_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnMeta {
    pub name: String,
    pub type_name: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StatementResult {
    pub columns: Vec<ColumnMeta>,
    pub rows: Vec<Vec<Value>>,
    pub rows_affected: u64,
    pub truncated: bool,
    pub elapsed_ms: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptResult {
    pub results: Vec<StatementResult>,
    /// Set when a statement failed; `results` holds what ran before it.
    pub error: Option<String>,
    pub elapsed_ms: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableInfo {
    pub name: String,
    pub kind: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnInfo {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub primary_key: bool,
    pub default: Option<String>,
}

enum Backend {
    Sqlite { pool: SqlitePool, console: Mutex<SqliteConnection> },
    MySql { pool: MySqlPool, console: Mutex<MySqlConnection> },
    Postgres { pool: PgPool, console: Mutex<PgConnection> },
}

pub struct Session {
    backend: Backend,
    pub version: String,
    current_ns: Mutex<Option<String>>,
    // Kept alive for as long as the session; dropping it closes the tunnel.
    _tunnel: Option<Tunnel>,
}

impl Session {
    pub async fn open(cfg: &ConnectionConfig, password: Option<&str>, tunnel: Option<Tunnel>) -> Result<Self> {
        let (host, port) = match &tunnel {
            Some(t) => ("127.0.0.1".to_owned(), t.local_port),
            None => (
                if cfg.host.is_empty() { "127.0.0.1".to_owned() } else { cfg.host.clone() },
                if cfg.port == 0 { cfg.kind.default_port() } else { cfg.port },
            ),
        };
        let password = password.unwrap_or_default();
        let database = cfg.database.as_deref().filter(|d| !d.is_empty());
        let timeout = Duration::from_secs(15);

        let backend = match cfg.kind {
            DbKind::Sqlite => {
                let path = cfg.file_path.as_deref().filter(|p| !p.is_empty()).ok_or_else(|| Error::msg("No SQLite file selected"))?;
                let opts = SqliteConnectOptions::new().filename(path).create_if_missing(true);
                let pool = SqlitePoolOptions::new().max_connections(3).acquire_timeout(timeout).connect_with(opts).await?;
                let console = pool.acquire().await?.detach();
                Backend::Sqlite { pool, console: Mutex::new(console) }
            }
            DbKind::Mysql | DbKind::Mariadb => {
                let mut opts = MySqlConnectOptions::new().host(&host).port(port).username(&cfg.user).password(password);
                if let Some(db) = database {
                    opts = opts.database(db);
                }
                let pool = MySqlPoolOptions::new().max_connections(3).acquire_timeout(timeout).connect_with(opts).await?;
                let console = pool.acquire().await?.detach();
                Backend::MySql { pool, console: Mutex::new(console) }
            }
            DbKind::Postgres => {
                let opts = PgConnectOptions::new()
                    .host(&host)
                    .port(port)
                    .username(&cfg.user)
                    .password(password)
                    .database(database.unwrap_or("postgres"))
                    .application_name("Rustgrip");
                let pool = PgPoolOptions::new().max_connections(3).acquire_timeout(timeout).connect_with(opts).await?;
                let console = pool.acquire().await?.detach();
                Backend::Postgres { pool, console: Mutex::new(console) }
            }
        };

        let mut session = Session { backend, version: String::new(), current_ns: Mutex::new(None), _tunnel: tunnel };
        let version_sql = match cfg.kind {
            DbKind::Sqlite => "SELECT 'SQLite ' || sqlite_version()",
            DbKind::Mysql | DbKind::Mariadb => "SELECT CONCAT(@@version_comment, ' ', VERSION())",
            DbKind::Postgres => "SELECT version()",
        };
        session.version = session.meta_strings(version_sql, &[]).await?.into_iter().flatten().flatten().next().unwrap_or_default();
        *session.current_ns.lock().await = database.map(str::to_owned).or(match cfg.kind {
            DbKind::Sqlite => Some("main".into()),
            DbKind::Postgres => Some("public".into()),
            _ => None,
        });
        Ok(session)
    }

    /// Runs a (possibly multi-statement) script on the console connection.
    pub async fn execute(&self, sql: String, namespace: Option<String>) -> ScriptResult {
        if let Some(ns) = namespace.filter(|n| !n.is_empty()) {
            let mut current = self.current_ns.lock().await;
            if current.as_deref() != Some(ns.as_str()) {
                if let Err(e) = self.switch_namespace(&ns).await {
                    return ScriptResult { results: vec![], error: Some(e.to_string()), elapsed_ms: 0.0 };
                }
                *current = Some(ns);
            }
        }
        match &self.backend {
            Backend::Sqlite { console, .. } => {
                let mut c = console.lock().await;
                run_script(&mut *c, sql, sqlite_cell, SqliteQueryResult::rows_affected).await
            }
            Backend::MySql { console, .. } => {
                let mut c = console.lock().await;
                run_script(&mut *c, sql, mysql_cell, MySqlQueryResult::rows_affected).await
            }
            Backend::Postgres { console, .. } => {
                let mut c = console.lock().await;
                run_script(&mut *c, sql, pg_cell, PgQueryResult::rows_affected).await
            }
        }
    }

    async fn switch_namespace(&self, ns: &str) -> Result<()> {
        match &self.backend {
            Backend::Sqlite { .. } => {}
            Backend::MySql { console, .. } => {
                let sql = format!("USE {}", quote_mysql(ns));
                console.lock().await.execute(sqlx::raw_sql(AssertSqlSafe(sql))).await?;
            }
            Backend::Postgres { console, .. } => {
                let sql = format!("SET search_path TO {}, public", quote_ansi(ns));
                console.lock().await.execute(sqlx::raw_sql(AssertSqlSafe(sql))).await?;
            }
        }
        Ok(())
    }

    pub async fn namespaces(&self) -> Result<Vec<String>> {
        let sql = match &self.backend {
            Backend::Sqlite { .. } => "SELECT name FROM pragma_database_list ORDER BY seq",
            Backend::MySql { .. } => "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME",
            Backend::Postgres { .. } => {
                "SELECT nspname::text FROM pg_namespace \
                 WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema' ORDER BY nspname"
            }
        };
        Ok(self.meta_strings(sql, &[]).await?.into_iter().flatten().flatten().collect())
    }

    pub async fn tables(&self, ns: &str) -> Result<Vec<TableInfo>> {
        let rows = match &self.backend {
            Backend::Sqlite { pool, .. } => {
                // Schema names can't be bound, so quote them as identifiers.
                let sql = format!(
                    "SELECT name, type FROM {}.sqlite_master WHERE type IN ('table','view') \
                     AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
                    quote_ansi(ns)
                );
                let rows = sqlx::query(AssertSqlSafe(sql)).fetch_all(pool).await?;
                rows.iter().map(|r| (0..2).map(|i| text(sqlite_cell(r, i))).collect()).collect::<Vec<Vec<_>>>()
            }
            _ => {
                let sql = match &self.backend {
                    Backend::MySql { .. } => {
                        "SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME"
                    }
                    _ => {
                        "SELECT table_name::text, table_type::text FROM information_schema.tables \
                         WHERE table_schema = $1 ORDER BY table_name"
                    }
                };
                self.meta_strings(sql, &[ns]).await?
            }
        };
        Ok(rows
            .into_iter()
            .map(|r| {
                let kind = r.get(1).cloned().flatten().unwrap_or_default().to_lowercase();
                TableInfo {
                    name: r.first().cloned().flatten().unwrap_or_default(),
                    kind: if kind.contains("view") { "view".into() } else { "table".into() },
                }
            })
            .collect())
    }

    pub async fn columns(&self, ns: &str, table: &str) -> Result<Vec<ColumnInfo>> {
        let (sql, binds): (&'static str, [&str; 2]) = match &self.backend {
            Backend::Sqlite { .. } => (
                "SELECT name, type, CASE WHEN \"notnull\" = 1 THEN 'NO' ELSE 'YES' END, \
                 CASE WHEN pk > 0 THEN 'PRI' ELSE '' END, dflt_value FROM pragma_table_info(?, ?)",
                [table, ns],
            ),
            Backend::MySql { .. } => (
                "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT \
                 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
                [ns, table],
            ),
            Backend::Postgres { .. } => (
                "SELECT a.attname::text, format_type(a.atttypid, a.atttypmod), \
                   CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END, \
                   CASE WHEN EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary \
                     AND a.attnum = ANY(i.indkey)) THEN 'PRI' ELSE '' END, \
                   pg_get_expr(d.adbin, d.adrelid) \
                 FROM pg_attribute a \
                 JOIN pg_class c ON c.oid = a.attrelid \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
                 WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped \
                 ORDER BY a.attnum",
                [ns, table],
            ),
        };
        let rows = self.meta_strings(sql, &binds).await?;
        Ok(rows
            .into_iter()
            .map(|r| {
                let get = |i: usize| r.get(i).cloned().flatten();
                ColumnInfo {
                    name: get(0).unwrap_or_default(),
                    data_type: get(1).unwrap_or_default(),
                    nullable: get(2).as_deref() != Some("NO"),
                    primary_key: get(3).as_deref() == Some("PRI"),
                    default: get(4),
                }
            })
            .collect())
    }

    /// Runs an introspection query on the pool, every cell rendered as text.
    async fn meta_strings(&self, sql: &'static str, binds: &[&str]) -> Result<Vec<Vec<Option<String>>>> {
        macro_rules! run {
            ($pool:expr, $cell:expr) => {{
                let mut q = sqlx::query(sql);
                for b in binds {
                    q = q.bind(b.to_string());
                }
                let rows = q.fetch_all($pool).await?;
                rows.iter().map(|r| (0..r.len()).map(|i| text($cell(r, i))).collect()).collect()
            }};
        }
        Ok(match &self.backend {
            Backend::Sqlite { pool, .. } => run!(pool, sqlite_cell),
            Backend::MySql { pool, .. } => run!(pool, mysql_cell),
            Backend::Postgres { pool, .. } => run!(pool, pg_cell),
        })
    }

    pub async fn close(&self) {
        match &self.backend {
            Backend::Sqlite { pool, .. } => pool.close().await,
            Backend::MySql { pool, .. } => pool.close().await,
            Backend::Postgres { pool, .. } => pool.close().await,
        }
    }
}

async fn run_script<'e, DB, E>(
    exec: E,
    sql: String,
    cell: fn(&DB::Row, usize) -> Value,
    affected: fn(&DB::QueryResult) -> u64,
) -> ScriptResult
where
    DB: Database,
    E: Executor<'e, Database = DB> + 'e,
{
    let start = Instant::now();
    let mut lap = Instant::now();
    let mut results = Vec::new();
    let mut current = StatementResult::default();
    let mut error = None;

    let mut stream = sqlx::raw_sql(AssertSqlSafe(sql)).fetch_many(exec);
    loop {
        match stream.try_next().await {
            Ok(Some(Either::Right(row))) => {
                if current.columns.is_empty() {
                    current.columns = row
                        .columns()
                        .iter()
                        .map(|c| ColumnMeta { name: c.name().to_owned(), type_name: c.type_info().name().to_owned() })
                        .collect();
                }
                if current.rows.len() < MAX_ROWS {
                    current.rows.push((0..row.len()).map(|i| cell(&row, i)).collect());
                } else {
                    current.truncated = true;
                }
            }
            Ok(Some(Either::Left(done))) => {
                current.rows_affected = affected(&done);
                current.elapsed_ms = lap.elapsed().as_secs_f64() * 1000.0;
                results.push(std::mem::take(&mut current));
                lap = Instant::now();
            }
            Ok(None) => break,
            Err(e) => {
                error = Some(e.to_string());
                break;
            }
        }
    }
    if !current.columns.is_empty() {
        current.elapsed_ms = lap.elapsed().as_secs_f64() * 1000.0;
        results.push(current);
    }
    ScriptResult { results, error, elapsed_ms: start.elapsed().as_secs_f64() * 1000.0 }
}

// ---- value conversion ------------------------------------------------------

fn text(v: Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s),
        other => Some(other.to_string()),
    }
}

/// Integers beyond JS's safe range go out as strings so they don't get rounded.
fn int(v: i128) -> Value {
    const SAFE: i128 = (1 << 53) - 1;
    if (-SAFE..=SAFE).contains(&v) { Value::from(v as i64) } else { Value::String(v.to_string()) }
}

fn float(v: f64) -> Value {
    serde_json::Number::from_f64(v).map(Value::Number).unwrap_or_else(|| Value::String(v.to_string()))
}

fn blob(b: Vec<u8>) -> Value {
    if let Ok(s) = std::str::from_utf8(&b) {
        if !s.chars().any(|c| c.is_control() && !c.is_whitespace()) {
            return Value::String(s.to_owned());
        }
    }
    let hex: String = b.iter().take(32).map(|x| format!("{x:02X}")).collect();
    let more = if b.len() > 32 { "…" } else { "" };
    Value::String(format!("0x{hex}{more} ({} bytes)", b.len()))
}

/// Tries each type in order; the first one sqlx accepts for that column wins.
/// Falls back to reading the raw bytes as text (simple/text protocols).
macro_rules! cascade {
    ($row:expr, $i:expr; $($t:ty => $conv:expr),+ $(,)?) => {{
        let row = $row;
        let i = $i;
        $(
            if let Ok(v) = row.try_get::<Option<$t>, _>(i) {
                return v.map($conv).unwrap_or(Value::Null);
            }
        )+
        if let Ok(v) = row.try_get_unchecked::<Option<String>, _>(i) {
            return v.map(Value::String).unwrap_or(Value::Null);
        }
        if let Ok(v) = row.try_get_unchecked::<Option<Vec<u8>>, _>(i) {
            return v.map(blob).unwrap_or(Value::Null);
        }
        Value::String("<unsupported>".into())
    }};
}

fn sqlite_cell(row: &SqliteRow, i: usize) -> Value {
    cascade!(row, i;
        i64 => |v| int(v as i128),
        f64 => float,
        String => Value::String,
        Vec<u8> => blob,
    )
}

fn mysql_cell(row: &MySqlRow, i: usize) -> Value {
    cascade!(row, i;
        i64 => |v| int(v as i128),
        u64 => |v| int(v as i128),
        f64 => float,
        Decimal => |d| Value::String(d.to_string()),
        String => Value::String,
        NaiveDateTime => |d| Value::String(d.to_string()),
        DateTime<Utc> => |d| Value::String(d.naive_utc().to_string()),
        NaiveDate => |d| Value::String(d.to_string()),
        NaiveTime => |d| Value::String(d.to_string()),
        serde_json::Value => |j| Value::String(j.to_string()),
        Vec<u8> => blob,
    )
}

fn pg_cell(row: &PgRow, i: usize) -> Value {
    cascade!(row, i;
        bool => Value::Bool,
        i16 => |v| int(v as i128),
        i32 => |v| int(v as i128),
        i64 => |v| int(v as i128),
        f32 => |v| float(v as f64),
        f64 => float,
        Decimal => |d| Value::String(d.to_string()),
        String => Value::String,
        uuid::Uuid => |u| Value::String(u.to_string()),
        NaiveDateTime => |d| Value::String(d.to_string()),
        DateTime<Utc> => |d| Value::String(d.to_rfc3339()),
        NaiveDate => |d| Value::String(d.to_string()),
        NaiveTime => |d| Value::String(d.to_string()),
        serde_json::Value => |j| Value::String(j.to_string()),
        Vec<u8> => blob,
    )
}

fn quote_mysql(ident: &str) -> String {
    format!("`{}`", ident.replace('`', "``"))
}

fn quote_ansi(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sqlite_cfg(path: &std::path::Path) -> ConnectionConfig {
        ConnectionConfig {
            id: "t".into(),
            name: "t".into(),
            kind: DbKind::Sqlite,
            host: String::new(),
            port: 0,
            user: String::new(),
            database: None,
            file_path: Some(path.to_string_lossy().into_owned()),
            ssh: None,
            color: None,
            docker_container: None,
        }
    }

    #[tokio::test]
    async fn sqlite_script_and_introspection() {
        let dir = std::env::temp_dir().join(format!("rustgrip-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let session = Session::open(&sqlite_cfg(&dir.join("t.db")), None, None).await.unwrap();
        assert!(session.version.starts_with("SQLite"));

        let r = session
            .execute(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, score REAL, avatar BLOB);
                 INSERT INTO users (name, score, avatar) VALUES ('ada', 9.5, x'00FF'), ('linus', NULL, NULL);
                 SELECT id, name, score, avatar FROM users ORDER BY id;
                 SELECT 9007199254740993 AS big;"
                    .into(),
                None,
            )
            .await;
        assert_eq!(r.error, None);
        assert_eq!(r.results.len(), 4, "one result per statement");
        assert_eq!(r.results[1].rows_affected, 2);
        let sel = &r.results[2];
        assert_eq!(sel.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["id", "name", "score", "avatar"]);
        assert_eq!(sel.rows[0], vec![Value::from(1), Value::from("ada"), Value::from(9.5), Value::from("0x00FF (2 bytes)")]);
        assert_eq!(sel.rows[1][2], Value::Null);
        assert_eq!(r.results[3].rows[0][0], Value::from("9007199254740993"), "unsafe JS ints become strings");

        let err = session.execute("SELECT 1; SELECT * FROM nope;".into(), None).await;
        assert_eq!(err.results.len(), 1, "results before the failing statement are kept");
        assert!(err.error.unwrap().contains("nope"));

        assert_eq!(session.namespaces().await.unwrap(), ["main"]);
        let tables = session.tables("main").await.unwrap();
        assert_eq!(tables.len(), 1);
        assert_eq!(tables[0].name, "users");
        let cols = session.columns("main", "users").await.unwrap();
        assert!(cols[0].primary_key);
        assert!(!cols[1].nullable);
        assert_eq!(cols[2].data_type, "REAL");

        session.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }
}
