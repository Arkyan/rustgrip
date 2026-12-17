//! Execution plans (Explain in the console). The statement under the cursor runs as
//! `EXPLAIN ...` on the console's own connection, so `USE`, `SET search_path`, temp tables and
//! an open transaction apply. The server's output goes back as it is; the UI turns it into a tree.
//!
//! ANALYZE runs the statement. On Postgres it always runs inside a transaction that is rolled
//! back (a savepoint rolled back to when the console is already in a transaction), so a DELETE
//! under ANALYZE deletes nothing. MySQL / MariaDB can't promise that (MyISAM / Aria tables ignore
//! ROLLBACK, some statements commit implicitly): only plain SELECTs are analyzed there.

use std::time::Instant;

use serde::Serialize;
use sqlx::mysql::MySqlRow;
use sqlx::postgres::{PgConnection, PgRow};
use sqlx::sqlite::SqliteRow;
use sqlx::{AssertSqlSafe, Column, Executor, IntoArguments, Row};

use super::params::{BindValues, BoundStatement};
use super::{Backend, Session, mysql_cell, pg_cell, sqlite_cell, text};
use crate::error::{Error, Result};

pub const NOTHING: &str = "Nothing to explain: put the cursor on a statement";
pub const SEVERAL: &str = "Explain works on one statement: put the cursor on it or select only that statement";
pub const SQLITE_ANALYZE: &str = "SQLite has no EXPLAIN ANALYZE: use Explain without Analyze";
pub const MY_WRITE: &str = "Analyze runs the statement, and MySQL / MariaDB can't always undo a write (MyISAM tables, \
     implicit commits): only SELECT statements are analyzed there. Use Explain without Analyze for this one.";

const SAVEPOINT: &str = "rustgrip_explain";

/// What the server returned for `EXPLAIN <statement>`.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExplainOutput {
    /// How to read `raw`: "postgres-json", "mysql-json", "mysql-tree", "mariadb-json" or "sqlite".
    pub format: &'static str,
    pub analyzed: bool,
    /// The statement sent to the server.
    pub query: String,
    /// The plan as the server wrote it. One value per line; for several columns (SQLite),
    /// a header line then one line per row, values separated by tabs.
    pub raw: String,
    pub elapsed_ms: f64,
    /// It ran inside a transaction (or savepoint) that was rolled back.
    pub rolled_back: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Dialect {
    Sqlite,
    MySql,
    Postgres,
}

#[derive(PartialEq, Debug)]
enum Tok {
    /// A keyword or bare name, upper-cased.
    Word(String),
    Semi,
    Open,
    Other,
}

