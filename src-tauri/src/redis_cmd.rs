//! The pure parts of the Redis console and key browser: splitting a command line the way
//! redis-cli does, which commands the console refuses or asks about, and Redis replies
//! turned into values the frontend can show (binary data included).

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use redis::Value;
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};

/// A Redis string (key, value, member...) on its way to or from the frontend. Redis strings
/// are bytes: valid UTF-8 travels as text, anything else as base64, so a binary value comes
/// back byte for byte when it's written again (a lossy conversion would corrupt it).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RBytes {
    Text(String),
    Base64(String),
}

impl RBytes {
    pub fn new(bytes: Vec<u8>) -> Self {
        match String::from_utf8(bytes) {
            Ok(s) => RBytes::Text(s),
            Err(e) => RBytes::Base64(B64.encode(e.as_bytes())),
        }
    }

    pub fn to_bytes(&self) -> Result<Vec<u8>> {
        match self {
            RBytes::Text(s) => Ok(s.as_bytes().to_vec()),
            RBytes::Base64(b) => B64.decode(b).map_err(|_| Error::msg("Invalid base64 value")),
        }
    }
}

// ---- command lines ---------------------------------------------------------

/// Splits a console line into arguments with redis-cli's rules (`sdssplitargs`): spaces separate
/// arguments; in "double quotes" `\n \r \t \b \a \\ \"` and `\xHH` are escapes (any other `\c`
/// is `c`); in 'single quotes' only `\'` is. A closing quote must end the argument.
/// `#` starting a line makes it a comment (an empty command).
pub fn split_line(line: &str) -> Result<Vec<Vec<u8>>> {
    let b = line.as_bytes();
    let mut args = Vec::new();
    let mut i = 0;
    let unbalanced = || Error::msg("Unbalanced quotes in the command");
    loop {
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= b.len() || (args.is_empty() && b[i] == b'#') {
            return Ok(args);
        }
        let mut cur = Vec::new();
        loop {
            match b.get(i) {
                None => break,
                Some(c) if c.is_ascii_whitespace() => break,
                Some(b'"') => {
                    i += 1;
                    loop {
                        match b.get(i) {
                            None => return Err(unbalanced()),
                            Some(b'\\') if b.get(i + 1) == Some(&b'x') => {
                                match (b.get(i + 2).and_then(hex), b.get(i + 3).and_then(hex)) {
                                    (Some(h), Some(l)) => {
                                        cur.push(h << 4 | l);
                                        i += 4;
                                    }
                                    _ => {
                                        cur.push(b'x');
                                        i += 2;
                                    }
                                }
                            }
                            Some(b'\\') if i + 1 < b.len() => {
                                cur.push(match b[i + 1] {
                                    b'n' => b'\n',
                                    b'r' => b'\r',
                                    b't' => b'\t',
                                    b'b' => 8,
                                    b'a' => 7,
                                    c => c,
                                });
                                i += 2;
                            }
                            Some(b'"') => {
                                i += 1;
                                if b.get(i).is_some_and(|c| !c.is_ascii_whitespace()) {
                                    return Err(unbalanced());
                                }
                                break;
                            }
                            Some(&c) => {
                                cur.push(c);
                                i += 1;
                            }
                        }
                    }
                }
                Some(b'\'') => {
                    i += 1;
                    loop {
                        match b.get(i) {
                            None => return Err(unbalanced()),
                            Some(b'\\') if b.get(i + 1) == Some(&b'\'') => {
                                cur.push(b'\'');
                                i += 2;
                            }
                            Some(b'\'') => {
                                i += 1;
                                if b.get(i).is_some_and(|c| !c.is_ascii_whitespace()) {
                                    return Err(unbalanced());
                                }
                                break;
                            }
                            Some(&c) => {
                                cur.push(c);
                                i += 1;
                            }
                        }
                    }
                }
                Some(&c) => {
                    cur.push(c);
                    i += 1;
                }
            }
        }
        args.push(cur);
    }
}

fn hex(c: &u8) -> Option<u8> {
    (*c as char).to_digit(16).map(|d| d as u8)
}

// ---- safety ----------------------------------------------------------------

