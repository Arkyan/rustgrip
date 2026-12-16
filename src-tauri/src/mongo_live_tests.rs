//! Tests against real MongoDB servers, skipped unless their variables are set:
//! - `RUSTGRIP_TEST_MONGO=127.0.0.1:27017`, with `RUSTGRIP_TEST_MONGO_USER` /
//!   `RUSTGRIP_TEST_MONGO_PASSWORD` when it needs a user (e.g. the root user of the Docker image);
//! - `RUSTGRIP_TEST_MONGO_TLS=127.0.0.1:27018`: a server with `--tlsMode requireTLS
//!   --tlsCAFile ca.crt --tlsAllowConnectionsWithoutCertificates`, its CA in
//!   `RUSTGRIP_TEST_MONGO_CA`; `client.crt` / `client.key` signed by that CA next to it are used
//!   for the client certificate test, `rogue.crt` / `rogue.key` (another CA) for the refusal.
//!   Same user variables.
//!
//! They only touch the database `rustgrip_test`, each test in collections of its own that it
//! drops at the end (the database goes with its last collection).

use std::sync::Arc;

use bson::RawDocumentBuf;

use super::*;
use crate::config::{DbKind, SslMode};
use crate::mongo_shell::{Caution, Check};

const DB: &str = "rustgrip_test";

fn cfg(addr: &str) -> ConnectionConfig {
    let (host, port) = addr.rsplit_once(':').unwrap_or((addr, "27017"));
    ConnectionConfig {
        id: String::new(),
        name: "mongo".into(),
        kind: DbKind::Mongo,
        host: host.into(),
        port: port.parse().unwrap(),
        user: std::env::var("RUSTGRIP_TEST_MONGO_USER").unwrap_or_default(),
        database: None,
        file_path: None,
        ssh: None,
        color: None,
        docker_container: None,
        ssl_mode: SslMode::Disable,
        ssl_ca: None,
        ssl_cert: None,
        ssl_key: None,
        folder: None,
        uri: None,
        auth_source: None,
        sqlite_ssh: None,
    }
}

fn password() -> Option<String> {
    std::env::var("RUSTGRIP_TEST_MONGO_PASSWORD").ok()
}

async fn open() -> Option<Arc<MongoSession>> {
    let addr = std::env::var("RUSTGRIP_TEST_MONGO").ok()?;
    Some(Arc::new(MongoSession::open(&cfg(&addr), password().as_deref(), None).await.unwrap()))
}

async fn drop_collection(s: &MongoSession, name: &str) {
    s.client.database(DB).collection::<Document>(name).drop().await.unwrap();
}

/// The stored bytes of a document.
async fn raw(s: &MongoSession, coll: &str, id: Bson) -> RawDocumentBuf {
    s.client.database(DB).collection::<RawDocumentBuf>(coll).find_one(doc! { "_id": id }).await.unwrap().unwrap()
}

async fn run(s: &MongoSession, db: &str, text: &str, confirmed: bool) -> ConsoleRun {
    s.run_console(db.into(), text.into(), confirmed).await
}

fn json(r: &ConsoleEntry) -> String {
    match &r.reply {
        Some(Reply::Value { json }) => json.clone(),
        Some(Reply::Text { text }) => text.clone(),
        other => panic!("{}: {other:?} {:?}", r.statement, r.error),
    }
}