/// The statement's tokens, without comments, strings and quoted names (they can't hold a
/// keyword or a statement separator that matters here).
fn tokens(sql: &str, d: Dialect) -> Vec<(Tok, usize)> {
    let b = sql.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    // Inside a MySQL / MariaDB executable comment (`/*! ... */`, `/*!50700 ... */`,
    // `/*M!100100 ... */`): the server runs its content, so it is read as code.
    let mut executable = false;
    let quoted = |i: usize, q: u8, backslash: bool| -> usize {
        let mut j = i + 1;
        while j < b.len() {
            if backslash && b[j] == b'\\' {
                j += 2;
                continue;
            }
            if b[j] == q {
                if b.get(j + 1) == Some(&q) {
                    j += 2;
                    continue;
                }
                return j + 1;
            }
            j += 1;
        }
        b.len()
    };
    while i < b.len() {
        let c = b[i];
        let next = b.get(i + 1).copied();
        if c.is_ascii_whitespace() {
            i += 1;
        } else if executable && c == b'*' && next == Some(b'/') {
            executable = false;
            i += 2;
        } else if d == Dialect::MySql && (sql[i..].starts_with("/*!") || sql[i..].starts_with("/*M!")) {
            i += if sql[i..].starts_with("/*!") { 3 } else { 4 };
            // The optional version number: the content runs on servers from that version on.
            while i < b.len() && b[i].is_ascii_digit() {
                i += 1;
            }
            executable = true;
        } else if c == b'-' && next == Some(b'-') {
            // MySQL wants a space after `--`; `1--1` is arithmetic there.
            if d == Dialect::MySql && !b.get(i + 2).is_none_or(|c| c.is_ascii_whitespace()) {
                out.push((Tok::Other, i));
                i += 1;
                continue;
            }
            i = sql[i..].find('\n').map_or(b.len(), |n| i + n + 1);
        } else if c == b'#' && d == Dialect::MySql {
            i = sql[i..].find('\n').map_or(b.len(), |n| i + n + 1);
        } else if c == b'/' && next == Some(b'*') {
            // Postgres comments nest.
            let mut depth = 0;
            let mut j = i;
            while j < b.len() {
                if b[j] == b'/' && b.get(j + 1) == Some(&b'*') {
                    depth += 1;
                    j += 2;
                } else if b[j] == b'*' && b.get(j + 1) == Some(&b'/') {
                    j += 2;
                    depth -= 1;
                    if depth == 0 || d != Dialect::Postgres {
                        break;
                    }
                } else {
                    j += 1;
                }
            }
            i = j;
        } else if c == b'\'' {
            // Backslash escapes: always on MySQL, in E'...' strings on Postgres.
            let escaped = d == Dialect::MySql
                || (d == Dialect::Postgres && matches!(out.last(), Some((Tok::Word(w), p)) if w == "E" && p + 1 == i));
            out.push((Tok::Other, i));
            i = quoted(i, b'\'', escaped);
        } else if c == b'"' {
            out.push((Tok::Other, i));
            i = quoted(i, b'"', d == Dialect::MySql);
        } else if c == b'`' && d != Dialect::Postgres {
            out.push((Tok::Other, i));
            i = quoted(i, b'`', false);
        } else if c == b'[' && d == Dialect::Sqlite {
            out.push((Tok::Other, i));
            i = sql[i..].find(']').map_or(b.len(), |n| i + n + 1);
        } else if c == b'$' && d == Dialect::Postgres {
            // Dollar quoting: $$...$$ or $tag$...$tag$ ($1 is a parameter).
            let tag_end = b[i + 1..].iter().position(|c| !(c.is_ascii_alphanumeric() || *c == b'_')).map(|n| i + 1 + n);
            match tag_end {
                Some(e) if b[e] == b'$' && !b.get(i + 1).is_some_and(u8::is_ascii_digit) => {
                    let tag = &sql[i..=e];
                    out.push((Tok::Other, i));
                    i = sql[e + 1..].find(tag).map_or(b.len(), |n| e + 1 + n + tag.len());
                }
                _ => {
                    out.push((Tok::Other, i));
                    i += 1;
                }
            }
        } else if c.is_ascii_alphabetic() || c == b'_' || c >= 0x80 {
            let e = word_end(b, i);
            out.push((Tok::Word(sql[i..e].to_ascii_uppercase()), i));
            i = e;
        } else {
            out.push((
                match c {
                    b';' => Tok::Semi,
                    b'(' => Tok::Open,
                    _ => Tok::Other,
                },
                i,
            ));
            i += 1;
        }
    }
    out
}

fn word_end(b: &[u8], start: usize) -> usize {
    let mut e = start;
    while e < b.len() && (b[e].is_ascii_alphanumeric() || b[e] == b'_' || b[e] == b'$' || b[e] >= 0x80) {
        e += 1;
    }
    e
}

/// The one statement in `sql`, without its trailing semicolons. A second statement is refused:
/// `EXPLAIN a; b` would run `b` for real.
pub(crate) fn single_statement(sql: &str, d: Dialect) -> Result<&str> {
    let toks = tokens(sql, d);
    let last = toks.iter().rposition(|(t, _)| *t != Tok::Semi).ok_or_else(|| Error::msg(NOTHING))?;
    if toks[..last].iter().any(|(t, _)| *t == Tok::Semi) {
        return Err(Error::msg(SEVERAL));
    }
    let end = toks.get(last + 1).map_or(sql.len(), |(_, p)| *p);
    Ok(sql[..end].trim())
}

/// A plain query: SELECT / WITH / TABLE / VALUES that writes nothing (no data-modifying CTE,
/// no `SELECT ... INTO`). Locking reads (`FOR UPDATE`) count as reads.
pub(crate) fn is_read_only(stmt: &str, d: Dialect) -> bool {
    let toks = tokens(stmt, d);
    let words: Vec<&str> = toks
        .iter()
        .filter_map(|(t, _)| match t {
            Tok::Word(w) => Some(w.as_str()),
            _ => None,
        })
        .collect();
    if !matches!(words.first(), Some(&("SELECT" | "WITH" | "TABLE" | "VALUES"))) {
        return false;
    }
    for (i, (t, _)) in toks.iter().enumerate() {
        let Tok::Word(w) = t else { continue };
        let prev = toks[..i].iter().rev().find_map(|(t, _)| match t {
            Tok::Word(w) => Some(w.as_str()),
            _ => None,
        });
        let called = matches!(toks.get(i + 1), Some((Tok::Open, _)));
        match w.as_str() {
            "INSERT" | "DELETE" | "MERGE" | "CALL" | "LOAD" | "HANDLER" | "INTO" => return false,
            "UPDATE" if !matches!(prev, Some("FOR" | "KEY")) => return false,
            "REPLACE" if !called => return false,
            _ => {}
        }
    }
    true
}

