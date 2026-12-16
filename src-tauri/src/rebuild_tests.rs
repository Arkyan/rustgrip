use serde_json::Value;

use super::*;

fn change(orig: &str) -> ColumnChange {
    ColumnChange { orig: Some(orig.into()), name: orig.into(), ..Default::default() }
}

async fn open() -> (Session, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("rustgrip-rebuild-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let s = Session::open(&super::super::tests::sqlite_cfg(&dir.join("r.db")), None, None).await.unwrap();
    (s, dir)
}

async fn run(s: &Session, sql: &str) {
    let r = s.execute(sql.into(), None).await;
    assert_eq!(r.error, None, "{sql}");
}

/// Rows of the last statement.
async fn rows(s: &Session, sql: &str) -> Vec<Vec<Value>> {
    let r = s.execute(sql.into(), None).await;
    assert_eq!(r.error, None, "{sql}");
    r.results.last().unwrap().rows.clone()
}

async fn one(s: &Session, sql: &str) -> Value {
    rows(s, sql).await[0][0].clone()
}

async fn fails(s: &Session, sql: &str) -> String {
    s.execute(sql.into(), None).await.error.expect(sql)
}

async fn table_sql(s: &Session, t: &str) -> String {
    one(s, &format!("SELECT sql FROM sqlite_master WHERE name = '{t}'")).await.as_str().unwrap().to_owned()
}

async fn close(s: Session, dir: std::path::PathBuf) {
    s.close().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn parses_columns_constraints_and_options() {
    let sql = r#"CREATE TABLE IF NOT EXISTS "my t" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        [na,me] VARCHAR (10, 2) NOT NULL COLLATE NOCASE DEFAULT 'a,b' CHECK (length([na,me]) > 0),
        `n` NUMERIC DEFAULT -1 UNIQUE ON CONFLICT REPLACE,
        u INT REFERENCES users (id) ON DELETE SET NULL NOT DEFERRABLE NOT NULL,
        g TEXT GENERATED ALWAYS AS (upper([na,me])) STORED, -- comment
        v AS (n + 1),
        blob_d BLOB DEFAULT x'00ff',
        CONSTRAINT one UNIQUE (n, u COLLATE BINARY DESC),
        CHECK (n >= 0),
        FOREIGN KEY (n) REFERENCES other (x) MATCH SIMPLE DEFERRABLE INITIALLY DEFERRED
    ) WITHOUT ROWID, STRICT;"#;
    let def = parse_create_table(sql).unwrap();
    let names: Vec<_> = def.columns.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["id", "na,me", "n", "u", "g", "v", "blob_d"]);
    assert_eq!(def.columns[0].cons[0].kind, ConsKind::PrimaryKey { autoincrement: true });
    assert_eq!(def.columns[1].ty, "VARCHAR (10, 2)");
    let kinds: Vec<_> = def.columns[1].cons.iter().map(|c| c.kind).collect();
    assert_eq!(kinds, [ConsKind::NotNull, ConsKind::Collate, ConsKind::Default, ConsKind::Check]);
    assert_eq!(def.columns[2].cons[0].src, "DEFAULT -1");
    let u = &def.columns[3];
    assert_eq!(u.cons[0].kind, ConsKind::References);
    assert_eq!(u.cons[0].ref_table, "users");
    assert_eq!(u.cons[1].kind, ConsKind::NotNull, "NOT DEFERRABLE stays in the FK, NOT NULL is separate");
    assert!(def.columns[4].generated() && def.columns[5].generated());
    assert_eq!(def.columns[6].cons[0].src, "DEFAULT x'00ff'");
    assert_eq!(def.constraints[0].columns, ["n", "u"]);
    assert_eq!(def.constraints[2].kind, TableConsKind::ForeignKey);
    assert_eq!(def.constraints[2].ref_table, "other");
    assert_eq!(def.options, "WITHOUT ROWID, STRICT");
    assert!(def.without_rowid());
    // Unchanged columns keep their exact text.
    assert_eq!(
        def.columns[1].src,
        "[na,me] VARCHAR (10, 2) NOT NULL COLLATE NOCASE DEFAULT 'a,b' CHECK (length([na,me]) > 0)"
    );

    assert!(parse_create_table("CREATE TABLE t (a INT DEFAULT 1 2)").is_err());
    assert!(parse_create_table("CREATE TABLE t AS SELECT 1").is_err());
}

