//! Tests against real MySQL / MariaDB servers, skipped unless `RUSTGRIP_TEST_MYSQL` and / or
//! `RUSTGRIP_TEST_MARIADB` name one: `RUSTGRIP_TEST_MYSQL=127.0.0.1:3306` (user `root`, password
//! in `RUSTGRIP_TEST_MYSQL_PASSWORD` / `RUSTGRIP_TEST_MARIADB_PASSWORD` if needed). Each test
//! runs on every server named. They create and drop the databases `rustgrip_test`,
//! `rustgrip_edit_test`, `rustgrip_cmp_a`, `rustgrip_cmp_b` and `rustgrip_explain_live`.

use super::{Session, Value};
use crate::config::{ConnectionConfig, DbKind};

/// The servers named in the environment, each with a label for the assertion messages.
pub(super) async fn servers() -> Vec<(&'static str, Session)> {
    let mut out = Vec::new();
    for (var, kind, label) in
        [("RUSTGRIP_TEST_MYSQL", DbKind::Mysql, "mysql"), ("RUSTGRIP_TEST_MARIADB", DbKind::Mariadb, "mariadb")]
    {
        if let Some(cfg) = config(var, kind) {
            let password = std::env::var(format!("{var}_PASSWORD")).ok();
            out.push((label, Session::open(&cfg, password.as_deref(), None).await.unwrap()));
        }
    }
    out
}

