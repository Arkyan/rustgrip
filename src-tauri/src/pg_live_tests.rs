//! Tests against a real PostgreSQL server, skipped unless `RUSTGRIP_TEST_PG` names one:
//! `RUSTGRIP_TEST_PG=127.0.0.1:5432` (user `postgres`, password in `RUSTGRIP_TEST_PG_PASSWORD`
//! if needed). They create and drop the schema `rustgrip_test`, and the databases
//! `rustgrip_dump_src` / `rustgrip_dump_target`.

use super::{Session, Value};
use crate::config::{ConnectionConfig, DbKind};

async fn open() -> Option<Session> {
    open_db("postgres").await
}

async fn open_db(database: &str) -> Option<Session> {
    let addr = std::env::var("RUSTGRIP_TEST_PG").ok()?;
    let (host, port) = addr.rsplit_once(':').unwrap_or((&addr, "5432"));
    let cfg = ConnectionConfig {
        id: format!("pg-{}", uuid::Uuid::new_v4()),
        name: "pg".into(),
        kind: DbKind::Postgres,
        host: host.into(),
        port: port.parse().unwrap(),
        user: "postgres".into(),
        database: Some(database.into()),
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
    // Same structure, triggers (and their function), views and materialized views included.
    for (t, ddl) in TABLES.iter().chain(&["big_orders", "totals"]).zip(&before) {
        assert_eq!(&s.table_ddl("rustgrip_test", t).await.unwrap(), ddl, "{t} after restore");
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

/// Types, domains, functions, triggers, views on views, materialized views, partitions,
/// inheritance, sequences with options, an extension: built in a database of its own.
const FULL_SCHEMA: &str = r#"
SET check_function_bodies = false;
CREATE EXTENSION IF NOT EXISTS citext; -- (ext)
CREATE SCHEMA rustgrip_dump;
CREATE TYPE rustgrip_dump.mood AS ENUM ('sad', 'ok', 'it''s great');
CREATE DOMAIN rustgrip_dump.good_mood AS rustgrip_dump.mood DEFAULT 'ok' NOT NULL CHECK (VALUE <> 'sad');
CREATE DOMAIN rustgrip_dump.positive AS numeric(10,2) CONSTRAINT positive_check CHECK (VALUE >= 0);
COMMENT ON DOMAIN rustgrip_dump.positive IS 'Zero or more';
CREATE TYPE rustgrip_dump.price AS (amount rustgrip_dump.positive, currency text COLLATE "C");
CREATE TYPE rustgrip_dump.floatrange AS RANGE (subtype = float8, subtype_diff = float8mi);
CREATE FUNCTION rustgrip_dump.is_even(n int) RETURNS boolean LANGUAGE sql IMMUTABLE RETURN n % 2 = 0;
COMMENT ON FUNCTION rustgrip_dump.is_even(int) IS 'Even?';
CREATE FUNCTION rustgrip_dump.next_code() RETURNS text LANGUAGE sql
  AS $$ SELECT 'C-' || count(*) FROM rustgrip_dump.item $$;
CREATE FUNCTION rustgrip_dump.stamp() RETURNS trigger LANGUAGE plpgsql
  AS $$ BEGIN NEW.note := coalesce(NEW.note, '') || ' [fired]'; RETURN NEW; END $$;
CREATE FUNCTION rustgrip_dump.stamp_event() RETURNS trigger LANGUAGE plpgsql
  AS $$ BEGIN NEW.kind := coalesce(NEW.kind, 'none'); RETURN NEW; END $$;
CREATE PROCEDURE rustgrip_dump.reset_notes(p_note text) LANGUAGE sql
  AS $$ UPDATE rustgrip_dump.item SET note = p_note $$;
CREATE TABLE rustgrip_dump.item (
  id int GENERATED ALWAYS AS IDENTITY (START WITH 100 INCREMENT BY 5) PRIMARY KEY,
  code text DEFAULT rustgrip_dump.next_code(),
  qty int CHECK (rustgrip_dump.is_even(qty)),
  mood rustgrip_dump.good_mood,
  moods rustgrip_dump.mood[],
  price rustgrip_dump.price,
  span rustgrip_dump.floatrange,
  tag citext,
  note text
);
CREATE TRIGGER item_stamp BEFORE INSERT ON rustgrip_dump.item FOR EACH ROW EXECUTE FUNCTION rustgrip_dump.stamp();
INSERT INTO rustgrip_dump.item (qty, mood, moods, price, span, tag) VALUES
  (2, 'it''s great', '{ok,sad}', '(9.50,EUR)', '[1.5,2)', 'Abc'),
  (4, 'ok', NULL, NULL, 'empty', NULL),
  (6, 'it''s great', '{}', '(0,USD)', NULL, 'x');
CREATE VIEW rustgrip_dump.happy_items AS
  SELECT id, code, qty FROM rustgrip_dump.item WHERE mood::rustgrip_dump.mood = 'it''s great';
CREATE VIEW rustgrip_dump.big_happy AS SELECT id FROM rustgrip_dump.happy_items WHERE qty > 2;
CREATE MATERIALIZED VIEW rustgrip_dump.a_mood_counts AS
  SELECT h.id, i.mood FROM rustgrip_dump.big_happy h JOIN rustgrip_dump.item i USING (id);
CREATE INDEX a_mood_counts_id ON rustgrip_dump.a_mood_counts (id);
CREATE MATERIALIZED VIEW rustgrip_dump.empty_mat AS SELECT 1 AS one WITH NO DATA;
CREATE FUNCTION rustgrip_dump.happy_count() RETURNS bigint LANGUAGE sql
  BEGIN ATOMIC SELECT count(*) FROM rustgrip_dump.happy_items; END;
CREATE TABLE rustgrip_dump.event (
  id bigint GENERATED BY DEFAULT AS IDENTITY, at date NOT NULL, kind text, PRIMARY KEY (id, at, kind)
) PARTITION BY RANGE (at);
CREATE TABLE rustgrip_dump.event_2025 PARTITION OF rustgrip_dump.event
  FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');
CREATE TABLE rustgrip_dump.event_2026 PARTITION OF rustgrip_dump.event
  FOR VALUES FROM ('2026-01-01') TO ('2027-01-01') PARTITION BY LIST (kind);
CREATE TABLE rustgrip_dump.event_2026_a PARTITION OF rustgrip_dump.event_2026 FOR VALUES IN ('a');
CREATE TABLE rustgrip_dump.event_2026_rest PARTITION OF rustgrip_dump.event_2026 DEFAULT;
CREATE TABLE rustgrip_dump.event_other PARTITION OF rustgrip_dump.event
  (CONSTRAINT old CHECK (at < '2030-01-01')) DEFAULT;
CREATE INDEX event_kind ON rustgrip_dump.event (kind);
CREATE TRIGGER event_stamp BEFORE INSERT ON rustgrip_dump.event
  FOR EACH ROW EXECUTE FUNCTION rustgrip_dump.stamp_event();
INSERT INTO rustgrip_dump.event (at, kind) VALUES
  ('2025-03-01', 'a'), ('2026-02-01', 'a'), ('2026-02-02', 'b'), ('2020-01-01', 'c'), ('2025-04-01', NULL);
CREATE SEQUENCE rustgrip_dump.ticket START 1000 INCREMENT 10 MAXVALUE 99999 CYCLE;
SELECT nextval('rustgrip_dump.ticket'), nextval('rustgrip_dump.ticket');
CREATE TABLE rustgrip_dump.base (id serial, label text DEFAULT 'b');
CREATE TABLE rustgrip_dump.child (extra int, CHECK (extra > 0)) INHERITS (rustgrip_dump.base);
INSERT INTO rustgrip_dump.base (label) VALUES ('parent row');
INSERT INTO rustgrip_dump.child (label, extra) VALUES ('child row', 1), (DEFAULT, 2);
"#;

/// What a restore is compared on: rows of each table (partitions and children counted once),
/// views, functions, sequences, triggers.
const FULL_SNAPSHOT: [&str; 7] = [
    "SELECT id, code, qty, mood::text, moods::text, price::text, span::text, tag::text, note \
     FROM rustgrip_dump.item ORDER BY id",
    "SELECT tableoid::regclass::text, id, at::text, kind FROM rustgrip_dump.event ORDER BY id",
    "SELECT tableoid::regclass::text, id, label FROM rustgrip_dump.base ORDER BY id",
    "SELECT * FROM rustgrip_dump.big_happy ORDER BY id",
    "SELECT id, mood::text FROM rustgrip_dump.a_mood_counts ORDER BY id",
    "SELECT rustgrip_dump.happy_count(), rustgrip_dump.is_even(3), last_value, is_called FROM rustgrip_dump.ticket",
    "SELECT tgname::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid \
     JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'rustgrip_dump' AND NOT tgisinternal \
     ORDER BY 1",
];

async fn snapshot(s: &Session) -> Vec<Vec<Vec<Value>>> {
    let mut out = Vec::new();
    for q in FULL_SNAPSHOT {
        out.push(rows(s, q).await);
    }
    out
}

/// A dump without its first lines (schema, server, date).
fn dump_body(path: &std::path::Path) -> String {
    std::fs::read_to_string(path).unwrap().lines().skip(3).collect::<Vec<_>>().join("\n")
}

#[tokio::test]
async fn postgres_full_schema_restores_into_an_empty_database() {
    let Some(admin) = open().await else { return };
    for db in ["rustgrip_dump_src", "rustgrip_dump_target"] {
        run(&admin, &format!("DROP DATABASE IF EXISTS {db} WITH (FORCE)")).await;
        run(&admin, &format!("CREATE DATABASE {db}")).await;
    }
    let src = open_db("rustgrip_dump_src").await.unwrap();
    // A column type from an extension, when the server has one of these (contrib may be missing).
    let available = rows(
        &src,
        "SELECT name::text FROM pg_available_extensions WHERE name IN ('citext', 'ltree') ORDER BY name LIMIT 1",
    )
    .await;
    let ext = available.first().and_then(|r| r[0].as_str()).map(str::to_owned);
    let schema = match &ext {
        Some(e) => FULL_SCHEMA.replace("citext", e),
        None => {
            FULL_SCHEMA.replace("CREATE EXTENSION IF NOT EXISTS citext; -- (ext)", "").replace("tag citext", "tag text")
        }
    };
    run(&src, &schema).await;

    let relations = [
        "item",
        "happy_items",
        "big_happy",
        "a_mood_counts",
        "empty_mat",
        "event",
        "event_2025",
        "event_2026",
        "event_2026_a",
        "event_2026_rest",
        "event_other",
        "base",
        "child",
    ];
    let mut ddl = Vec::new();
    for r in relations {
        let d = src.table_ddl("rustgrip_dump", r).await.unwrap();
        println!("---- {r}\n{d}");
        ddl.push(d);
    }
    assert!(ddl[0].contains("GENERATED ALWAYS AS IDENTITY (START WITH 100 INCREMENT BY 5)"), "{}", ddl[0]);
    assert!(ddl[5].contains("\nPARTITION BY RANGE (at);"), "{}", ddl[5]);
    assert!(ddl[5].contains("CREATE INDEX event_kind ON rustgrip_dump.event USING btree (kind)"), "{}", ddl[5]);
    assert!(
        ddl[6].contains("PARTITION OF \"rustgrip_dump\".\"event\"\nFOR VALUES FROM ('2025-01-01') TO ('2026-01-01')")
    );
    assert!(!ddl[6].contains("INDEX") && !ddl[6].contains("TRIGGER"), "they come with the parent: {}", ddl[6]);
    assert!(ddl[7].ends_with("TO ('2027-01-01')\nPARTITION BY LIST (kind);\n"), "{}", ddl[7]);
    assert!(ddl[10].contains("(\n    CONSTRAINT \"old\" CHECK"), "{}", ddl[10]);
    assert!(ddl[12].contains("INHERITS (\"rustgrip_dump\".\"base\")") && !ddl[12].contains("label"), "{}", ddl[12]);
    let before = snapshot(&src).await;

    let dir = std::env::temp_dir().join(format!("rustgrip-pgfull-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let dump = dir.join("dump.sql");
    src.dump_schema("rustgrip_dump", &dump.to_string_lossy(), true).await.unwrap();
    let text = std::fs::read_to_string(&dump).unwrap();
    println!("---- dump\n{text}");
    if let Some(e) = &ext {
        assert!(text.contains(&format!("CREATE EXTENSION IF NOT EXISTS \"{e}\" WITH SCHEMA \"public\";")));
    }
    assert!(text.contains(
        "CREATE SEQUENCE IF NOT EXISTS \"rustgrip_dump\".\"ticket\" START WITH 1000 INCREMENT BY 10 MAXVALUE 99999 CYCLE;"
    ));
    let at = |s: &str| text.find(s).unwrap_or_else(|| panic!("{s} not in the dump"));
    assert!(at("CREATE TYPE \"rustgrip_dump\".\"mood\"") < at("CREATE DOMAIN \"rustgrip_dump\".\"good_mood\""));
    assert!(at("CREATE DOMAIN \"rustgrip_dump\".\"positive\"") < at("CREATE TYPE \"rustgrip_dump\".\"price\""));
    assert!(at("FUNCTION rustgrip_dump.is_even") < at("CREATE TABLE \"rustgrip_dump\".\"item\""));
    assert!(at("INSERT INTO \"rustgrip_dump\".\"item\"") < at("CREATE TRIGGER item_stamp"));
    assert!(at("CREATE VIEW \"rustgrip_dump\".\"happy_items\"") < at("CREATE VIEW \"rustgrip_dump\".\"big_happy\""));
    assert!(
        at("CREATE VIEW \"rustgrip_dump\".\"big_happy\"")
            < at("CREATE MATERIALIZED VIEW \"rustgrip_dump\".\"a_mood_counts\"")
    );
    assert!(at("CREATE VIEW \"rustgrip_dump\".\"happy_items\"") < at("FUNCTION rustgrip_dump.happy_count"));
    assert!(!text.contains("INSERT INTO \"rustgrip_dump\".\"event\" "), "the partitioned table holds no rows itself");
    src.close().await;

    let target = open_db("rustgrip_dump_target").await.unwrap();
    for round in 0..2 {
        run(&target, &text).await;
        assert_eq!(snapshot(&target).await, before, "round {round}: same rows, the triggers didn't fire");
        for (r, d) in relations.iter().zip(&ddl) {
            assert_eq!(&target.table_ddl("rustgrip_dump", r).await.unwrap(), d, "{r} after restore {round}");
        }
        // Dumping the restored schema gives the same dump.
        let again = dir.join("again.sql");
        target.dump_schema("rustgrip_dump", &again.to_string_lossy(), true).await.unwrap();
        assert_eq!(dump_body(&again), dump_body(&dump), "round {round}");
    }
    // The triggers are there and work; sequences continue.
    let r = rows(&target, "INSERT INTO rustgrip_dump.item (qty) VALUES (8) RETURNING id, note, code").await;
    assert_eq!(r[0], [Value::from(115), Value::from(" [fired]"), Value::from("C-3")]);
    let r = rows(&target, "INSERT INTO rustgrip_dump.event (at) VALUES ('2026-05-05') RETURNING id, kind").await;
    assert_eq!(r[0], [Value::from(6), Value::from("none")]);
    let r = rows(&target, "SELECT nextval('rustgrip_dump.ticket'), nextval('rustgrip_dump.base_id_seq')").await;
    assert_eq!(r[0], [Value::from(1020), Value::from(4)]);

    // Structure only, over the restored schema.
    let empty = dir.join("empty.sql");
    target.dump_schema("rustgrip_dump", &empty.to_string_lossy(), false).await.unwrap();
    run(&target, &std::fs::read_to_string(&empty).unwrap()).await;
    assert_eq!(rows(&target, "SELECT count(*) FROM rustgrip_dump.event").await[0][0], Value::from(0));
    target.close().await;

    for db in ["rustgrip_dump_src", "rustgrip_dump_target"] {
        run(&admin, &format!("DROP DATABASE IF EXISTS {db} WITH (FORCE)")).await;
    }
    admin.close().await;
    let _ = std::fs::remove_dir_all(dir);
}