#[test]
fn defaults_are_parenthesized_when_needed() {
    assert_eq!(default_clause("0").unwrap(), "DEFAULT 0");
    assert_eq!(default_clause("-1.5").unwrap(), "DEFAULT -1.5");
    assert_eq!(default_clause("'it''s'").unwrap(), "DEFAULT 'it''s'");
    assert_eq!(default_clause("CURRENT_TIMESTAMP").unwrap(), "DEFAULT CURRENT_TIMESTAMP");
    assert_eq!(default_clause("(1 + 2)").unwrap(), "DEFAULT (1 + 2)");
    assert_eq!(default_clause("datetime('now')").unwrap(), "DEFAULT (datetime('now'))");
    assert_eq!(default_clause("(1) + (2)").unwrap(), "DEFAULT ((1) + (2))");
}

#[test]
fn index_and_trigger_names_get_the_schema() {
    assert_eq!(qualify_create("CREATE INDEX i ON t (a)", "main"), "CREATE INDEX i ON t (a)");
    assert_eq!(
        qualify_create("CREATE UNIQUE INDEX IF NOT EXISTS i ON t (a)", "aux"),
        "CREATE UNIQUE INDEX IF NOT EXISTS \"aux\".i ON t (a)"
    );
    assert_eq!(qualify_create("CREATE TRIGGER x.tr AFTER INSERT ON t BEGIN SELECT 1; END", "x"), {
        "CREATE TRIGGER x.tr AFTER INSERT ON t BEGIN SELECT 1; END"
    });
}

