//! Console statements with query parameters (`:name`, `?`, `$1` in the console, filled in a
//! dialog). The UI finds the placeholders (it knows the dialect's strings, comments, casts...)
//! and sends each statement cut around them; here they become the driver's own placeholders and
//! the values are bound, never pasted into the SQL:
//! - MySQL / MariaDB and SQLite: `?`, one value per placeholder.
//! - Postgres: `$n`. Values are sent as text, so each placeholder is written
//!   `CAST(CAST($n AS text) AS <type>)`, with the type the server infers for it (the statement is
//!   prepared first to ask): the server converts the text with the type's input function, as it would a
//!   quoted literal, whatever the type (numbers, dates, enums, arrays...).
//! - SQLite: a value written as a number (`42`, `-1.5`) is bound as one, anything else as text, as the
//!   literal typed in its place would be (SQLite compares an integer with a text as different, so
//!   `x < '10'` would be true for every number).
//! - SQLite over SSH talks to the sqlite3 shell, which has no bind API: the values are written as
//!   SQL literals (`sqlite_cli::literal`, the quoting its data editor already uses; numbers as
//!   numbers).

use futures_util::future::BoxFuture;
use serde::Deserialize;
use sqlx::mysql::MySql;
use sqlx::mysql::MySqlConnection;
use sqlx::postgres::Postgres;
use sqlx::postgres::{PgConnection, PgTypeInfo};
use sqlx::sqlite::{Sqlite, SqliteConnection};
use sqlx::{Arguments, AssertSqlSafe, Database, Either, Executor, SqlSafeStr, Statement};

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
        let ok =
            self.parts.len() == self.slots.len() + 1 && self.slots.iter().all(|&s| s >= 1 && s <= self.values.len());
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
        self.join(|n| {
            let v = self.values[n - 1].as_deref();
            match v.and_then(number) {
                Some(_) => v.unwrap_or_default().to_owned(),
                None => sqlite_cli::literal(v),
            }
        })
    }
}

/// A number as SQLite would read the same text as a literal: `42`, `-7`, `0.5`, `1e3` (no `007`,
/// `+1`, ` 1`, `1.` or out of range integers, which stay text).
#[derive(Debug, PartialEq)]
enum Number {
    Int(i64),
    Real(f64),
}

fn number(v: &str) -> Option<Number> {
    let digits = v.strip_prefix('-').unwrap_or(v);
    let (int, frac_exp) = digits.split_at(digits.find(['.', 'e', 'E']).unwrap_or(digits.len()));
    let plain = |d: &str| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit());
    if !plain(int) || (int.len() > 1 && int.starts_with('0')) {
        return None;
    }
    if frac_exp.is_empty() {
        return v.parse().ok().map(Number::Int);
    }
    let (frac, exp) = match frac_exp.find(['e', 'E']) {
        Some(i) => (&frac_exp[..i], Some(&frac_exp[i + 1..])),
        None => (frac_exp, None),
    };
    let frac_ok = frac.is_empty() || frac.strip_prefix('.').is_some_and(plain);
    let exp_ok = exp.is_none_or(|e| plain(e.strip_prefix(['-', '+']).unwrap_or(e)));
    if !frac_ok || !exp_ok {
        return None;
    }
    v.parse::<f64>().ok().filter(|f| f.is_finite()).map(Number::Real)
}

/// The values of a statement, bound as each database wants them.
pub trait BindValues: Database {
    fn arguments(values: &[Option<String>]) -> Result<Self::Arguments, String>;
}

fn as_text<DB: Database>(values: &[Option<String>]) -> Result<DB::Arguments, String>
where
    for<'t> Option<String>: sqlx::Encode<'t, DB> + sqlx::Type<DB>,
{
    let mut args = DB::Arguments::default();
    for v in values {
        args.add(v.clone()).map_err(|e| e.to_string())?;
    }
    Ok(args)
}

impl BindValues for MySql {
    fn arguments(values: &[Option<String>]) -> Result<Self::Arguments, String> {
        as_text::<MySql>(values)
    }
}

impl BindValues for Postgres {
    fn arguments(values: &[Option<String>]) -> Result<Self::Arguments, String> {
        as_text::<Postgres>(values)
    }
}

