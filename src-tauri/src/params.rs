//! Console statements with query parameters (`:name`, `?`, `$1` in the console, filled in a
//! dialog). The UI finds the placeholders (it knows the dialect's strings, comments, casts...)
//! and sends each statement cut around them; here the values are put in their place, as text:
//! - MySQL / MariaDB and SQLite: `?` placeholders, one value per placeholder, bound (not
//!   cached as a prepared statement on the console's connection).
//! - Postgres: each value is written in as a dollar-quoted string cast to the type the server
//!   infers for its placeholder (`CAST($v$42$v$ AS integer)`; the statement is prepared first with
//!   `$n` to ask, then let go of): the server converts the text with the type's input function, as
//!   it would a quoted literal, whatever the type (numbers, dates, enums, arrays...). Written in
//!   rather than bound so that the statement runs on the simple protocol, whose results are text:
//!   the extended one sends them in binary, which only a few types can be read from.
//! - SQLite: a value SQLite would write back as the same text (`42`, `-1.5`) is bound as a number,
//!   anything else as text (`1.10`, `1e3`, `007`), so a TEXT column stores exactly what was typed;
//!   a column's affinity converts text to a number where it applies (see [`number`]).
//! - SQLite over SSH talks to the sqlite3 shell, which has no bind API: the values are written as
//!   SQL literals (`sqlite_cli::literal`, the quoting its data editor already uses; the same values
//!   as locally written as numbers).

use futures_util::future::BoxFuture;
use serde::Deserialize;
use sqlx::mysql::MySql;
use sqlx::mysql::MySqlConnection;
use sqlx::postgres::Postgres;
use sqlx::postgres::{PgConnection, PgTypeInfo};
use sqlx::sqlite::{Sqlite, SqliteConnection};
use sqlx::{Arguments, AssertSqlSafe, Connection, Database, Either, Executor, SqlSafeStr, Statement};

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

    /// `$n` placeholders (Postgres), to ask the server their types.
    pub fn numbered(&self) -> String {
        self.join(|n| format!("${n}"))
    }

    /// Postgres: the values written in, each cast from text to the type `types` gives its `$n`
    /// (`CAST($v$42$v$ AS integer)`), as a quoted literal of that type would be. The statement
    /// then runs on the simple protocol, whose results come as text: every type reads as it does
    /// in a statement without parameters (interval, inet, money...).
    pub fn pg_inlined(&self, types: &[String]) -> Result<String, String> {
        if self.values.iter().flatten().any(|v| v.contains('\0')) {
            return Err(PG_NUL.to_owned());
        }
        Ok(self.join(|n| {
            let ty = types.get(n - 1).map_or("text", String::as_str);
            match &self.values[n - 1] {
                Some(v) => format!("CAST({} AS {ty})", dollar_quoted(v)),
                None => format!("CAST(NULL AS {ty})"),
            }
        }))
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

/// A value bound as a number on SQLite: only a number SQLite writes back as the same text
/// (`42`, `-7`, `0.5`, `12.25`), so that a TEXT column stores exactly what was typed. Anything else
/// (`007`, `+1`, `1.10`, `1e3`, `-0`, `.5`, 16 digits or more...) is bound as text, and the column's
/// affinity converts it where it applies (`WHERE n = '1.10'` on a REAL column still matches 1.1).
/// Numbers are kept as numbers for comparisons outside a column's affinity
/// (`HAVING count(*) > :n`, `length(name) < :n`), where SQLite orders any number before any text.
#[derive(Debug, PartialEq)]
enum Number {
    Int(i64),
    Real(f64),
}

fn number(v: &str) -> Option<Number> {
    let digits = v.strip_prefix('-').unwrap_or(v);
    let (int, frac) = match digits.split_once('.') {
        Some((int, frac)) => (int, Some(frac)),
        None => (digits, None),
    };
    let plain = |d: &str| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit());
    if !plain(int) || (int.len() > 1 && int.starts_with('0')) {
        return None;
    }
    let Some(frac) = frac else {
        // An integer: i64's own text (no `-0`, nothing out of range).
        return v.parse::<i64>().ok().filter(|i| i.to_string() == v).map(Number::Int);
    };
    // A decimal SQLite writes back as it is (`%!.15g`): no trailing zero, at most 15 significant
    // digits (a double keeps them all), and not so small that it would be written `1.0e-05`.
    if !plain(frac) || frac.ends_with('0') {
        return None;
    }
    let significant = format!("{int}{frac}").trim_start_matches('0').len();
    let leading_zeros = if int == "0" { frac.len() - frac.trim_start_matches('0').len() } else { 0 };
    if significant > 15 || leading_zeros > 3 {
        return None;
    }
    v.parse::<f64>().ok().map(Number::Real)
}