impl Session {
    #[cfg(test)]
    pub async fn explain(&self, sql: String, namespace: Option<String>, analyze: bool) -> Result<ExplainOutput> {
        self.explain_with(sql, None, namespace, analyze).await
    }

    /// With `bound`, the statement has query parameters (see params.rs; `sql` is then ignored):
    /// the plan is asked for with their values bound (written in on Postgres, see params.rs).
    pub async fn explain_with(
        &self,
        sql: String,
        bound: Option<BoundStatement>,
        namespace: Option<String>,
        analyze: bool,
    ) -> Result<ExplainOutput> {
        let dialect = match self.backend {
            Backend::Sqlite { .. } | Backend::SqliteSsh(_) => Dialect::Sqlite,
            Backend::MySql { .. } => Dialect::MySql,
            Backend::Postgres { .. } => Dialect::Postgres,
        };
        let bound = bound.filter(BoundStatement::has_params);
        if let Some(b) = &bound {
            b.check().map_err(Error::msg)?;
        }
        // The statement with `?` placeholders, to check it is one statement and what it does.
        let positional = bound.as_ref().map(|b| b.positional());
        let stmt = single_statement(positional.as_ref().map_or(&sql, |p| &p.0), dialect)?;
        let mariadb = self.version.contains("MariaDB");
        let (prefix, format) = match (dialect, analyze) {
            (Dialect::Sqlite, false) => ("EXPLAIN QUERY PLAN", "sqlite"),
            (Dialect::Sqlite, true) => return Err(Error::msg(SQLITE_ANALYZE)),
            (Dialect::MySql, true) if !is_read_only(stmt, dialect) => return Err(Error::msg(MY_WRITE)),
            (Dialect::MySql, true) if mariadb => ("ANALYZE FORMAT=JSON", "mariadb-json"),
            (Dialect::MySql, true) => ("EXPLAIN ANALYZE", "mysql-tree"),
            (Dialect::MySql, false) => ("EXPLAIN FORMAT=JSON", if mariadb { "mariadb-json" } else { "mysql-json" }),
            (Dialect::Postgres, false) => ("EXPLAIN (FORMAT JSON)", "postgres-json"),
            (Dialect::Postgres, true) => ("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)", "postgres-json"),
        };
        let mut query = format!("{prefix} {stmt}");
        let mut binds = positional.map(|p| p.1).unwrap_or_default();

        // Like a query run in the console: a paused result is finished first, then the
        // console's schema is selected.
        let waiting = self.cursors.wait();
        self.cursors.release_for_query().await.map_err(Error::msg)?;
        self.use_namespace(namespace).await?;
        let start = Instant::now();
        let mut rolled_back = false;
        let raw = match &self.backend {
            Backend::Sqlite { console, .. } => {
                let mut c = console.lock().await;
                drop(waiting);
                let rows = fetch(&mut *c, &query, &binds).await?;
                lines(&rows, |r: &SqliteRow, i| {
                    r.try_get_unchecked::<Option<String>, _>(i).ok().flatten().or_else(|| text(sqlite_cell(r, i)))
                })
            }
            // SQLite over SSH: the plan is read on the app's own sqlite3 process (the console's
            // temp tables aren't seen there); its columns are always these four, as locally.
            Backend::SqliteSsh(remote) => {
                drop(waiting);
                if let Some(b) = &bound {
                    query = format!("{prefix} {}", b.inlined());
                }
                let rows = remote.query_text(&query, &[]).await?;
                let mut out = vec!["id\tparent\tnotused\tdetail".to_owned()];
                out.extend(
                    rows.into_iter()
                        .map(|r| r.into_iter().map(Option::unwrap_or_default).collect::<Vec<_>>().join("\t")),
                );
                if out.len() == 1 { String::new() } else { out.join("\n") }
            }
            Backend::MySql { console, .. } => {
                let mut c = console.lock().await;
                drop(waiting);
                let rows = fetch(&mut *c, &query, &binds).await?;
                lines(&rows, |r: &MySqlRow, i| {
                    r.try_get_unchecked::<Option<String>, _>(i).ok().flatten().or_else(|| text(mysql_cell(r, i)))
                })
            }
            Backend::Postgres { console, .. } => {
                let mut c = console.lock().await;
                drop(waiting);
                if let Some(b) = &bound {
                    let types = super::params::pg_types(&mut c, &b.numbered()).await?;
                    query = format!("{prefix} {}", b.pg_inlined(&types).map_err(Error::msg)?);
                    binds = vec![];
                }
                let rows = if analyze {
                    rolled_back = true;
                    pg_rolled_back(&mut c, &query, &binds).await?
                } else {
                    fetch(&mut *c, &query, &binds).await?
                };
                // The JSON as the server wrote it (the simple protocol sends text).
                lines(&rows, |r: &PgRow, i| {
                    r.try_get_unchecked::<Option<String>, _>(i).ok().flatten().or_else(|| text(pg_cell(r, i)))
                })
            }
        };
        Ok(ExplainOutput {
            format,
            analyzed: analyze,
            query,
            raw,
            elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
            rolled_back,
        })
    }
}

