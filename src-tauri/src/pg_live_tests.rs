//! Tests against a real PostgreSQL server, skipped unless `RUSTGRIP_TEST_PG` names one:
//! `RUSTGRIP_TEST_PG=127.0.0.1:5432` (user `postgres`, password in `RUSTGRIP_TEST_PG_PASSWORD`
//! if needed). They create and drop the schema `rustgrip_test`.

use super::{Session, Value};
use crate::config::{ConnectionConfig, DbKind};

pub(super) async fn open() -> Option<Session> {
    let addr = std::env::var("RUSTGRIP_TEST_PG").ok()?;
    let (host, port) = addr.rsplit_once(':').unwrap_or((&addr, "5432"));
    let cfg = ConnectionConfig {
        id: format!("pg-{}", uuid::Uuid::new_v4()),
        name: "pg".into(),
        kind: DbKind::Postgres,
        host: host.into(),
        port: port.parse().unwrap(),
        user: "postgres".into(),
        database: Some("postgres".into()),
        file_path: None,
        ssh: None,
        color: None,
        docker_container: None,
        ssl_mode: Default::default(),
        ssl_ca: None,
        folder: None,
    };
    let password = std::env::var("RUSTGRIP_TEST_PG_PASSWORD").ok();
    Some(Session::open(&cfg, password.as_deref(), None).await.unwrap())
}

async fn run(s: &Session, sql: &str) {
    let r = s.execute(sql.into(), None).await;
    assert_eq!(r.error, None, "{sql}");
}

async fn rows(s: &Session, sql: &str) -> Vec<Vec<Value>> {
    let r = s.execute(sql.into(), None).await;
    assert_eq!(r.error, None, "{sql}");
    r.results.into_iter().next().unwrap().rows
}

const SCHEMA: &str = r#"
DROP SCHEMA IF EXISTS rustgrip_test CASCADE;
CREATE SCHEMA rustgrip_test;
CREATE TABLE rustgrip_test.customer (
  id serial PRIMARY KEY,
  email text NOT NULL UNIQUE,
  "Name" varchar(80) COLLATE "C" DEFAULT 'anon'
);
COMMENT ON TABLE rustgrip_test.customer IS 'People who buy';
COMMENT ON COLUMN rustgrip_test.customer.email IS 'It''s unique';
CREATE TABLE rustgrip_test."Order" (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id int NOT NULL REFERENCES rustgrip_test.customer(id) ON DELETE CASCADE,
  total numeric(10,2) CHECK (total >= 0),
  doubled numeric GENERATED ALWAYS AS (total * 2) STORED,
  tags text[],
  nums int[],
  meta jsonb,
  at timestamptz DEFAULT now()
);
CREATE INDEX order_total_idx ON rustgrip_test."Order" (total DESC) WHERE total > 0;
CREATE UNLOGGED TABLE rustgrip_test.scratch (k int);
CREATE FUNCTION rustgrip_test.noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER order_noop BEFORE INSERT ON rustgrip_test."Order" FOR EACH ROW EXECUTE FUNCTION rustgrip_test.noop();
CREATE VIEW rustgrip_test.big_orders AS SELECT id, total FROM rustgrip_test."Order" WHERE total > 100;
CREATE MATERIALIZED VIEW rustgrip_test.totals AS SELECT customer_id, sum(total) AS s FROM rustgrip_test."Order" GROUP BY 1;
INSERT INTO rustgrip_test.customer (email, "Name") VALUES ('a@x', 'Ann'), ('b@x', 'O''Brien'), ('c@x', NULL);
INSERT INTO rustgrip_test."Order" (customer_id, total, tags, nums, meta) VALUES
  (1, 10.5, '{a,"b c",NULL,"q\\\"x"}', '{1,NULL,3}', '{"k": [1, 2]}'), (2, 150, NULL, NULL, NULL), (3, 0, '{}', '{}', 'null');
"#;

const TABLES: [&str; 3] = ["customer", "Order", "scratch"];

