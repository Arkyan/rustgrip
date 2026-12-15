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
        ssl_cert: None,
        ssl_key: None,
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

/// Mutual TLS, skipped unless `RUSTGRIP_TEST_PG_MTLS` names a server set up for it (`host:port`,
/// `hostssl ... cert` in pg_hba.conf) and `RUSTGRIP_TEST_PG_MTLS_CERTS` the folder holding
/// `ca.crt`, `client.crt` / `client.key` (CN=postgres, signed by the CA), `client-enc.key` (the
/// same key with a passphrase) and `rogue.crt` / `rogue.key` (self-signed).
#[tokio::test]
async fn postgres_client_certificates() {
    use crate::config::SslMode;
    let (Ok(addr), Ok(dir)) = (std::env::var("RUSTGRIP_TEST_PG_MTLS"), std::env::var("RUSTGRIP_TEST_PG_MTLS_CERTS"))
    else {
        return;
    };
    let (host, port) = addr.rsplit_once(':').unwrap();
    let file = |name: &str| Some(format!("{dir}/{name}"));
    let mut cfg = super::tests::sqlite_cfg(std::path::Path::new("x.db"));
    cfg.kind = DbKind::Postgres;
    cfg.host = host.into();
    cfg.port = port.parse().unwrap();
    cfg.user = "postgres".into();
    cfg.ssl_mode = SslMode::VerifyFull;
    cfg.ssl_ca = file("ca.crt");
    let err = |r: crate::error::Result<Session>| r.err().expect("should fail").to_string();
    assert!(!err(Session::open(&cfg, None, None).await).is_empty(), "the server wants a certificate");

    cfg.ssl_cert = file("client.crt");
    cfg.ssl_key = file("client.key");
    for mode in [SslMode::VerifyFull, SslMode::VerifyCa, SslMode::Require, SslMode::Prefer] {
        let mut c = cfg.clone();
        c.ssl_mode = mode;
        let s = Session::open(&c, None, None).await.unwrap();
        assert_eq!(rows(&s, "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()").await[0][0], Value::Bool(true));
        s.close().await;
    }

    let mut c = cfg.clone();
    c.ssl_key = file("rogue.key");
    assert_eq!(err(Session::open(&c, None, None).await), "The client key doesn't match the client certificate");
    c.ssl_key = file("client-enc.key");
    assert!(err(Session::open(&c, None, None).await).contains("protected by a passphrase"));
    c.ssl_cert = file("rogue.crt");
    c.ssl_key = file("rogue.key");
    let e = err(Session::open(&c, None, None).await);
    assert!(e.starts_with("The server rejected the client certificate ("), "{e}");
}

// ---- schema compare --------------------------------------------------------------------------
// The snapshots of these two schemas are the fixtures of the frontend's comparison test
// (src/fixtures/schemaCompare), which also writes the migration script generated from them;
// this test runs that script on B and checks B then has A's structure.

const CMP_A: &str = r#"
DROP SCHEMA IF EXISTS rustgrip_cmp_a CASCADE;
CREATE SCHEMA rustgrip_cmp_a;
CREATE TABLE rustgrip_cmp_a.customer (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  email varchar(200) NOT NULL,
  name text DEFAULT 'anon',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_email_key UNIQUE (email)
);
CREATE TABLE rustgrip_cmp_a.product (
  id serial PRIMARY KEY,
  sku text NOT NULL,
  price numeric(12,2) CONSTRAINT product_price_check CHECK (price >= 0)
);
CREATE INDEX product_sku_lower ON rustgrip_cmp_a.product (lower(sku));
CREATE TABLE rustgrip_cmp_a."order" (
  id serial PRIMARY KEY,
  customer_id bigint NOT NULL REFERENCES rustgrip_cmp_a.customer(id) ON DELETE CASCADE,
  product_id int REFERENCES rustgrip_cmp_a.product(id),
  qty int NOT NULL DEFAULT 1,
  note varchar(50)
);
CREATE INDEX order_customer_idx ON rustgrip_cmp_a."order" (customer_id);
CREATE TABLE rustgrip_cmp_a.audit (id bigserial PRIMARY KEY, at timestamptz DEFAULT now(), what text);
CREATE VIEW rustgrip_cmp_a.big_orders AS SELECT id, qty FROM rustgrip_cmp_a."order" WHERE qty > 10;
CREATE VIEW rustgrip_cmp_a.huge_orders AS SELECT id FROM rustgrip_cmp_a.big_orders WHERE qty > 100;
"#;