impl BindValues for Sqlite {
    fn arguments(values: &[Option<String>]) -> Result<Self::Arguments, String> {
        let mut args = Self::Arguments::default();
        for v in values {
            let added = match v.as_deref().map(|t| (t, number(t))) {
                None => args.add(None::<String>),
                Some((_, Some(Number::Int(i)))) => args.add(i),
                Some((_, Some(Number::Real(f)))) => args.add(f),
                Some((t, None)) => args.add(t.to_owned()),
            };
            added.map_err(|e| e.to_string())?;
        }
        Ok(args)
    }
}

/// The SQL to run and the values to bind to it, in order.
pub type Prepared = Result<(String, Vec<Option<String>>), String>;

/// The SQL to run on a console connection and the values to bind to it, in order.
pub trait Prepare: Send {
    fn bind_sql<'a>(&'a mut self, stmt: &'a BoundStatement) -> BoxFuture<'a, Prepared>;
}

impl Prepare for SqliteConnection {
    fn bind_sql<'a>(&'a mut self, stmt: &'a BoundStatement) -> BoxFuture<'a, Prepared> {
        Box::pin(async move { Ok(stmt.positional()) })
    }
}

impl Prepare for MySqlConnection {
    fn bind_sql<'a>(&'a mut self, stmt: &'a BoundStatement) -> BoxFuture<'a, Prepared> {
        Box::pin(async move { Ok(stmt.positional()) })
    }
}

impl Prepare for PgConnection {
    fn bind_sql<'a>(&'a mut self, stmt: &'a BoundStatement) -> BoxFuture<'a, Prepared> {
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
        Some(Either::Left(types)) => {
            types.iter().map(|t: &PgTypeInfo| t.oid().unwrap_or(sqlx::postgres::types::Oid(25))).collect()
        }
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
pub(crate) mod tests {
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
        assert_eq!(
            s.positional(),
            ("SELECT ?, ?, ? FROM t".into(), vec![Some("it's".into()), None, Some("it's".into())])
        );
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
        let s = BoundStatement {
            parts: vec!["SELECT ".into(), "".into()],
            slots: vec![1],
            values: vec![Some("a\rb\0c".into())],
        };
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

    #[test]
    fn reads_numbers_as_sqlite_literals_would() {
        assert_eq!(number("42"), Some(Number::Int(42)));
        assert_eq!(number("-7"), Some(Number::Int(-7)));
        assert_eq!(number("0"), Some(Number::Int(0)));
        assert_eq!(number("12.50"), Some(Number::Real(12.5)));
        assert_eq!(number("1e3"), Some(Number::Real(1000.0)));
        assert_eq!(number("-0.5E-1"), Some(Number::Real(-0.05)));
        for text in [
            "",
            "-",
            "007",
            "+1",
            " 1",
            "1 ",
            "1.",
            ".5",
            "1e",
            "1,5",
            "0x10",
            "abc",
            "1.2.3",
            "NaN",
            "inf",
            "99999999999999999999",
        ] {
            assert_eq!(number(text), None, "{text:?}");
        }
        let b = bound(&["SELECT ", ", ", ", ", ""], &[Some("42"), Some("007"), Some("-1.5")]);
        assert_eq!(b.inlined(), "SELECT 42, '007', -1.5");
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
        // Numbers are bound as numbers, other text as text.
        let r = run(vec![bound(
            &["SELECT typeof(", "), typeof(", "), typeof(", "), 3 < ", ""],
            &[Some("10"), Some("1.5"), Some("010"), Some("10")],
        )])
        .await;
        assert_eq!(
            r.results[0].rows[0],
            vec![Value::from("integer"), Value::from("real"), Value::from("text"), Value::from(1)]
        );
        let r = run(vec![bound(&["SELECT count(*) FROM t WHERE name = ", ""], &[Some("7")])]).await;
        assert_eq!(r.results[0].rows[0][0], Value::from(0), "a text column still compares as text");

        // The same name twice: one value, two placeholders.
        let twice = BoundStatement {
            parts: vec!["SELECT ".into(), " || ".into(), "".into()],
            slots: vec![1, 1],
            values: vec![Some("ab".into())],
        };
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
        let r = run(vec![bound(&[big, ") SELECT x FROM c"], &[Some("25001")]), BoundStatement::plain("SELECT 'tail'")])
            .await;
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
        let plan = s
            .explain_with(String::new(), Some(bound(&["SELECT * FROM t WHERE id = ", ""], &[Some("1")])), None, false)
            .await
            .unwrap();
        assert!(plan.raw.contains("t USING INTEGER PRIMARY KEY") || plan.raw.contains("SEARCH t"), "{}", plan.raw);
        s.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }
}
