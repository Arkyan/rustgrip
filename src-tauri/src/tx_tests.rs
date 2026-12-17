//! Console transactions: on SQLite always, and against the servers named in the environment
//! (see pg_live_tests.rs, my_live_tests.rs, sqlite_ssh_live_tests.rs). They create and drop the
//! schema (Postgres) or database (MySQL, MariaDB) `rustgrip_tx_test`.

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use super::super::{CellEdit, KeyValue, Session, TableChanges, TableQuery};
use super::{EditTx, Executed, TxState, assumed, edit_tx, leading_words, opens_no_transaction};

const OPEN: Option<TxState> = Some(TxState { open: true, aborted: false });
const ABORTED: Option<TxState> = Some(TxState { open: true, aborted: true });
const CLOSED: Option<TxState> = Some(TxState { open: false, aborted: false });

#[test]
fn reads_the_first_words() {
    let words = |sql, n| leading_words(sql, n).0;
    assert_eq!(words("  -- c\n /* x */ begin;", 2), ["BEGIN"]);
    assert_eq!(words("Start transaction", 1), ["START"]);
    assert_eq!(words("Start transaction", 5), ["START", "TRANSACTION"]);
    assert_eq!(words("-- x\ncreate /* y */ -- z\n database d", 2), ["CREATE", "DATABASE"]);
    assert_eq!(words("REINDEX (VERBOSE) TABLE t", 3), ["REINDEX", "TABLE", "T"]);
    assert!(words("/* unclosed", 1).is_empty());
    assert_eq!(leading_words("(SELECT 1)", 1), (vec![], "(SELECT 1)"));
    assert_eq!(leading_words(" -- only\n ", 1), (vec![], ""));
}

#[test]
fn leaves_alone_what_cant_run_in_a_transaction() {
    for sql in [
        "COMMIT",
        "vacuum",
        "VACUUM FULL t",
        "create  database x",
        "  ",
        "-- only a comment",
        // Comments before and between the words.
        "-- new db\nCREATE DATABASE foo;",
        "/* a */ DROP /* b */ DATABASE foo",
        "CREATE\n  DATABASE foo",
        // Postgres
        "CREATE INDEX CONCURRENTLY i ON t (a)",
        "create unique index concurrently i on t (a)",
        "DROP INDEX CONCURRENTLY IF EXISTS i",
        "REINDEX INDEX CONCURRENTLY i",
        "REINDEX (VERBOSE) TABLE CONCURRENTLY t",
        "REINDEX DATABASE d",
        "REINDEX SCHEMA s",
        "reindex system d",
        "ALTER SYSTEM SET work_mem = '64MB'",
        "CREATE TABLESPACE ts LOCATION '/x'",
        "DROP TABLESPACE ts",
        "CREATE SUBSCRIPTION s CONNECTION 'x' PUBLICATION p",
        "CLUSTER",
        "CLUSTER;",
        "CLUSTER VERBOSE",
        "CLUSTER (VERBOSE)",
        // SQLite
        "ATTACH DATABASE 'other.db' AS o",
        "attach 'other.db' as o",
        "DETACH o",
    ] {
        assert!(opens_no_transaction(sql), "{sql}");
    }
    for sql in [
        "CREATE TABLE t (a int)",
        "CREATE TABLE \"database\" (a int)",
        "CREATE INDEX i ON t (a)",
        "CREATE UNIQUE INDEX i ON t (a)",
        "DROP INDEX i",
        "REINDEX TABLE t",
        "REINDEX INDEX concurrently_named",
        "ALTER TABLE system ADD a int",
        "CLUSTER t USING i",
        "CLUSTER VERBOSE t",
        "SAVEPOINT a",
        "UPDATE t SET a = 1",
        "-- CREATE DATABASE x\nUPDATE t SET a = 1",
        "(SELECT 1)",
        "WITH x AS (SELECT 1) SELECT * FROM x",
        // A procedure stays in the transaction (see opens_no_transaction).
        "CALL p()",
    ] {
        assert!(!opens_no_transaction(sql), "{sql}");
    }
}