/// The values of a statement, bound as each database wants them.
pub trait BindValues: Database + sqlx::database::HasStatementCache {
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
            let types = pg_types(self, &stmt.numbered()).await.map_err(|e| e.to_string())?;
            Ok((stmt.pg_inlined(&types)?, vec![]))
        })
    }
}

/// The type the server infers for each `$n` of `sql`, as it is written in SQL, without a length
/// (`integer`, `bpchar`, `"bit"`, `timestamp with time zone`, `"MyEnum"`, `public.mood[]`...).
/// `unknown` (nothing to infer from, `SELECT $1`) is read as text. The statement is prepared on
/// the console's connection (its temp tables, its search_path), then let go of: nothing stays
/// prepared there that a later `ALTER TABLE` or `DISCARD ALL` would make stale.
pub(crate) async fn pg_types(c: &mut PgConnection, sql: &str) -> Result<Vec<String>, sqlx::Error> {
    let types = pg_types_prepared(c, sql).await;
    let cleared = c.clear_cached_statements().await;
    let types = types?;
    cleared?;
    Ok(types)
}

async fn pg_types_prepared(c: &mut PgConnection, sql: &str) -> Result<Vec<String>, sqlx::Error> {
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
    // A typmod of -1, not NULL: with NULL, `character` and `bit` would mean char(1) and bit(1),
    // and the value would be cut to its first character (bpchar[] and "bit"[] alike). The other
    // types have no implicit length (varchar, varbit, numeric, time... are unconstrained).
    let names: Vec<String> = sqlx::query_scalar(
        "SELECT CASE WHEN o = 'unknown'::regtype THEN 'text' ELSE format_type(o, -1) END \
         FROM unnest($1::oid[]) WITH ORDINALITY AS u(o, n) ORDER BY n",
    )
    .bind(oids)
    .persistent(false)
    .fetch_all(&mut *c)
    .await?;
    Ok(names)
}

/// Postgres text can't hold it, and the simple protocol ends the SQL at it.
pub const PG_NUL: &str = "A value contains a NUL character (\\0), which Postgres text can't hold";