#[tokio::test]
async fn type_change_keeps_data_indexes_triggers_and_views() {
    let (s, dir) = open().await;
    run(
        &s,
        "CREATE TABLE item (id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE UNIQUE, price TEXT, note TEXT,
           CHECK (length(name) > 0));
         CREATE INDEX item_price ON item (price);
         CREATE INDEX item_note ON item (note);
         CREATE TABLE log (msg TEXT);
         CREATE TRIGGER item_ins AFTER INSERT ON item BEGIN INSERT INTO log VALUES ('new ' || new.name); END;
         CREATE VIEW cheap AS SELECT name, price FROM item WHERE price < 10;
         INSERT INTO item (name, price, note) VALUES ('a', '5', 'x'), ('b', '20', NULL);
         DELETE FROM log;",
    )
    .await;

    let spec = RebuildSpec {
        columns: vec![ColumnChange { data_type: Some("REAL".into()), ..change("price") }],
        drop_columns: vec!["note".into()],
        ..Default::default()
    };
    let preview = s
        .sqlite_rebuild(
            "main",
            "item",
            serde_json::from_value(serde_json::json!({
                "columns": [{ "orig": "price", "name": "price", "type": "REAL" }],
                "dropColumns": ["note"],
            }))
            .unwrap(),
            false,
        )
        .await
        .unwrap();
    assert_eq!(preview.script[0], "PRAGMA foreign_keys = OFF");
    assert_eq!(preview.script[2], "BEGIN");
    assert_eq!(
        preview.script[3],
        "CREATE TABLE \"main\".\"_rustgrip_new_item\" (\n  id INTEGER PRIMARY KEY,\n  name TEXT COLLATE NOCASE UNIQUE,\n  \
         price REAL,\n  CHECK (length(name) > 0)\n)"
    );
    assert!(preview.script.contains(&"INSERT INTO \"main\".\"_rustgrip_new_item\" (\"id\", \"name\", \"price\") SELECT \"id\", \"name\", \"price\" FROM \"main\".\"item\"".to_owned()), "{:#?}", preview.script);
    assert!(preview.script.contains(&"CREATE INDEX item_price ON item (price)".to_owned()));
    assert!(!preview.script.iter().any(|l| l.contains("item_note")), "index on the dropped column");
    assert_eq!(preview.warnings.len(), 1, "{:?}", preview.warnings);
    assert!(preview.warnings[0].contains("item_note"));
    assert_eq!(preview.script.last().unwrap(), "PRAGMA foreign_keys = ON");
    assert_eq!(one(&s, "SELECT typeof(price) FROM item WHERE name = 'a'").await, "text", "a preview changes nothing");

    let done = s.sqlite_rebuild("main", "item", spec, true).await.unwrap();
    assert_eq!(done.script, preview.script);
    assert_eq!(
        rows(&s, "SELECT id, name, typeof(price), price FROM item ORDER BY id").await,
        vec![
            vec![Value::from(1), Value::from("a"), Value::from("real"), Value::from(5.0)],
            vec![Value::from(2), Value::from("b"), Value::from("real"), Value::from(20.0)],
        ]
    );
    let sql = table_sql(&s, "item").await;
    assert!(
        sql.contains("price REAL") && sql.contains("COLLATE NOCASE UNIQUE") && sql.contains("CHECK (length(name) > 0)"),
        "{sql}"
    );
    assert!(!sql.contains("note"));
    assert_eq!(one(&s, "SELECT count(*) FROM sqlite_master WHERE name = 'item_price'").await, 1);
    assert_eq!(one(&s, "SELECT count(*) FROM sqlite_master WHERE name LIKE '_rustgrip%'").await, 0);
    run(&s, "INSERT INTO item (name, price) VALUES ('c', 1)").await;
    assert_eq!(one(&s, "SELECT msg FROM log").await, "new c", "the trigger is back");
    assert_eq!(
        rows(&s, "SELECT name FROM cheap ORDER BY name").await,
        vec![vec![Value::from("a")], vec![Value::from("c")]]
    );
    assert!(fails(&s, "INSERT INTO item (name) VALUES ('A')").await.contains("UNIQUE"), "UNIQUE NOCASE kept");
    assert!(fails(&s, "INSERT INTO item (name) VALUES ('')").await.contains("CHECK"));
    assert_eq!(one(&s, "PRAGMA foreign_keys").await, 1);
    close(s, dir).await;
}

#[tokio::test]
async fn not_null_with_nulls_present_rolls_back() {
    let (s, dir) = open().await;
    run(&s, "CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT); CREATE INDEX t_a ON t (a); INSERT INTO t (a) VALUES ('x'), (NULL);").await;
    let before = table_sql(&s, "t").await;
    let spec =
        || RebuildSpec { columns: vec![ColumnChange { nullable: Some(false), ..change("a") }], ..Default::default() };
    let err = s.sqlite_rebuild("main", "t", spec(), true).await.unwrap_err().to_string();
    assert!(
        err.starts_with("Statement 5 failed: ") && err.contains("NOT NULL") && err.ends_with("Nothing was changed."),
        "{err}"
    );
    assert_eq!(table_sql(&s, "t").await, before);
    assert_eq!(one(&s, "SELECT count(*) FROM t").await, 2);
    assert_eq!(one(&s, "SELECT count(*) FROM sqlite_master WHERE name = 't_a'").await, 1);
    assert_eq!(one(&s, "SELECT count(*) FROM sqlite_master WHERE name LIKE '_rustgrip%'").await, 0);
    // The pool's connections still enforce foreign keys.
    for _ in 0..4 {
        assert_eq!(s.meta_strings("PRAGMA foreign_keys", &[]).await.unwrap()[0][0].as_deref(), Some("1"));
    }

    run(&s, "UPDATE t SET a = 'y' WHERE a IS NULL").await;
    s.sqlite_rebuild("main", "t", spec(), true).await.unwrap();
    assert!(table_sql(&s, "t").await.contains("a TEXT NOT NULL"));
    assert!(fails(&s, "INSERT INTO t (a) VALUES (NULL)").await.contains("NOT NULL"));
    close(s, dir).await;
}