#[tokio::test]
async fn postgres_ddl_and_dump_restore() {
    let Some(s) = open().await else { return };
    run(&s, SCHEMA).await;

    let mut before = Vec::new();
    for t in TABLES.iter().chain(&["big_orders", "totals"]) {
        let ddl = s.table_ddl("rustgrip_test", t).await.unwrap();
        println!("---- {t}\n{ddl}");
        before.push(ddl);
    }
    // The DDL of each table runs as is on a fresh schema.
    run(&s, "DROP SCHEMA rustgrip_test CASCADE; CREATE SCHEMA rustgrip_test;").await;
    // Functions aren't part of a table's DDL: the trigger's one comes back first.
    run(&s, "CREATE FUNCTION rustgrip_test.noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$")
        .await;
    for ddl in &before[..2] {
        run(&s, ddl).await;
    }
    run(&s, SCHEMA).await;

    // Dump with data, drop everything, restore: same structure, same rows, sequences continue.
    let dir = std::env::temp_dir().join(format!("rustgrip-pg-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let dump = dir.join("dump.sql");
    s.dump_schema("rustgrip_test", &dump.to_string_lossy(), true).await.unwrap();
    let text = std::fs::read_to_string(&dump).unwrap();
    println!("---- dump\n{text}");
    let snapshot = r#"SELECT c.id, c.email, c."Name", o.id, o.total, o.doubled, o.tags::text, o.nums::text, o.meta::text
           FROM rustgrip_test.customer c JOIN rustgrip_test."Order" o ON o.customer_id = c.id ORDER BY o.id"#;
    let rows_before = rows(&s, snapshot).await;

    run(&s, "DROP SCHEMA rustgrip_test CASCADE;").await;
    run(&s, &text).await;
    assert_eq!(rows(&s, snapshot).await, rows_before);
    // Same structure, except triggers: the dump leaves them out (their functions aren't dumped).
    for (t, ddl) in TABLES.iter().zip(&before) {
        let expected = ddl.replace(
            "\nCREATE TRIGGER order_noop BEFORE INSERT ON rustgrip_test.\"Order\" FOR EACH ROW EXECUTE FUNCTION rustgrip_test.noop();\n",
            "",
        );
        assert_eq!(s.table_ddl("rustgrip_test", t).await.unwrap(), expected, "{t} after restore");
    }
    run(&s, "INSERT INTO rustgrip_test.customer (email) VALUES ('d@x')").await;
    run(&s, r#"INSERT INTO rustgrip_test."Order" (customer_id, total) VALUES (4, 1)"#).await;
    // Restoring twice works too (the dump drops what it recreates).
    run(&s, &text).await;

    // Structure only.
    s.dump_schema("rustgrip_test", &dump.to_string_lossy(), false).await.unwrap();
    run(&s, &std::fs::read_to_string(&dump).unwrap()).await;
    assert_eq!(rows(&s, "SELECT count(*) FROM rustgrip_test.customer").await[0][0], Value::from(0));

    run(&s, "DROP SCHEMA rustgrip_test CASCADE;").await;
    s.close().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn postgres_results_past_the_cap() {
    let Some(s) = open().await else { return };
    let r = s.execute("SELECT g AS x FROM generate_series(1, 25001) g ORDER BY g; SELECT 'after'".into(), None).await;
    assert_eq!(r.error, None);
    let first = &r.results[0];
    let cursor = first.cursor.expect("more rows");
    let mut all: Vec<i64> = first.rows.iter().map(|r| r[0].as_i64().unwrap()).collect();
    loop {
        let page = s.fetch_rows(cursor, 10_000).await.unwrap();
        all.extend(page.rows.iter().map(|r| r[0].as_i64().unwrap()));
        if !page.more {
            assert_eq!(page.rest.len(), 1);
            break;
        }
    }
    assert_eq!(all, (1..=25_001).collect::<Vec<_>>());

    // A new query releases a paused result.
    let r = s.execute("SELECT g FROM generate_series(1, 30000) g".into(), None).await;
    let cursor = r.results[0].cursor.unwrap();
    assert_eq!(rows(&s, "SELECT 42").await[0][0], Value::from(42));
    assert!(s.fetch_rows(cursor, 10).await.is_err());
    s.close().await;
}