pub(super) fn config(var: &str, kind: DbKind) -> Option<ConnectionConfig> {
    let addr = std::env::var(var).ok()?;
    let (host, port) = addr.rsplit_once(':').unwrap_or((&addr, "3306"));
    Some(ConnectionConfig {
        id: format!("my-{}", uuid::Uuid::new_v4()),
        name: "my".into(),
        kind,
        host: host.into(),
        port: port.parse().unwrap(),
        user: "root".into(),
        database: None,
        file_path: None,
        ssh: None,
        color: None,
        docker_container: None,
        ssl_mode: Default::default(),
        ssl_ca: None,
        ssl_cert: None,
        ssl_key: None,
        folder: None,
        uri: None,
        auth_source: None,
        sqlite_ssh: None,
    })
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

#[tokio::test]
async fn mysql_results_past_the_cap() {
    for (label, s) in servers().await {
        let series = |n: u32| {
            format!(
                "WITH RECURSIVE g(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM g WHERE x < {n}) SELECT x FROM g ORDER BY x"
            )
        };
        let limit = if label == "mysql" { "cte_max_recursion_depth" } else { "max_recursive_iterations" };
        run(&s, &format!("SET SESSION {limit} = 100000")).await;
        let r = s.execute(format!("{}; SELECT 'after'", series(25_001)), None).await;
        assert_eq!(r.error, None, "{label}");
        let first = &r.results[0];
        let cursor = first.cursor.unwrap_or_else(|| panic!("{label}: more rows"));
        let mut all: Vec<i64> = first.rows.iter().map(|r| r[0].as_i64().unwrap()).collect();
        loop {
            let page = s.fetch_rows(cursor, 10_000).await.unwrap();
            all.extend(page.rows.iter().map(|r| r[0].as_i64().unwrap()));
            if !page.more {
                assert_eq!(page.rest.len(), 1, "{label}: the statement after the paused one ran");
                assert_eq!(page.rest[0].rows[0][0], Value::from("after"), "{label}");
                break;
            }
        }
        assert_eq!(all, (1..=25_001).collect::<Vec<_>>(), "{label}");

        // A new query releases a paused result.
        let r = s.execute(series(30_000), None).await;
        let cursor = r.results[0].cursor.unwrap();
        assert_eq!(rows(&s, "SELECT 42").await[0][0], Value::from(42), "{label}");
        assert!(s.fetch_rows(cursor, 10).await.is_err(), "{label}");
        s.close().await;
    }
}

const SCHEMA: &str = r#"
DROP DATABASE IF EXISTS rustgrip_test;
CREATE DATABASE rustgrip_test CHARACTER SET utf8mb4;
CREATE TABLE rustgrip_test.customer (
  id int AUTO_INCREMENT PRIMARY KEY,
  email varchar(120) NOT NULL UNIQUE,
  `Name` varchar(80) DEFAULT 'anon' COMMENT 'It''s a name'
) COMMENT='People who buy';
CREATE TABLE rustgrip_test.`order` (
  id bigint AUTO_INCREMENT PRIMARY KEY,
  customer_id int NOT NULL,
  total decimal(10,2) CHECK (total >= 0),
  doubled decimal(12,2) GENERATED ALWAYS AS (total * 2) STORED,
  meta json,
  at datetime(3) DEFAULT '2024-01-02 03:04:05.678',
  kind enum('a','b''c') DEFAULT 'a',
  flags set('x','y'),
  bin varbinary(16),
  ratio double,
  ok tinyint(1),
  created timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT order_customer FOREIGN KEY (customer_id) REFERENCES rustgrip_test.customer (id) ON DELETE CASCADE,
  KEY total_idx (total)
);
CREATE TRIGGER rustgrip_test.order_default BEFORE INSERT ON rustgrip_test.`order`
  FOR EACH ROW SET NEW.ratio = COALESCE(NEW.ratio, -1);
CREATE TRIGGER rustgrip_test.order_clamp BEFORE UPDATE ON rustgrip_test.`order` FOR EACH ROW
BEGIN
  IF NEW.total < 0 THEN SET NEW.total = 0; END IF;
  SET NEW.ok = 1;
END;
CREATE TRIGGER rustgrip_test.order_clamp_after BEFORE UPDATE ON rustgrip_test.`order` FOR EACH ROW
  FOLLOWS order_clamp SET NEW.ratio = 2;
CREATE VIEW rustgrip_test.big_orders AS SELECT id, total FROM rustgrip_test.`order` WHERE total > 100;
CREATE VIEW rustgrip_test.a_top AS SELECT id FROM rustgrip_test.big_orders WHERE total > 120;
INSERT INTO rustgrip_test.customer (email, `Name`) VALUES ('a@x', 'Ann'), ('b@x', 'O''Brien \\ "q"'), ('c@x', NULL),
  ('d@x', 'Zoë 🦀');
INSERT INTO rustgrip_test.`order` (customer_id, total, meta, kind, flags, bin, ratio, ok) VALUES
  (1, 10.5, '{"k": [1, 2], "s": "it''s"}', 'b''c', 'x,y', X'00FF0A27', 0.1, 1),
  (2, 150, NULL, 'a', '', NULL, NULL, 0),
  (4, 0, 'null', NULL, 'y', X'', 1e300, NULL);
"#;

const RELATIONS: [&str; 4] = ["customer", "order", "big_orders", "a_top"];
const SNAPSHOT: &str = "SELECT c.id, c.email, c.`Name`, o.id, o.total, o.doubled, o.meta, o.at, o.kind, o.flags, \
     HEX(o.bin), o.ratio, o.ok, o.created FROM rustgrip_test.customer c LEFT JOIN rustgrip_test.`order` o ON o.customer_id = c.id \
     ORDER BY c.id, o.id";

#[tokio::test]
async fn mysql_ddl_and_dump_restore() {
    for (label, s) in servers().await {
        run(&s, SCHEMA).await;
        let mut before = Vec::new();
        for t in RELATIONS {
            let ddl = s.table_ddl("rustgrip_test", t).await.unwrap();
            println!("---- {label} {t}\n{ddl}");
            before.push(ddl);
        }
        assert!(before[0].contains("COMMENT='People who buy'"), "{label}: {}", before[0]);
        for t in ["order_default", "order_clamp", "order_clamp_after"] {
            assert!(
                before[1].contains(&format!("CREATE TRIGGER `{t}`")),
                "{label}: {t} in the DDL view: {}",
                before[1]
            );
        }
        assert!(before[1].find("`order_clamp`").unwrap() < before[1].find("`order_clamp_after`").unwrap(), "{label}");
        let rows_before = rows(&s, SNAPSHOT).await;
        println!("{label} rows: {rows_before:?}");

        let dir = std::env::temp_dir().join(format!("rustgrip-my-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let dump = dir.join("dump.sql");
        s.dump_schema("rustgrip_test", &dump.to_string_lossy(), true).await.unwrap();
        let text = std::fs::read_to_string(&dump).unwrap();
        println!("---- {label} dump\n{text}");
        assert!(!text.contains("DEFINER="), "{label}");
        assert!(text.find("VIEW `big_orders`").unwrap() < text.find("VIEW `a_top`").unwrap(), "{label}: view order");
        assert!(text.find("INSERT INTO `order`").unwrap() < text.find("CREATE TRIGGER").unwrap(), "{label}");

        // Into an empty database of the same name, then again over itself.
        run(&s, "DROP DATABASE rustgrip_test; CREATE DATABASE rustgrip_test CHARACTER SET utf8mb4").await;
        for round in 0..2 {
            run(&s, &format!("USE rustgrip_test;\n{text}")).await;
            assert_eq!(rows(&s, SNAPSHOT).await, rows_before, "{label} round {round}: same rows");
            for (t, ddl) in RELATIONS.iter().zip(&before) {
                assert_eq!(&s.table_ddl("rustgrip_test", t).await.unwrap(), ddl, "{label} round {round}: {t}");
            }
        }
        // Auto-increment continues, the trigger works.
        run(&s, "INSERT INTO rustgrip_test.customer (email) VALUES ('e@x')").await;
        let r = rows(&s, "SELECT id FROM rustgrip_test.customer WHERE email = 'e@x'").await;
        assert_eq!(r[0][0], Value::from(5), "{label}");
        run(&s, "INSERT INTO rustgrip_test.`order` (customer_id, total) VALUES (5, 1)").await;
        assert_eq!(
            rows(&s, "SELECT ratio FROM rustgrip_test.`order` WHERE customer_id = 5").await[0][0],
            Value::from(-1.0),
            "{label}"
        );

        // The multi-statement trigger works after the restore.
        run(&s, "UPDATE rustgrip_test.`order` SET total = -5, ok = 0 WHERE id = 1").await;
        let r = rows(&s, "SELECT total, ok, ratio FROM rustgrip_test.`order` WHERE id = 1").await;
        assert_eq!(r[0], [Value::from("0.00"), Value::from(1), Value::from(2.0)], "{label}");

        // Structure only.
        s.dump_schema("rustgrip_test", &dump.to_string_lossy(), false).await.unwrap();
        run(&s, &format!("USE rustgrip_test;\n{}", std::fs::read_to_string(&dump).unwrap())).await;
        assert_eq!(rows(&s, "SELECT count(*) FROM rustgrip_test.customer").await[0][0], Value::from(0), "{label}");

        run(&s, "DROP DATABASE rustgrip_test").await;
        s.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }
}

// ---- schema compare --------------------------------------------------------------------------
// Like the Postgres round trip (pg_live_tests.rs): the snapshots of these two databases are the
// fixtures of the frontend's comparison test (src/fixtures/schemaCompare/{mysql,mariadb}-*),
// which writes the migration script; this test runs it on B and checks B then has A's structure.

const CMP_A: &str = r#"
DROP DATABASE IF EXISTS rustgrip_cmp_a;
CREATE DATABASE rustgrip_cmp_a CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE rustgrip_cmp_a.customer (
  id bigint AUTO_INCREMENT PRIMARY KEY,
  email varchar(200) NOT NULL,
  name varchar(80) DEFAULT 'anon',
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT customer_email_key UNIQUE (email)
);
CREATE TABLE rustgrip_cmp_a.product (
  id int AUTO_INCREMENT PRIMARY KEY,
  sku varchar(40) NOT NULL,
  price decimal(12,2),
  CONSTRAINT product_price_check CHECK (price >= 0)
);
CREATE INDEX product_sku ON rustgrip_cmp_a.product (sku);
CREATE TABLE rustgrip_cmp_a.orders (
  id int AUTO_INCREMENT PRIMARY KEY,
  customer_id bigint NOT NULL,
  product_id int,
  qty int NOT NULL DEFAULT 1,
  note varchar(50),
  CONSTRAINT orders_customer_fk FOREIGN KEY (customer_id) REFERENCES rustgrip_cmp_a.customer (id) ON DELETE CASCADE,
  CONSTRAINT orders_product_fk FOREIGN KEY (product_id) REFERENCES rustgrip_cmp_a.product (id)
);
CREATE INDEX orders_qty ON rustgrip_cmp_a.orders (qty, note);
CREATE TABLE rustgrip_cmp_a.audit (id bigint AUTO_INCREMENT PRIMARY KEY, at datetime, what text);
CREATE VIEW rustgrip_cmp_a.big_orders AS SELECT id, qty FROM rustgrip_cmp_a.orders WHERE qty > 10;
CREATE VIEW rustgrip_cmp_a.huge_orders AS SELECT id FROM rustgrip_cmp_a.big_orders WHERE qty > 100;
"#;

const CMP_B: &str = r#"
DROP DATABASE IF EXISTS rustgrip_cmp_b;
CREATE DATABASE rustgrip_cmp_b CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE rustgrip_cmp_b.customer (
  id bigint AUTO_INCREMENT PRIMARY KEY,
  email varchar(100),
  name varchar(80),
  legacy_code text,
  created_at datetime DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE rustgrip_cmp_b.product (id int AUTO_INCREMENT PRIMARY KEY, sku varchar(20) NOT NULL, price decimal(12,2));
CREATE TABLE rustgrip_cmp_b.orders (
  id int AUTO_INCREMENT PRIMARY KEY,
  customer_id int NOT NULL,
  qty smallint NOT NULL DEFAULT 1,
  note text,
  CONSTRAINT orders_customer_fk FOREIGN KEY (customer_id) REFERENCES rustgrip_cmp_b.product (id)
);
CREATE INDEX orders_qty ON rustgrip_cmp_b.orders (qty);
CREATE TABLE rustgrip_cmp_b.old_stuff (id int PRIMARY KEY, label varchar(10), CONSTRAINT old_label CHECK (label <> ''));
CREATE VIEW rustgrip_cmp_b.big_orders AS SELECT id FROM rustgrip_cmp_b.orders WHERE qty > 5;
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
async fn mysql_schema_compare_round_trip() {
    for (label, s) in servers().await {
        run(&s, CMP_A).await;
        run(&s, CMP_B).await;
        let a = s.schema_snapshot("rustgrip_cmp_a").await.unwrap();
        let b = s.schema_snapshot("rustgrip_cmp_b").await.unwrap();
        assert!(a.tables.iter().any(|t| t.name == "big_orders" && t.kind == "view"), "{label}");

        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/fixtures/schemaCompare");
        let json = |x: &super::snapshot::SchemaSnapshot| serde_json::to_string_pretty(x).unwrap() + "\n";
        if std::env::var("RUSTGRIP_UPDATE_FIXTURES").is_ok() {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(format!("{label}-a.json")), json(&a)).unwrap();
            std::fs::write(dir.join(format!("{label}-b.json")), json(&b)).unwrap();
        } else {
            let stale = "fixtures differ from this server's catalogs: rerun with RUSTGRIP_UPDATE_FIXTURES=1, \
                         then `npx vitest -u`";
            let read = |f: String| std::fs::read_to_string(dir.join(f)).unwrap().replace("\r\n", "\n");
            assert_eq!(read(format!("{label}-a.json")), json(&a), "{label}: {stale}");
            assert_eq!(read(format!("{label}-b.json")), json(&b), "{label}: {stale}");
            // The script, destructive changes included, brings B to A's structure.
            run(&s, &read(format!("{label}-migration.sql"))).await;
            let after = s.schema_snapshot("rustgrip_cmp_b").await.unwrap();
            assert_eq!(neutral(&after, "rustgrip_cmp_b"), neutral(&a, "rustgrip_cmp_a"), "{label}");
        }
        run(&s, "DROP DATABASE rustgrip_cmp_a; DROP DATABASE rustgrip_cmp_b").await;
        s.close().await;
    }
}

/// Mutual TLS, skipped unless `RUSTGRIP_TEST_MY_MTLS_CERTS` names the folder holding `ca.crt`
/// (the CA of the servers' certificates, issued for 127.0.0.1), `client.crt` / `client.key`
/// (CN=rg_cert, signed by the CA), `client-rsa.key` (the same key as PKCS#1),
/// `client-enc.key` (with a passphrase) and `rogue.crt` / `rogue.key` (self-signed). The
/// servers need a user `rg_cert` created with `REQUIRE X509`.
#[tokio::test]
async fn mysql_client_certificates() {
    use crate::config::SslMode;
    let Ok(dir) = std::env::var("RUSTGRIP_TEST_MY_MTLS_CERTS") else { return };
    let file = |name: &str| Some(format!("{dir}/{name}"));
    let err = |r: crate::error::Result<Session>| r.err().expect("should fail").to_string();
    for (var, kind, label) in
        [("RUSTGRIP_TEST_MYSQL", DbKind::Mysql, "mysql"), ("RUSTGRIP_TEST_MARIADB", DbKind::Mariadb, "mariadb")]
    {
        let Some(mut cfg) = config(var, kind) else { continue };
        cfg.user = "rg_cert".into();
        cfg.ssl_mode = SslMode::VerifyFull;
        cfg.ssl_ca = file("ca.crt");
        let e = err(Session::open(&cfg, None, None).await);
        assert!(e.contains("Access denied"), "{label}: the server wants a certificate: {e}");

        cfg.ssl_cert = file("client.crt");
        for key in ["client.key", "client-rsa.key"] {
            for mode in [SslMode::VerifyFull, SslMode::VerifyCa, SslMode::Require, SslMode::Prefer] {
                let mut c = cfg.clone();
                c.ssl_key = file(key);
                c.ssl_mode = mode;
                let s = Session::open(&c, None, None).await.unwrap_or_else(|e| panic!("{label} {key} {mode:?}: {e}"));
                let r = rows(&s, "SHOW SESSION STATUS LIKE 'Ssl_version'").await;
                assert!(r[0][1].as_str().is_some_and(|v| v.starts_with("TLS")), "{label} {key} {mode:?}: {r:?}");
                s.close().await;
            }
        }

        let mut c = cfg.clone();
        c.ssl_key = file("rogue.key");
        assert_eq!(err(Session::open(&c, None, None).await), "The client key doesn't match the client certificate");
        c.ssl_key = file("client-enc.key");
        assert!(err(Session::open(&c, None, None).await).contains("protected by a passphrase"), "{label}");
        c.ssl_cert = file("rogue.crt");
        c.ssl_key = file("rogue.key");
        let e = err(Session::open(&c, None, None).await);
        assert!(e.starts_with("The server rejected the client certificate ("), "{label}: {e}");
    }
}

#[tokio::test]
async fn mysql_explain() {
    for (label, s) in servers().await {
        run(
            &s,
            "DROP DATABASE IF EXISTS rustgrip_explain_live;
             CREATE DATABASE rustgrip_explain_live CHARACTER SET utf8mb4;
             CREATE TABLE rustgrip_explain_live.users (id int PRIMARY KEY, email varchar(20)) ENGINE=InnoDB;
             CREATE TABLE rustgrip_explain_live.notes (id int PRIMARY KEY) ENGINE=MyISAM;
             INSERT INTO rustgrip_explain_live.users VALUES (1, 'a'), (2, 'b'), (3, 'c');
             INSERT INTO rustgrip_explain_live.notes VALUES (1), (2);",
        )
        .await;
        let count = |table: &'static str| {
            let s = &s;
            async move { rows(s, &format!("SELECT count(*) FROM rustgrip_explain_live.{table}")).await[0][0].clone() }
        };
        let mariadb = label == "mariadb";

        // USE applies; plain EXPLAIN FORMAT=JSON.
        let out = s
            .explain("SELECT * FROM users WHERE id = 2;".into(), Some("rustgrip_explain_live".into()), false)
            .await
            .unwrap();
        assert_eq!(out.format, if mariadb { "mariadb-json" } else { "mysql-json" }, "{label}");
        let json: serde_json::Value =
            serde_json::from_str(&out.raw).unwrap_or_else(|e| panic!("{label}: {e} {}", out.raw));
        assert!(json["query_block"].is_object(), "{label}: {json}");
        // EXPLAIN of a write doesn't run it.
        s.explain("DELETE FROM users".into(), None, false).await.unwrap();
        assert_eq!(count("users").await, Value::from(3), "{label}");

        // ANALYZE of a SELECT runs it.
        let out = s.explain("SELECT * FROM users u JOIN users v ON v.id = u.id".into(), None, true).await.unwrap();
        assert!(out.analyzed && !out.rolled_back, "{label}");
        if mariadb {
            assert_eq!(out.format, "mariadb-json");
            assert!(out.raw.contains("\"r_rows\""), "{label}: {}", out.raw);
        } else {
            assert_eq!(out.format, "mysql-tree");
            assert!(out.raw.starts_with("-> ") && out.raw.contains("actual time="), "{label}: {}", out.raw);
        }

        // ANALYZE of a write is refused: nothing deleted, MyISAM included.
        for sql in
            ["DELETE FROM users", "DELETE FROM notes", "UPDATE users SET email = 'x'", "INSERT INTO notes VALUES (9)"]
        {
            let e = s.explain(sql.into(), None, true).await.unwrap_err();
            assert_eq!(e.to_string(), super::explain::MY_WRITE, "{label}: {sql}");
        }
        assert_eq!(count("users").await, Value::from(3), "{label}");
        assert_eq!(count("notes").await, Value::from(2), "{label}");
        assert_eq!(rows(&s, "SELECT count(*) FROM users WHERE email = 'x'").await[0][0], Value::from(0), "{label}");

        // Errors, and a second statement never runs.
        assert!(s.explain("SELECT * FROM nope".into(), None, false).await.is_err(), "{label}");
        assert!(s.explain("SELECT 1; DELETE FROM users".into(), None, false).await.is_err(), "{label}");
        assert_eq!(count("users").await, Value::from(3), "{label}");

        run(&s, "DROP DATABASE rustgrip_explain_live").await;
        s.close().await;
    }
}

/// Query parameters (see params.rs): `?` placeholders, values bound as text.
#[tokio::test]
async fn mysql_query_parameters() {
    use super::params::{BoundStatement, tests::bound};
    for (label, s) in servers().await {
        run(
            &s,
            "DROP DATABASE IF EXISTS rustgrip_params_test;
             CREATE DATABASE rustgrip_params_test CHARACTER SET utf8mb4;
             CREATE TABLE rustgrip_params_test.t (id int PRIMARY KEY, label varchar(40), price decimal(8,2), day date, at datetime);",
        )
        .await;
        let ns = Some("rustgrip_params_test".to_owned());
        let exec = |b: Vec<BoundStatement>| s.execute_with(String::new(), Some(b), ns.clone());
        let ins = ["INSERT INTO t VALUES (", ", ", ", ", ", ", ", ", ")"];
        let r = exec(vec![
            bound(
                &ins,
                &[Some("1"), Some("it's \\ ok"), Some("12.50"), Some("2024-03-01"), Some("2024-03-01 10:00:00")],
            ),
            bound(&ins, &[Some("2"), None, Some("3"), Some("2024-04-01"), None]),
            // A statement without parameters runs as it is, in the same script.
            BoundStatement { parts: vec!["SET @x = 7".into()], ..Default::default() },
        ])
        .await;
        assert_eq!(r.error, None, "{label}");
        let one = |b: BoundStatement| {
            let exec = &exec;
            async move {
                let r = exec(vec![b]).await;
                assert_eq!(r.error, None, "{label}");
                r.results.into_iter().next().unwrap().rows
            }
        };
        assert_eq!(
            one(bound(&["SELECT label FROM t WHERE id = ", ""], &[Some("1")])).await,
            vec![vec![Value::from("it's \\ ok")]],
            "{label}"
        );
        assert_eq!(
            one(bound(&["SELECT id FROM t WHERE price > ", ""], &[Some("5")])).await,
            vec![vec![Value::from(1)]],
            "{label}"
        );
        assert_eq!(
            one(bound(&["SELECT id FROM t WHERE day >= ", ""], &[Some("2024-03-15")])).await,
            vec![vec![Value::from(2)]],
            "{label}"
        );
        assert_eq!(
            one(bound(&["SELECT id FROM t WHERE label <=> ", ""], &[None])).await,
            vec![vec![Value::from(2)]],
            "{label}"
        );
        assert_eq!(
            one(bound(&["SELECT id FROM t ORDER BY id LIMIT ", ""], &[Some("1")])).await,
            vec![vec![Value::from(1)]],
            "{label}"
        );
        assert_eq!(one(bound(&["SELECT ", " + @x"], &[Some("1")])).await[0][0].as_f64(), Some(8.0), "{label}");
        let twice = BoundStatement {
            parts: vec!["SELECT CONCAT(".into(), ", '-', ".into(), ")".into()],
            slots: vec![1, 1],
            values: vec![Some("ab".into())],
        };
        assert_eq!(one(twice).await, vec![vec![Value::from("ab-ab")]], "{label}");
        assert_eq!(
            one(bound(&["SELECT count(*) FROM t WHERE label = ", ""], &[Some("x' OR '1'='1")])).await,
            vec![vec![Value::from(0)]],
            "{label}"
        );

        // Explain with the values bound.
        let plan = s
            .explain_with(
                String::new(),
                Some(bound(&["SELECT * FROM t WHERE id = ", ""], &[Some("2")])),
                ns.clone(),
                false,
            )
            .await
            .unwrap();
        assert!(plan.raw.contains("query_block") || plan.raw.contains("\"table\""), "{label}: {}", plan.raw);
        run(&s, "DROP DATABASE rustgrip_params_test").await;
        s.close().await;
    }
}

/// With parameters, a statement runs prepared, and its rows come in the binary protocol: each
/// type reads as it does without parameters (text protocol). Nothing stays prepared on the
/// console's connection, so a changed table is read as it now is.
#[tokio::test]
async fn mysql_query_parameters_read_like_plain_queries() {
    use super::params::tests::bound;
    for (label, s) in servers().await {
        run(
            &s,
            "DROP DATABASE IF EXISTS rustgrip_params_types;
             CREATE DATABASE rustgrip_params_types CHARACTER SET utf8mb4;
             CREATE TABLE rustgrip_params_types.t (
               id int PRIMARY KEY, tm time, tm3 time(3), bits bit(3), wide bit(64), yr year, fl float, db double,
               dec_ decimal(10,3), d date, dt datetime(6), ts timestamp NULL, en enum('a','b'), st set('x','y'),
               js json, tiny tinyint(1), big bigint unsigned, bl blob, bin binary(3), pt point, mi mediumint, txt text
             );
             SET SESSION sql_mode = '';
             INSERT INTO rustgrip_params_types.t VALUES
               (1, '25:00:00', '-01:02:03.5', b'101', b'1111111111111111111111111111111111111111111111111111111111111111',
                2024, 1.1, 2.2, 12.5, '2024-02-29', '2024-02-29 10:00:00.250000', '2024-02-29 10:00:00', 'b', 'x,y',
                '{\"a\": [1, 2]}', 1, 18446744073709551615, x'00ff', 'ab', ST_GeomFromText('POINT(1 2)'), -5, 'it''s'),
               (2, '-838:59:59', '10:00:00.125', b'000', b'0', 1901, -0.5, 1e300, -0.001, '0000-00-00',
                '0000-00-00 00:00:00', NULL, 'a', '', 'null', 0, 0, '', '', NULL, 0, ''),
               (3, '00:00:00', '23:59:59.999', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
                NULL, NULL, NULL, NULL, NULL, NULL, NULL);",
        )
        .await;
        let ns = Some("rustgrip_params_types".to_owned());
        for id in ["1", "2", "3"] {
            let plain = s.execute(format!("SELECT * FROM t WHERE id = {id}"), ns.clone()).await;
            let with = s
                .execute_with(
                    String::new(),
                    Some(vec![bound(&["SELECT * FROM t WHERE id = ", ""], &[Some(id)])]),
                    ns.clone(),
                )
                .await;
            assert_eq!(plain.error, None, "{label}");
            assert_eq!(with.error, None, "{label}");
            let (plain, with) = (&plain.results[0], &with.results[0]);
            for (c, col) in plain.columns.iter().enumerate() {
                assert_eq!(with.rows[0][c], plain.rows[0][c], "{label}: column {} of row {id}", col.name);
            }
        }
        // A table changed between two runs: read as it now is.
        let select = || bound(&["SELECT * FROM t WHERE id = ", ""], &[Some("3")]);
        assert_eq!(s.execute_with(String::new(), Some(vec![select()]), ns.clone()).await.results[0].columns.len(), 22);
        run(&s, "ALTER TABLE rustgrip_params_types.t ADD COLUMN extra int DEFAULT 7").await;
        let r = s.execute_with(String::new(), Some(vec![select()]), ns.clone()).await;
        assert_eq!(r.error, None, "{label}");
        assert_eq!(r.results[0].columns.len(), 23, "{label}");
        assert_eq!(r.results[0].rows[0][22], Value::from(7), "{label}");
        run(&s, "DROP DATABASE rustgrip_params_types").await;
        s.close().await;
    }
}