#[tokio::test]
async fn default_change_and_rename() {
    let (s, dir) = open().await;
    run(
        &s,
        "CREATE TABLE t (id INTEGER PRIMARY KEY, qty INT DEFAULT 1, label TEXT); CREATE VIEW v AS SELECT qty FROM t;",
    )
    .await;
    let spec = RebuildSpec {
        columns: vec![
            ColumnChange { name: "amount".into(), default: Some("7".into()), ..change("qty") },
            ColumnChange { default: Some("lower('X')".into()), ..change("label") },
            ColumnChange {
                orig: None,
                name: "added".into(),
                data_type: Some("TEXT".into()),
                nullable: Some(false),
                default: Some("'z'".into()),
            },
        ],
        ..Default::default()
    };
    let plan = s.sqlite_rebuild("main", "t", spec, true).await.unwrap();
    assert!(plan.script.contains(&"PRAGMA legacy_alter_table = OFF".to_owned()));
    assert!(plan.script.contains(&"ALTER TABLE \"main\".\"t\" RENAME COLUMN \"qty\" TO \"amount\"".to_owned()));
    run(&s, "INSERT INTO t (id) VALUES (1)").await;
    assert_eq!(
        rows(&s, "SELECT amount, label, added FROM t").await,
        vec![vec![Value::from(7), Value::from("x"), Value::from("z")]]
    );
    assert_eq!(one(&s, "SELECT * FROM v").await, 7, "the view follows the rename");
    let sql = table_sql(&s, "t").await;
    assert!(
        sql.contains("\"amount\" INT DEFAULT 7")
            && sql.contains("DEFAULT (lower('X'))")
            && sql.contains("\"added\" TEXT NOT NULL DEFAULT 'z'"),
        "{sql}"
    );
    assert_eq!(one(&s, "PRAGMA legacy_alter_table").await, 0);

    // Removing a default.
    let spec = RebuildSpec {
        columns: vec![ColumnChange { default: Some(String::new()), ..change("amount") }],
        ..Default::default()
    };
    s.sqlite_rebuild("main", "t", spec, true).await.unwrap();
    run(&s, "INSERT INTO t (id) VALUES (2)").await;
    assert_eq!(one(&s, "SELECT amount FROM t WHERE id = 2").await, Value::Null);
    close(s, dir).await;
}

#[tokio::test]
async fn foreign_key_on_existing_column() {
    let (s, dir) = open().await;
    run(
        &s,
        "CREATE TABLE users (id INTEGER PRIMARY KEY);
         CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER);
         INSERT INTO users VALUES (1), (2);
         INSERT INTO posts (user_id) VALUES (1), (2), (9), (8);",
    )
    .await;
    let spec = || RebuildSpec {
        add_foreign_keys: vec![NewForeignKey {
            columns: vec!["user_id".into()],
            ref_table: "users".into(),
            ref_columns: vec!["id".into()],
            on_delete: "CASCADE".into(),
            on_update: "NO ACTION".into(),
        }],
        ..Default::default()
    };
    let before = table_sql(&s, "posts").await;
    let err = s.sqlite_rebuild("main", "posts", spec(), true).await.unwrap_err().to_string();
    assert_eq!(err, "Foreign key violations: posts rowid 3 → users; posts rowid 4 → users. Nothing was changed.");
    assert_eq!(table_sql(&s, "posts").await, before);
    assert_eq!(one(&s, "SELECT count(*) FROM posts").await, 4);

    run(&s, "DELETE FROM posts WHERE user_id > 2").await;
    let plan = s.sqlite_rebuild("main", "posts", spec(), true).await.unwrap();
    assert!(
        plan.script
            .iter()
            .any(|l| l.contains("FOREIGN KEY (\"user_id\") REFERENCES \"users\" (\"id\") ON DELETE CASCADE"))
    );
    assert!(fails(&s, "INSERT INTO posts (user_id) VALUES (5)").await.contains("FOREIGN KEY"));
    run(&s, "DELETE FROM users WHERE id = 1").await;
    assert_eq!(one(&s, "SELECT count(*) FROM posts").await, 1, "ON DELETE CASCADE");

    // And dropping it again.
    let spec = RebuildSpec {
        drop_foreign_keys: vec![ForeignKeyRef { columns: vec!["user_id".into()], ref_table: "users".into() }],
        ..Default::default()
    };
    s.sqlite_rebuild("main", "posts", spec, true).await.unwrap();
    run(&s, "INSERT INTO posts (user_id) VALUES (5)").await;
    assert!(!table_sql(&s, "posts").await.contains("REFERENCES"));
    let err = s
        .sqlite_rebuild(
            "main",
            "posts",
            RebuildSpec {
                drop_foreign_keys: vec![ForeignKeyRef { columns: vec!["id".into()], ref_table: "x".into() }],
                ..Default::default()
            },
            false,
        )
        .await
        .unwrap_err();
    assert_eq!(err.to_string(), "Couldn't find the relation id → x in the table's SQL");
    close(s, dir).await;
}