const CMP_B: &str = r#"
DROP SCHEMA IF EXISTS rustgrip_cmp_b CASCADE;
CREATE SCHEMA rustgrip_cmp_b;
CREATE TABLE rustgrip_cmp_b.customer (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  email varchar(100),
  name text,
  legacy_code text,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE rustgrip_cmp_b.product (id serial PRIMARY KEY, sku varchar(20) NOT NULL, price numeric(12,2));
CREATE TABLE rustgrip_cmp_b."order" (
  id serial PRIMARY KEY,
  customer_id int NOT NULL REFERENCES rustgrip_cmp_b.customer(id),
  qty smallint NOT NULL DEFAULT 1,
  note text
);
CREATE INDEX order_qty_idx ON rustgrip_cmp_b."order" (qty);
CREATE TABLE rustgrip_cmp_b.old_stuff (id int PRIMARY KEY, label text CHECK (label <> ''));
CREATE VIEW rustgrip_cmp_b.big_orders AS SELECT id FROM rustgrip_cmp_b."order" WHERE qty > 5;
CREATE VIEW rustgrip_cmp_b.stale AS SELECT 1 AS one;
"#;

/// A snapshot as JSON, without its schema name and with columns in name order (a column added
/// by the script comes last), so two schemas of the same structure compare equal.
fn neutral(snapshot: &super::snapshot::SchemaSnapshot, ns: &str) -> serde_json::Value {
    let text = serde_json::to_string(snapshot).unwrap().replace(ns, "NS");
    let mut v: serde_json::Value = serde_json::from_str(&text).unwrap();
    for t in v["tables"].as_array_mut().unwrap() {
        t["columns"].as_array_mut().unwrap().sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    }
    v
}

#[tokio::test]
async fn postgres_schema_compare_round_trip() {
    let Some(s) = open().await else { return };
    run(&s, CMP_A).await;
    run(&s, CMP_B).await;
    let a = s.schema_snapshot("rustgrip_cmp_a").await.unwrap();
    let b = s.schema_snapshot("rustgrip_cmp_b").await.unwrap();

    let customer = a.tables.iter().find(|t| t.name == "customer").unwrap();
    assert_eq!(customer.columns[0].extra.as_deref(), Some("identity"));
    let email_key = customer.indexes.iter().find(|i| i.name == "customer_email_key").unwrap();
    assert!(email_key.unique && email_key.constraint && !email_key.primary);
    let product = a.tables.iter().find(|t| t.name == "product").unwrap();
    assert_eq!(product.checks[0].definition, "CHECK ((price >= (0)::numeric))");
    let lower = product.indexes.iter().find(|i| i.name == "product_sku_lower").unwrap();
    assert_eq!(lower.columns, ["(expression)"]);
    assert!(a.tables.iter().any(|t| t.name == "big_orders" && t.kind == "view" && t.definition.is_some()));

    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/fixtures/schemaCompare");
    let json = |x: &super::snapshot::SchemaSnapshot| serde_json::to_string_pretty(x).unwrap() + "\n";
    if std::env::var("RUSTGRIP_UPDATE_FIXTURES").is_ok() {
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("pg-a.json"), json(&a)).unwrap();
        std::fs::write(dir.join("pg-b.json"), json(&b)).unwrap();
    } else {
        let stale =
            "fixtures differ from this server's catalogs: rerun with RUSTGRIP_UPDATE_FIXTURES=1, then `npx vitest -u`";
        let read = |f: &str| std::fs::read_to_string(dir.join(f)).unwrap().replace("\r\n", "\n");
        assert_eq!(read("pg-a.json"), json(&a), "{stale}");
        assert_eq!(read("pg-b.json"), json(&b), "{stale}");
        // The script, destructive changes included, brings B to A's structure.
        run(&s, &read("pg-migration.sql")).await;
        let after = s.schema_snapshot("rustgrip_cmp_b").await.unwrap();
        assert_eq!(neutral(&after, "rustgrip_cmp_b"), neutral(&a, "rustgrip_cmp_a"));
    }
    run(&s, "DROP SCHEMA rustgrip_cmp_a CASCADE; DROP SCHEMA rustgrip_cmp_b CASCADE;").await;
    s.close().await;
}
