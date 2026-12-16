//! Console statements with query parameters (`:name`, `?`, `$1` in the console, filled in a
//! dialog). The UI finds the placeholders (it knows the dialect's strings, comments, casts...)
//! and sends each statement cut around them; here they become the driver's own placeholders and
//! the values are bound, never pasted into the SQL:
//! - MySQL / MariaDB and SQLite: `?`, one value per placeholder.
//! - Postgres: `$n`. Values are sent as text, so each placeholder is written
//!   `CAST(CAST($n AS text) AS <type>)`, with the type the server infers for it (the statement is
//!   prepared first to ask): the server converts the text with the type's input function, as it would a
//!   quoted literal, whatever the type (numbers, dates, enums, arrays...).
//! - SQLite over SSH talks to the sqlite3 shell, which has no bind API: the values are written as
//!   SQL literals (`sqlite_cli::literal`), the quoting its data editor already uses.

use futures_util::future::BoxFuture;
use serde::Deserialize;
use sqlx::mysql::MySqlConnection;
use sqlx::postgres::{PgConnection, PgTypeInfo};
use sqlx::sqlite::SqliteConnection;
use sqlx::{AssertSqlSafe, Either, Executor, SqlSafeStr, Statement};

use super::sqlite_cli;

/// One statement: `parts` joined by placeholders; `slots[i]` (1-based) is the value in `values`
/// of the placeholder after `parts[i]`. `None` is NULL.
#[derive(Deserialize, Debug, Clone, Default, PartialEq)]
pub struct BoundStatement {
    pub parts: Vec<String>,
    pub slots: Vec<usize>,
    pub values: Vec<Option<String>>,
}

pub const MALFORMED: &str = "Malformed query parameters";

impl BoundStatement {
    /// A statement without parameters.
    #[cfg(test)]
    pub fn plain(sql: &str) -> Self {
        Self { parts: vec![sql.to_owned()], ..Default::default() }
    }

    pub fn check(&self) -> Result<(), String> {
        let ok = self.parts.len() == self.slots.len() + 1 && self.slots.iter().all(|&s| s >= 1 && s <= self.values.len());
        if ok { Ok(()) } else { Err(MALFORMED.to_owned()) }
    }

    pub fn has_params(&self) -> bool {
        !self.slots.is_empty()
    }

    fn join(&self, mut placeholder: impl FnMut(usize) -> String) -> String {
        let mut out = String::with_capacity(self.parts.iter().map(String::len).sum::<usize>() + 8 * self.slots.len());
        for (i, part) in self.parts.iter().enumerate() {
            out.push_str(part);
            if let Some(&slot) = self.slots.get(i) {
                out.push_str(&placeholder(slot));
            }
        }
        out
    }

    /// `?` placeholders and their values, one per placeholder (MySQL, MariaDB, SQLite).
    pub fn positional(&self) -> (String, Vec<Option<String>>) {
        let sql = self.join(|_| "?".to_owned());
        (sql, self.slots.iter().map(|&s| self.values[s - 1].clone()).collect())
    }

    /// `$n` placeholders (Postgres); with `types`, each cast from text to its type.
    pub fn numbered(&self, types: Option<&[String]>) -> String {
        self.join(|n| match types.and_then(|t| t.get(n - 1)) {
            Some(ty) => format!("CAST(CAST(${n} AS text) AS {ty})"),
            None => format!("${n}"),
        })
    }

    /// The values written in as SQLite literals (SQLite over SSH).
    pub fn inlined(&self) -> String {
        self.join(|n| sqlite_cli::literal(self.values[n - 1].as_deref()))
    }
}

/// The SQL to run on a console connection and the values to bind to it, in order.
pub trait Prepare: Send {
    fn bind_sql<'a>(&'a mut self, stmt: &'a BoundStatement) -> BoxFuture<'a, Result<(String, Vec<Option<String>>), String>>;
}

impl Prepare for SqliteConnection {
    fn bind_sql<'a>(&'a mut self, stmt: &'a BoundStatement) -> BoxFuture<'a, Result<(String, Vec<Option<String>>), String>> {
        Box::pin(async move { Ok(stmt.positional()) })
    }
}