#[tokio::test]
async fn autoincrement_and_incoming_foreign_keys_survive() {
    let (s, dir) = open().await;
    run(
        &s,
        "CREATE TABLE parent (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
         CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent (id) ON DELETE CASCADE);
         INSERT INTO parent (name) VALUES ('a'), ('b'), ('c');
         DELETE FROM parent WHERE id = 3;
         INSERT INTO child (parent_id) VALUES (1), (2);",
    )
    .await;
    let spec =
        RebuildSpec { columns: vec![ColumnChange { nullable: Some(false), ..change("name") }], ..Default::default() };
    let plan = s.sqlite_rebuild("main", "parent", spec, true).await.unwrap();
    assert!(plan.script.contains(&"PRAGMA \"main\".foreign_key_check(\"child\")".to_owned()), "{:#?}", plan.script);
    assert!(table_sql(&s, "parent").await.contains("AUTOINCREMENT"));
    assert_eq!(one(&s, "SELECT seq FROM sqlite_sequence WHERE name = 'parent'").await, 3);
    assert_eq!(one(&s, "SELECT count(*) FROM sqlite_sequence").await, 1);
    run(&s, "INSERT INTO parent (name) VALUES ('d')").await;
    assert_eq!(one(&s, "SELECT max(id) FROM parent").await, 4, "ids aren't reused");

    // The child's foreign key still points at the rebuilt table.
    assert!(fails(&s, "INSERT INTO child (parent_id) VALUES (99)").await.contains("FOREIGN KEY"));
    run(&s, "DELETE FROM parent WHERE id = 1").await;
    assert_eq!(one(&s, "SELECT count(*) FROM child").await, 1);
    assert!(table_sql(&s, "child").await.contains("REFERENCES parent (id)"));
    close(s, dir).await;
}

