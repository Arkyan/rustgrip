//! Which table a console result comes from, so it can be edited in place.
//!
//! The drivers say where each result column comes from: Postgres sends the table OID and
//! column number in the row description, MySQL / MariaDB the original table and column
//! names in the column definitions, SQLite `sqlite3_column_table_name` / `origin_name`
//! (sqlx exposes the last two as `Column::origin`). A result is editable when every column
//! that comes from a table comes from the same base table and the result holds that table's
//! primary key (or a unique key on NOT NULL columns). Anything else stays read-only, with
//! the reason. The shape of the statement (joins, UNION, GROUP BY...) is checked by the UI,
//! which knows which statement gave which result.

use std::any::Any;
use std::collections::HashMap;

use serde::Serialize;
use sqlx::postgres::PgColumn;
use sqlx::{Column, ColumnOrigin};

use super::{Backend, Session, StatementResult};

/// Where a result column comes from, as the driver reports it.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Origin {
    /// A table column: the table as the driver names it (SQLite: `table` or `db.table`,
    /// MySQL: `schema.table`) and the column's real name (not its alias).
    Named { table: String, column: String },
    /// Postgres: the table's OID and the column's number.
    Pg { relation: u32, attribute: i16 },
    /// An expression, or not known.
    #[default]
    Computed,
}

pub fn origin<C: Column>(c: &C) -> Origin {
    if let Some(pg) = (c as &dyn Any).downcast_ref::<PgColumn>() {
        return match (pg.relation_id(), pg.relation_attribute_no()) {
            (Some(rel), Some(att)) if rel.0 != 0 && att > 0 => Origin::Pg { relation: rel.0, attribute: att },
            _ => Origin::Computed,
        };
    }
    match c.origin() {
        ColumnOrigin::Table(tc) => Origin::Named { table: tc.table.to_string(), column: tc.name.to_string() },
        _ => Origin::Computed,
    }
}

/// The table an editable result comes from.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResultSource {
    pub namespace: String,
    pub table: String,
    /// For each result column, the table column it shows; `None` for a computed column
    /// (or a repeat of a column already shown).
    pub columns: Vec<Option<String>>,
    /// The columns that identify a row: the primary key, or a unique key on NOT NULL columns.
    pub key: Vec<String>,
}

/// Why a result can't be edited.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReadOnly {
    /// No column comes from a table.
    Computed,
    /// Columns come from several tables (a join).
    SeveralTables,
    /// A view, materialized view, foreign or virtual table.
    View,
    /// A temporary table: changes go through another connection, which can't see it.
    Temporary,
    /// The table couldn't be found (attached database, derived table...).
    UnknownTable,
    /// The table has neither a primary key nor a unique key on NOT NULL columns.
    NoKey,
    /// The result lacks some key column.
    KeyMissing,
}

/// The table a result's columns name, located in the catalogs.
struct Located {
    namespace: String,
    table: String,
    /// Postgres: column number -> name.
    attributes: HashMap<i16, String>,
}

type Outcome = std::result::Result<ResultSource, ReadOnly>;
/// A located table, its columns and its key.
type Described = std::result::Result<(Located, Vec<String>, Vec<String>), ReadOnly>;

impl Session {
    /// Sets `source` (or `read_only`) on every result that has columns.
    pub(super) async fn resolve_sources(&self, results: &mut [StatementResult]) {
        // Scripts often read the same table several times.
        let mut tables: HashMap<String, Described> = HashMap::new();
        for set in results.iter_mut().filter(|s| !s.origins.is_empty()) {
            let outcome = self.source_of(&set.origins, &mut tables).await;
            match outcome {
                Ok(source) => set.source = Some(source),
                Err(reason) => set.read_only = Some(reason),
            }
        }
    }