/// What the console does with a command before sending it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Check {
    Run,
    /// Never sent. `reason` names why, for the frontend's message.
    Refuse {
        reason: Refusal,
    },
    /// Sent only once the user confirmed it.
    Confirm {
        reason: Caution,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Refusal {
    /// SUBSCRIBE and friends turn the connection into a message stream.
    Subscribe,
    /// MONITOR, SYNC / PSYNC: an endless stream as well.
    Stream,
    /// A blocking command waiting forever (timeout 0, BLOCK 0, WAIT ... 0).
    BlockForever,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Caution {
    /// Deletes data in bulk, stops the server or changes its configuration.
    Dangerous,
    /// KEYS: walks every key while the server does nothing else.
    Keys,
}

/// The command's name (upper case) and, for container commands, its subcommand.
fn name_of(args: &[Vec<u8>]) -> (String, String) {
    let up = |i: usize| args.get(i).map(|a| String::from_utf8_lossy(a).to_ascii_uppercase()).unwrap_or_default();
    (up(0), up(1))
}

/// A timeout argument that means "wait forever": 0 (or a negative / unreadable one, which the
/// server rejects anyway, is left to it).
fn forever(arg: Option<&Vec<u8>>) -> bool {
    arg.and_then(|a| std::str::from_utf8(a).ok()).and_then(|s| s.trim().parse::<f64>().ok()) == Some(0.0)
}

pub fn classify(args: &[Vec<u8>]) -> Check {
    let (cmd, sub) = name_of(args);
    let refuse = |reason| Check::Refuse { reason };
    let confirm = |reason| Check::Confirm { reason };
    match cmd.as_str() {
        "SUBSCRIBE" | "PSUBSCRIBE" | "SSUBSCRIBE" => refuse(Refusal::Subscribe),
        "MONITOR" | "SYNC" | "PSYNC" => refuse(Refusal::Stream),
        // The timeout is the last argument...
        "BLPOP" | "BRPOP" | "BRPOPLPUSH" | "BLMOVE" | "BZPOPMIN" | "BZPOPMAX" | "WAIT" | "WAITAOF"
            if args.len() > 1 && forever(args.last()) =>
        {
            refuse(Refusal::BlockForever)
        }
        // ...or the first one.
        "BLMPOP" | "BZMPOP" if forever(args.get(1)) => refuse(Refusal::BlockForever),
        "XREAD" | "XREADGROUP" => {
            let block = args.iter().position(|a| a.eq_ignore_ascii_case(b"BLOCK"));
            match block {
                Some(i) if forever(args.get(i + 1)) => refuse(Refusal::BlockForever),
                _ => Check::Run,
            }
        }
        "FLUSHALL" | "FLUSHDB" | "SHUTDOWN" | "DEBUG" | "SWAPDB" | "REPLICAOF" | "SLAVEOF" | "FAILOVER" => {
            confirm(Caution::Dangerous)
        }
        "CONFIG" if matches!(sub.as_str(), "SET" | "REWRITE") => confirm(Caution::Dangerous),
        "SCRIPT" | "FUNCTION" if sub == "FLUSH" => confirm(Caution::Dangerous),
        "FUNCTION" if sub == "DELETE" || sub == "RESTORE" => confirm(Caution::Dangerous),
        "CLUSTER" if !CLUSTER_READS.contains(&sub.as_str()) => confirm(Caution::Dangerous),
        "KEYS" => confirm(Caution::Keys),
        _ => Check::Run,
    }
}

/// CLUSTER subcommands that only read: the others change the cluster and are confirmed.
const CLUSTER_READS: [&str; 14] = [
    "INFO",
    "NODES",
    "SLOTS",
    "SHARDS",
    "KEYSLOT",
    "COUNTKEYSINSLOT",
    "GETKEYSINSLOT",
    "MYID",
    "MYSHARDID",
    "LINKS",
    "REPLICAS",
    "SLAVES",
    "COUNT-FAILURE-REPORTS",
    "HELP",
];

// ---- replies ---------------------------------------------------------------

/// A Redis reply as the console shows it. Integers travel as text (they can pass 2^53).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Reply {
    Nil,
    Int {
        value: String,
    },
    /// Simple string (`+OK`, `+PONG`...).
    Simple {
        value: String,
    },
    /// Bulk string. `size` is its length in bytes; `truncated`: only the start is in `value`.
    Bulk {
        value: RBytes,
        size: usize,
        truncated: bool,
    },
    /// `more`: elements left out because the reply was too large to show whole.
    Array {
        items: Vec<Reply>,
        more: usize,
    },
    Set {
        items: Vec<Reply>,
        more: usize,
    },
    Map {
        entries: Vec<(Reply, Reply)>,
        more: usize,
    },
    Double {
        value: String,
    },
    Bool {
        value: bool,
    },
    Verbatim {
        format: String,
        text: String,
    },
    BigNumber {
        value: String,
    },
    Push {
        kind: String,
        items: Vec<Reply>,
    },
    Error {
        message: String,
    },
}

/// How much of one reply the console keeps: enough to read, not enough to freeze the window
/// (`LRANGE big 0 -1` can return millions of elements).
#[derive(Debug, Clone, Copy)]
pub struct Budget {
    pub elements: usize,
    pub bytes: usize,
    /// Longest bulk string shown whole.
    pub bulk: usize,
}

impl Default for Budget {
    fn default() -> Self {
        Budget { elements: 10_000, bytes: 8 << 20, bulk: 512 << 10 }
    }
}

pub fn server_error(e: &redis::ServerError) -> String {
    match e.details() {
        Some(d) => format!("{} {d}", e.code()),
        None => e.code().to_owned(),
    }
}

pub fn to_reply(v: Value, budget: &mut Budget) -> Reply {
    match v {
        Value::Nil => Reply::Nil,
        Value::Int(i) => Reply::Int { value: i.to_string() },
        Value::Okay => Reply::Simple { value: "OK".into() },
        Value::SimpleString(s) => Reply::Simple { value: s },
        Value::BulkString(mut b) => {
            let size = b.len();
            let keep = size.min(budget.bulk).min(budget.bytes);
            let truncated = keep < size;
            if truncated {
                b.truncate(keep);
                trim_partial_utf8(&mut b);
            }
            budget.bytes -= b.len();
            Reply::Bulk { value: RBytes::new(b), size, truncated }
        }
        Value::Array(items) => {
            let (items, more) = to_replies(items, budget);
            Reply::Array { items, more }
        }
        Value::Set(items) => {
            let (items, more) = to_replies(items, budget);
            Reply::Set { items, more }
        }
        Value::Map(pairs) => {
            let total = pairs.len();
            let mut entries = Vec::new();
            for (k, v) in pairs {
                if budget.elements == 0 {
                    break;
                }
                budget.elements -= 1;
                entries.push((to_reply(k, budget), to_reply(v, budget)));
            }
            let more = total - entries.len();
            Reply::Map { entries, more }
        }
        Value::Attribute { data, .. } => to_reply(*data, budget),
        Value::Double(d) => Reply::Double { value: format_double(d) },
        Value::Boolean(b) => Reply::Bool { value: b },
        Value::VerbatimString { format, text } => Reply::Verbatim { format: format.to_string(), text },
        // Without the num-bigint feature, the digits as they came.
        Value::BigNumber(n) => Reply::BigNumber { value: String::from_utf8_lossy(&n).into_owned() },
        Value::Push { kind, data } => {
            let (items, _) = to_replies(data, budget);
            Reply::Push { kind: kind.to_string(), items }
        }
        Value::ServerError(e) => Reply::Error { message: server_error(&e) },
        // A reply type newer than this code: shown as the client library describes it.
        other => Reply::Simple { value: format!("{other:?}") },
    }
}

/// Drops a UTF-8 character cut in two at the end of a truncated value, so the text before it
/// still travels as text (not base64).
pub fn trim_partial_utf8(b: &mut Vec<u8>) {
    if let Err(e) = std::str::from_utf8(b)
        && e.error_len().is_none()
    {
        b.truncate(e.valid_up_to());
    }
}

fn to_replies(values: Vec<Value>, budget: &mut Budget) -> (Vec<Reply>, usize) {
    let total = values.len();
    let mut out = Vec::new();
    for v in values {
        if budget.elements == 0 {
            break;
        }
        budget.elements -= 1;
        out.push(to_reply(v, budget));
    }
    let more = total - out.len();
    (out, more)
}

fn format_double(d: f64) -> String {
    if d.is_infinite() { if d > 0.0 { "inf".into() } else { "-inf".into() } } else { d.to_string() }
}

// ---- helpers for the key browser --------------------------------------------

/// The bytes of a bulk / simple string reply; `None` for anything else.
pub fn bytes_of(v: Value) -> Option<Vec<u8>> {
    match v {
        Value::BulkString(b) => Some(b),
        Value::SimpleString(s) => Some(s.into_bytes()),
        Value::Okay => Some(b"OK".to_vec()),
        Value::Int(i) => Some(i.to_string().into_bytes()),
        Value::Double(d) => Some(format_double(d).into_bytes()),
        Value::VerbatimString { text, .. } => Some(text.into_bytes()),
        _ => None,
    }
}

pub fn text_of(v: Value) -> Option<String> {
    bytes_of(v).map(|b| String::from_utf8_lossy(&b).into_owned())
}

pub fn int_of(v: &Value) -> Option<i64> {
    match v {
        Value::Int(i) => Some(*i),
        Value::BulkString(b) => std::str::from_utf8(b).ok()?.parse().ok(),
        Value::SimpleString(s) => s.parse().ok(),
        _ => None,
    }
}

/// An array reply's elements (RESP3 sets and maps flattened, as RESP2 would send them).
pub fn items_of(v: Value) -> Vec<Value> {
    match v {
        Value::Array(a) | Value::Set(a) => a,
        Value::Map(m) => m.into_iter().flat_map(|(k, v)| [k, v]).collect(),
        _ => Vec::new(),
    }
}

/// The error inside a reply, if it is one.
pub fn check_reply(v: Value) -> Result<Value> {
    match v {
        Value::ServerError(e) => Err(Error::msg(server_error(&e))),
        other => Ok(other),
    }
}

/// `INFO` lines `name:value`.
pub fn info_field<'a>(info: &'a str, name: &str) -> Option<&'a str> {
    info.lines().find_map(|l| l.strip_prefix(name)?.strip_prefix(':')).map(str::trim)
}