#[test]
fn mysql_state_without_the_server() {
    // The server says: that's it.
    assert_eq!(assumed(CLOSED, true), CLOSED);
    assert_eq!(assumed(OPEN, false), OPEN);
    // It can't: with autocommit off (Manual mode), each statement opened a transaction.
    assert_eq!(assumed(None, true), OPEN);
    assert_eq!(assumed(None, false), None);
}

#[test]
fn where_grid_edits_go() {
    assert!(edit_tx(ABORTED, true).is_err());
    assert!(edit_tx(ABORTED, false).is_err());
    assert_eq!(edit_tx(OPEN, false).unwrap(), EditTx::Inside);
    assert_eq!(edit_tx(OPEN, true).unwrap(), EditTx::Inside);
    assert_eq!(edit_tx(CLOSED, false).unwrap(), EditTx::OnPool);
    assert_eq!(edit_tx(None, false).unwrap(), EditTx::OnPool);
    assert_eq!(edit_tx(CLOSED, true).unwrap(), EditTx::Open { known_closed: true });
    // Manual mode, state unknown (MySQL without performance_schema): saved anyway.
    assert_eq!(edit_tx(None, true).unwrap(), EditTx::Open { known_closed: false });
}

async fn run(s: &Session, sql: &str, manual: bool) -> Executed {
    tokio::time::timeout(Duration::from_secs(60), s.execute_in(sql.into(), None, None, manual)).await.expect("no hang")
}

/// Runs `sql`, which must succeed, and returns the transaction state after it.
async fn ok(label: &str, s: &Session, sql: &str, manual: bool) -> Option<TxState> {
    let r = run(s, sql, manual).await;
    assert_eq!(r.result.error, None, "{label}: {sql}");
    r.tx
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        v => v.to_string(),
    }
}

/// The table's rows as committed (read on the pool, outside the console's transaction): "id=v".
async fn committed(s: &Session, ns: &str, table: &str) -> Vec<String> {
    let q =
        TableQuery { namespace: ns.into(), table: table.into(), filter: None, order_by: None, limit: 100, offset: 0 };
    let mut rows: Vec<String> = s
        .fetch_table(q)
        .await
        .unwrap()
        .result
        .rows
        .iter()
        .map(|r| format!("{}={}", text(&r[0]), text(&r[1])))
        .collect();
    rows.sort();
    rows
}

fn set_v(id: &str, v: &str) -> TableChanges {
    TableChanges {
        updates: vec![CellEdit {
            key: vec![KeyValue { column: "id".into(), value: Some(id.into()) }],
            column: "v".into(),
            value: Some(v.into()),
        }],
        ..Default::default()
    }
}