    async fn source_of(&self, origins: &[Origin], cache: &mut HashMap<String, Described>) -> Outcome {
        let ids: Vec<String> = origins.iter().filter_map(table_id).collect();
        let Some(id) = ids.first() else { return Err(ReadOnly::Computed) };
        if ids.iter().any(|x| x != id) {
            return Err(ReadOnly::SeveralTables);
        }
        if !cache.contains_key(id) {
            let found = self.describe(&origins[origins.iter().position(|o| table_id(o).is_some()).unwrap()]).await;
            cache.insert(id.clone(), found);
        }
        let (located, columns, key) = cache[id].as_ref().map_err(|r| *r)?;
        let mapped = map_columns(origins, located, columns);
        if !key.iter().all(|k| mapped.iter().any(|m| m.as_deref() == Some(k.as_str()))) {
            return Err(ReadOnly::KeyMissing);
        }
        Ok(ResultSource {
            namespace: located.namespace.clone(),
            table: located.table.clone(),
            columns: mapped,
            key: key.clone(),
        })
    }

    /// The table, its columns and its key.
    async fn describe(&self, origin: &Origin) -> Described {
        let located = self.locate(origin).await?;
        let cols = self.columns(&located.namespace, &located.table).await.map_err(|_| ReadOnly::UnknownTable)?;
        if cols.is_empty() {
            return Err(ReadOnly::UnknownTable);
        }
        let mut key: Vec<String> = cols.iter().filter(|c| c.primary_key).map(|c| c.name.clone()).collect();
        if key.is_empty() {
            // No primary key: a unique index on NOT NULL columns identifies rows as well.
            let meta = self.table_meta(&located.namespace, &located.table).await.map_err(|_| ReadOnly::NoKey)?;
            let not_null = |name: &str| cols.iter().any(|c| c.name == name && !c.nullable);
            key = meta
                .indexes
                .into_iter()
                .filter(|ix| ix.unique && !ix.columns.is_empty() && ix.columns.iter().all(|c| not_null(c)))
                .min_by_key(|ix| ix.columns.len())
                .map(|ix| ix.columns)
                .ok_or(ReadOnly::NoKey)?;
        }
        Ok((located, cols.into_iter().map(|c| c.name).collect(), key))
    }

    async fn locate(&self, origin: &Origin) -> std::result::Result<Located, ReadOnly> {
        match (origin, &self.backend) {
            (Origin::Pg { relation, .. }, Backend::Postgres { .. }) => {
                let oid = relation.to_string();
                let rel = self
                    .meta_strings(
                        "SELECT n.nspname::text, c.relname::text, c.relkind::text, c.relpersistence::text \
                         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = $1::text::oid",
                        &[oid.as_str()],
                    )
                    .await
                    .map_err(|_| ReadOnly::UnknownTable)?;
                let Some(r) = rel.into_iter().next() else { return Err(ReadOnly::UnknownTable) };
                let get = |i: usize| r.get(i).cloned().flatten().unwrap_or_default();
                if get(3) == "t" {
                    return Err(ReadOnly::Temporary);
                }
                if !matches!(get(2).as_str(), "r" | "p") {
                    return Err(ReadOnly::View);
                }
                let attributes = self
                    .meta_strings(
                        "SELECT attnum::text, attname::text FROM pg_attribute \
                         WHERE attrelid = $1::text::oid AND attnum > 0 AND NOT attisdropped",
                        &[oid.as_str()],
                    )
                    .await
                    .map_err(|_| ReadOnly::UnknownTable)?
                    .into_iter()
                    .filter_map(|r| Some((r.first()?.as_ref()?.parse().ok()?, r.get(1)?.clone()?)))
                    .collect();
                Ok(Located { namespace: get(0), table: get(1), attributes })
            }
            (Origin::Named { table, .. }, Backend::Sqlite { .. } | Backend::SqliteSsh(_)) => {
                // `db.table` outside `main`; a table name may hold a dot too.
                let mut candidates = vec![("main".to_owned(), table.clone())];
                if let Some((db, name)) = table.split_once('.') {
                    candidates.insert(0, (db.to_owned(), name.to_owned()));
                }
                for (ns, name) in candidates {
                    if ns.eq_ignore_ascii_case("temp") {
                        return Err(ReadOnly::Temporary);
                    }
                    let kind = self
                        .meta_strings(
                            "SELECT type FROM pragma_table_list WHERE schema = ? AND name = ?",
                            &[ns.as_str(), name.as_str()],
                        )
                        .await
                        .map_err(|_| ReadOnly::UnknownTable)?;
                    match kind.first().and_then(|r| r.first().cloned().flatten()).as_deref() {
                        Some("table") => return Ok(Located { namespace: ns, table: name, attributes: HashMap::new() }),
                        Some(_) => return Err(ReadOnly::View),
                        None => {}
                    }
                }
                Err(ReadOnly::UnknownTable)
            }
            (Origin::Named { table, .. }, Backend::MySql { .. }) => {
                let Some((ns, name)) = table.split_once('.') else { return Err(ReadOnly::UnknownTable) };
                let kind = self
                    .meta_strings(
                        "SELECT TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
                        &[ns, name],
                    )
                    .await
                    .map_err(|_| ReadOnly::UnknownTable)?;
                match kind.first().and_then(|r| r.first().cloned().flatten()).as_deref() {
                    Some("BASE TABLE") => {
                        Ok(Located { namespace: ns.into(), table: name.into(), attributes: HashMap::new() })
                    }
                    Some(_) => Err(ReadOnly::View),
                    // Temporary tables aren't listed.
                    None => Err(ReadOnly::UnknownTable),
                }
            }
            _ => Err(ReadOnly::UnknownTable),
        }
    }
}