/// Runs `query` and rolls back whatever it did: inside a savepoint when the console is already
/// in a transaction (which goes on as before, even if the query failed), else in a transaction.
async fn pg_rolled_back(c: &mut PgConnection, query: &str, binds: &[Option<String>]) -> Result<Vec<PgRow>> {
    let savepoint = match c.execute(sqlx::raw_sql(AssertSqlSafe(format!("SAVEPOINT {SAVEPOINT}")))).await {
        Ok(_) => true,
        // 25P01 no_active_sql_transaction: not in a transaction block.
        Err(sqlx::Error::Database(e)) if e.code().as_deref() == Some("25P01") => {
            c.execute(sqlx::raw_sql("BEGIN")).await?;
            false
        }
        Err(e) => return Err(e.into()),
    };
    let out = fetch(&mut *c, query, binds).await;
    let undo = if savepoint {
        format!("ROLLBACK TO SAVEPOINT {SAVEPOINT}; RELEASE SAVEPOINT {SAVEPOINT}")
    } else {
        "ROLLBACK".to_owned()
    };
    let undone = c.execute(sqlx::raw_sql(AssertSqlSafe(undo))).await;
    let rows = out?;
    undone?;
    Ok(rows)
}

/// The rows of `query`: as it is, or as a prepared statement with `binds` bound (not kept on
/// the console's connection).
async fn fetch<'c, DB, E>(c: E, query: &str, binds: &[Option<String>]) -> std::result::Result<Vec<DB::Row>, sqlx::Error>
where
    DB: BindValues,
    E: Executor<'c, Database = DB>,
    DB::Arguments: IntoArguments<DB>,
{
    if binds.is_empty() {
        return c.fetch_all(sqlx::raw_sql(AssertSqlSafe(query.to_owned()))).await;
    }
    let args = DB::arguments(binds).map_err(|e| sqlx::Error::Encode(e.into()))?;
    c.fetch_all(sqlx::query_with::<DB, _>(AssertSqlSafe(query.to_owned()), args).persistent(false)).await
}