#[tokio::test]
async fn keeps_rowids_strict_without_rowid_and_generated_columns() {
    let (s, dir) = open().await;
    run(
        &s,
        "CREATE TABLE plain (a TEXT, b TEXT);
         INSERT INTO plain VALUES ('x', '1'), ('y', '2'), ('z', '3');
         DELETE FROM plain WHERE a = 'x';
         CREATE TABLE kv (k TEXT PRIMARY KEY, v INT, up TEXT GENERATED ALWAYS AS (upper(k)) VIRTUAL) WITHOUT ROWID;
         INSERT INTO kv (k, v) VALUES ('a', 1);
         CREATE TABLE st (id INTEGER PRIMARY KEY, n INT) STRICT;",
    )
    .await;
    let ch = |c: &str, ty: &str| RebuildSpec {
        columns: vec![ColumnChange { data_type: Some(ty.into()), ..change(c) }],
        ..Default::default()
    };
    s.sqlite_rebuild("main", "plain", ch("b", "INTEGER"), true).await.unwrap();
    assert_eq!(
        rows(&s, "SELECT rowid, b FROM plain ORDER BY rowid").await,
        vec![vec![Value::from(2), Value::from(2)], vec![Value::from(3), Value::from(3)],]
    );

    s.sqlite_rebuild("main", "kv", ch("v", "REAL"), true).await.unwrap();
    let sql = table_sql(&s, "kv").await;
    assert!(
        sql.ends_with(") WITHOUT ROWID") && sql.contains("up TEXT GENERATED ALWAYS AS (upper(k)) VIRTUAL"),
        "{sql}"
    );
    assert_eq!(
        rows(&s, "SELECT k, v, up FROM kv").await,
        vec![vec![Value::from("a"), Value::from(1.0), Value::from("A")]]
    );
    let err = s.sqlite_rebuild("main", "kv", ch("up", "INT"), false).await.unwrap_err().to_string();
    assert_eq!(err, "\"up\" is a generated column: its definition can't be changed here");

    s.sqlite_rebuild("main", "st", ch("n", "TEXT"), true).await.unwrap();
    assert!(table_sql(&s, "st").await.ends_with(") STRICT"));
    let err = s.sqlite_rebuild("main", "st", ch("n", "VARCHAR(5)"), true).await.unwrap_err().to_string();
    assert!(err.contains("Nothing was changed"), "{err}");
    close(s, dir).await;
}

#[tokio::test]
async fn drops_a_unique_constraint_and_adds_indexes() {
    let (s, dir) = open().await;
    run(&s, "CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT UNIQUE, b TEXT, c TEXT, UNIQUE (b, c));").await;
    let auto: Vec<String> = rows(&s, "SELECT name FROM pragma_index_list('t') ORDER BY name")
        .await
        .into_iter()
        .map(|r| r[0].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(auto.len(), 2);
    let spec = RebuildSpec {
        drop_indexes: auto,
        add_indexes: vec![NewIndex { name: "t_bc".into(), columns: vec!["b".into(), "c".into()], unique: false }],
        ..Default::default()
    };
    s.sqlite_rebuild("main", "t", spec, true).await.unwrap();
    let sql = table_sql(&s, "t").await;
    assert!(!sql.to_uppercase().contains("UNIQUE"), "{sql}");
    run(&s, "INSERT INTO t (a, b, c) VALUES ('x', 'y', 'z'), ('x', 'y', 'z')").await;
    assert_eq!(one(&s, "SELECT count(*) FROM pragma_index_list('t')").await, 1);
    close(s, dir).await;
}

#[tokio::test]
async fn refuses_what_it_cant_reproduce() {
    let (s, dir) = open().await;
    run(&s, "CREATE TABLE p (a INT, b INT, PRIMARY KEY (a, b)); CREATE VIEW pv AS SELECT b FROM p;").await;
    let drop_b = || RebuildSpec { drop_columns: vec!["b".into()], ..Default::default() };
    let err = s.sqlite_rebuild("main", "p", drop_b(), false).await.unwrap_err().to_string();
    assert_eq!(err, "The primary key uses the dropped column \"b\"");
    run(&s, "CREATE TABLE q (a INT, b INT, c INT); CREATE VIEW qv AS SELECT b FROM q;").await;
    let err = s
        .sqlite_rebuild("main", "q", RebuildSpec { drop_columns: vec!["b".into()], ..Default::default() }, true)
        .await
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("The view \"qv\" would break: ") && err.ends_with("Nothing was changed."), "{err}");
    assert!(table_sql(&s, "q").await.contains("b INT"));
    let err = s.sqlite_rebuild("main", "nope", RebuildSpec::default(), false).await.unwrap_err().to_string();
    assert_eq!(err, "No such table or view");
    close(s, dir).await;
}