/// Identifies the table a column comes from, to tell whether all columns share one.
fn table_id(o: &Origin) -> Option<String> {
    match o {
        Origin::Named { table, .. } => Some(table.clone()),
        Origin::Pg { relation, .. } => Some(relation.to_string()),
        Origin::Computed => None,
    }
}

/// The table column each result column shows (by its exact name, else ignoring case),
/// `None` for computed columns and for repeats of a column already shown.
fn map_columns(origins: &[Origin], located: &Located, columns: &[String]) -> Vec<Option<String>> {
    let mut seen: Vec<String> = Vec::new();
    origins
        .iter()
        .map(|o| {
            let name = match o {
                Origin::Named { column, .. } => column.clone(),
                Origin::Pg { attribute, .. } => located.attributes.get(attribute)?.clone(),
                Origin::Computed => return None,
            };
            let found = columns
                .iter()
                .find(|c| **c == name)
                .or_else(|| columns.iter().find(|c| c.eq_ignore_ascii_case(&name)))?
                .clone();
            if seen.contains(&found) {
                return None;
            }
            seen.push(found.clone());
            Some(found)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::{Session, tests::sqlite_cfg};
    use super::*;

    fn named(table: &str, column: &str) -> Origin {
        Origin::Named { table: table.into(), column: column.into() }
    }

    #[test]
    fn columns_map_by_name_once() {
        let located = Located { namespace: "main".into(), table: "t".into(), attributes: HashMap::new() };
        let cols = ["id".to_owned(), "Name".to_owned()];
        let origins = [named("t", "id"), Origin::Computed, named("t", "name"), named("t", "id"), named("t", "gone")];
        assert_eq!(map_columns(&origins, &located, &cols), [Some("id".into()), None, Some("Name".into()), None, None]);
        let pg = Located { attributes: HashMap::from([(1, "id".to_owned())]), ..located };
        assert_eq!(
            map_columns(
                &[Origin::Pg { relation: 5, attribute: 1 }, Origin::Pg { relation: 5, attribute: 9 }],
                &pg,
                &cols
            ),
            [Some("id".into()), None]
        );
    }

    async fn sources(s: &Session, sql: &str) -> Vec<Outcome> {
        let r = s.execute(sql.into(), None).await;
        assert_eq!(r.error, None, "{sql}");
        r.results
            .into_iter()
            .filter(|x| !x.columns.is_empty())
            .map(|x| match (x.source, x.read_only) {
                (Some(src), None) => Ok(src),
                (None, Some(reason)) => Err(reason),
                other => panic!("{sql}: {other:?}"),
            })
            .collect()
    }

    async fn one(s: &Session, sql: &str) -> Outcome {
        sources(s, sql).await.pop().unwrap_or_else(|| panic!("{sql}: no result with columns"))
    }

    #[tokio::test]
    async fn sqlite_result_sources() {
        let dir = std::env::temp_dir().join(format!("rustgrip-source-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Session::open(&sqlite_cfg(&dir.join("t.db")), None, None).await.unwrap();
        let setup = s
            .execute(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, score REAL);
                 CREATE TABLE pairs (a INTEGER NOT NULL, b TEXT NOT NULL, note TEXT, PRIMARY KEY (a, b));
                 CREATE TABLE keyless (x INTEGER, y TEXT);
                 CREATE TABLE coded (code TEXT NOT NULL UNIQUE, maybe TEXT UNIQUE, label TEXT);
                 CREATE VIEW top_users AS SELECT id, name FROM users WHERE score > 1;
                 INSERT INTO users (name, score) VALUES ('ada', 9.5), ('linus', 2);
                 INSERT INTO pairs VALUES (1, 'x', 'n');
                 INSERT INTO keyless VALUES (1, 'y');
                 INSERT INTO coded VALUES ('c1', NULL, 'l');"
                    .into(),
                None,
            )
            .await;
        assert_eq!(setup.error, None);

        let src = one(&s, "SELECT name AS who, id, upper(name), score * 2, name FROM users").await.unwrap();
        assert_eq!((src.namespace.as_str(), src.table.as_str()), ("main", "users"));
        assert_eq!(src.columns, [Some("name".into()), Some("id".into()), None, None, None]);
        assert_eq!(src.key, ["id"]);
        assert_eq!(one(&s, "SELECT * FROM pairs").await.unwrap().key, ["a", "b"]);
        assert_eq!(one(&s, "SELECT label, code FROM coded").await.unwrap().key, ["code"], "unique NOT NULL key");

        assert_eq!(one(&s, "SELECT name, score FROM users").await, Err(ReadOnly::KeyMissing));
        assert_eq!(one(&s, "SELECT b, note FROM pairs").await, Err(ReadOnly::KeyMissing));
        assert_eq!(one(&s, "SELECT 1 + 1, 'x'").await, Err(ReadOnly::Computed));
        assert_eq!(one(&s, "SELECT count(*) FROM users").await, Err(ReadOnly::Computed));
        assert_eq!(one(&s, "SELECT * FROM keyless").await, Err(ReadOnly::NoKey));
        assert_eq!(
            one(&s, "SELECT u.id, p.a FROM users u JOIN pairs p ON p.a = u.id").await,
            Err(ReadOnly::SeveralTables)
        );

        // Every result of a script, including the ones after a statement without columns.
        let all =
            sources(&s, "SELECT id FROM users; UPDATE users SET score = 3 WHERE id = 2; SELECT x FROM keyless;").await;
        assert_eq!(all.len(), 2);
        assert!(all[0].is_ok());
        assert_eq!(all[1], Err(ReadOnly::NoKey));

        // A temporary table lives on the console's connection only.
        let tmp = s
            .execute("CREATE TEMP TABLE scratch (id INTEGER PRIMARY KEY); INSERT INTO scratch VALUES (1);".into(), None)
            .await;
        assert_eq!(tmp.error, None);
        assert_eq!(one(&s, "SELECT id FROM scratch").await, Err(ReadOnly::Temporary));

        // SQLite reports view columns as the base table's: the UI checks the FROM clause names that table.
        assert_eq!(one(&s, "SELECT id, name FROM top_users").await.unwrap().table, "users");
        s.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Against real servers: `RUSTGRIP_TEST_MYSQL` / `RUSTGRIP_TEST_MARIADB` (see my_live_tests.rs).
    #[tokio::test]
    async fn mysql_result_sources() {
        for (label, s) in super::super::my_live_tests::servers().await {
            let setup = s
                .execute(
                    "DROP DATABASE IF EXISTS rustgrip_edit_test;
                    CREATE DATABASE rustgrip_edit_test CHARACTER SET utf8mb4;
                    CREATE TABLE rustgrip_edit_test.item (id int AUTO_INCREMENT PRIMARY KEY, `Label` text, price decimal(8,2));
                    CREATE TABLE rustgrip_edit_test.tag (item_id int NOT NULL, name varchar(20) NOT NULL, UNIQUE (item_id, name));
                    CREATE TABLE rustgrip_edit_test.loose (x int, y text);
                    CREATE TABLE rustgrip_edit_test.nullable_key (k int UNIQUE, v text);
                    CREATE VIEW rustgrip_edit_test.cheap AS SELECT id, `Label` FROM rustgrip_edit_test.item WHERE price < 5;
                    INSERT INTO rustgrip_edit_test.item (`Label`, price) VALUES ('pen', 1.5), ('book', 12);
                    INSERT INTO rustgrip_edit_test.tag VALUES (1, 'office');
                    INSERT INTO rustgrip_edit_test.loose VALUES (1, 'a');
                    INSERT INTO rustgrip_edit_test.nullable_key VALUES (1, 'a');"
                        .into(),
                    None,
                )
                .await;
            assert_eq!(setup.error, None, "{label}");

            let src = one(&s, "SELECT `Label` AS l, id, price * 2 AS twice FROM rustgrip_edit_test.item i ORDER BY id")
                .await
                .unwrap_or_else(|e| panic!("{label}: {e:?}"));
            assert_eq!((src.namespace.as_str(), src.table.as_str()), ("rustgrip_edit_test", "item"), "{label}");
            assert_eq!(src.columns, [Some("Label".into()), Some("id".into()), None], "{label}");
            assert_eq!(src.key, ["id"], "{label}");
            assert_eq!(
                one(&s, "SELECT name, item_id FROM rustgrip_edit_test.tag").await.map(|x| x.key),
                Ok(vec!["item_id".to_owned(), "name".to_owned()]),
                "{label}"
            );
            let cases = [
                ("SELECT `Label` FROM rustgrip_edit_test.item", ReadOnly::KeyMissing),
                ("SELECT * FROM rustgrip_edit_test.loose", ReadOnly::NoKey),
                ("SELECT * FROM rustgrip_edit_test.nullable_key", ReadOnly::NoKey),
                ("SELECT * FROM rustgrip_edit_test.cheap", ReadOnly::View),
                ("SELECT now(), 1", ReadOnly::Computed),
                (
                    "SELECT i.id, t.name FROM rustgrip_edit_test.item i JOIN rustgrip_edit_test.tag t ON t.item_id = i.id",
                    ReadOnly::SeveralTables,
                ),
                (
                    "SELECT id FROM rustgrip_edit_test.item UNION SELECT item_id FROM rustgrip_edit_test.tag",
                    ReadOnly::Computed,
                ),
            ];
            for (sql, reason) in cases {
                assert_eq!(one(&s, sql).await.map(|x| x.table), Err(reason), "{label}: {sql}");
            }
            let tmp = s
                .execute(
                    "CREATE TEMPORARY TABLE rustgrip_edit_test.scratch (id int PRIMARY KEY); \
                     INSERT INTO rustgrip_edit_test.scratch VALUES (1);"
                        .into(),
                    None,
                )
                .await;
            assert_eq!(tmp.error, None, "{label}");
            // Only the console's connection sees its temporary tables, and the lookup runs on
            // another one: the result is read-only as a table that can't be found.
            assert_eq!(
                one(&s, "SELECT id FROM rustgrip_edit_test.scratch").await.map(|x| x.table),
                Err(ReadOnly::UnknownTable),
                "{label}"
            );

            // The located table takes the edits, keyed on the values as read.
            let changes = crate::db::TableChanges {
                updates: vec![crate::db::CellEdit {
                    key: vec![crate::db::KeyValue { column: "id".into(), value: Some("1".into()) }],
                    column: "Label".into(),
                    value: Some("pencil".into()),
                }],
                ..Default::default()
            };
            assert_eq!(s.apply_changes(&src.namespace, &src.table, changes).await.unwrap(), 1, "{label}");
            let label_now = s.execute("SELECT `Label` FROM rustgrip_edit_test.item WHERE id = 1".into(), None).await;
            assert_eq!(label_now.results[0].rows[0][0], serde_json::Value::from("pencil"), "{label}");

            let _ = s.execute("DROP DATABASE rustgrip_edit_test".into(), None).await;
            s.close().await;
        }
    }

    /// Against a real server: `RUSTGRIP_TEST_PG=127.0.0.1:5432` (see pg_live_tests.rs).
    #[tokio::test]
    async fn postgres_result_sources() {
        let Some(s) = super::super::pg_live_tests::open().await else { return };
        let setup = s
            .execute(
                r#"DROP SCHEMA IF EXISTS rustgrip_edit_test CASCADE;
                CREATE SCHEMA rustgrip_edit_test;
                CREATE TABLE rustgrip_edit_test."Item" (id serial PRIMARY KEY, "Label" text, price numeric(8,2));
                CREATE TABLE rustgrip_edit_test.tag (item_id int NOT NULL, name text NOT NULL, UNIQUE (item_id, name));
                CREATE TABLE rustgrip_edit_test.loose (x int, y text);
                CREATE VIEW rustgrip_edit_test.cheap AS SELECT id, "Label" FROM rustgrip_edit_test."Item" WHERE price < 5;
                INSERT INTO rustgrip_edit_test."Item" ("Label", price) VALUES ('pen', 1.5), ('book', 12);
                INSERT INTO rustgrip_edit_test.tag VALUES (1, 'office');
                INSERT INTO rustgrip_edit_test.loose VALUES (1, 'a');"#
                    .into(),
                None,
            )
            .await;
        assert_eq!(setup.error, None);

        let src =
            one(&s, r#"SELECT "Label" AS l, id, price * 2 AS twice FROM rustgrip_edit_test."Item" i ORDER BY id"#)
                .await
                .unwrap();
        assert_eq!((src.namespace.as_str(), src.table.as_str()), ("rustgrip_edit_test", "Item"));
        assert_eq!(src.columns, [Some("Label".into()), Some("id".into()), None]);
        assert_eq!(src.key, ["id"]);
        assert_eq!(one(&s, "SELECT name, item_id FROM rustgrip_edit_test.tag").await.unwrap().key, ["item_id", "name"]);
        assert_eq!(one(&s, r#"SELECT "Label" FROM rustgrip_edit_test."Item""#).await, Err(ReadOnly::KeyMissing));
        assert_eq!(one(&s, "SELECT * FROM rustgrip_edit_test.loose").await, Err(ReadOnly::NoKey));
        assert_eq!(one(&s, "SELECT * FROM rustgrip_edit_test.cheap").await, Err(ReadOnly::View));
        assert_eq!(one(&s, "SELECT now(), 1").await, Err(ReadOnly::Computed));
        assert_eq!(
            one(&s, r#"SELECT i.id, t.name FROM rustgrip_edit_test."Item" i JOIN rustgrip_edit_test.tag t ON t.item_id = i.id"#)
                .await,
            Err(ReadOnly::SeveralTables)
        );
        assert_eq!(
            one(&s, r#"SELECT id FROM rustgrip_edit_test."Item" UNION SELECT item_id FROM rustgrip_edit_test.tag"#)
                .await,
            Err(ReadOnly::Computed)
        );
        let tmp = s
            .execute("CREATE TEMP TABLE scratch (id int PRIMARY KEY); INSERT INTO scratch VALUES (1);".into(), None)
            .await;
        assert_eq!(tmp.error, None);
        assert_eq!(one(&s, "SELECT id FROM scratch").await, Err(ReadOnly::Temporary));

        // The located table takes the edits, keyed on the values as read.
        let changes = crate::db::TableChanges {
            updates: vec![crate::db::CellEdit {
                key: vec![crate::db::KeyValue { column: "id".into(), value: Some("1".into()) }],
                column: "Label".into(),
                value: Some("pencil".into()),
            }],
            ..Default::default()
        };
        assert_eq!(s.apply_changes(&src.namespace, &src.table, changes).await.unwrap(), 1);
        let label = s.execute(r#"SELECT "Label" FROM rustgrip_edit_test."Item" WHERE id = 1"#.into(), None).await;
        assert_eq!(label.results[0].rows[0][0], serde_json::Value::from("pencil"));

        let _ = s.execute("DROP SCHEMA rustgrip_edit_test CASCADE".into(), None).await;
        s.close().await;
    }
}