/// What every database does the same way. `t` is the table (`id` int key, `v` text), empty,
/// as SQL names it; `ns` / `table` as the data editor does.
async fn common(label: &str, s: &Session, ns: &str, table: &str, t: &str) {
    assert_eq!(s.tx_state().await, CLOSED, "{label}: nothing open at first");

    // Manual: nothing is committed until Commit; Rollback undoes.
    assert_eq!(ok(label, s, &format!("INSERT INTO {t} (id, v) VALUES (1, 'a')"), true).await, OPEN, "{label}");
    assert!(committed(s, ns, table).await.is_empty(), "{label}: not committed yet");
    assert_eq!(s.end_transaction(false).await.unwrap(), CLOSED, "{label}");
    assert!(committed(s, ns, table).await.is_empty(), "{label}: rolled back");

    assert_eq!(ok(label, s, &format!("INSERT INTO {t} (id, v) VALUES (1, 'a')"), true).await, OPEN, "{label}");
    assert_eq!(ok(label, s, &format!("INSERT INTO {t} (id, v) VALUES (2, 'b')"), true).await, OPEN, "{label}");
    assert_eq!(s.end_transaction(true).await.unwrap(), CLOSED, "{label}");
    assert_eq!(committed(s, ns, table).await, ["1=a", "2=b"], "{label}: committed");

    // Auto: a BEGIN, COMMIT or ROLLBACK typed by hand is seen.
    assert_eq!(ok(label, s, "BEGIN", false).await, OPEN, "{label}: typed BEGIN");
    assert_eq!(ok(label, s, &format!("UPDATE {t} SET v = 'x' WHERE id = 1"), false).await, OPEN, "{label}");
    assert_eq!(ok(label, s, "ROLLBACK", false).await, CLOSED, "{label}: typed ROLLBACK");
    assert_eq!(ok(label, s, &format!("BEGIN; UPDATE {t} SET v = 'c' WHERE id = 1; COMMIT"), false).await, CLOSED);
    assert_eq!(committed(s, ns, table).await, ["1=c", "2=b"], "{label}: typed COMMIT");
    assert_eq!(ok(label, s, &format!("UPDATE {t} SET v = 'd' WHERE id = 1"), false).await, CLOSED, "{label}: auto");
    assert_eq!(committed(s, ns, table).await, ["1=d", "2=b"], "{label}: autocommitted");

    // Grid edits of a console result go into the open transaction (in Manual mode, one is opened).
    assert_eq!(s.apply_in_console(ns, table, set_v("2", "e"), true).await.unwrap(), 1, "{label}");
    assert_eq!(s.tx_state().await, OPEN, "{label}: edits opened a transaction");
    assert_eq!(committed(s, ns, table).await, ["1=d", "2=b"], "{label}: edit not committed yet");
    // A refused edit (no such row) is undone alone: the transaction goes on.
    let err = s.apply_in_console(ns, table, set_v("9", "z"), true).await.unwrap_err().to_string();
    assert!(err.contains("Nothing was saved"), "{label}: {err}");
    assert_eq!(s.tx_state().await, OPEN, "{label}: still open after a refused edit");
    assert_eq!(s.end_transaction(true).await.unwrap(), CLOSED, "{label}");
    assert_eq!(committed(s, ns, table).await, ["1=d", "2=e"], "{label}: edit committed with the transaction");
    // Auto mode without a transaction: saved at once, on their own.
    assert_eq!(s.apply_in_console(ns, table, set_v("2", "f"), false).await.unwrap(), 1, "{label}");
    assert_eq!(committed(s, ns, table).await, ["1=d", "2=f"], "{label}: edit saved on its own");
    assert_eq!(s.tx_state().await, CLOSED, "{label}");

    // A result paused past the row cap: the transaction is open, Rollback ends both.
    let big = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 15000) SELECT x FROM c";
    let r = run(s, big, true).await;
    assert_eq!(r.result.error, None, "{label}");
    assert!(r.result.results[0].cursor.is_some(), "{label}: paused");
    assert_eq!(r.tx, OPEN, "{label}: paused in a transaction");
    assert_eq!(s.end_transaction(false).await.unwrap(), CLOSED, "{label}");
}

/// Stops a long query run by `sql` after a moment; returns its run.
async fn cancelled(s: &Arc<Session>, sql: &str, manual: bool) -> Executed {
    let runner = {
        let (s, sql) = (s.clone(), sql.to_owned());
        tokio::spawn(async move { s.execute_in(sql, None, None, manual).await })
    };
    tokio::time::sleep(Duration::from_millis(600)).await;
    s.cancel().await.unwrap();
    // (MySQL's SLEEP() just returns 1 when it's killed.)
    tokio::time::timeout(Duration::from_secs(30), runner).await.expect("stopped").unwrap()
}