/// `s` as a Postgres dollar-quoted string: written as it is, whatever it holds (quotes,
/// backslashes, whatever `standard_conforming_strings` says), with a tag it doesn't contain.
fn dollar_quoted(s: &str) -> String {
    let tag = (0..)
        .map(|n| if n == 0 { "$v$".to_owned() } else { format!("$v{n}$") })
        .find(|tag| format!("{s}{tag}").find(tag.as_str()) == Some(s.len()))
        .expect("some tag fits");
    format!("{tag}{s}{tag}")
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
        assert_eq!(s.numbered(), "SELECT $1, $2, $1 FROM t");
        assert_eq!(
            s.pg_inlined(&["integer".into(), "bpchar".into()]),
            Ok("SELECT CAST($v$it's$v$ AS integer), CAST(NULL AS bpchar), CAST($v$it's$v$ AS integer) FROM t".into())
        );
        assert_eq!(s.inlined(), "SELECT 'it''s', NULL, 'it''s' FROM t");
        assert!(!BoundStatement::plain("SELECT 1").has_params());
    }

    #[test]
    fn dollar_quotes_postgres_values_with_a_tag_they_dont_contain() {
        assert_eq!(dollar_quoted(""), "$v$$v$");
        assert_eq!(dollar_quoted(r"it's \ 'x'"), r"$v$it's \ 'x'$v$");
        assert_eq!(dollar_quoted("a $v$ b"), "$v1$a $v$ b$v1$");
        // Its end and the tag must not make the tag earlier: `x$v` + `$v$`.
        assert_eq!(dollar_quoted("x$v"), "$v1$x$v$v1$");
        assert_eq!(dollar_quoted("$v$ $v1$ $v2"), "$v3$$v$ $v1$ $v2$v3$");
        let s = bound(&["SELECT ", ""], &[Some("a\0b")]);
        assert_eq!(s.pg_inlined(&[]), Err(PG_NUL.to_owned()));
        assert_eq!(bound(&["SELECT ", ""], &[Some("x")]).pg_inlined(&[]), Ok("SELECT CAST($v$x$v$ AS text)".into()));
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
    fn binds_as_numbers_only_what_sqlite_writes_back_the_same() {
        assert_eq!(number("42"), Some(Number::Int(42)));
        assert_eq!(number("-7"), Some(Number::Int(-7)));
        assert_eq!(number("0"), Some(Number::Int(0)));
        assert_eq!(number("9223372036854775807"), Some(Number::Int(i64::MAX)));
        assert_eq!(number("12.25"), Some(Number::Real(12.25)));
        assert_eq!(number("-0.5"), Some(Number::Real(-0.5)));
        assert_eq!(number("0.0001"), Some(Number::Real(0.0001)));
        assert_eq!(number("123456789012.345"), Some(Number::Real(123456789012.345)));
        for text in [
            "",
            "-",
            "-0",
            "007",
            "+1",
            " 1",
            "1 ",
            "1.",
            ".5",
            "1.10",
            "12.50",
            "1.0",
            "1e3",
            "1E3",
            "-0.5E-1",
            "0.00001",
            "1234567890123.456",
            "0.30000000000000004",
            "1,5",
            "0x10",
            "abc",
            "1.2.3",
            "NaN",
            "inf",
            "9223372036854775808",
            "99999999999999999999",
        ] {
            assert_eq!(number(text), None, "{text:?}");
        }
        let b = bound(&["SELECT ", ", ", ", ", ", ", ""], &[Some("42"), Some("007"), Some("-1.5"), Some("1.10")]);
        assert_eq!(b.inlined(), "SELECT 42, '007', -1.5, '1.10'");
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
        // Numbers SQLite writes back the same are bound as numbers, other text as text.
        let r = run(vec![bound(
            &["SELECT typeof(", "), typeof(", "), typeof(", "), typeof(", "), typeof(", "), 3 < ", ""],
            &[Some("10"), Some("1.5"), Some("010"), Some("1.10"), Some("1e3"), Some("10")],
        )])
        .await;
        assert_eq!(
            r.results[0].rows[0],
            vec![
                Value::from("integer"),
                Value::from("real"),
                Value::from("text"),
                Value::from("text"),
                Value::from("text"),
                Value::from(1)
            ]
        );
        let r = run(vec![bound(&["SELECT count(*) FROM t WHERE name = ", ""], &[Some("7")])]).await;
        assert_eq!(r.results[0].rows[0][0], Value::from(0), "a text column still compares as text");

        // A TEXT column stores exactly what was typed.
        let typed = ["1.10", "1e3", "007", "42", "1.5", "-0", "12345678901234567890", "0.00001"];
        let mut script = vec![BoundStatement::plain("CREATE TABLE v (k INTEGER PRIMARY KEY, version TEXT, r REAL)")];
        for (k, v) in typed.iter().enumerate() {
            let k = k.to_string();
            script.push(bound(&["INSERT INTO v VALUES (", ", ", ", ", ")"], &[Some(&k), Some(v), Some(v)]));
        }
        script.push(BoundStatement::plain("SELECT version, typeof(version) FROM v ORDER BY k"));
        let r = run(script).await;
        assert_eq!(r.error, None);
        let stored = &r.results.last().unwrap().rows;
        for (row, v) in stored.iter().zip(typed) {
            assert_eq!(row, &vec![Value::from(v), Value::from("text")], "{v:?}");
        }
        // ...and the column's affinity converts the text where it applies: an INTEGER key, a REAL
        // column, a LIMIT.
        let r = run(vec![bound(&["SELECT version FROM v WHERE k = ", ""], &[Some("0")])]).await;
        assert_eq!(r.results[0].rows, vec![vec![Value::from("1.10")]]);
        let r = run(vec![bound(&["SELECT version FROM v WHERE r = ", ""], &[Some("1.1")])]).await;
        assert_eq!(r.results[0].rows, vec![vec![Value::from("1.10")]]);
        let r = run(vec![bound(&["SELECT version FROM v WHERE r = ", ""], &[Some("1000.0")])]).await;
        assert_eq!(r.results[0].rows, vec![vec![Value::from("1e3")]]);
        let r = run(vec![bound(&["SELECT k FROM v ORDER BY k LIMIT ", ""], &[Some("2")])]).await;
        assert_eq!(r.results[0].rows.len(), 2);
        // Outside a column, a number still compares as a number.
        let r = run(vec![bound(&["SELECT count(*) > ", " FROM v"], &[Some("5")])]).await;
        assert_eq!(r.results[0].rows[0][0], Value::from(1));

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
