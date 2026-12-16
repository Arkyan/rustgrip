//! Tests against real Redis servers, skipped unless their variables are set:
//! - `RUSTGRIP_TEST_REDIS=127.0.0.1:6379`: a server without password;
//! - `RUSTGRIP_TEST_REDIS_TLS=127.0.0.1:6380`: a TLS-only server, with its password in
//!   `RUSTGRIP_TEST_REDIS_TLS_PASSWORD` and its CA in `RUSTGRIP_TEST_REDIS_CA` (a `client.crt` /
//!   `client.key` signed by that CA next to it are used for the client certificate test).
//!
//! They only touch keys under `rustgrip_test:*`, in databases 0 and 15, and delete them after.

use super::*;
use crate::config::{DbKind, SslMode};

fn cfg(addr: &str) -> ConnectionConfig {
    let (host, port) = addr.rsplit_once(':').unwrap_or((addr, "6379"));
    ConnectionConfig {
        id: String::new(),
        name: "redis".into(),
        kind: DbKind::Redis,
        host: host.into(),
        port: port.parse().unwrap(),
        user: String::new(),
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

async fn open() -> Option<RedisSession> {
    let addr = std::env::var("RUSTGRIP_TEST_REDIS").ok()?;
    Some(RedisSession::open(&cfg(&addr), None, None).await.unwrap())
}

fn text(s: &str) -> RBytes {
    RBytes::Text(s.into())
}

async fn cmd(s: &RedisSession, db: i64, args: &[&[u8]]) -> Value {
    let mut c = Cmd::new();
    for a in args {
        c.arg(*a);
    }
    s.query(db, &c).await.unwrap()
}

/// Deletes every key under `prefix` in database `db`.
async fn clean(s: &RedisSession, db: i64, prefix: &str) {
    let mut cursor = "0".to_owned();
    loop {
        let page =
            s.scan(ScanRequest { db, cursor, pattern: format!("{prefix}*"), count: 1000, kind: None }).await.unwrap();
        for k in page.keys {
            s.edit(db, &k.key, Edit::Delete).await.unwrap();
        }
        if page.cursor == "0" {
            break;
        }
        cursor = page.cursor;
    }
}

async fn meta(s: &RedisSession, key: &str) -> KeyMeta {
    s.key_meta(0, &text(key)).await.unwrap()
}

#[tokio::test]
async fn connects_and_lists_databases() {
    let Some(s) = open().await else { return };
    // "Redis 7.4.1" or "Valkey 8.1.13": RUSTGRIP_TEST_REDIS can name either.
    assert!(s.version.starts_with("Redis ") || s.version.starts_with("Valkey "), "{}", s.version);
    let dbs = s.databases().await.unwrap();
    assert_eq!(dbs.len(), 16, "CONFIG GET databases on a default server");
    assert_eq!(dbs.iter().map(|d| d.index).collect::<Vec<_>>(), (0..16).collect::<Vec<_>>());
    let bad = ConnectionConfig { database: Some("x".into()), ..cfg(&std::env::var("RUSTGRIP_TEST_REDIS").unwrap()) };
    assert!(RedisSession::open(&bad, None, None).await.is_err());
}

#[tokio::test]
async fn tls_password_and_client_certificate() {
    let (Ok(addr), Ok(ca)) = (std::env::var("RUSTGRIP_TEST_REDIS_TLS"), std::env::var("RUSTGRIP_TEST_REDIS_CA")) else {
        return;
    };
    let password = std::env::var("RUSTGRIP_TEST_REDIS_TLS_PASSWORD").ok();
    let pw = password.as_deref();
    let mut c = cfg(&addr);
    c.ssl_ca = Some(ca.clone());

    for mode in [SslMode::Require, SslMode::VerifyCa, SslMode::VerifyFull] {
        c.ssl_mode = mode;
        let s = RedisSession::open(&c, pw, None).await.unwrap_or_else(|e| panic!("{mode:?}: {e}"));
        assert!(s.version.starts_with("Redis ") || s.version.starts_with("Valkey "), "{}", s.version);
        let run = s.run_console(0, vec!["PING".into()], false).await;
        assert_eq!(run.entries[0].reply, Some(Reply::Simple { value: "PONG".into() }), "the console goes over TLS too");
    }
    // The certificate names 127.0.0.1 and localhost, not another name.
    c.ssl_mode = SslMode::VerifyFull;
    c.host = "localhost".into();
    RedisSession::open(&c, pw, None).await.unwrap();

    // Without the CA, the public roots don't know the server's certificate.
    c.ssl_ca = None;
    let err = RedisSession::open(&c, pw, None).await.err().expect("unknown issuer").to_string();
    assert!(err.to_lowercase().contains("certificate"), "{err}");
    c.ssl_ca = Some(ca.clone());

    if pw.is_some() {
        let err = RedisSession::open(&c, Some("wrong"), None).await.err().expect("wrong password").to_string();
        assert!(err.contains("WRONGPASS") || err.to_lowercase().contains("auth"), "{err}");
        assert!(RedisSession::open(&c, None, None).await.is_err(), "no password");
    }
    // Plain text to a TLS port: the server doesn't answer like Redis.
    c.ssl_mode = SslMode::Disable;
    assert!(RedisSession::open(&c, pw, None).await.is_err());

    // A client certificate signed by the same CA.
    let dir = std::path::Path::new(&ca).parent().unwrap();
    let (cert, key) = (dir.join("client.crt"), dir.join("client.key"));
    if cert.exists() && key.exists() {
        c.ssl_mode = SslMode::VerifyCa;
        c.ssl_cert = Some(cert.to_string_lossy().into_owned());
        c.ssl_key = Some(key.to_string_lossy().into_owned());
        RedisSession::open(&c, pw, None).await.unwrap();
        c.ssl_key = None;
        let err = RedisSession::open(&c, pw, None).await.err().unwrap().to_string();
        assert_eq!(err, "A client certificate needs its private key: choose the client key too");
    }
    // One the server's CA didn't sign (when the folder has one, rogue.crt / rogue.key).
    let (cert, key) = (dir.join("rogue.crt"), dir.join("rogue.key"));
    if cert.exists() && key.exists() {
        c.ssl_mode = SslMode::VerifyCa;
        c.ssl_cert = Some(cert.to_string_lossy().into_owned());
        c.ssl_key = Some(key.to_string_lossy().into_owned());
        let err = RedisSession::open(&c, pw, None).await.err().expect("rogue certificate").to_string();
        assert!(err.starts_with("The server rejected the client certificate"), "{err}");
    }
}

#[tokio::test]
async fn scan_pages_return_each_key_once() {
    let Some(s) = open().await else { return };
    let prefix = "rustgrip_test:scan:";
    clean(&s, 0, prefix).await;
    let mut p = redis::pipe();
    for i in 0..3000 {
        p.cmd("SET").arg(format!("{prefix}{i}")).arg(i);
    }
    p.cmd("HSET").arg(format!("{prefix}hash")).arg("f").arg("v");
    p.cmd("PEXPIRE").arg(format!("{prefix}7")).arg(600_000);
    s.pipeline(0, &p).await.unwrap();

    let mut seen = Vec::new();
    let mut cursor = "0".to_owned();
    let mut pages = 0;
    loop {
        let page =
            s.scan(ScanRequest { db: 0, cursor, pattern: format!("{prefix}*"), count: 200, kind: None }).await.unwrap();
        pages += 1;
        for k in &page.keys {
            let RBytes::Text(name) = &k.key else { panic!("text key") };
            assert!(name.starts_with(prefix), "{name} doesn't match the pattern");
            let expect = if name.ends_with("hash") { "hash" } else { "string" };
            assert_eq!(k.kind, expect);
            assert_eq!(k.ttl_ms > 0, name.as_str() == "rustgrip_test:scan:7", "{name}: {}", k.ttl_ms);
            assert!(k.memory.is_some_and(|m| m > 0), "MEMORY USAGE on a default server");
        }
        seen.extend(page.keys.into_iter().map(|k| k.key));
        if page.cursor == "0" {
            break;
        }
        cursor = page.cursor;
    }
    assert!(pages > 1, "paged");
    let unique: HashSet<_> = seen.iter().cloned().collect();
    assert_eq!(unique.len(), 3001);
    assert_eq!(seen.len(), 3001, "each key once");

    // SCAN TYPE, and a pattern matching a single key.
    let page = s
        .scan(ScanRequest {
            db: 0,
            cursor: "0".into(),
            pattern: format!("{prefix}*"),
            count: 5000,
            kind: Some("hash".into()),
        })
        .await
        .unwrap();
    assert_eq!(page.keys.len(), 1);
    let mut found = Vec::new();
    let mut cursor = "0".to_owned();
    loop {
        let page = s
            .scan(ScanRequest { db: 0, cursor, pattern: format!("{prefix}2999"), count: 50, kind: None })
            .await
            .unwrap();
        found.extend(page.keys);
        if page.cursor == "0" {
            break;
        }
        cursor = page.cursor;
    }
    assert_eq!(found.len(), 1);
    clean(&s, 0, prefix).await;
}

#[tokio::test]
async fn reads_each_type_by_pages() {
    let Some(s) = open().await else { return };
    let prefix = "rustgrip_test:read:";
    clean(&s, 0, prefix).await;
    let k = |name: &str| format!("{prefix}{name}");
    let mut p = redis::pipe();
    p.cmd("SET").arg(k("str")).arg("é".repeat(1000));
    for i in 0..250 {
        p.cmd("HSET").arg(k("hash")).arg(format!("f{i}")).arg(i);
        p.cmd("RPUSH").arg(k("list")).arg(format!("item{i}"));
        p.cmd("SADD").arg(k("set")).arg(format!("m{i}"));
        p.cmd("ZADD").arg(k("zset")).arg(i).arg(format!("z{i}"));
    }
    for i in 0..120 {
        p.cmd("XADD").arg(k("stream")).arg("*").arg("n").arg(i);
    }
    s.pipeline(0, &p).await.unwrap();

    // String: the start only, cut on a character boundary.
    let page = s.read(0, &text(&k("str")), ReadRequest::String { max_bytes: 101 }).await.unwrap();
    let ReadPage::String { value: RBytes::Text(v), size, truncated } = page else { panic!() };
    assert_eq!((v.chars().count(), size, truncated), (50, 2000, true));
    let m = meta(&s, &k("str")).await;
    assert_eq!((m.kind.as_str(), m.length, m.encoding.as_deref()), ("string", Some(2000), Some("raw")));

    // Hash and set: SCAN-like, until the cursor comes back to 0.
    let mut fields = HashSet::new();
    let mut cursor = "0".to_owned();
    loop {
        let ReadPage::Hash { cursor: next, entries } = s
            .read(0, &text(&k("hash")), ReadRequest::Hash { cursor, pattern: String::new(), count: 40 })
            .await
            .unwrap()
        else {
            panic!()
        };
        fields.extend(entries.into_iter().map(|(f, _)| f));
        if next == "0" {
            break;
        }
        cursor = next;
    }
    assert_eq!(fields.len(), 250);
    let ReadPage::Hash { entries, .. } = s
        .read(0, &text(&k("hash")), ReadRequest::Hash { cursor: "0".into(), pattern: "f24?".into(), count: 1000 })
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(entries.len(), 10, "f240..f249");
    let ReadPage::Set { members, .. } = s
        .read(0, &text(&k("set")), ReadRequest::Set { cursor: "0".into(), pattern: String::new(), count: 1000 })
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(members.len(), 250);

    // List and sorted set: by index / rank.
    let ReadPage::List { start, items } =
        s.read(0, &text(&k("list")), ReadRequest::List { start: 200, count: 100 }).await.unwrap()
    else {
        panic!()
    };
    assert_eq!((start, items.len(), &items[0]), (200, 50, &text("item200")));
    let ReadPage::Zset { entries, .. } =
        s.read(0, &text(&k("zset")), ReadRequest::Zset { start: 10, count: 5 }).await.unwrap()
    else {
        panic!()
    };
    assert_eq!(entries[0], (text("z10"), "10".to_owned()));
    assert_eq!(entries.len(), 5);

    // Stream: pages after the last id seen.
    let mut ids = Vec::new();
    let mut after = None;
    loop {
        let ReadPage::Stream { entries } =
            s.read(0, &text(&k("stream")), ReadRequest::Stream { after: after.clone(), count: 50 }).await.unwrap()
        else {
            panic!()
        };
        if entries.is_empty() {
            break;
        }
        after = entries.last().map(|e| e.id.clone());
        assert_eq!(entries[0].fields[0].0, text("n"));
        ids.extend(entries.into_iter().map(|e| e.id));
    }
    assert_eq!(ids.len(), 120);
    for (kind, len) in [("hash", 250), ("list", 250), ("set", 250), ("zset", 250), ("stream", 120)] {
        let m = meta(&s, &k(kind)).await;
        assert_eq!((m.kind.as_str(), m.length), (kind, Some(len)));
        assert!(m.encoding.is_some());
    }
    clean(&s, 0, prefix).await;
}

#[tokio::test]
async fn every_edit() {
    let Some(s) = open().await else { return };
    let prefix = "rustgrip_test:edit:";
    clean(&s, 0, prefix).await;
    let key = |name: &str| text(&format!("{prefix}{name}"));
    let new = |name: &str, kind: &str, field: Option<&str>, value: &str| NewKey {
        key: key(name),
        kind: kind.into(),
        field: field.map(text),
        value: text(value),
        score: None,
        ttl_ms: None,
    };

    // Create one key of each type; a taken name is refused.
    s.create(0, new("s", "string", None, "v1")).await.unwrap();
    s.create(0, new("h", "hash", Some("f1"), "v1")).await.unwrap();
    s.create(0, new("l", "list", None, "a")).await.unwrap();
    s.create(0, new("set", "set", None, "m1")).await.unwrap();
    s.create(0, NewKey { score: Some("1.5".into()), ..new("z", "zset", None, "m1") }).await.unwrap();
    s.create(0, new("x", "stream", Some("f"), "v")).await.unwrap();
    s.create(0, NewKey { ttl_ms: Some(60_000), ..new("ttl", "string", None, "v") }).await.unwrap();
    let err = s.create(0, new("h", "string", None, "v")).await.unwrap_err().to_string();
    assert_eq!(err, "A key named \"rustgrip_test:edit:h\" already exists");
    assert!(meta(&s, "rustgrip_test:edit:ttl").await.ttl_ms > 0);
    assert!(s.create(0, NewKey { score: Some("abc".into()), ..new("z2", "zset", None, "m") }).await.is_err());

    // String: the TTL stays.
    s.edit(0, &key("ttl"), Edit::SetString { value: text("v2") }).await.unwrap();
    assert!(meta(&s, "rustgrip_test:edit:ttl").await.ttl_ms > 0, "KEEPTTL");
    s.edit(0, &key("s"), Edit::SetString { value: text("v2") }).await.unwrap();
    assert_eq!(cmd(&s, 0, &[b"GET", b"rustgrip_test:edit:s"]).await, Value::BulkString(b"v2".to_vec()));
    // The wrong type is refused instead of replacing the key.
    let err = s.edit(0, &key("h"), Edit::SetString { value: text("x") }).await.unwrap_err().to_string();
    assert_eq!(err, "The key is now a hash, not a string");
    let err =
        s.edit(0, &key("gone"), Edit::HashSet { field: text("f"), value: text("v") }).await.unwrap_err().to_string();
    assert_eq!(err, "The key no longer exists");

    // Hash
    s.edit(0, &key("h"), Edit::HashSet { field: text("f2"), value: text("v2") }).await.unwrap();
    s.edit(0, &key("h"), Edit::HashSet { field: text("f1"), value: text("changed") }).await.unwrap();
    s.edit(0, &key("h"), Edit::HashDelete { field: text("f2") }).await.unwrap();
    assert_eq!(meta(&s, "rustgrip_test:edit:h").await.length, Some(1));
    assert_eq!(cmd(&s, 0, &[b"HGET", b"rustgrip_test:edit:h", b"f1"]).await, Value::BulkString(b"changed".to_vec()));

    // List: push at both ends, set and remove by index (checked against the value shown).
    s.edit(0, &key("l"), Edit::ListPush { value: text("b"), head: false }).await.unwrap();
    s.edit(0, &key("l"), Edit::ListPush { value: text("first"), head: true }).await.unwrap();
    s.edit(0, &key("l"), Edit::ListPush { value: text("b"), head: false }).await.unwrap();
    // first a b b
    s.edit(0, &key("l"), Edit::ListSet { index: 1, value: text("A"), expected: text("a") }).await.unwrap();
    let err =
        s.edit(0, &key("l"), Edit::ListSet { index: 1, value: text("x"), expected: text("a") }).await.unwrap_err();
    assert_eq!(err.to_string(), "The list changed meanwhile: refresh it and try again");
    s.edit(0, &key("l"), Edit::ListRemove { index: 3, expected: text("b") }).await.unwrap();
    let ReadPage::List { items, .. } = s.read(0, &key("l"), ReadRequest::List { start: 0, count: 10 }).await.unwrap()
    else {
        panic!()
    };
    assert_eq!(items, [text("first"), text("A"), text("b")], "only the element at that index went");

    // Set
    s.edit(0, &key("set"), Edit::SetAdd { member: text("m2") }).await.unwrap();
    s.edit(0, &key("set"), Edit::SetRemove { member: text("m1") }).await.unwrap();
    assert_eq!(
        cmd(&s, 0, &[b"SMEMBERS", b"rustgrip_test:edit:set"]).await,
        Value::Array(vec![Value::BulkString(b"m2".to_vec())])
    );

    // Sorted set: add, change a score, remove.
    s.edit(0, &key("z"), Edit::ZsetAdd { member: text("m2"), score: "-inf".into() }).await.unwrap();
    s.edit(0, &key("z"), Edit::ZsetAdd { member: text("m1"), score: "42".into() }).await.unwrap();
    assert_eq!(cmd(&s, 0, &[b"ZSCORE", b"rustgrip_test:edit:z", b"m1"]).await, Value::BulkString(b"42".to_vec()));
    s.edit(0, &key("z"), Edit::ZsetRemove { member: text("m2") }).await.unwrap();
    assert_eq!(meta(&s, "rustgrip_test:edit:z").await.length, Some(1));
    assert!(s.edit(0, &key("z"), Edit::ZsetAdd { member: text("m"), score: "x".into() }).await.is_err());

    // Stream: add with an id, delete it.
    s.edit(0, &key("x"), Edit::StreamAdd { id: Some("99999999999999-1".into()), fields: vec![(text("a"), text("1"))] })
        .await
        .unwrap();
    assert_eq!(meta(&s, "rustgrip_test:edit:x").await.length, Some(2));
    s.edit(0, &key("x"), Edit::StreamDelete { id: "99999999999999-1".into() }).await.unwrap();
    assert_eq!(meta(&s, "rustgrip_test:edit:x").await.length, Some(1));
    assert!(s.edit(0, &key("x"), Edit::StreamAdd { id: None, fields: vec![] }).await.is_err());

    // TTL: set, then persist.
    s.edit(0, &key("s"), Edit::Expire { ttl_ms: Some(120_000) }).await.unwrap();
    let ttl = meta(&s, "rustgrip_test:edit:s").await.ttl_ms;
    assert!((100_000..=120_000).contains(&ttl), "{ttl}");
    s.edit(0, &key("s"), Edit::Expire { ttl_ms: None }).await.unwrap();
    assert_eq!(meta(&s, "rustgrip_test:edit:s").await.ttl_ms, -1);
    assert!(s.edit(0, &key("gone"), Edit::Expire { ttl_ms: Some(1000) }).await.is_err());

    // Rename never overwrites.
    let err = s.edit(0, &key("s"), Edit::Rename { to: key("h") }).await.unwrap_err().to_string();
    assert_eq!(err, "A key named \"rustgrip_test:edit:h\" already exists");
    assert_eq!(meta(&s, "rustgrip_test:edit:h").await.kind, "hash", "the other key is untouched");
    s.edit(0, &key("s"), Edit::Rename { to: key("renamed") }).await.unwrap();
    assert!(!meta(&s, "rustgrip_test:edit:s").await.exists);
    assert_eq!(meta(&s, "rustgrip_test:edit:renamed").await.kind, "string");

    // Delete
    s.edit(0, &key("renamed"), Edit::Delete).await.unwrap();
    assert!(!meta(&s, "rustgrip_test:edit:renamed").await.exists);
    clean(&s, 0, prefix).await;
}

#[tokio::test]
async fn binary_values_round_trip_byte_exact() {
    let Some(s) = open().await else { return };
    let prefix = "rustgrip_test:bin:";
    clean(&s, 0, prefix).await;
    let all: Vec<u8> = (0..=255).collect();
    let mut name = prefix.as_bytes().to_vec();
    name.extend([0xff, 0x00, 0xfe]);
    let key = RBytes::new(name.clone());
    assert!(matches!(key, RBytes::Base64(_)), "a non-UTF-8 key travels as base64");

    s.create(
        0,
        NewKey {
            key: key.clone(),
            kind: "string".into(),
            field: None,
            value: RBytes::new(all.clone()),
            score: None,
            ttl_ms: None,
        },
    )
    .await
    .unwrap();
    let raw = cmd(&s, 0, &[b"GET", &name]).await;
    assert_eq!(raw, Value::BulkString(all.clone()), "stored byte for byte");
    let ReadPage::String { value, size, truncated } =
        s.read(0, &key, ReadRequest::String { max_bytes: 1 << 20 }).await.unwrap()
    else {
        panic!()
    };
    assert_eq!((value.to_bytes().unwrap(), size, truncated), (all.clone(), 256, false));

    // The key comes back from SCAN as the same bytes, and edits through it reach the same key.
    let page = s
        .scan(ScanRequest { db: 0, cursor: "0".into(), pattern: format!("{prefix}*"), count: 100, kind: None })
        .await
        .unwrap();
    let mut cursor = page.cursor;
    let mut keys = page.keys;
    while cursor != "0" {
        let more =
            s.scan(ScanRequest { db: 0, cursor, pattern: format!("{prefix}*"), count: 100, kind: None }).await.unwrap();
        keys.extend(more.keys);
        cursor = more.cursor;
    }
    assert_eq!(keys.len(), 1);
    assert_eq!(keys[0].key.to_bytes().unwrap(), name);

    // A binary set member, removed with the bytes it was read as.
    let set = RBytes::Text(format!("{prefix}set"));
    let member = vec![0x80u8, 0x81, 0x00];
    s.create(
        0,
        NewKey {
            key: set.clone(),
            kind: "set".into(),
            field: None,
            value: RBytes::new(member.clone()),
            score: None,
            ttl_ms: None,
        },
    )
    .await
    .unwrap();
    s.edit(0, &set, Edit::SetAdd { member: text("text") }).await.unwrap();
    let ReadPage::Set { members, .. } =
        s.read(0, &set, ReadRequest::Set { cursor: "0".into(), pattern: String::new(), count: 10 }).await.unwrap()
    else {
        panic!()
    };
    let binary = members.into_iter().find(|m| matches!(m, RBytes::Base64(_))).unwrap();
    assert_eq!(binary.to_bytes().unwrap(), member);
    s.edit(0, &set, Edit::SetRemove { member: binary }).await.unwrap();
    assert_eq!(meta(&s, &format!("{prefix}set")).await.length, Some(1));

    // The console sends \xHH escapes as bytes and shows binary replies as base64.
    let run = s.run_console(0, vec![format!(r#"SET {prefix}c "\x00\xff""#), format!("GET {prefix}c")], false).await;
    assert_eq!(
        run.entries[1].reply,
        Some(Reply::Bulk { value: RBytes::new(vec![0, 0xff]), size: 2, truncated: false })
    );
    s.edit(0, &key, Edit::Delete).await.unwrap();
    clean(&s, 0, prefix).await;
}

#[tokio::test]
async fn console_keeps_its_session() {
    let Some(s) = open().await else { return };
    let key = "rustgrip_test:console";
    let lines = |l: &[&str]| l.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    let reply = |run: &ConsoleRun, i: usize| run.entries[i].reply.clone().unwrap();

    // SELECT sticks for the next commands and is reported back.
    let run =
        s.run_console(0, lines(&["SELECT 15", &format!("SET {key} 1"), "CLIENT SETNAME rustgrip_test"]), false).await;
    assert_eq!(run.db, 15);
    assert!(run.entries.iter().all(|e| e.error.is_none()), "{:?}", run.entries);
    let run = s.run_console(15, lines(&[&format!("GET {key}"), "CLIENT GETNAME"]), false).await;
    assert_eq!(reply(&run, 0), Reply::Bulk { value: text("1"), size: 1, truncated: false });
    assert_eq!(reply(&run, 1), Reply::Bulk { value: text("rustgrip_test"), size: 13, truncated: false });
    // The key isn't in database 0.
    assert!(!meta(&s, key).await.exists);

    // MULTI / EXEC across runs.
    let run = s.run_console(15, lines(&["MULTI"]), false).await;
    assert!(run.multi);
    let run = s.run_console(15, lines(&[&format!("INCR {key}"), &format!("INCR {key}")]), false).await;
    assert_eq!(reply(&run, 0), Reply::Simple { value: "QUEUED".into() });
    let run = s.run_console(15, lines(&["EXEC"]), false).await;
    assert!(!run.multi);
    assert_eq!(
        reply(&run, 0),
        Reply::Array { items: vec![Reply::Int { value: "2".into() }, Reply::Int { value: "3".into() }], more: 0 }
    );

    // RESP3: a map reply; a server error is a reply, not a failure.
    let run = s.run_console(15, lines(&["HELLO", &format!("HGETALL {key}"), "NOSUCHCOMMAND"]), false).await;
    assert!(matches!(reply(&run, 0), Reply::Map { .. }), "{:?}", reply(&run, 0));
    let Reply::Error { message } = reply(&run, 1) else { panic!() };
    assert!(message.starts_with("WRONGTYPE"), "{message}");
    assert!(matches!(reply(&run, 2), Reply::Error { .. }));

    // Back to the tab's database 0.
    let run = s.run_console(0, lines(&[&format!("EXISTS {key}")]), false).await;
    assert_eq!((run.db, reply(&run, 0)), (0, Reply::Int { value: "0".into() }));
    let run = s.run_console(15, lines(&[&format!("DEL {key}")]), false).await;
    assert_eq!(reply(&run, 0), Reply::Int { value: "1".into() });
    assert!(s.run_console(0, lines(&["SET k \"open"]), false).await.entries[0].error.is_some());
}

#[tokio::test]
async fn console_refuses_and_asks() {
    let Some(s) = open().await else { return };
    let key = "rustgrip_test:refused";
    cmd(&s, 0, &[b"SET", key.as_bytes(), b"kept"]).await;
    let run = s
        .run_console(
            0,
            vec![
                "SUBSCRIBE news".into(),
                "MONITOR".into(),
                "BLPOP rustgrip_test:q 0".into(),
                "FLUSHDB".into(),
                "KEYS *".into(),
            ],
            false,
        )
        .await;
    let e = &run.entries;
    assert_eq!(e[0].refused, Some(Refusal::Subscribe));
    assert_eq!(e[1].refused, Some(Refusal::Stream));
    assert_eq!(e[2].refused, Some(Refusal::BlockForever));
    assert_eq!(e[3].unconfirmed, Some(Caution::Dangerous));
    assert_eq!(e[4].unconfirmed, Some(Caution::Keys));
    assert!(e.iter().all(|x| x.reply.is_none()), "nothing was sent");
    assert!(meta(&s, key).await.exists, "FLUSHDB didn't run");
    // Confirmed, a dangerous command runs (KEYS on a pattern of one key here).
    let run = s.run_console(0, vec![format!("KEYS {key}")], true).await;
    assert_eq!(
        run.entries[0].reply,
        Some(Reply::Array {
            items: vec![Reply::Bulk { value: text(key), size: key.len(), truncated: false }],
            more: 0
        })
    );
    cmd(&s, 0, &[b"DEL", key.as_bytes()]).await;
}

#[tokio::test]
async fn stop_drops_the_console_connection() {
    let Some(s) = open().await else { return };
    let s = Arc::new(s);
    let runner = s.clone();
    let started = Instant::now();
    let task = tokio::spawn(async move {
        runner.run_console(0, vec!["BLPOP rustgrip_test:never 30".into(), "PING".into()], false).await
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    s.cancel();
    let run = task.await.unwrap();
    assert!(run.cancelled);
    assert!(started.elapsed() < Duration::from_secs(5), "stopped right away");
    assert_eq!(run.entries.len(), 1, "the lines after it don't run");
    assert!(run.entries[0].error.as_deref().unwrap().starts_with("Stopped"));
    // The next command reconnects.
    let run = s.run_console(0, vec!["PING".into()], false).await;
    assert_eq!(run.entries[0].reply, Some(Reply::Simple { value: "PONG".into() }));
}