impl Prepare for MySqlConnection {
    fn bind_sql<'a>(&'a mut self, stmt: &'a BoundStatement) -> BoxFuture<'a, Result<(String, Vec<Option<String>>), String>> {
        Box::pin(async move { Ok(stmt.positional()) })
    }
}

impl Prepare for PgConnection {
    fn bind_sql<'a>(&'a mut self, stmt: &'a BoundStatement) -> BoxFuture<'a, Result<(String, Vec<Option<String>>), String>> {
        Box::pin(async move {
            let types = pg_types(self, &stmt.numbered(None)).await.map_err(|e| e.to_string())?;
            Ok((stmt.numbered(Some(&types)), stmt.values.clone()))
        })
    }
}

/// The type the server infers for each `$n` of `sql`, as it is written in SQL (`integer`,
/// `timestamp with time zone`, `"MyEnum"`, `public.mood[]`...). `unknown` (nothing to infer
/// from, `SELECT $1`) is read as text.
pub(crate) async fn pg_types(c: &mut PgConnection, sql: &str) -> Result<Vec<String>, sqlx::Error> {
    let prepared = Executor::prepare(&mut *c, AssertSqlSafe(sql.to_owned()).into_sql_str()).await?;
    let oids: Vec<sqlx::postgres::types::Oid> = match prepared.parameters() {
        Some(Either::Left(types)) => types.iter().map(|t: &PgTypeInfo| t.oid().unwrap_or(sqlx::postgres::types::Oid(25))).collect(),
        _ => return Ok(vec![]),
    };
    if oids.is_empty() {
        return Ok(vec![]);
    }
    let names: Vec<String> = sqlx::query_scalar(
        "SELECT CASE WHEN o = 'unknown'::regtype THEN 'text' ELSE format_type(o, NULL) END \
         FROM unnest($1::oid[]) WITH ORDINALITY AS u(o, n) ORDER BY n",
    )
    .bind(oids)
    .fetch_all(&mut *c)
    .await?;
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stmt() -> BoundStatement {
        BoundStatement {
            parts: vec!["SELECT ".into(), ", ".into(), ", ".into(), " FROM t".into()],
            slots: vec![1, 2, 1],
            values: vec![Some("it's".into()), None],
        }
    }

    #[test]
    fn writes_each_dialects_placeholders() {
        let s = stmt();
        assert_eq!(s.check(), Ok(()));
        assert!(s.has_params());
        assert_eq!(s.positional(), ("SELECT ?, ?, ? FROM t".into(), vec![Some("it's".into()), None, Some("it's".into())]));
        assert_eq!(s.numbered(None), "SELECT $1, $2, $1 FROM t");
        assert_eq!(
            s.numbered(Some(&["integer".into(), "text".into()])),
            "SELECT CAST(CAST($1 AS text) AS integer), CAST(CAST($2 AS text) AS text), CAST(CAST($1 AS text) AS integer) FROM t"
        );
        assert_eq!(s.inlined(), "SELECT 'it''s', NULL, 'it''s' FROM t");
        assert!(!BoundStatement::plain("SELECT 1").has_params());
    }

    #[test]
    fn refuses_malformed_statements() {
        let mut s = stmt();
        s.slots[1] = 3;
        assert!(s.check().is_err());
        let mut s = stmt();
        s.parts.pop();
        assert!(s.check().is_err());
        let s = BoundStatement { parts: vec!["SELECT ".into(), "".into()], slots: vec![0], values: vec![None] };
        assert!(s.check().is_err());
    }

    #[test]
    fn inlines_awkward_text_for_the_sqlite_shell() {
        let s = BoundStatement { parts: vec!["SELECT ".into(), "".into()], slots: vec![1], values: vec![Some("a\rb\0c".into())] };
        assert_eq!(s.inlined(), "SELECT ('a' || char(13) || 'b' || char(0) || 'c')");
    }

    /// `parts` around `?`-free placeholders, one value per placeholder.
    pub(crate) fn bound(parts: &[&str], values: &[Option<&str>]) -> BoundStatement {
        BoundStatement {
            parts: parts.iter().map(|p| p.to_string()).collect(),
            slots: (1..parts.len()).collect(),
            values: values.iter().map(|v| v.map(str::to_owned)).collect(),
        }
    }

    #[tokio::test]
    async fn binds_values_on_local_sqlite() {
        use super::super::{Session, tests::sqlite_cfg};
        use serde_json::Value;
        let dir = std::env::temp_dir().join(format!("rustgrip-params-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Session::open(&sqlite_cfg(&dir.join("t.db")), None, None).await.unwrap();
        let run = |b: Vec<BoundStatement>| s.execute_with(String::new(), Some(b), None);

        let r = run(vec![
            BoundStatement::plain("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, n INTEGER)"),
            bound(&["INSERT INTO t (name, n) VALUES (", ", ", ")"], &[Some("it's -- not a comment"), Some("7")]),
            bound(&["INSERT INTO t (name, n) VALUES (", ", ", ")"], &[None, Some("8")]),
            bound(&["SELECT name, n, typeof(n) FROM t WHERE n >= ", " ORDER BY id"], &[Some("7")]),
        ])
        .await;
        assert_eq!(r.error, None);
        assert_eq!(r.results.len(), 4);
        assert_eq!(r.results[1].rows_affected, 1);
        let rows = &r.results[3].rows;
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0], vec![Value::from("it's -- not a comment"), Value::from(7), Value::from("integer")]);
        assert_eq!(rows[1][0], Value::Null, "NULL is bound as NULL, not as text");

        // The same name twice: one value, two placeholders.
        let twice = BoundStatement { parts: vec!["SELECT ".into(), " || ".into(), "".into()], slots: vec![1, 1], values: vec![Some("ab".into())] };
        let r = run(vec![twice]).await;
        assert_eq!(r.results[0].rows[0][0], Value::from("abab"));

        // A value is never SQL.
        let r = run(vec![bound(&["SELECT count(*) FROM t WHERE name = ", ""], &[Some("x' OR '1'='1")])]).await;
        assert_eq!(r.results[0].rows[0][0], Value::from(0));

        // A failing statement stops the script; what ran before is kept.
        let r = run(vec![
            bound(&["SELECT ", ""], &[Some("1")]),
            bound(&["SELECT * FROM nope WHERE a = ", ""], &[Some("1")]),
            BoundStatement::plain("INSERT INTO t (name) VALUES ('after')"),
        ])
        .await;
        assert!(r.error.as_deref().unwrap_or_default().contains("nope"), "{:?}", r.error);
        assert_eq!(r.results.len(), 1);
        let r = run(vec![BoundStatement::plain("SELECT count(*) FROM t WHERE name = 'after'")]).await;
        assert_eq!(r.results[0].rows[0][0], Value::from(0));

        // Malformed: refused before anything runs.
        let r = run(vec![BoundStatement { parts: vec!["SELECT ".into()], slots: vec![1], values: vec![None] }]).await;
        assert_eq!(r.error.as_deref(), Some(MALFORMED));

        // Past the row cap, the result pauses and pages like any console result.
        let big = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ";
        let r = run(vec![bound(&[big, ") SELECT x FROM c"], &[Some("25001")]), BoundStatement::plain("SELECT 'tail'")]).await;
        assert_eq!(r.error, None);
        assert_eq!(r.results.len(), 1);
        let cursor = r.results[0].cursor.expect("paused");
        let mut n = r.results[0].rows.len();
        let last = loop {
            let page = s.fetch_rows(cursor, 10_000).await.unwrap();
            n += page.rows.len();
            if !page.more {
                break page;
            }
        };
        assert_eq!(n, 25_001);
        assert_eq!(last.rest.len(), 1);
        assert_eq!(last.rest[0].rows[0][0], Value::from("tail"));
        // And the console is free again.
        assert_eq!(run(vec![bound(&["SELECT ", ""], &[Some("ok")])]).await.results[0].rows[0][0], Value::from("ok"));

        // Explain with the values bound.
        let plan = s.explain_with(String::new(), Some(bound(&["SELECT * FROM t WHERE id = ", ""], &[Some("1")])), None, false).await.unwrap();
        assert!(plan.raw.contains("t USING INTEGER PRIMARY KEY") || plan.raw.contains("SEARCH t"), "{}", plan.raw);
        s.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }
}