#[tokio::test]
async fn connects_lists_and_pages() {
    let Some(s) = open().await else { return };
    assert!(s.version.starts_with("MongoDB "), "{}", s.version);
    let coll = "lists";
    drop_collection(&s, coll).await;
    for n in 0..120 {
        s.insert(DB, coll, &format!("{{n: {n}, even: {}, tags: ['t{}']}}", n % 2 == 0, n % 3)).await.unwrap();
    }
    run(&s, DB, "db.createView('lists_view', 'lists', [{ $match: { even: true } }])", false).await;

    let dbs = s.databases().await.unwrap();
    assert!(dbs.iter().any(|d| d.name == DB), "{dbs:?}");
    assert!(dbs.iter().any(|d| d.name == "admin"));
    let colls = s.collections(DB).await.unwrap();
    let lists = colls.iter().find(|c| c.name == coll).unwrap();
    assert_eq!((lists.kind.as_str(), lists.count), ("collection", Some(120)));
    let view = colls.iter().find(|c| c.name == "lists_view").unwrap();
    assert_eq!((view.kind.as_str(), view.count), ("view", None));

    // Indexes: listed, created, dropped.
    assert_eq!(s.indexes(DB, coll).await.unwrap().iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), ["_id_"]);
    assert_eq!(s.create_index(DB, coll, "{n: -1, even: 1}", "{unique: true}").await.unwrap(), "n_-1_even_1");
    let idx = s.indexes(DB, coll).await.unwrap();
    let spec = &idx.iter().find(|i| i.name == "n_-1_even_1").unwrap().spec;
    assert!(spec.contains(r#""key": {"n": -1, "even": 1}"#) && spec.contains(r#""unique": true"#), "{spec}");
    s.drop_index(DB, coll, "n_-1_even_1").await.unwrap();
    assert!(s.drop_index(DB, coll, "_id_").await.is_err());
    assert!(s.indexes(DB, "lists_view").await.unwrap().is_empty());

    // Pages of 50, then the last 20.
    let req = |skip, filter: &str, sort: &str, projection: &str| FindRequest {
        db: DB.into(),
        collection: coll.into(),
        filter: filter.into(),
        sort: sort.into(),
        projection: projection.into(),
        skip,
        limit: 50,
    };
    let p = s.find(req(0, "", "{n: 1}", "")).await.unwrap();
    assert_eq!((p.docs.len(), p.more), (50, true));
    assert!(p.docs[0].contains(r#""n": 0"#), "{}", p.docs[0]);
    let p = s.find(req(100, "", "{n: 1}", "")).await.unwrap();
    assert_eq!((p.docs.len(), p.more), (20, false));
    let p = s.find(req(0, "{ n: { $gte: 110 } }", "{n: -1}", "{_id: 0, n: 1}")).await.unwrap();
    assert_eq!(p.docs.first().map(String::as_str), Some(r#"{"n": 119}"#));
    assert_eq!((p.docs.len(), p.more), (10, false));
    assert_eq!(s.count(DB, coll, "{even: true}").await.unwrap(), 60);
    let err = s.find(req(0, "{n: ", "", "")).await.unwrap_err().to_string();
    assert!(err.starts_with("Line 1, column 5:"), "{err}");
    let err = s.find(req(0, "{n: {$bad: 1}}", "", "")).await.unwrap_err().to_string();
    assert!(err.contains("BadValue") || err.contains("$bad"), "{err}");

    drop_collection(&s, "lists_view").await;
    drop_collection(&s, coll).await;
}

/// Every BSON type read by the collection view and written back is stored byte for byte as it was.
#[tokio::test]
async fn every_bson_type_round_trips() {
    let Some(s) = open().await else { return };
    let coll = "types";
    drop_collection(&s, coll).await;
    let original = crate::mongo_shell::tests::all_types();
    let id = original.get("_id").unwrap().clone();
    s.client.database(DB).collection::<Document>(coll).insert_one(original.clone()).await.unwrap();
    let stored = raw(&s, coll, id.clone()).await;
    assert_eq!(stored.as_bytes(), original.to_vec().unwrap(), "the driver stores it as it is");

    // Read as text, the text gives the same bytes.
    let page = s
        .find(FindRequest {
            db: DB.into(),
            collection: coll.into(),
            filter: String::new(),
            sort: String::new(),
            projection: String::new(),
            skip: 0,
            limit: 50,
        })
        .await
        .unwrap();
    let text = &page.docs[0];
    assert_eq!(parse_document(text).unwrap().to_vec().unwrap(), stored.as_bytes(), "{text}");

    // Saved unchanged: the concurrent-change guard matches every type, and nothing moves.
    s.replace(DB, coll, text, text).await.unwrap();
    assert_eq!(raw(&s, coll, id.clone()).await.as_bytes(), stored.as_bytes());

    // Inserted from the text: the same bytes again (under another _id).
    let copy = text.replacen(
        r#"{"_id": {"$oid": "65f1c0ffee00000000000001"}"#,
        r#"{"_id": {"$oid": "65f1c0ffee00000000000002"}"#,
        1,
    );
    let new_id = s.insert(DB, coll, &copy).await.unwrap();
    assert_eq!(new_id, r#"{"$oid": "65f1c0ffee00000000000002"}"#);
    let mut expected = original.clone();
    expected.insert("_id", ObjectId::parse_str("65f1c0ffee00000000000002").unwrap());
    let stored = raw(&s, coll, expected.get("_id").unwrap().clone()).await;
    assert_eq!(stored.as_bytes(), expected.to_vec().unwrap());

    // The console shows the same text.
    let r = run(&s, DB, "db.types.findOne({_id: ObjectId('65f1c0ffee00000000000001')})", false).await;
    assert_eq!(json(&r.entries[0]), *text);
    drop_collection(&s, coll).await;
}

#[tokio::test]
async fn edits_refuse_concurrent_changes() {
    let Some(s) = open().await else { return };
    let coll = "edits";
    drop_collection(&s, coll).await;
    let id = s.insert(DB, coll, "{name: 'Ada', address: {city: 'London', zip: 'N1'}, n: 1}").await.unwrap();
    assert!(id.starts_with(r#"{"$oid": ""#), "{id}");
    let read = |s: Arc<MongoSession>| async move {
        let p = s
            .find(FindRequest {
                db: DB.into(),
                collection: "edits".into(),
                filter: String::new(),
                sort: String::new(),
                projection: String::new(),
                skip: 0,
                limit: 10,
            })
            .await
            .unwrap();
        p.docs[0].clone()
    };
    let v1 = read(s.clone()).await;
    // An edit without _id keeps it.
    s.replace(DB, coll, &v1, "{name: 'Ada L.', address: {city: 'London', zip: 'N1'}, n: 2}").await.unwrap();
    let v2 = read(s.clone()).await;
    assert!(v2.starts_with(&format!(r#"{{"_id": {id}, "name": "Ada L.""#)), "{v2}");

    // Saving over the first version: it changed meanwhile.
    let err = s.replace(DB, coll, &v1, "{name: 'lost'}").await.unwrap_err().to_string();
    assert_eq!(err, "The document changed meanwhile: reload it and edit it again");
    // A change of field order inside a nested document is a change too.
    let filter = doc! { "_id": parse_value(&id).unwrap() };
    s.client
        .database(DB)
        .collection::<Document>(coll)
        .update_one(filter.clone(), doc! { "$set": { "address": { "zip": "N1", "city": "London" } } })
        .await
        .unwrap();
    assert!(s.replace(DB, coll, &v2, "{name: 'lost'}").await.is_err());
    let v3 = read(s.clone()).await;
    // The _id can't change.
    let err = s.replace(DB, coll, &v3, "{_id: 5, name: 'x'}").await.unwrap_err().to_string();
    assert!(err.contains("_id"), "{err}");
    s.replace(DB, coll, &v3, &v3.replace("Ada L.", "Ada Lovelace")).await.unwrap();

    s.delete(DB, coll, &id).await.unwrap();
    assert_eq!(s.delete(DB, coll, &id).await.unwrap_err().to_string(), "The document no longer exists");
    assert_eq!(s.replace(DB, coll, &v3, "{}").await.unwrap_err().to_string(), "The document no longer exists");
    // A duplicate _id is the server's error.
    s.insert(DB, coll, "{_id: 1}").await.unwrap();
    let err = s.insert(DB, coll, "{_id: 1}").await.unwrap_err().to_string();
    assert!(err.contains("DuplicateKey") || err.contains("duplicate key"), "{err}");
    assert!(s.insert(DB, coll, "{a: }").await.is_err());
    drop_collection(&s, coll).await;
}

#[tokio::test]
async fn console_runs_mongosh_lines() {
    let Some(s) = open().await else { return };
    run(&s, DB, "db.console.drop()", true).await;
    // `use` moves the next statements and stays for the next run.
    let r = run(
        &s,
        "admin",
        "use rustgrip_test\ndb.console.insertOne({ _id: 1, name: 'one', at: ISODate('2024-05-01') })",
        false,
    )
    .await;
    assert_eq!(r.db, DB);
    assert_eq!(r.entries.len(), 2);
    assert_eq!(json(&r.entries[0]), "switched to db rustgrip_test");
    assert_eq!(r.entries[1].db, DB);
    assert_eq!(json(&r.entries[1]), r#"{"acknowledged": true, "insertedId": 1}"#);
    let r = run(&s, &r.db, "db", false).await;
    assert_eq!(json(&r.entries[0]), DB);

    let many = (2..=130).map(|i| format!("{{_id: {i}, n: NumberLong({i}), even: {}}}", i % 2 == 0)).collect::<Vec<_>>();
    let r = run(&s, DB, &format!("db.console.insertMany([{}])", many.join(", ")), false).await;
    assert!(json(&r.entries[0]).contains(r#""insertedIds": {"0": 2,"#));

    // find: pages of 50 with a cursor for the rest.
    let r = run(&s, DB, "db.console.find({}, {name: 0})\n  .sort({_id: 1})", false).await;
    let Some(Reply::Docs { docs, cursor: Some(cursor) }) = &r.entries[0].reply else { panic!("{r:?}") };
    assert_eq!(docs.len(), 50);
    assert_eq!(docs[0], r#"{"_id": 1, "at": {"$date": "2024-05-01T00:00:00.000Z"}}"#);
    let more = s.more(*cursor).await.unwrap();
    assert_eq!((more.docs.len(), more.more), (50, true));
    let more = s.more(*cursor).await.unwrap();
    assert_eq!((more.docs.len(), more.more), (30, false));
    assert!(s.more(*cursor).await.is_err(), "an exhausted cursor is gone");
    let r = run(&s, DB, "db.console.find({even: true}).sort({_id: -1}).skip(1).limit(2)", false).await;
    let Some(Reply::Docs { docs, cursor: None }) = &r.entries[0].reply else { panic!("{r:?}") };
    assert_eq!(docs.len(), 2);
    assert!(docs[0].starts_with(r#"{"_id": 128,"#), "{}", docs[0]);

    let text = "db.console.countDocuments({ even: true })
db.console.find({even: false}).count()
db.console.estimatedDocumentCount()
db.console.distinct('even')
db.console.updateMany({ _id: { $gt: 120 } }, { $set: { late: true } })
db.console.updateOne({ _id: 999 }, { $set: { x: 1 } }, { upsert: true })
db.console.deleteOne({ _id: 999 })
db.console.findOne({ _id: 2 }, { _id: 0, n: 1 })
db.console.aggregate([{ $match: { late: true } }, { $count: 'n' }])
db.console.createIndex({ n: 1 }, { name: 'by_n' })
db.console.getIndexes()
db.console.dropIndex('by_n')
db.runCommand({ ping: 1 })
db.getCollectionNames()
show collections
show dbs";
    let r = run(&s, DB, text, false).await;
    assert_eq!(r.entries.len(), 16, "{r:?}");
    assert!(r.entries.iter().all(|e| e.error.is_none()), "{r:?}");
    assert_eq!(json(&r.entries[0]), "65");
    assert_eq!(json(&r.entries[1]), "64");
    assert_eq!(json(&r.entries[2]), "130");
    assert_eq!(json(&r.entries[3]), "[false, true]");
    assert!(json(&r.entries[4]).contains(r#""matchedCount": 10, "modifiedCount": 10"#), "{}", json(&r.entries[4]));
    assert!(json(&r.entries[5]).contains(r#""insertedId": 999"#));
    assert!(json(&r.entries[6]).contains(r#""deletedCount": 1"#));
    assert_eq!(json(&r.entries[7]), r#"{"n": {"$numberLong": "2"}}"#);
    let Some(Reply::Docs { docs, .. }) = &r.entries[8].reply else { panic!() };
    assert_eq!(docs[0], r#"{"n": 10}"#);
    assert_eq!(json(&r.entries[9]), "by_n");
    let Some(Reply::Docs { docs, .. }) = &r.entries[10].reply else { panic!() };
    assert_eq!(docs.len(), 2);
    assert!(json(&r.entries[12]).contains(r#""ok": 1.0"#));
    assert!(json(&r.entries[13]).contains("\"console\""));
    assert!(json(&r.entries[14]).lines().any(|l| l == "console"));
    assert!(json(&r.entries[15]).lines().any(|l| l.starts_with("rustgrip_test ")));

    // The run stops at the first error.
    let r = run(&s, DB, "db.console.insertOne({_id: 1})\ndb.console.insertOne({_id: 500})", false).await;
    assert_eq!(r.entries.len(), 1);
    assert!(r.entries[0].error.as_deref().unwrap().contains("E11000"), "{r:?}");
    let r = run(&s, DB, "db.console.find({a: )", false).await;
    assert!(r.entries[0].error.as_deref().unwrap().starts_with("Line 1, column"), "{r:?}");
    let r = run(&s, DB, "db.console.watch()", false).await;
    assert_eq!(r.entries[0].refused, Some(Refusal::ChangeStream));
    run(&s, DB, "db.console.drop()", true).await;
}

#[tokio::test]
async fn dangerous_statements_need_a_confirmation() {
    let Some(s) = open().await else { return };
    let coll = "danger";
    drop_collection(&s, coll).await;
    run(&s, DB, "db.danger.insertMany([{a: 1}, {a: 2}])", false).await;
    let checks = check_text("db.danger.deleteMany({})\ndb.dropDatabase()\ndb.danger.find()");
    assert_eq!(checks[0].check, Some(Check::Confirm { reason: Caution::DeleteAll }));
    assert_eq!(checks[1].check, Some(Check::Confirm { reason: Caution::Drop }));
    assert_eq!(checks[2].check, Some(Check::Run));

    // Not confirmed: nothing is deleted, nothing dropped, the rest runs.
    let r = run(&s, DB, "db.danger.deleteMany({})\ndb.dropDatabase()\ndb.danger.countDocuments()", false).await;
    assert_eq!(r.entries[0].unconfirmed, Some(Caution::DeleteAll));
    assert_eq!(r.entries[1].unconfirmed, Some(Caution::Drop));
    assert_eq!(json(&r.entries[2]), "2");
    let r = run(&s, DB, "db.danger.updateMany({}, {$set: {b: 1}})\ndb.runCommand({drop: 'danger'})", false).await;
    assert_eq!(r.entries[0].unconfirmed, Some(Caution::UpdateAll));
    assert_eq!(r.entries[1].unconfirmed, Some(Caution::Command));
    assert_eq!(s.count(DB, coll, "{b: 1}").await.unwrap(), 0);

    let r = run(&s, DB, "db.danger.deleteMany({})", true).await;
    assert!(json(&r.entries[0]).contains(r#""deletedCount": 2"#), "{}", json(&r.entries[0]));
    let r = run(&s, DB, "db.danger.drop()", true).await;
    assert_eq!(json(&r.entries[0]), "true");
}

#[tokio::test]
async fn stop_kills_the_running_statement() {
    let Some(s) = open().await else { return };
    let coll = "slow";
    drop_collection(&s, coll).await;
    run(
        &s,
        DB,
        &format!("db.slow.insertMany([{}])", (0..40).map(|i| format!("{{i: {i}}}")).collect::<Vec<_>>().join(",")),
        false,
    )
    .await;
    let started = Instant::now();
    let running = {
        let s = s.clone();
        tokio::spawn(async move { run(&s, DB, "db.slow.find({ $where: 'sleep(250) || true' })", false).await })
    };
    tokio::time::sleep(Duration::from_millis(800)).await;
    s.cancel().await;
    let r = running.await.unwrap();
    assert!(r.cancelled, "{r:?}");
    assert!(started.elapsed() < Duration::from_secs(5), "40 × 250 ms would take 10 s");
    assert_eq!(r.entries[0].error.as_deref(), Some("Stopped: the operation was killed on the server"));
    // Nothing of the console's is left running on the server.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let ops = s
        .client
        .database("admin")
        .run_command(doc! { "currentOp": 1, "$ownOps": true, "appName": &s.console_app })
        .await
        .unwrap();
    assert!(ops.get_array("inprog").unwrap().is_empty(), "{ops:?}");
    // The console still works after a Stop.
    let r = run(&s, DB, "db.slow.countDocuments()", false).await;
    assert_eq!(json(&r.entries[0]), "40");
    drop_collection(&s, coll).await;
}

#[tokio::test]
async fn uri_and_credentials() {
    let Ok(addr) = std::env::var("RUSTGRIP_TEST_MONGO") else { return };
    let user = std::env::var("RUSTGRIP_TEST_MONGO_USER").unwrap_or_default();
    // The settings' user and the keychain's password, with a URI.
    let mut c = cfg(&addr);
    c.uri = Some(format!("mongodb://{addr}/{DB}?authSource=admin"));
    c.host = "unused.invalid".into();
    let s = MongoSession::open(&c, password().as_deref(), None).await.unwrap();
    assert!(s.databases().await.unwrap().iter().any(|d| d.name == "admin"));
    if user.is_empty() {
        return;
    }
    // A pasted URI with the password: moved out, and still connects.
    let mut c = cfg(&addr);
    c.user = String::new();
    c.uri = Some(format!("mongodb://{user}:{}@{addr}/?authSource=admin", password().unwrap_or_default()));
    let mut secrets = crate::config::Secrets::default();
    crate::config::take_uri_credentials(&mut c, &mut secrets);
    assert_eq!(c.uri.as_deref(), Some(format!("mongodb://{addr}/?authSource=admin").as_str()));
    assert_eq!(c.user, user);
    MongoSession::open(&c, secrets.password.as_deref(), None).await.unwrap();
    // A wrong password is refused.
    let err = MongoSession::open(&c, Some("wrong"), None).await.err().expect("wrong password").to_string();
    assert!(err.contains("Authentication failed"), "{err}");
    // Nobody listening.
    let err = MongoSession::open(&cfg("127.0.0.1:1"), None, None).await.err().expect("no server").to_string();
    assert!(err.starts_with("Can't reach the MongoDB server"), "{err}");
}

#[tokio::test]
async fn tls_modes_and_client_certificates() {
    let (Ok(addr), Ok(ca)) = (std::env::var("RUSTGRIP_TEST_MONGO_TLS"), std::env::var("RUSTGRIP_TEST_MONGO_CA")) else {
        return;
    };
    let pw = password();
    let pw = pw.as_deref();
    let mut c = cfg(&addr);
    c.ssl_ca = Some(ca.clone());
    for mode in [SslMode::Require, SslMode::VerifyCa, SslMode::VerifyFull] {
        c.ssl_mode = mode;
        let s = MongoSession::open(&c, pw, None).await.unwrap_or_else(|e| panic!("{mode:?}: {e}"));
        assert!(s.version.starts_with("MongoDB "));
        let r = s.run_console("admin".into(), "db.runCommand({ping: 1})".into(), false).await;
        assert!(json(&r.entries[0]).contains(r#""ok": 1.0"#), "the console goes over TLS too");
    }
    c.ssl_mode = SslMode::VerifyFull;
    c.host = "localhost".into();
    MongoSession::open(&c, pw, None).await.unwrap();

    // Without the CA, or with a CA that didn't sign the server's certificate: refused.
    c.ssl_ca = None;
    let err = MongoSession::open(&c, pw, None).await.err().expect("unknown issuer").to_string();
    assert!(err.to_lowercase().contains("certificate"), "{err}");
    let dir = std::path::Path::new(&ca).parent().unwrap();
    let rogue = dir.join("rogue.crt");
    if rogue.exists() {
        c.ssl_ca = Some(rogue.to_string_lossy().into_owned());
        let err = MongoSession::open(&c, pw, None).await.err().expect("wrong CA").to_string();
        assert!(err.to_lowercase().contains("certificate"), "{err}");
    }
    c.ssl_ca = Some(ca.clone());
    // Plain text to a TLS-only server.
    c.ssl_mode = SslMode::Disable;
    assert!(MongoSession::open(&c, pw, None).await.is_err());
    // A URI asking for TLS turns "off" into a verified connection.
    c.uri = Some(format!("mongodb://{addr}/?tls=true"));
    MongoSession::open(&c, pw, None).await.unwrap();
    c.uri = None;

    // A client certificate signed by the server's CA, then one it didn't sign.
    let (cert, key) = (dir.join("client.crt"), dir.join("client.key"));
    if cert.exists() && key.exists() {
        c.ssl_mode = SslMode::VerifyCa;
        c.ssl_cert = Some(cert.to_string_lossy().into_owned());
        c.ssl_key = Some(key.to_string_lossy().into_owned());
        MongoSession::open(&c, pw, None).await.unwrap();
        c.ssl_key = None;
        let err = MongoSession::open(&c, pw, None).await.err().unwrap().to_string();
        assert_eq!(err, "A client certificate needs its private key: choose the client key too");
    }
    let (cert, key) = (dir.join("rogue.crt"), dir.join("rogue.key"));
    if cert.exists() && key.exists() {
        c.ssl_mode = SslMode::VerifyCa;
        c.ssl_cert = Some(cert.to_string_lossy().into_owned());
        c.ssl_key = Some(key.to_string_lossy().into_owned());
        assert!(MongoSession::open(&c, pw, None).await.is_err(), "a certificate of another CA is refused");
    }
}