/// One line per row; with several columns, a header line and tab-separated values.
fn lines<R: Row>(rows: &[R], text: impl Fn(&R, usize) -> Option<String>) -> String {
    let Some(first) = rows.first() else { return String::new() };
    let mut out: Vec<String> = Vec::with_capacity(rows.len() + 1);
    if first.len() > 1 {
        out.push(first.columns().iter().map(|c| c.name()).collect::<Vec<_>>().join("\t"));
    }
    for r in rows {
        out.push((0..r.len()).map(|i| text(r, i).unwrap_or_default()).collect::<Vec<_>>().join("\t"));
    }
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_statement_only() {
        let d = Dialect::Postgres;
        assert_eq!(single_statement("  SELECT 1 ;; \n", d).unwrap(), "SELECT 1");
        assert_eq!(single_statement("SELECT ';' -- ; \n", d).unwrap(), "SELECT ';' -- ; \n".trim());
        assert_eq!(single_statement("SELECT $$a;b$$, $1", d).unwrap(), "SELECT $$a;b$$, $1");
        assert_eq!(
            single_statement("SELECT $t$ ; $t$ /* ; /* ; */ ; */", d).unwrap(),
            "SELECT $t$ ; $t$ /* ; /* ; */ ; */"
        );
        assert_eq!(single_statement("SELECT E'\\';'", d).unwrap(), "SELECT E'\\';'");
        assert!(single_statement("SELECT date'\\'; DELETE FROM t", d).is_err());
        assert!(single_statement("SELECT 1; DELETE FROM t", d).is_err());
        assert!(single_statement("SELECT '\\'; DELETE FROM t", d).is_err());
        assert_eq!(single_statement(" ; -- nothing", d).unwrap_err().to_string(), NOTHING);
        let my = Dialect::MySql;
        assert_eq!(single_statement("SELECT '\\';' # ;\n;", my).unwrap(), "SELECT '\\';' # ;");
        assert_eq!(single_statement("SELECT `a;b` FROM t;", my).unwrap(), "SELECT `a;b` FROM t");
        assert!(single_statement("SELECT 1--1; DELETE FROM t", my).is_err());
        assert!(single_statement("SELECT [a;b] FROM t", Dialect::Sqlite).is_ok());
        // MySQL / MariaDB run the content of executable comments: it counts.
        assert!(single_statement("SELECT 1 /*!; DELETE FROM t */", my).is_err());
        assert!(single_statement("SELECT 1 /*!50700 ; DELETE FROM t */", my).is_err());
        assert!(single_statement("SELECT 1 /*M!100100 ; DELETE FROM t */", my).is_err());
        assert_eq!(single_statement("SELECT 1 /* ; */;", my).unwrap(), "SELECT 1 /* ; */");
        assert_eq!(
            single_statement("SELECT /*!40001 SQL_NO_CACHE */ 1;", my).unwrap(),
            "SELECT /*!40001 SQL_NO_CACHE */ 1"
        );
    }

    #[test]
    fn read_only_statements() {
        let ro = |s: &str| is_read_only(s, Dialect::MySql);
        assert!(ro("SELECT * FROM t WHERE a = 'delete'"));
        assert!(ro("select replace(name, 'a', 'b') from `insert`"));
        assert!(ro("WITH x AS (SELECT 1) SELECT * FROM x"));
        assert!(ro("SELECT * FROM t FOR UPDATE"));
        assert!(ro("(SELECT 1) UNION (SELECT 2)"));
        assert!(ro("TABLE t"));
        assert!(!ro("DELETE FROM t"));
        assert!(!ro("UPDATE t SET a = 1"));
        assert!(!ro("INSERT INTO t SELECT * FROM u"));
        assert!(!ro("REPLACE INTO t VALUES (1)"));
        assert!(!ro("SELECT * INTO OUTFILE '/tmp/x' FROM t"));
        assert!(!ro("WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d"));
        assert!(!ro("CALL p()"));
        assert!(!ro("DO sleep(1)"));
        assert!(!ro("SELECT 1 /*! INTO OUTFILE '/tmp/x' */"));
        assert!(!ro("/*!50000 DELETE FROM t */"));
        assert!(ro("SELECT /*!40001 SQL_NO_CACHE */ * FROM t"));
        assert!(is_read_only("SELECT 1 /*! INTO x */", Dialect::Postgres));
    }

    #[tokio::test]
    async fn sqlite_query_plan() {
        let dir = std::env::temp_dir().join(format!("rustgrip-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Session::open(&crate::db::tests::sqlite_cfg(&dir.join("t.db")), None, None).await.unwrap();
        let r = s
            .execute(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);
                 CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INT, total REAL);
                 CREATE INDEX orders_user ON orders(user_id);
                 INSERT INTO users (email) VALUES ('a'), ('b');"
                    .into(),
                None,
            )
            .await;
        assert_eq!(r.error, None);
        let out =
            s.explain("SELECT * FROM users u JOIN orders o ON o.user_id = u.id;".into(), None, false).await.unwrap();
        assert_eq!(out.format, "sqlite");
        let mut lines = out.raw.lines();
        assert_eq!(lines.next(), Some("id\tparent\tnotused\tdetail"));
        let details: Vec<&str> = lines.map(|l| l.splitn(4, '\t').nth(3).unwrap()).collect();
        assert!(details.iter().any(|d| d.starts_with("SCAN ")), "{details:?}");
        assert!(details.iter().any(|d| d.starts_with("SEARCH ") && d.contains(" USING ")), "{details:?}");

        let err = s.explain("DELETE FROM users".into(), None, true).await.unwrap_err();
        assert_eq!(err.to_string(), SQLITE_ANALYZE);
        // Plain EXPLAIN QUERY PLAN of a write doesn't run it; a second statement isn't run either.
        s.explain("DELETE FROM users".into(), None, false).await.unwrap();
        assert!(s.explain("SELECT 1; DELETE FROM users".into(), None, false).await.is_err());
        let r = s.execute("SELECT count(*) FROM users".into(), None).await;
        assert_eq!(r.results[0].rows[0][0], serde_json::Value::from(2));
        assert!(s.explain("SELECT * FROM nope".into(), None, false).await.is_err());
        s.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }
}