/// `INFO keyspace`: `db3:keys=12,expires=1,avg_ttl=0` → (3, 12, 1).
pub fn keyspace(info: &str) -> Vec<(i64, i64, i64)> {
    info.lines()
        .filter_map(|l| {
            let (db, rest) = l.trim().strip_prefix("db")?.split_once(':')?;
            let field = |name: &str| {
                rest.split(',').find_map(|kv| kv.strip_prefix(name)?.strip_prefix('=')?.parse::<i64>().ok())
            };
            Some((db.parse().ok()?, field("keys")?, field("expires").unwrap_or(0)))
        })
        .collect()
}

/// A score typed by the user: a number, `inf`, `+inf` or `-inf`.
pub fn check_score(s: &str) -> Result<String> {
    let s = s.trim();
    let ok = matches!(s.to_ascii_lowercase().as_str(), "inf" | "+inf" | "-inf")
        || s.parse::<f64>().is_ok_and(|f| f.is_finite());
    if ok { Ok(s.to_owned()) } else { Err(Error::msg(format!("\"{s}\" isn't a number"))) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split(s: &str) -> Vec<Vec<u8>> {
        split_line(s).unwrap()
    }
    fn strs(s: &str) -> Vec<String> {
        split(s).into_iter().map(|a| String::from_utf8(a).unwrap()).collect()
    }

    #[test]
    fn splits_like_redis_cli() {
        assert_eq!(strs("SET  key   value"), ["SET", "key", "value"]);
        assert_eq!(strs("  get k  "), ["get", "k"]);
        assert!(split("").is_empty());
        assert!(split("   ").is_empty());
        assert!(split("# a comment").is_empty(), "a line starting with # is a comment");
        assert_eq!(strs("SET k #notacomment"), ["SET", "k", "#notacomment"]);
        assert_eq!(strs(r#"SET k "hello world""#), ["SET", "k", "hello world"]);
        assert_eq!(strs("SET k 'hello world'"), ["SET", "k", "hello world"]);
        assert_eq!(strs(r#"SET k """#), ["SET", "k", ""], "empty quoted argument");
        assert_eq!(strs("SET k ''"), ["SET", "k", ""]);
        // Quotes inside an unquoted argument start a quoted part of the same argument.
        assert_eq!(strs(r#"SET a"b c" d"#), ["SET", "ab c", "d"]);
    }

    #[test]
    fn double_quotes_take_escapes() {
        assert_eq!(split(r#""a\nb\r\t\\\"""#), [b"a\nb\r\t\\\"".to_vec()]);
        assert_eq!(split(r#""\a\b""#), [vec![7u8, 8]]);
        assert_eq!(split(r#""\x00\xff\x41""#), [vec![0u8, 0xff, b'A']], "hex escapes give raw bytes");
        assert_eq!(split(r#""\xZZ""#), [b"xZZ".to_vec()], "a broken hex escape keeps its letters");
        assert_eq!(split(r#""\q""#), [b"q".to_vec()], "unknown escapes keep the character");
        assert_eq!(strs("\"é ü\""), ["é ü"], "UTF-8 passes through");
    }

    #[test]
    fn single_quotes_only_escape_the_quote() {
        assert_eq!(strs(r"'it\'s'"), ["it's"]);
        assert_eq!(strs(r"'a\nb'"), [r"a\nb"], "no other escapes in single quotes");
        assert_eq!(strs(r#"'say "hi"'"#), [r#"say "hi""#]);
    }

    #[test]
    fn unbalanced_quotes_are_errors() {
        assert!(split_line(r#"SET k "open"#).is_err());
        assert!(split_line("SET k 'open").is_err());
        assert!(split_line(r#"SET k "a"b"#).is_err(), "a closing quote must end the argument");
        assert!(split_line("SET k 'a'b").is_err());
        assert!(split_line(r#"SET k "a\""#).is_err(), "an escaped quote doesn't close");
    }

    fn check(line: &str) -> Check {
        classify(&split(line))
    }

    #[test]
    fn refuses_streams_and_endless_blocking() {
        let refused = |l: &str| matches!(check(l), Check::Refuse { .. });
        for l in ["SUBSCRIBE ch", "psubscribe news.*", "SSUBSCRIBE s", "MONITOR", "SYNC", "PSYNC ? -1"] {
            assert!(refused(l), "{l}");
        }
        for l in [
            "BLPOP q 0",
            "brpop a b 0",
            "BRPOPLPUSH a b 0",
            "BLMOVE a b LEFT RIGHT 0",
            "BZPOPMIN z 0.0",
            "BZPOPMAX z 0",
            "BLMPOP 0 1 q LEFT",
            "BZMPOP 0 1 z MIN",
            "XREAD BLOCK 0 STREAMS s $",
            "XREADGROUP GROUP g c BLOCK 0 STREAMS s >",
            "WAIT 1 0",
            "WAITAOF 1 0 0",
        ] {
            assert_eq!(check(l), Check::Refuse { reason: Refusal::BlockForever }, "{l}");
        }
        for l in [
            "BLPOP q 5",
            "BLMPOP 1.5 1 q LEFT",
            "XREAD BLOCK 100 STREAMS s $",
            "XREAD COUNT 2 STREAMS s 0",
            "WAIT 1 100",
            "UNSUBSCRIBE",
        ] {
            assert_eq!(check(l), Check::Run, "{l}");
        }
        assert_eq!(check("SUBSCRIBE ch"), Check::Refuse { reason: Refusal::Subscribe });
        assert_eq!(check("MONITOR"), Check::Refuse { reason: Refusal::Stream });
    }

    #[test]
    fn asks_before_dangerous_commands() {
        let dangerous = Check::Confirm { reason: Caution::Dangerous };
        for l in [
            "FLUSHALL",
            "flushdb async",
            "SHUTDOWN NOSAVE",
            "DEBUG SLEEP 1",
            "CONFIG SET maxmemory 1mb",
            "config rewrite",
            "SCRIPT FLUSH",
            "FUNCTION FLUSH",
            "FUNCTION DELETE lib",
            "CLUSTER RESET",
            "CLUSTER FAILOVER",
            "SWAPDB 0 1",
            "REPLICAOF host 6379",
        ] {
            assert_eq!(check(l), dangerous, "{l}");
        }
        for l in
            ["CONFIG GET maxmemory", "CLUSTER INFO", "cluster nodes", "SCRIPT EXISTS abc", "FUNCTION LIST", "GET k"]
        {
            assert_eq!(check(l), Check::Run, "{l}");
        }
        assert_eq!(check("KEYS user:*"), Check::Confirm { reason: Caution::Keys });
        assert_eq!(classify(&[]), Check::Run);
    }

    #[test]
    fn bytes_travel_as_text_or_base64() {
        assert_eq!(RBytes::new(b"hello".to_vec()), RBytes::Text("hello".into()));
        assert_eq!(
            RBytes::new("é\0".as_bytes().to_vec()),
            RBytes::Text("é\0".into()),
            "valid UTF-8 stays text, NULs included"
        );
        let binary = vec![0xffu8, 0x00, 0xfe, b'a'];
        let b = RBytes::new(binary.clone());
        assert_eq!(b, RBytes::Base64("/wD+YQ==".into()));
        assert_eq!(b.to_bytes().unwrap(), binary, "round trip is byte-exact");
        assert_eq!(serde_json::to_value(&b).unwrap(), serde_json::json!({"base64": "/wD+YQ=="}));
        assert_eq!(serde_json::to_value(RBytes::Text("x".into())).unwrap(), serde_json::json!({"text": "x"}));
        let back: RBytes = serde_json::from_str(r#"{"base64":"/wD+YQ=="}"#).unwrap();
        assert_eq!(back.to_bytes().unwrap(), binary);
        assert!(RBytes::Base64("***".into()).to_bytes().is_err());
    }

    #[test]
    fn replies_convert_for_the_console() {
        let mut b = Budget::default();
        assert_eq!(to_reply(Value::Nil, &mut b), Reply::Nil);
        assert_eq!(to_reply(Value::Int(i64::MAX), &mut b), Reply::Int { value: i64::MAX.to_string() });
        assert_eq!(to_reply(Value::Okay, &mut b), Reply::Simple { value: "OK".into() });
        assert_eq!(
            to_reply(Value::BulkString(vec![0x80, 1]), &mut b),
            Reply::Bulk { value: RBytes::Base64("gAE=".into()), size: 2, truncated: false }
        );
        let nested = Value::Array(vec![
            Value::BulkString(b"a".to_vec()),
            Value::Array(vec![Value::Int(1), Value::Nil]),
            Value::Double(f64::NEG_INFINITY),
            Value::Boolean(true),
        ]);
        let json = serde_json::to_value(to_reply(nested, &mut b)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"type": "array", "more": 0, "items": [
                {"type": "bulk", "value": {"text": "a"}, "size": 1, "truncated": false},
                {"type": "array", "more": 0, "items": [{"type": "int", "value": "1"}, {"type": "nil"}]},
                {"type": "double", "value": "-inf"},
                {"type": "bool", "value": true},
            ]})
        );
        // RESP3 map: pairs, keys being replies too.
        let map = Value::Map(vec![(Value::SimpleString("server".into()), Value::BulkString(b"redis".to_vec()))]);
        assert_eq!(
            serde_json::to_value(to_reply(map, &mut b)).unwrap(),
            serde_json::json!({"type": "map", "more": 0, "entries": [[
                {"type": "simple", "value": "server"},
                {"type": "bulk", "value": {"text": "redis"}, "size": 5, "truncated": false},
            ]]})
        );
    }

    #[test]
    fn huge_replies_are_cut() {
        let mut b = Budget { elements: 3, bytes: 1 << 20, bulk: 4 };
        let r = to_reply(Value::Array((0..10).map(Value::Int).collect()), &mut b);
        assert_eq!(r, Reply::Array { items: (0..3).map(|i| Reply::Int { value: i.to_string() }).collect(), more: 7 });
        let mut b = Budget { elements: 10, bytes: 1 << 20, bulk: 4 };
        assert_eq!(
            to_reply(Value::BulkString(b"abcdefgh".to_vec()), &mut b),
            Reply::Bulk { value: RBytes::Text("abcd".into()), size: 8, truncated: true }
        );
        // Cut inside "é" (2 bytes): the partial character is dropped, the rest stays text.
        assert_eq!(
            to_reply(Value::BulkString("abcé".as_bytes().to_vec()), &mut b),
            Reply::Bulk { value: RBytes::Text("abc".into()), size: 5, truncated: true }
        );
    }

    #[test]
    fn info_and_scores() {
        let info = "# Keyspace\r\ndb0:keys=12,expires=1,avg_ttl=0,subexpiry=0\r\ndb15:keys=3,expires=0,avg_ttl=0\r\n";
        assert_eq!(keyspace(info), [(0, 12, 1), (15, 3, 0)]);
        assert_eq!(
            info_field("# Server\r\nredis_version:7.4.1\r\nredis_mode:standalone\r\n", "redis_version"),
            Some("7.4.1")
        );
        assert_eq!(check_score(" 1.5 ").unwrap(), "1.5");
        assert_eq!(check_score("-inf").unwrap(), "-inf");
        assert!(check_score("abc").is_err());
        assert!(check_score("NaN").is_err());
    }
}