#[tokio::test]
async fn sqlite_transactions() {
    let dir = std::env::temp_dir().join(format!("rustgrip-tx-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let s = Arc::new(Session::open(&super::super::tests::sqlite_cfg(&dir.join("t.db")), None, None).await.unwrap());
    ok("sqlite", &s, "CREATE TABLE item (id INTEGER PRIMARY KEY, v TEXT)", false).await;
    common("sqlite", &s, "main", "item", "item").await;

    // Manual mode and a BEGIN typed by hand: no error (BEGIN isn't sent twice).
    assert_eq!(ok("sqlite", &s, "BEGIN; INSERT INTO item VALUES (3, 'g')", true).await, OPEN);
    // An error doesn't end a SQLite transaction.
    assert!(run(&s, "INSERT INTO item VALUES (3, 'dup')", true).await.result.error.is_some());
    assert_eq!(s.tx_state().await, OPEN);
    // A cancelled query: the state is read again (SQLite may have rolled the transaction back).
    let r =
        cancelled(&s, "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c", true)
            .await;
    assert!(r.tx.is_some());
    assert_eq!(r.tx, s.tx_state().await);
    s.end_transaction(false).await.unwrap();
    assert_eq!(s.tx_state().await, CLOSED);
    assert_eq!(committed(&s, "main", "item").await, ["1=d", "2=f"]);
    // VACUUM, ATTACH and DETACH can't run in a transaction: Manual mode leaves them alone.
    assert_eq!(ok("sqlite", &s, "-- tidy up\nVACUUM", true).await, CLOSED);
    let other = dir.join("other.db").to_string_lossy().replace('\'', "''");
    assert_eq!(ok("sqlite", &s, &format!("/* x */ ATTACH DATABASE '{other}' AS o"), true).await, CLOSED);
    assert_eq!(ok("sqlite", &s, "DETACH o", true).await, CLOSED);
    s.close().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn postgres_transactions() {
    let Some(s) = super::super::pg_live_tests::open().await else { return };
    let s = Arc::new(s);
    ok(
        "pg",
        &s,
        "DROP SCHEMA IF EXISTS rustgrip_tx_test CASCADE; CREATE SCHEMA rustgrip_tx_test; \
                  CREATE TABLE rustgrip_tx_test.item (id int PRIMARY KEY, v text)",
        false,
    )
    .await;
    common("pg", &s, "rustgrip_tx_test", "item", "rustgrip_tx_test.item").await;

    // An error aborts the transaction: said so, Commit rolls back, and says so.
    assert_eq!(ok("pg", &s, "INSERT INTO rustgrip_tx_test.item VALUES (3, 'g')", true).await, OPEN);
    let r = run(&s, "SELECT 1/0", true).await;
    assert!(r.result.error.is_some());
    assert_eq!(r.tx, ABORTED);
    let r = run(&s, "SELECT 1", true).await;
    assert!(r.result.error.unwrap().contains("aborted"), "refused until the end of the transaction");
    assert_eq!(r.tx, ABORTED);
    let err = s.end_transaction(true).await.unwrap_err().to_string();
    assert!(err.contains("rolled back"), "{err}");
    assert_eq!(s.tx_state().await, CLOSED);
    assert_eq!(committed(&s, "rustgrip_tx_test", "item").await, ["1=d", "2=f"]);

    // The same when the state can't be read before (the console was busy): Commit still finds
    // the abort, where Postgres would answer COMMIT with a ROLLBACK and no error.
    assert_eq!(ok("pg", &s, "INSERT INTO rustgrip_tx_test.item VALUES (3, 'g')", true).await, OPEN);
    assert_eq!(run(&s, "SELECT 1/0", true).await.tx, ABORTED);
    s.tx.blind.store(true, std::sync::atomic::Ordering::SeqCst);
    let err = s.end_transaction(true).await.unwrap_err().to_string();
    s.tx.blind.store(false, std::sync::atomic::Ordering::SeqCst);
    assert!(err.contains("rolled back"), "{err}");
    assert_eq!(s.tx_state().await, CLOSED);
    assert_eq!(committed(&s, "rustgrip_tx_test", "item").await, ["1=d", "2=f"]);
    // And a transaction that didn't fail is committed as before.
    assert_eq!(ok("pg", &s, "INSERT INTO rustgrip_tx_test.item VALUES (3, 'g')", true).await, OPEN);
    s.tx.blind.store(true, std::sync::atomic::Ordering::SeqCst);
    s.end_transaction(true).await.unwrap();
    s.tx.blind.store(false, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(committed(&s, "rustgrip_tx_test", "item").await, ["1=d", "2=f", "3=g"]);
    ok("pg", &s, "DELETE FROM rustgrip_tx_test.item WHERE id = 3", false).await;

    // A read-only transaction is seen too.
    assert_eq!(ok("pg", &s, "BEGIN READ ONLY; SELECT 1", false).await, OPEN);
    // Explain Analyze in it uses a savepoint: the transaction goes on.
    s.explain("SELECT 1".into(), None, true).await.unwrap();
    assert_eq!(s.tx_state().await, OPEN);
    assert_eq!(s.end_transaction(false).await.unwrap(), CLOSED);

    // Stop in a transaction aborts it.
    let r = cancelled(&s, "SELECT pg_sleep(30)", true).await;
    assert_eq!(r.tx, ABORTED);
    assert_eq!(s.end_transaction(false).await.unwrap(), CLOSED);

    // The schema set inside a transaction that is rolled back is set again afterwards.
    ok("pg", &s, "BEGIN", false).await;
    let r = s.execute_in("SELECT current_schema()::text".into(), None, Some("rustgrip_tx_test".into()), false).await;
    assert_eq!(r.result.results[0].rows[0][0], Value::from("rustgrip_tx_test"));
    s.end_transaction(false).await.unwrap();
    let r = s.execute_in("SELECT current_schema()::text".into(), None, Some("rustgrip_tx_test".into()), false).await;
    assert_eq!(r.result.results[0].rows[0][0], Value::from("rustgrip_tx_test"), "search_path set again");

    // Without activity tracking (pg_stat_activity says "disabled"), the console asks itself.
    ok("pg", &s, "SET track_activities = off", false).await;
    assert_eq!(s.tx_state().await, CLOSED);
    assert_eq!(ok("pg", &s, "SELECT 1", true).await, OPEN);
    assert_eq!(run(&s, "SELECT 1/0", true).await.tx, ABORTED);
    assert_eq!(s.end_transaction(false).await.unwrap(), CLOSED);
    ok("pg", &s, "RESET track_activities", false).await;

    // What can't run in a transaction block is left alone in Manual mode, after a comment too.
    for sql in [
        "-- new index\nCREATE INDEX CONCURRENTLY item_v ON rustgrip_tx_test.item (v)",
        "REINDEX INDEX CONCURRENTLY rustgrip_tx_test.item_v",
        "/* gone */ DROP INDEX CONCURRENTLY rustgrip_tx_test.item_v",
        "VACUUM rustgrip_tx_test.item",
    ] {
        assert_eq!(ok("pg", &s, sql, true).await, CLOSED, "{sql}");
    }

    ok("pg", &s, "DROP SCHEMA rustgrip_tx_test CASCADE", false).await;
    s.close().await;
}

#[tokio::test]
async fn mysql_transactions() {
    for (label, s) in super::super::my_live_tests::servers().await {
        let s = Arc::new(s);
        ok(label, &s, "DROP DATABASE IF EXISTS rustgrip_tx_test", false).await;
        ok(label, &s, "CREATE DATABASE rustgrip_tx_test", false).await;
        ok(label, &s, "CREATE TABLE rustgrip_tx_test.item (id int PRIMARY KEY, v text) ENGINE = InnoDB", false).await;
        // The paused result's recursive query needs more than the default depth.
        let depth = if label == "mysql" { "cte_max_recursion_depth" } else { "max_recursive_iterations" };
        ok(label, &s, &format!("SET SESSION {depth} = 100000"), false).await;
        common(label, &s, "rustgrip_tx_test", "item", "rustgrip_tx_test.item").await;
        let t = "rustgrip_tx_test.item";

        // START TRANSACTION typed by hand.
        assert_eq!(ok(label, &s, "START TRANSACTION", false).await, OPEN, "{label}");
        assert_eq!(ok(label, &s, "COMMIT", false).await, CLOSED, "{label}");

        // An error inside a transaction undoes the statement only: still open.
        assert_eq!(ok(label, &s, &format!("INSERT INTO {t} VALUES (3, 'g')"), true).await, OPEN, "{label}");
        let r = run(&s, &format!("INSERT INTO {t} VALUES (3, 'dup')"), true).await;
        assert!(r.result.error.is_some(), "{label}");
        assert_eq!(r.tx, OPEN, "{label}: still open after an error");
        // Stop (KILL QUERY) leaves it open too.
        let r = cancelled(&s, "SELECT SLEEP(30) FROM dual", true).await;
        assert_eq!(r.tx, OPEN, "{label}: still open after Stop");
        assert_eq!(s.end_transaction(false).await.unwrap(), CLOSED, "{label}");
        assert_eq!(committed(&s, "rustgrip_tx_test", "item").await, ["1=d", "2=f"], "{label}");

        // DDL commits implicitly; Manual mode goes on with a new transaction after it.
        let script = format!(
            "INSERT INTO {t} VALUES (4, 'h'); CREATE TABLE rustgrip_tx_test.other (a int); INSERT INTO {t} VALUES (5, 'i')"
        );
        assert_eq!(ok(label, &s, &script, true).await, OPEN, "{label}");
        assert_eq!(s.end_transaction(false).await.unwrap(), CLOSED, "{label}");
        assert_eq!(committed(&s, "rustgrip_tx_test", "item").await, ["1=d", "2=f", "4=h"], "{label}");

        // Back to Auto: autocommit again.
        assert_eq!(ok(label, &s, &format!("DELETE FROM {t} WHERE id = 4"), false).await, CLOSED, "{label}");
        assert_eq!(committed(&s, "rustgrip_tx_test", "item").await, ["1=d", "2=f"], "{label}: autocommitted");

        // The server can't say (MySQL without performance_schema, or a user who can't read it).
        s.tx.blind.store(true, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(s.tx_state().await, None, "{label}: unknown");
        // Manual mode: taken to be open until Commit, which turns autocommit on again...
        assert_eq!(ok(label, &s, &format!("INSERT INTO {t} VALUES (6, 'j')"), true).await, OPEN, "{label}");
        assert_eq!(s.end_transaction(true).await.unwrap(), None, "{label}");
        // ...so back in Auto mode, a statement commits at once.
        assert_eq!(ok(label, &s, &format!("DELETE FROM {t} WHERE id = 6"), false).await, None, "{label}");
        assert_eq!(committed(&s, "rustgrip_tx_test", "item").await, ["1=d", "2=f"], "{label}: autocommitted");
        let r = run(&s, "SELECT @@autocommit", false).await;
        assert_eq!(text(&r.result.results[0].rows[0][0]), "1", "{label}: autocommit on");
        // Grid edits in Manual mode are saved in a transaction, kept until Rollback.
        assert_eq!(s.apply_in_console("rustgrip_tx_test", "item", set_v("2", "k"), true).await.unwrap(), 1, "{label}");
        assert_eq!(s.tx_state().await, OPEN, "{label}");
        assert_eq!(committed(&s, "rustgrip_tx_test", "item").await, ["1=d", "2=f"], "{label}: not committed yet");
        // Switching to Auto with it open: Auto waits for its end (the UI asks first).
        assert_eq!(ok(label, &s, "SELECT 1", false).await, OPEN, "{label}");
        assert_eq!(s.end_transaction(false).await.unwrap(), None, "{label}");
        assert_eq!(committed(&s, "rustgrip_tx_test", "item").await, ["1=d", "2=f"], "{label}: rolled back");
        let r = run(&s, "SELECT @@autocommit", false).await;
        assert_eq!(text(&r.result.results[0].rows[0][0]), "1", "{label}: autocommit on");
        s.tx.blind.store(false, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(s.tx_state().await, CLOSED, "{label}");

        ok(label, &s, "DROP DATABASE rustgrip_tx_test", false).await;
        s.close().await;
    }
}

#[tokio::test]
async fn sqlite_ssh_transactions() {
    let Some(srv) = super::super::sqlite_ssh_live_tests::server() else { return };
    let (s, _) = super::super::sqlite_ssh_live_tests::fresh(&srv).await;
    let s = Arc::new(s);
    ok("ssh", &s, "CREATE TABLE item (id INTEGER PRIMARY KEY, v TEXT)", false).await;
    common("ssh", &s, "main", "item", "item").await;

    assert_eq!(ok("ssh", &s, "BEGIN; INSERT INTO item VALUES (3, 'g')", true).await, OPEN);
    assert!(run(&s, "INSERT INTO item VALUES (3, 'dup')", true).await.result.error.is_some());
    assert_eq!(s.tx_state().await, OPEN);
    // Stop ends the remote process, and its transaction.
    let r =
        cancelled(&s, "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c", true)
            .await;
    assert_eq!(r.tx, CLOSED);
    assert_eq!(committed(&s, "main", "item").await, ["1=d", "2=f"]);
    s.close().await;
}
