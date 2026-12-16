//! MongoDB documents and console lines as text, without a JavaScript engine.
//!
//! Documents cross to the frontend as Extended JSON v2 written here (`ejson`): the relaxed form,
//! except that Int64 keeps its canonical `{"$numberLong": "..."}` and doubles always have a
//! decimal point or an exponent, so that reading the text back (`parse_value`) gives the same
//! BSON, byte for byte, field order included. The parser also reads what people type in mongosh:
//! unquoted keys, single quotes, trailing commas, comments, regex literals and the shell's
//! constructors (`ObjectId("...")`, `ISODate("...")`, `NumberLong(...)`, `NumberDecimal("...")`...).
//!
//! Console lines (`db.orders.find({...}).sort({...})`, `show dbs`, `use shop`) are parsed into a
//! `Statement`, never evaluated as JavaScript; `check` says which ones need a confirmation.

use std::fmt::Write as _;

use bson::oid::ObjectId;
use bson::spec::BinarySubtype;
use bson::{Binary, Bson, DateTime, Decimal128, Document, JavaScriptCodeWithScope, Regex, Timestamp};
use serde::Serialize;

// ---- Extended JSON out --------------------------------------------------------------------

/// A value as Extended JSON v2 (see the module's doc), on one line.
pub fn ejson(b: &Bson) -> String {
    let mut out = String::new();
    write_value(&mut out, b);
    out
}

pub fn ejson_doc(d: &Document) -> String {
    let mut out = String::new();
    write_doc(&mut out, d);
    out
}

fn write_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn write_doc(out: &mut String, d: &Document) {
    out.push('{');
    for (i, (k, v)) in d.iter().enumerate() {
        if i > 0 {
            out.push_str(", ");
        }
        write_str(out, k);
        out.push_str(": ");
        write_value(out, v);
    }
    out.push('}');
}

/// `{"$tag": <inner>}`.
fn wrap(out: &mut String, tag: &str, inner: impl FnOnce(&mut String)) {
    out.push_str("{\"");
    out.push_str(tag);
    out.push_str("\": ");
    inner(out);
    out.push('}');
}

/// A finite double as a JSON number that reads back as a double (always a `.` or an exponent);
/// Rust's shortest round-trip formatting keeps every bit.
fn double_text(f: f64) -> String {
    let s = format!("{f:?}");
    if s.contains(['.', 'e', 'E']) { s } else { format!("{s}.0") }
}

/// Milliseconds since the epoch as ISO-8601 when the year is 1970-9999 (Extended JSON relaxed).
fn iso_date(ms: i64) -> Option<String> {
    let dt = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(ms)?;
    use chrono::Datelike;
    if !(1970..=9999).contains(&dt.year()) {
        return None;
    }
    Some(dt.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
}

fn write_value(out: &mut String, b: &Bson) {
    match b {
        Bson::Double(f) if f.is_finite() => out.push_str(&double_text(*f)),
        Bson::Double(f) => {
            let s = if f.is_nan() {
                "NaN"
            } else if *f > 0.0 {
                "Infinity"
            } else {
                "-Infinity"
            };
            wrap(out, "$numberDouble", |o| write_str(o, s));
        }
        Bson::String(s) => write_str(out, s),
        Bson::Array(a) => {
            out.push('[');
            for (i, v) in a.iter().enumerate() {
                if i > 0 {
                    out.push_str(", ");
                }
                write_value(out, v);
            }
            out.push(']');
        }
        Bson::Document(d) => write_doc(out, d),
        Bson::Boolean(v) => out.push_str(if *v { "true" } else { "false" }),
        Bson::Null => out.push_str("null"),
        Bson::RegularExpression(r) => wrap(out, "$regularExpression", |o| {
            o.push_str("{\"pattern\": ");
            write_str(o, r.pattern.as_str());
            o.push_str(", \"options\": ");
            write_str(o, r.options.as_str());
            o.push('}');
        }),
        Bson::JavaScriptCode(code) => wrap(out, "$code", |o| write_str(o, code)),
        Bson::JavaScriptCodeWithScope(c) => {
            out.push_str("{\"$code\": ");
            write_str(out, &c.code);
            out.push_str(", \"$scope\": ");
            write_doc(out, &c.scope);
            out.push('}');
        }
        Bson::Int32(n) => {
            let _ = write!(out, "{n}");
        }
        Bson::Int64(n) => wrap(out, "$numberLong", |o| write_str(o, &n.to_string())),
        Bson::Timestamp(t) => wrap(out, "$timestamp", |o| {
            let _ = write!(o, "{{\"t\": {}, \"i\": {}}}", t.time, t.increment);
        }),
        Bson::Binary(bin) => wrap(out, "$binary", |o| {
            o.push_str("{\"base64\": ");
            write_str(o, &base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bin.bytes));
            let _ = write!(o, ", \"subType\": \"{:02x}\"}}", u8::from(bin.subtype));
        }),
        Bson::ObjectId(id) => wrap(out, "$oid", |o| write_str(o, &id.to_hex())),
        Bson::DateTime(d) => {
            let ms = d.timestamp_millis();
            match iso_date(ms) {
                Some(iso) => wrap(out, "$date", |o| write_str(o, &iso)),
                None => wrap(out, "$date", |o| wrap(o, "$numberLong", |o| write_str(o, &ms.to_string()))),
            }
        }
        Bson::Symbol(s) => wrap(out, "$symbol", |o| write_str(o, s)),
        Bson::Decimal128(d) => wrap(out, "$numberDecimal", |o| write_str(o, &d.to_string())),
        Bson::Undefined => out.push_str("{\"$undefined\": true}"),
        Bson::MaxKey => out.push_str("{\"$maxKey\": 1}"),
        Bson::MinKey => out.push_str("{\"$minKey\": 1}"),
        Bson::DbPointer(p) => {
            let (ns, id) = db_pointer_parts(p);
            wrap(out, "$dbPointer", |o| {
                o.push_str("{\"$ref\": ");
                write_str(o, &ns);
                o.push_str(", \"$id\": ");
                wrap(o, "$oid", |o| write_str(o, &id.to_hex()));
                o.push('}');
            });
        }
    }
}

// The bson crate keeps DbPointer's fields private (the type is deprecated): they're read from,
// and written as, the element's BSON bytes: a string (int32 length, bytes, NUL) and an ObjectId.

fn db_pointer_parts(p: &bson::DbPointer) -> (String, ObjectId) {
    let mut doc = Document::new();
    doc.insert("p", Bson::DbPointer(p.clone()));
    let bytes = doc.to_vec().unwrap_or_default();
    // int32 document length, type byte, "p\0", then the element.
    let at = 4 + 1 + 2;
    let parse = || -> Option<(String, ObjectId)> {
        let len = i32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize;
        let ns = std::str::from_utf8(bytes.get(at + 4..at + 4 + len - 1)?).ok()?.to_owned();
        let oid: [u8; 12] = bytes.get(at + 4 + len..at + 4 + len + 12)?.try_into().ok()?;
        Some((ns, ObjectId::from_bytes(oid)))
    };
    parse().unwrap_or_else(|| (String::new(), ObjectId::from_bytes([0; 12])))
}

fn db_pointer(ns: &str, id: ObjectId) -> Option<Bson> {
    let mut element = Vec::new();
    element.extend_from_slice(&((ns.len() + 1) as i32).to_le_bytes());
    element.extend_from_slice(ns.as_bytes());
    element.push(0);
    element.extend_from_slice(&id.bytes());
    let mut doc = vec![0u8; 4];
    doc.push(0x0C);
    doc.extend_from_slice(b"p\0");
    doc.extend_from_slice(&element);
    doc.push(0);
    let len = doc.len() as i32;
    doc[..4].copy_from_slice(&len.to_le_bytes());
    Document::from_reader(&doc[..]).ok()?.remove("p")
}

// ---- relaxed JSON / Extended JSON in --------------------------------------------------------

/// Where and why text couldn't be read. `offset` is in bytes from the start of the text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError {
    pub message: String,
    pub offset: usize,
}

impl ParseError {
    /// "Line 2, column 5: ..." (1-based, columns in characters).
    pub fn located(&self, text: &str) -> String {
        let before = &text[..self.offset.min(text.len())];
        let line = before.matches('\n').count() + 1;
        let column = before.rsplit('\n').next().unwrap_or("").chars().count() + 1;
        format!("Line {line}, column {column}: {}", self.message)
    }
}

type PResult<T> = std::result::Result<T, ParseError>;

/// One value (a document, an array, a string...) and nothing else after it.
pub fn parse_value(text: &str) -> PResult<Bson> {
    let mut p = Parser::new(text);
    let v = p.value()?;
    p.ws()?;
    if p.pos < p.b.len() {
        return Err(p.err("unexpected text after the value"));
    }
    Ok(v)
}

/// A document; an empty text is the empty document (an empty filter).
pub fn parse_document(text: &str) -> PResult<Document> {
    if text.trim().is_empty() {
        return Ok(Document::new());
    }
    match parse_value(text)? {
        Bson::Document(d) => Ok(d),
        _ => Err(ParseError { message: "expected a document: { ... }".into(), offset: 0 }),
    }
}

struct Parser<'a> {
    s: &'a str,
    b: &'a [u8],
    pos: usize,
}

const MAX_DEPTH: usize = 150;

impl<'a> Parser<'a> {
    fn new(s: &'a str) -> Self {
        Parser { s, b: s.as_bytes(), pos: 0 }
    }

    fn err(&self, message: impl Into<String>) -> ParseError {
        ParseError { message: message.into(), offset: self.pos }
    }

    fn peek(&self) -> Option<u8> {
        self.b.get(self.pos).copied()
    }

    /// Skips white space and `//` / `/* */` comments.
    fn ws(&mut self) -> PResult<()> {
        loop {
            match self.peek() {
                Some(c) if c.is_ascii_whitespace() => self.pos += 1,
                Some(b'/') if self.b.get(self.pos + 1) == Some(&b'/') => {
                    while let Some(c) = self.peek() {
                        if c == b'\n' {
                            break;
                        }
                        self.pos += 1;
                    }
                }
                Some(b'/') if self.b.get(self.pos + 1) == Some(&b'*') => {
                    let Some(end) = self.s[self.pos + 2..].find("*/") else {
                        return Err(self.err("unclosed comment"));
                    };
                    self.pos += 2 + end + 2;
                }
                _ => return Ok(()),
            }
        }
    }

    fn eat(&mut self, c: u8) -> PResult<bool> {
        self.ws()?;
        if self.peek() == Some(c) {
            self.pos += 1;
            Ok(true)
        } else {
            Ok(false)
        }
    }

    fn expect(&mut self, c: u8) -> PResult<()> {
        if self.eat(c)? {
            Ok(())
        } else if self.pos >= self.b.len() {
            Err(self.err(format!("expected '{}' but the text ends", c as char)))
        } else {
            Err(self.err(format!("expected '{}'", c as char)))
        }
    }

    fn ident(&mut self) -> Option<&'a str> {
        let start = self.pos;
        for ch in self.s[start..].chars() {
            if !(ch.is_alphanumeric() || ch == '_' || ch == '$') {
                break;
            }
            self.pos += ch.len_utf8();
        }
        if self.pos == start || self.s[start..].starts_with(|c: char| c.is_ascii_digit()) {
            self.pos = start;
            None
        } else {
            Some(&self.s[start..self.pos])
        }
    }

    fn value(&mut self) -> PResult<Bson> {
        self.value_at(0)
    }

    fn value_at(&mut self, depth: usize) -> PResult<Bson> {
        if depth > MAX_DEPTH {
            return Err(self.err("nested too deeply"));
        }
        self.ws()?;
        let Some(c) = self.peek() else { return Err(self.err("a value is missing (the text ends)")) };
        match c {
            b'{' => self.object(depth),
            b'[' => self.array(depth),
            b'"' | b'\'' => Ok(Bson::String(self.string()?)),
            b'/' => self.regex(),
            b'-' | b'+' | b'.' | b'0'..=b'9' => self.number(),
            _ => self.word(depth),
        }
    }

    fn object(&mut self, depth: usize) -> PResult<Bson> {
        let start = self.pos;
        self.pos += 1;
        let mut doc = Document::new();
        loop {
            self.ws()?;
            match self.peek() {
                Some(b'}') => {
                    self.pos += 1;
                    break;
                }
                None => return Err(self.err("expected '}' but the text ends")),
                _ => {}
            }
            let key_at = self.pos;
            let key = match self.peek() {
                Some(b'"' | b'\'') => self.string()?,
                Some(c) if c.is_ascii_digit() => {
                    let s = self.pos;
                    while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                        self.pos += 1;
                    }
                    self.s[s..self.pos].to_owned()
                }
                _ => {
                    let mut key = String::new();
                    // Dotted paths (`address.city`) are accepted unquoted too.
                    loop {
                        match self.ident() {
                            Some(part) => key.push_str(part),
                            None => return Err(self.err("expected a field name")),
                        }
                        if self.peek() == Some(b'.') {
                            self.pos += 1;
                            key.push('.');
                        } else {
                            break;
                        }
                    }
                    key
                }
            };
            self.expect(b':')?;
            let v = self.value_at(depth + 1)?;
            if doc.contains_key(&key) {
                return Err(ParseError { message: format!("the field \"{key}\" appears twice"), offset: key_at });
            }
            doc.insert(key, v);
            if !self.eat(b',')? {
                self.expect(b'}')?;
                break;
            }
        }
        match extended(&doc) {
            Some(Ok(v)) => Ok(v),
            Some(Err(message)) => Err(ParseError { message, offset: start }),
            None => Ok(Bson::Document(doc)),
        }
    }

    fn array(&mut self, depth: usize) -> PResult<Bson> {
        self.pos += 1;
        let mut items = Vec::new();
        loop {
            self.ws()?;
            match self.peek() {
                Some(b']') => {
                    self.pos += 1;
                    break;
                }
                None => return Err(self.err("expected ']' but the text ends")),
                _ => {}
            }
            items.push(self.value_at(depth + 1)?);
            if !self.eat(b',')? {
                self.expect(b']')?;
                break;
            }
        }
        Ok(Bson::Array(items))
    }

    fn string(&mut self) -> PResult<String> {
        let quote = self.b[self.pos];
        let start = self.pos;
        self.pos += 1;
        let mut out = String::new();
        loop {
            let Some(c) = self.peek() else {
                return Err(ParseError { message: "unclosed string".into(), offset: start });
            };
            if c == quote {
                self.pos += 1;
                return Ok(out);
            }
            if c == b'\\' {
                self.pos += 1;
                let Some(e) = self.peek() else { continue };
                self.pos += 1;
                match e {
                    b'n' => out.push('\n'),
                    b't' => out.push('\t'),
                    b'r' => out.push('\r'),
                    b'b' => out.push('\u{8}'),
                    b'f' => out.push('\u{c}'),
                    b'v' => out.push('\u{b}'),
                    b'0' if !self.peek().is_some_and(|c| c.is_ascii_digit()) => out.push('\0'),
                    b'\n' => {}
                    b'x' => {
                        let code = self.hex_digits(2)?;
                        out.push(char::from_u32(code).unwrap_or('\u{fffd}'));
                    }
                    b'u' => {
                        let code = if self.peek() == Some(b'{') {
                            self.pos += 1;
                            let s = self.pos;
                            while self.peek().is_some_and(|c| c.is_ascii_hexdigit()) {
                                self.pos += 1;
                            }
                            let code = u32::from_str_radix(&self.s[s..self.pos], 16)
                                .map_err(|_| self.err("invalid \\u{...} escape"))?;
                            self.expect(b'}')?;
                            code
                        } else {
                            let hi = self.hex_digits(4)?;
                            // A surrogate pair written as two escapes.
                            if (0xD800..0xDC00).contains(&hi) && self.s[self.pos..].starts_with("\\u") {
                                let save = self.pos;
                                self.pos += 2;
                                let lo = self.hex_digits(4)?;
                                if (0xDC00..0xE000).contains(&lo) {
                                    0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00)
                                } else {
                                    self.pos = save;
                                    hi
                                }
                            } else {
                                hi
                            }
                        };
                        out.push(char::from_u32(code).unwrap_or('\u{fffd}'));
                    }
                    _ => {
                        // \" \' \\ \/ and any other escaped character stand for themselves.
                        self.pos -= 1;
                        let ch = self.s[self.pos..].chars().next().unwrap_or(' ');
                        self.pos += ch.len_utf8();
                        out.push(ch);
                    }
                }
                continue;
            }
            let ch = self.s[self.pos..].chars().next().unwrap_or(' ');
            self.pos += ch.len_utf8();
            out.push(ch);
        }
    }

    fn hex_digits(&mut self, n: usize) -> PResult<u32> {
        let digits = self.s.get(self.pos..self.pos + n).filter(|d| d.bytes().all(|c| c.is_ascii_hexdigit()));
        let Some(d) = digits else { return Err(self.err("invalid escape in a string")) };
        self.pos += n;
        Ok(u32::from_str_radix(d, 16).unwrap_or(0))
    }

    fn regex(&mut self) -> PResult<Bson> {
        let start = self.pos;
        self.pos += 1;
        let mut pattern = String::new();
        let mut class = false;
        loop {
            let Some(c) = self.peek() else {
                return Err(ParseError { message: "unclosed regular expression".into(), offset: start });
            };
            if c == b'\n' {
                return Err(ParseError { message: "unclosed regular expression".into(), offset: start });
            }
            let ch = self.s[self.pos..].chars().next().unwrap_or(' ');
            self.pos += ch.len_utf8();
            match ch {
                '\\' => {
                    pattern.push('\\');
                    if let Some(next) = self.s[self.pos..].chars().next() {
                        self.pos += next.len_utf8();
                        pattern.push(next);
                    }
                }
                '[' => {
                    class = true;
                    pattern.push(ch);
                }
                ']' => {
                    class = false;
                    pattern.push(ch);
                }
                '/' if !class => break,
                _ => pattern.push(ch),
            }
        }
        let fs = self.pos;
        while self.peek().is_some_and(|c| c.is_ascii_alphabetic()) {
            self.pos += 1;
        }
        let mut flags: Vec<char> = self.s[fs..self.pos].chars().collect();
        // BSON stores the options in alphabetical order.
        flags.sort_unstable();
        regex_value(pattern, flags.into_iter().collect()).map_err(|m| ParseError { message: m, offset: start })
    }

    fn number(&mut self) -> PResult<Bson> {
        let start = self.pos;
        if matches!(self.peek(), Some(b'-' | b'+')) {
            self.pos += 1;
        }
        if self.s[self.pos..].starts_with("Infinity") {
            self.pos += "Infinity".len();
            let neg = self.b[start] == b'-';
            return Ok(Bson::Double(if neg { f64::NEG_INFINITY } else { f64::INFINITY }));
        }
        if self.s[self.pos..].starts_with("0x") || self.s[self.pos..].starts_with("0X") {
            self.pos += 2;
            let hs = self.pos;
            while self.peek().is_some_and(|c| c.is_ascii_hexdigit()) {
                self.pos += 1;
            }
            let v = i64::from_str_radix(&self.s[hs..self.pos], 16).map_err(|_| self.err("invalid number"))?;
            let v = if self.b[start] == b'-' { -v } else { v };
            return Ok(int_value(v as i128));
        }
        let mut float = false;
        while let Some(c) = self.peek() {
            match c {
                b'0'..=b'9' => {}
                b'.' | b'e' | b'E' => float = true,
                b'+' | b'-' if matches!(self.b[self.pos - 1], b'e' | b'E') => {}
                _ => break,
            }
            self.pos += 1;
        }
        let text = self.s[start..self.pos].trim_start_matches('+');
        if text.is_empty() || text == "-" {
            return Err(ParseError { message: "invalid number".into(), offset: start });
        }
        if !float && let Ok(n) = text.parse::<i128>() {
            return Ok(int_value(n));
        }
        text.parse::<f64>()
            .map(Bson::Double)
            .map_err(|_| ParseError { message: format!("invalid number {text}"), offset: start })
    }

    /// `true`, `null`, `ObjectId("...")`, `new Date(...)`...
    fn word(&mut self, depth: usize) -> PResult<Bson> {
        let start = self.pos;
        let Some(mut name) = self.ident() else {
            let ch = self.s[self.pos..].chars().next().unwrap_or(' ');
            return Err(self.err(format!("unexpected '{ch}'")));
        };
        let mut is_new = false;
        if name == "new" {
            self.ws()?;
            is_new = true;
            name = self.ident().ok_or_else(|| self.err("expected a type after new"))?;
        }
        match name {
            "true" => return Ok(Bson::Boolean(true)),
            "false" => return Ok(Bson::Boolean(false)),
            "null" => return Ok(Bson::Null),
            "undefined" => return Ok(Bson::Undefined),
            "NaN" => return Ok(Bson::Double(f64::NAN)),
            "Infinity" => return Ok(Bson::Double(f64::INFINITY)),
            _ => {}
        }
        self.ws()?;
        if self.peek() != Some(b'(') {
            return match name {
                "MinKey" => Ok(Bson::MinKey),
                "MaxKey" => Ok(Bson::MaxKey),
                _ => Err(ParseError { message: format!("unknown name {name} (strings need quotes)"), offset: start }),
            };
        }
        self.pos += 1;
        let mut args = Vec::new();
        loop {
            self.ws()?;
            if self.peek() == Some(b')') {
                self.pos += 1;
                break;
            }
            let at = self.pos;
            let v = self.value_at(depth + 1)?;
            args.push((v, self.s[at..self.pos].trim().to_owned()));
            if !self.eat(b',')? {
                self.expect(b')')?;
                break;
            }
        }
        let _ = is_new;
        constructor(name, &args).map_err(|message| ParseError { message, offset: start })
    }
}

fn int_value(n: i128) -> Bson {
    if let Ok(v) = i32::try_from(n) {
        Bson::Int32(v)
    } else if let Ok(v) = i64::try_from(n) {
        Bson::Int64(v)
    } else {
        Bson::Double(n as f64)
    }
}

fn regex_value(pattern: String, options: String) -> std::result::Result<Bson, String> {
    let pattern = pattern.try_into().map_err(|_| "a regular expression can't contain a NUL character".to_owned())?;
    let options = options.try_into().map_err(|_| "invalid regular expression options".to_owned())?;
    Ok(Bson::RegularExpression(Regex { pattern, options }))
}

/// A date the way mongosh's ISODate takes it: `2024-05-01`, `2024-05-01T10:00:00Z`, with or
/// without milliseconds, with an offset, or without a zone (UTC).
pub fn parse_date(s: &str) -> Option<DateTime> {
    use chrono::{NaiveDate, NaiveDateTime, TimeZone, Utc};
    let s = s.trim();
    if let Ok(d) = chrono::DateTime::parse_from_rfc3339(s) {
        return Some(DateTime::from_millis(d.timestamp_millis()));
    }
    for f in
        ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M:%S%.f", "%Y-%m-%d %H:%M:%S"]
    {
        let t = s.trim_end_matches(['Z', 'z']);
        if let Ok(d) = NaiveDateTime::parse_from_str(t, f) {
            return Some(DateTime::from_millis(Utc.from_utc_datetime(&d).timestamp_millis()));
        }
    }
    for f in ["%Y-%m-%dT%H:%M:%S%.f%z", "%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%dT%H:%M%z"] {
        if let Ok(d) = chrono::DateTime::parse_from_str(s, f) {
            return Some(DateTime::from_millis(d.timestamp_millis()));
        }
    }
    let d = NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()?;
    Some(DateTime::from_millis(Utc.from_utc_datetime(&d.and_hms_opt(0, 0, 0)?).timestamp_millis()))
}

fn as_i64(b: &Bson) -> Option<i64> {
    match b {
        Bson::Int32(n) => Some(*n as i64),
        Bson::Int64(n) => Some(*n),
        Bson::Double(f) if f.fract() == 0.0 && f.abs() < 9.007_199_254_740_992e15 => Some(*f as i64),
        _ => None,
    }
}

fn hex_bytes(s: &str) -> Option<Vec<u8>> {
    let s: String = s.chars().filter(|c| *c != '-').collect();
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

fn base64_bytes(s: &str) -> Option<Vec<u8>> {
    base64::Engine::decode(&base64::engine::general_purpose::STANDARD, s.trim()).ok()
}

fn uuid_value(s: &str) -> std::result::Result<Bson, String> {
    match hex_bytes(s) {
        Some(bytes) if bytes.len() == 16 => Ok(Bson::Binary(Binary { subtype: BinarySubtype::Uuid, bytes })),
        _ => Err(format!("invalid UUID \"{s}\"")),
    }
}

fn object_id(s: &str) -> std::result::Result<Bson, String> {
    ObjectId::parse_str(s.trim()).map(Bson::ObjectId).map_err(|_| format!("invalid ObjectId \"{s}\" (24 hex digits)"))
}

fn decimal(s: &str) -> std::result::Result<Bson, String> {
    s.trim().parse::<Decimal128>().map(Bson::Decimal128).map_err(|_| format!("invalid decimal \"{s}\""))
}

fn timestamp(t: &Bson, i: &Bson) -> std::result::Result<Bson, String> {
    let part = |b: &Bson| as_i64(b).and_then(|n| u32::try_from(n).ok());
    match (part(t), part(i)) {
        (Some(time), Some(increment)) => Ok(Bson::Timestamp(Timestamp { time, increment })),
        _ => Err("a Timestamp takes two numbers from 0 to 4294967295 (t, i)".into()),
    }
}

/// The shell's constructors. `args` hold each argument's value and its text as typed (decimals
/// and longs are read from the text: `NumberDecimal(0.1)` is 0.1, not the nearest double).
fn constructor(name: &str, args: &[(Bson, String)]) -> std::result::Result<Bson, String> {
    let str_arg = |i: usize| match args.get(i) {
        Some((Bson::String(s), _)) => Some(s.as_str()),
        _ => None,
    };
    let num_text = |i: usize| -> Option<String> {
        match args.get(i)? {
            (Bson::String(s), _) => Some(s.trim().to_owned()),
            (Bson::Int32(_) | Bson::Int64(_) | Bson::Double(_), text) => Some(text.clone()),
            _ => None,
        }
    };
    match name {
        "ObjectId" | "ObjectID" => match args.len() {
            0 => Ok(Bson::ObjectId(ObjectId::new())),
            _ => object_id(str_arg(0).ok_or("ObjectId takes a string of 24 hex digits")?),
        },
        "ISODate" | "Date" => match args.first() {
            None => Ok(Bson::DateTime(DateTime::now())),
            Some((Bson::String(s), _)) => parse_date(s)
                .map(Bson::DateTime)
                .ok_or_else(|| format!("invalid date \"{s}\" (use 2024-05-01T10:00:00Z)")),
            Some((b, _)) => as_i64(b)
                .map(|ms| Bson::DateTime(DateTime::from_millis(ms)))
                .ok_or_else(|| "a date takes an ISO-8601 string or milliseconds".into()),
        },
        "NumberLong" | "Long" | "Int64" => {
            let t = num_text(0).unwrap_or_else(|| "0".into());
            t.parse::<i64>().map(Bson::Int64).map_err(|_| format!("invalid NumberLong {t}"))
        }
        "NumberInt" | "Int32" => {
            let t = num_text(0).unwrap_or_else(|| "0".into());
            t.parse::<i32>().map(Bson::Int32).map_err(|_| format!("invalid NumberInt {t}"))
        }
        "NumberDecimal" | "Decimal128" => decimal(&num_text(0).unwrap_or_else(|| "0".into())),
        "Double" | "Number" => {
            let t = num_text(0).unwrap_or_else(|| "0".into());
            t.parse::<f64>().map(Bson::Double).map_err(|_| format!("invalid number {t}"))
        }
        "Timestamp" => match args {
            [] => Ok(Bson::Timestamp(Timestamp { time: 0, increment: 0 })),
            [(Bson::Document(d), _)] => timestamp(d.get("t").unwrap_or(&Bson::Null), d.get("i").unwrap_or(&Bson::Null)),
            [(t, _), (i, _)] => timestamp(t, i),
            _ => Err("a Timestamp takes two numbers (t, i)".into()),
        },
        "BinData" => {
            let sub = args.first().and_then(|(b, _)| as_i64(b)).and_then(|n| u8::try_from(n).ok());
            match (sub, str_arg(1).and_then(base64_bytes)) {
                (Some(sub), Some(bytes)) => Ok(Bson::Binary(Binary { subtype: BinarySubtype::from(sub), bytes })),
                _ => Err("BinData takes a subtype number and a base64 string".into()),
            }
        }
        "HexData" => {
            let sub = args.first().and_then(|(b, _)| as_i64(b)).and_then(|n| u8::try_from(n).ok());
            match (sub, str_arg(1).and_then(hex_bytes)) {
                (Some(sub), Some(bytes)) => Ok(Bson::Binary(Binary { subtype: BinarySubtype::from(sub), bytes })),
                _ => Err("HexData takes a subtype number and a hex string".into()),
            }
        }
        "UUID" => match str_arg(0) {
            Some(s) => uuid_value(s),
            None if args.is_empty() => Ok(Bson::Binary(Binary {
                subtype: BinarySubtype::Uuid,
                bytes: uuid::Uuid::new_v4().as_bytes().to_vec(),
            })),
            None => Err("UUID takes a string".into()),
        },
        "MD5" => match str_arg(0).and_then(hex_bytes) {
            Some(bytes) if bytes.len() == 16 => Ok(Bson::Binary(Binary { subtype: BinarySubtype::Md5, bytes })),
            _ => Err("MD5 takes 32 hex digits".into()),
        },
        "MinKey" => Ok(Bson::MinKey),
        "MaxKey" => Ok(Bson::MaxKey),
        "RegExp" | "BSONRegExp" => {
            let pattern = str_arg(0).ok_or("RegExp takes a pattern string")?;
            let mut flags: Vec<char> = str_arg(1).unwrap_or("").chars().collect();
            flags.sort_unstable();
            regex_value(pattern.to_owned(), flags.into_iter().collect())
        }
        "Code" => {
            let code = str_arg(0).ok_or("Code takes a string")?.to_owned();
            match args.get(1) {
                Some((Bson::Document(scope), _)) => {
                    Ok(Bson::JavaScriptCodeWithScope(JavaScriptCodeWithScope { code, scope: scope.clone() }))
                }
                _ => Ok(Bson::JavaScriptCode(code)),
            }
        }
        "Symbol" => Ok(Bson::Symbol(str_arg(0).ok_or("Symbol takes a string")?.to_owned())),
        _ => Err(format!("{name}() isn't supported (the console isn't a JavaScript shell)")),
    }
}

/// The Extended JSON wrapper a document stands for (`{"$oid": "..."}`...), if it's one.
/// `None`: an ordinary document (query operators like `$gt` included).
fn extended(doc: &Document) -> Option<std::result::Result<Bson, String>> {
    let first = doc.keys().next()?;
    if !first.starts_with('$') || doc.len() > 2 {
        return None;
    }
    let mut keys: Vec<&str> = doc.keys().map(String::as_str).collect();
    keys.sort_unstable();
    let s = |k: &str| match doc.get(k) {
        Some(Bson::String(s)) => Some(s.as_str()),
        _ => None,
    };
    let bad = |what: &str| Some(Err(format!("invalid {what}")));
    let r = match keys.as_slice() {
        ["$oid"] => match s("$oid") {
            Some(v) => object_id(v),
            None => return bad("$oid"),
        },
        ["$date"] => match doc.get("$date")? {
            Bson::String(v) => match parse_date(v) {
                Some(d) => Ok(Bson::DateTime(d)),
                None => return bad("$date"),
            },
            other => match as_i64(other) {
                Some(ms) => Ok(Bson::DateTime(DateTime::from_millis(ms))),
                None => return bad("$date"),
            },
        },
        ["$numberLong"] => match s("$numberLong").and_then(|v| v.trim().parse::<i64>().ok()) {
            Some(n) => Ok(Bson::Int64(n)),
            None => return bad("$numberLong"),
        },
        ["$numberInt"] => match s("$numberInt").and_then(|v| v.trim().parse::<i32>().ok()) {
            Some(n) => Ok(Bson::Int32(n)),
            None => return bad("$numberInt"),
        },
        ["$numberDouble"] => match s("$numberDouble") {
            Some("Infinity") => Ok(Bson::Double(f64::INFINITY)),
            Some("-Infinity") => Ok(Bson::Double(f64::NEG_INFINITY)),
            Some("NaN") => Ok(Bson::Double(f64::NAN)),
            Some(v) => match v.trim().parse::<f64>() {
                Ok(f) => Ok(Bson::Double(f)),
                Err(_) => return bad("$numberDouble"),
            },
            None => return bad("$numberDouble"),
        },
        ["$numberDecimal"] => match s("$numberDecimal") {
            Some(v) => decimal(v),
            None => return bad("$numberDecimal"),
        },
        ["$binary"] => match doc.get("$binary")? {
            Bson::Document(inner) => {
                let bytes = inner.get_str("base64").ok().and_then(base64_bytes);
                let sub = inner.get_str("subType").ok().and_then(|t| u8::from_str_radix(t, 16).ok());
                match (bytes, sub) {
                    (Some(bytes), Some(sub)) => Ok(Bson::Binary(Binary { subtype: BinarySubtype::from(sub), bytes })),
                    _ => return bad("$binary"),
                }
            }
            _ => return bad("$binary"),
        },
        ["$binary", "$type"] => {
            let bytes = s("$binary").and_then(base64_bytes);
            let sub = s("$type").and_then(|t| u8::from_str_radix(t, 16).ok());
            match (bytes, sub) {
                (Some(bytes), Some(sub)) => Ok(Bson::Binary(Binary { subtype: BinarySubtype::from(sub), bytes })),
                // `{$type: ...}` next to something else: a query operator.
                _ => return None,
            }
        }
        ["$uuid"] => match s("$uuid") {
            Some(v) => uuid_value(v),
            None => return bad("$uuid"),
        },
        ["$timestamp"] => match doc.get("$timestamp")? {
            Bson::Document(inner) => {
                timestamp(inner.get("t").unwrap_or(&Bson::Null), inner.get("i").unwrap_or(&Bson::Null))
            }
            _ => return bad("$timestamp"),
        },
        ["$regularExpression"] => match doc.get("$regularExpression")? {
            Bson::Document(inner) => match (inner.get_str("pattern"), inner.get_str("options")) {
                (Ok(p), Ok(o)) => regex_value(p.to_owned(), o.to_owned()),
                _ => return bad("$regularExpression"),
            },
            _ => return bad("$regularExpression"),
        },
        // The legacy form; `{$regex: "..."}` alone stays the query operator.
        ["$options", "$regex"] => match (s("$regex"), s("$options")) {
            (Some(p), Some(o)) => {
                let mut flags: Vec<char> = o.chars().collect();
                flags.sort_unstable();
                regex_value(p.to_owned(), flags.into_iter().collect())
            }
            _ => return None,
        },
        ["$symbol"] => match s("$symbol") {
            Some(v) => Ok(Bson::Symbol(v.to_owned())),
            None => return bad("$symbol"),
        },
        ["$code"] => match s("$code") {
            Some(v) => Ok(Bson::JavaScriptCode(v.to_owned())),
            None => return bad("$code"),
        },
        ["$code", "$scope"] => match (s("$code"), doc.get("$scope")) {
            (Some(code), Some(Bson::Document(scope))) => Ok(Bson::JavaScriptCodeWithScope(JavaScriptCodeWithScope {
                code: code.to_owned(),
                scope: scope.clone(),
            })),
            _ => return bad("$code with $scope"),
        },
        ["$minKey"] => Ok(Bson::MinKey),
        ["$maxKey"] => Ok(Bson::MaxKey),
        ["$undefined"] => Ok(Bson::Undefined),
        ["$dbPointer"] => match doc.get("$dbPointer")? {
            Bson::Document(inner) => match (inner.get_str("$ref"), inner.get("$id")) {
                (Ok(ns), Some(Bson::ObjectId(id))) => match db_pointer(ns, *id) {
                    Some(v) => Ok(v),
                    None => return bad("$dbPointer"),
                },
                _ => return bad("$dbPointer"),
            },
            _ => return bad("$dbPointer"),
        },
        _ => return None,
    };
    Some(r)
}

// ---- statements -----------------------------------------------------------------------------

/// Where each statement of a console text starts and ends (byte offsets, trimmed). Statements
/// end with `;` or at the end of a line, unless brackets are still open or the next line goes on
/// with a `.method(...)`. Strings, comments and regex literals are skipped over.
pub fn split_statements(text: &str) -> Vec<(usize, usize)> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut start = 0;
    let mut i = 0;
    // The last significant character, to tell a regex literal from a division.
    let mut last = b'(';
    let push = |out: &mut Vec<(usize, usize)>, s: usize, e: usize| {
        let slice = &text[s..e];
        let lead = slice.len() - slice.trim_start().len();
        let trimmed = slice.trim();
        if !trimmed.is_empty() && !only_comments(trimmed) {
            out.push((s + lead, s + lead + trimmed.len()));
        }
    };
    while i < b.len() {
        let c = b[i];
        match c {
            b'"' | b'\'' | b'`' => {
                i += 1;
                while i < b.len() && b[i] != c {
                    if b[i] == b'\\' {
                        i += 1;
                    } else if b[i] == b'\n' && c != b'`' {
                        break;
                    }
                    i += 1;
                }
                last = c;
            }
            b'/' if b.get(i + 1) == Some(&b'/') => {
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i = text[i + 2..].find("*/").map(|e| i + 2 + e + 2).unwrap_or(b.len());
                continue;
            }
            b'/' if matches!(last, b'(' | b',' | b':' | b'[' | b'{' | b'=') => {
                i += 1;
                let mut class = false;
                while i < b.len() && b[i] != b'\n' {
                    match b[i] {
                        b'\\' => i += 1,
                        b'[' => class = true,
                        b']' => class = false,
                        b'/' if !class => break,
                        _ => {}
                    }
                    i += 1;
                }
                last = b'/';
            }
            b'(' | b'[' | b'{' => {
                depth += 1;
                last = c;
            }
            b')' | b']' | b'}' => {
                depth -= 1;
                last = c;
            }
            b';' if depth <= 0 => {
                push(&mut out, start, i);
                start = i + 1;
                depth = 0;
                last = b'(';
            }
            b'\n' if depth <= 0 => {
                // Goes on when the next significant line starts with `.` (a chained method).
                let rest = &text[i + 1..];
                let next = rest.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with("//"));
                if !next.is_some_and(|l| l.starts_with('.')) {
                    push(&mut out, start, i);
                    start = i + 1;
                    depth = 0;
                    last = b'(';
                }
            }
            c if c.is_ascii_whitespace() => {}
            _ => last = c,
        }
        i += 1;
    }
    push(&mut out, start, b.len());
    out
}

fn only_comments(s: &str) -> bool {
    let mut p = Parser::new(s);
    p.ws().is_ok() && p.pos >= s.len()
}

#[derive(Debug, Clone, PartialEq)]
pub enum Statement {
    ShowDbs,
    ShowCollections,
    Use(String),
    /// `db`: the current database's name.
    CurrentDb,
    /// `db.method(...)` (runCommand, dropDatabase...) or `db.coll.method(...)` and its chained
    /// calls (`.sort(...)`, `.limit(...)`).
    Call(Call),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    /// `None`: a method of the database.
    pub collection: Option<String>,
    pub method: String,
    pub args: Vec<Bson>,
    pub chain: Vec<(String, Vec<Bson>)>,
}

impl Call {
    pub fn arg(&self, i: usize) -> Option<&Bson> {
        self.args.get(i)
    }
}

/// Database methods (`db.<name>(...)`): any other name before `(` is a collection's method.
pub const DB_METHODS: &[&str] = &[
    "runCommand",
    "adminCommand",
    "dropDatabase",
    "getCollectionNames",
    "getCollectionInfos",
    "createCollection",
    "createView",
    "stats",
    "getName",
    "version",
    "serverStatus",
    "hostInfo",
    "currentOp",
    "killOp",
    "getUsers",
    "createUser",
    "updateUser",
    "dropUser",
    "getCollection",
    "aggregate",
];

pub const COLLECTION_METHODS: &[&str] = &[
    "find",
    "findOne",
    "aggregate",
    "countDocuments",
    "estimatedDocumentCount",
    "count",
    "distinct",
    "insertOne",
    "insertMany",
    "updateOne",
    "updateMany",
    "replaceOne",
    "deleteOne",
    "deleteMany",
    "findOneAndUpdate",
    "findOneAndReplace",
    "findOneAndDelete",
    "createIndex",
    "createIndexes",
    "dropIndex",
    "dropIndexes",
    "getIndexes",
    "drop",
    "stats",
    "renameCollection",
    "watch",
];

/// Methods that can follow `find(...)`.
pub const CURSOR_METHODS: &[&str] = &[
    "sort",
    "limit",
    "skip",
    "projection",
    "hint",
    "maxTimeMS",
    "batchSize",
    "collation",
    "comment",
    "count",
    "toArray",
    "pretty",
    "explain",
];

pub fn parse_statement(text: &str) -> PResult<Statement> {
    let mut p = Parser::new(text);
    p.ws()?;
    let start = p.pos;
    let Some(head) = p.ident() else {
        return Err(p.err("expected a command: db.<collection>.<method>(...), show dbs, use <db>"));
    };
    let finish = |p: &mut Parser| -> PResult<()> {
        p.eat(b';')?;
        p.ws()?;
        if p.pos < p.b.len() { Err(p.err("unexpected text after the statement")) } else { Ok(()) }
    };
    match head {
        "show" => {
            p.ws()?;
            let what = p.ident().unwrap_or("");
            let st = match what {
                "dbs" | "databases" => Statement::ShowDbs,
                "collections" | "tables" => Statement::ShowCollections,
                _ => return Err(p.err("show takes dbs or collections")),
            };
            finish(&mut p)?;
            Ok(st)
        }
        "use" => {
            p.ws()?;
            let s = p.pos;
            while p.peek().is_some_and(|c| !c.is_ascii_whitespace() && c != b';') {
                p.pos += 1;
            }
            let name = text[s..p.pos].trim_matches(['"', '\'']).to_owned();
            if name.is_empty() {
                return Err(p.err("use takes a database name"));
            }
            finish(&mut p)?;
            Ok(Statement::Use(name))
        }
        "db" => {
            p.ws()?;
            if p.pos >= p.b.len() || p.peek() == Some(b';') {
                finish(&mut p)?;
                return Ok(Statement::CurrentDb);
            }
            let mut path: Vec<String> = Vec::new();
            let call = loop {
                p.ws()?;
                if p.eat(b'[')? {
                    p.ws()?;
                    if !matches!(p.peek(), Some(b'"' | b'\'')) {
                        return Err(p.err("expected a collection name in quotes"));
                    }
                    path.push(p.string()?);
                    p.expect(b']')?;
                    continue;
                }
                if !p.eat(b'.')? {
                    if path.is_empty() {
                        return Err(p.err("expected db.<collection>.<method>(...)"));
                    }
                    return Err(p.err("expected a method call: (...)"));
                }
                p.ws()?;
                let name = p.ident().ok_or_else(|| p.err("expected a name after '.'"))?.to_owned();
                p.ws()?;
                if p.peek() == Some(b'(') {
                    let args = call_args(&mut p)?;
                    break (name, args);
                }
                path.push(name);
            };
            let (mut method, mut args) = call;
            let mut collection = (!path.is_empty()).then(|| path.join("."));
            if collection.is_none() && method == "getCollection" {
                let Some(Bson::String(name)) = args.first() else {
                    return Err(p.err("getCollection takes a collection name"));
                };
                collection = Some(name.clone());
                p.expect(b'.')?;
                p.ws()?;
                method = p.ident().ok_or_else(|| p.err("expected a method after getCollection(...)"))?.to_owned();
                args = call_args(&mut p)?;
            }
            let known = if collection.is_some() { COLLECTION_METHODS } else { DB_METHODS };
            if !known.contains(&method.as_str()) {
                let what = if collection.is_some() { "collection" } else { "database" };
                return Err(ParseError {
                    message: format!("{method}() isn't a {what} method the console knows"),
                    offset: start,
                });
            }
            let mut chain = Vec::new();
            while p.eat(b'.')? {
                p.ws()?;
                let name = p.ident().ok_or_else(|| p.err("expected a method after '.'"))?.to_owned();
                let args = call_args(&mut p)?;
                chain.push((name, args));
            }
            for (name, _) in &chain {
                let ok = match method.as_str() {
                    "find" => CURSOR_METHODS.contains(&name.as_str()),
                    _ => matches!(name.as_str(), "toArray" | "pretty"),
                };
                if !ok {
                    return Err(ParseError {
                        message: format!(".{name}() can't follow {method}() in the console"),
                        offset: start,
                    });
                }
            }
            finish(&mut p)?;
            Ok(Statement::Call(Call { collection, method, args, chain }))
        }
        _ => Err(ParseError {
            message: format!(
                "\"{head}\" isn't supported: the console takes db.<collection>.<method>(...), db.runCommand(...), show dbs, show collections and use <db> (it isn't a JavaScript shell)"
            ),
            offset: start,
        }),
    }
}

fn call_args(p: &mut Parser) -> PResult<Vec<Bson>> {
    p.expect(b'(')?;
    let mut args = Vec::new();
    loop {
        p.ws()?;
        if p.peek() == Some(b')') {
            p.pos += 1;
            return Ok(args);
        }
        args.push(p.value()?);
        if !p.eat(b',')? {
            p.expect(b')')?;
            return Ok(args);
        }
    }
}

// ---- refusals and confirmations ---------------------------------------------------------------

/// Why a statement needs a confirmation.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Caution {
    /// Drops a collection, a database or indexes.
    Drop,
    /// Deletes every document of a collection (an empty filter).
    DeleteAll,
    /// Updates every document of a collection (an empty filter).
    UpdateAll,
    /// A server command that drops data, stops the server or changes the cluster.
    Command,
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Refusal {
    /// `watch()`: change streams never end.
    ChangeStream,
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Check {
    Run,
    Confirm { reason: Caution },
    Refuse { reason: Refusal },
}

/// Commands `runCommand` / `adminCommand` ask about (their name is the first key).
const DANGEROUS_COMMANDS: &[&str] = &[
    "drop",
    "dropDatabase",
    "dropIndexes",
    "deleteIndexes",
    "shutdown",
    "dropUser",
    "dropAllUsersFromDatabase",
    "dropRole",
    "dropAllRolesFromDatabase",
    "renameCollection",
    "replSetStepDown",
    "replSetReconfig",
    "replSetInitiate",
    "removeShard",
    "fsync",
    "setFeatureCompatibilityVersion",
    "compact",
    "killOp",
    "killSessions",
    "killAllSessions",
    "killAllSessionsByPattern",
    "dropSearchIndex",
    "convertToCapped",
    "cleanupOrphaned",
];

fn empty_filter(b: Option<&Bson>) -> bool {
    match b {
        None | Some(Bson::Null) => true,
        Some(Bson::Document(d)) => d.is_empty(),
        _ => false,
    }
}

pub fn check(st: &Statement) -> Check {
    let Statement::Call(call) = st else { return Check::Run };
    let confirm = |reason| Check::Confirm { reason };
    match (call.collection.is_some(), call.method.as_str()) {
        (true, "watch") => Check::Refuse { reason: Refusal::ChangeStream },
        (true, "drop" | "dropIndexes" | "renameCollection") => confirm(Caution::Drop),
        (true, "deleteMany") if empty_filter(call.arg(0)) => confirm(Caution::DeleteAll),
        (true, "updateMany") if empty_filter(call.arg(0)) => confirm(Caution::UpdateAll),
        (false, "dropDatabase") => confirm(Caution::Drop),
        (false, "dropUser" | "killOp") => confirm(Caution::Command),
        (false, "runCommand" | "adminCommand") => match call.arg(0) {
            Some(Bson::Document(cmd)) => command_check(cmd),
            Some(Bson::String(name)) if DANGEROUS_COMMANDS.contains(&name.as_str()) => confirm(Caution::Command),
            _ => Check::Run,
        },
        _ => Check::Run,
    }
}

/// A raw command: the dangerous ones by name, and `delete` / `update` with an empty filter.
pub fn command_check(cmd: &Document) -> Check {
    let Some(name) = cmd.keys().next() else { return Check::Run };
    if DANGEROUS_COMMANDS.contains(&name.as_str()) {
        return Check::Confirm { reason: Caution::Command };
    }
    let statements = |key: &str| match cmd.get(key) {
        Some(Bson::Array(a)) => a.iter().filter_map(|s| s.as_document()).cloned().collect::<Vec<_>>(),
        _ => Vec::new(),
    };
    match name.as_str() {
        "delete"
            if statements("deletes")
                .iter()
                .any(|d| empty_filter(d.get("q")) && d.get("limit") != Some(&Bson::Int32(1))) =>
        {
            Check::Confirm { reason: Caution::DeleteAll }
        }
        "update"
            if statements("updates")
                .iter()
                .any(|u| empty_filter(u.get("q")) && u.get("multi") == Some(&Bson::Boolean(true))) =>
        {
            Check::Confirm { reason: Caution::UpdateAll }
        }
        _ => Check::Run,
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use bson::doc;

    fn parse(s: &str) -> Bson {
        parse_value(s).unwrap_or_else(|e| panic!("{s}: {}", e.located(s)))
    }

    #[test]
    fn relaxed_json_like_mongosh() {
        let v = parse("{ name: 'Ada', \"age\": 36, tags: ['a', \"b\",], nested: { ok: true, n: null }, }");
        assert_eq!(
            v,
            Bson::Document(
                doc! { "name": "Ada", "age": 36, "tags": ["a", "b"], "nested": { "ok": true, "n": Bson::Null } }
            )
        );
        assert_eq!(parse("{ $gt: 5 }"), Bson::Document(doc! { "$gt": 5 }));
        assert_eq!(parse("{ 'a.b': 1, c.d: 2 }"), Bson::Document(doc! { "a.b": 1, "c.d": 2 }));
        assert_eq!(parse("// comment\n{ a: /* x */ 1 }"), Bson::Document(doc! { "a": 1 }));
        assert_eq!(parse("'it\\'s \\u00e9\\n'"), Bson::String("it's é\n".into()));
        assert_eq!(parse("\"\\ud83d\\ude00\""), Bson::String("😀".into()));
    }

    #[test]
    fn numbers_keep_their_type() {
        assert_eq!(parse("5"), Bson::Int32(5));
        assert_eq!(parse("-5"), Bson::Int32(-5));
        assert_eq!(parse("3000000000"), Bson::Int64(3_000_000_000));
        assert_eq!(parse("5.0"), Bson::Double(5.0));
        assert_eq!(parse("1e3"), Bson::Double(1000.0));
        assert_eq!(parse("-0.0").as_f64().map(f64::is_sign_negative), Some(true));
        assert_eq!(parse("NumberLong(5)"), Bson::Int64(5));
        assert_eq!(parse("NumberLong('9223372036854775807')"), Bson::Int64(i64::MAX));
        assert_eq!(parse("NumberInt('7')"), Bson::Int32(7));
        assert_eq!(parse("NumberDecimal('0.10')"), Bson::Decimal128("0.10".parse().unwrap()));
        assert_eq!(parse("Decimal128(0.1)"), Bson::Decimal128("0.1".parse().unwrap()));
        assert!(matches!(parse("NaN"), Bson::Double(f) if f.is_nan()));
        assert_eq!(parse("-Infinity"), Bson::Double(f64::NEG_INFINITY));
    }

    #[test]
    fn shell_constructors() {
        let oid = ObjectId::parse_str("65f1c0ffee00000000000001").unwrap();
        assert_eq!(parse("ObjectId(\"65f1c0ffee00000000000001\")"), Bson::ObjectId(oid));
        assert_eq!(parse("new ObjectId('65f1c0ffee00000000000001')"), Bson::ObjectId(oid));
        assert_eq!(parse("ISODate('2024-05-01T10:00:00Z')"), Bson::DateTime(DateTime::from_millis(1_714_557_600_000)));
        assert_eq!(parse("ISODate('2024-05-01')"), Bson::DateTime(DateTime::from_millis(1_714_521_600_000)));
        assert_eq!(
            parse("new Date('2024-05-01T12:00:00+02:00')"),
            Bson::DateTime(DateTime::from_millis(1_714_557_600_000))
        );
        assert_eq!(parse("new Date(0)"), Bson::DateTime(DateTime::from_millis(0)));
        assert_eq!(parse("Timestamp(5, 2)"), Bson::Timestamp(Timestamp { time: 5, increment: 2 }));
        assert_eq!(parse("Timestamp({t: 5, i: 2})"), Bson::Timestamp(Timestamp { time: 5, increment: 2 }));
        assert_eq!(
            parse("BinData(0, 'AQI=')"),
            Bson::Binary(Binary { subtype: BinarySubtype::Generic, bytes: vec![1, 2] })
        );
        assert_eq!(
            parse("UUID('0e5f3c9a-1b2c-4d5e-8f90-a1b2c3d4e5f6')"),
            Bson::Binary(Binary {
                subtype: BinarySubtype::Uuid,
                bytes: hex_bytes("0e5f3c9a1b2c4d5e8f90a1b2c3d4e5f6").unwrap()
            })
        );
        assert_eq!(parse("MinKey()"), Bson::MinKey);
        assert_eq!(parse("MaxKey"), Bson::MaxKey);
        let Bson::RegularExpression(r) = parse("/^ab\\/c[/]/mi") else { panic!() };
        assert_eq!((r.pattern.as_str(), r.options.as_str()), ("^ab\\/c[/]", "im"));
        assert!(parse_value("ObjectId('nope')").is_err());
        assert!(parse_value("foo").unwrap_err().message.contains("strings need quotes"));
        assert!(parse_value("eval('x')").is_err());
    }

    #[test]
    fn extended_json_wrappers() {
        assert_eq!(parse(r#"{"$numberLong": "42"}"#), Bson::Int64(42));
        assert_eq!(parse(r#"{"$numberInt": "42"}"#), Bson::Int32(42));
        assert_eq!(parse(r#"{"$date": {"$numberLong": "-5"}}"#), Bson::DateTime(DateTime::from_millis(-5)));
        assert_eq!(parse(r#"{"$date": "1970-01-01T00:00:00.007Z"}"#), Bson::DateTime(DateTime::from_millis(7)));
        assert_eq!(
            parse(r#"{"$regex": "a", "$options": "xi"}"#).element_type(),
            bson::spec::ElementType::RegularExpression
        );
        // Query operators stay documents.
        assert_eq!(parse(r#"{"$regex": "a"}"#), Bson::Document(doc! { "$regex": "a" }));
        assert_eq!(parse(r#"{"$type": "string"}"#), Bson::Document(doc! { "$type": "string" }));
        assert_eq!(parse(r#"{"$in": [1, 2]}"#), Bson::Document(doc! { "$in": [1, 2] }));
        assert!(parse_value(r#"{"$oid": 5}"#).is_err());
    }

    /// Every BSON type written as text and read back is the same BSON, byte for byte.
    #[test]
    fn extended_json_round_trips_every_type() {
        let d = all_types();
        let text = ejson_doc(&d);
        let back = parse_document(&text).unwrap_or_else(|e| panic!("{}", e.located(&text)));
        assert_eq!(back.to_vec().unwrap(), d.to_vec().unwrap(), "{text}");
        // Twice, to be sure the text is stable.
        assert_eq!(ejson_doc(&back), text);
    }

    pub fn all_types() -> Document {
        let oid = ObjectId::parse_str("65f1c0ffee00000000000001").unwrap();
        doc! {
            "_id": oid,
            "double": 1.5,
            "doubleWhole": 3.0,
            "doubleNegZero": -0.0,
            "doubleTiny": 5e-324,
            "doubleBig": 1.7976931348623157e308,
            "nan": f64::NAN,
            "inf": f64::INFINITY,
            "ninf": f64::NEG_INFINITY,
            "string": "héllo \"wörld\"\n\t\u{1}",
            "doc": { "z": 1, "a": 2, "2": 3 },
            "array": [1, "two", { "three": 3 }],
            "binary": Binary { subtype: BinarySubtype::Generic, bytes: vec![0, 255, 7] },
            "uuid": Binary { subtype: BinarySubtype::Uuid, bytes: (0..16).collect() },
            "userBinary": Binary { subtype: BinarySubtype::UserDefined(0x80), bytes: vec![9] },
            "undefined": Bson::Undefined,
            "oid": oid,
            "bool": true,
            "date": DateTime::from_millis(1_714_557_600_123),
            "dateOld": DateTime::from_millis(-62_135_596_800_000),
            "dateFar": DateTime::from_millis(253_402_300_800_000),
            "null": Bson::Null,
            "regex": Regex { pattern: "^a.*b$".try_into().unwrap(), options: "im".try_into().unwrap() },
            "dbPointer": db_pointer("shop.orders", oid).unwrap(),
            "code": Bson::JavaScriptCode("function() { return 1; }".into()),
            "symbol": Bson::Symbol("sym".into()),
            "codeWithScope": JavaScriptCodeWithScope { code: "x + 1".into(), scope: doc! { "x": 1 } },
            "int32": 42,
            "int32Min": i32::MIN,
            "timestamp": Timestamp { time: 1_714_557_600, increment: 7 },
            "int64": 42i64,
            "int64Max": i64::MAX,
            "decimal": "1234.5600".parse::<Decimal128>().unwrap(),
            "decimalExp": "-1.0E+12".parse::<Decimal128>().unwrap(),
            "decimalNaN": "NaN".parse::<Decimal128>().unwrap(),
            "minKey": Bson::MinKey,
            "maxKey": Bson::MaxKey,
        }
    }

    #[test]
    fn values_are_written_as_extended_json() {
        assert_eq!(ejson(&Bson::Int64(5)), r#"{"$numberLong": "5"}"#);
        assert_eq!(ejson(&Bson::Double(5.0)), "5.0");
        assert_eq!(ejson(&Bson::Double(1e100)), "1e100");
        assert_eq!(ejson(&Bson::DateTime(DateTime::from_millis(7))), r#"{"$date": "1970-01-01T00:00:00.007Z"}"#);
        assert_eq!(ejson(&Bson::DateTime(DateTime::from_millis(-1))), r#"{"$date": {"$numberLong": "-1"}}"#);
        assert_eq!(ejson(&Bson::String("a\u{2028}".into())), "\"a\\u2028\"");
        let (ns, _) = db_pointer_parts(match &db_pointer("a.b", ObjectId::new()).unwrap() {
            Bson::DbPointer(p) => p,
            _ => panic!(),
        });
        assert_eq!(ns, "a.b");
    }

    #[test]
    fn errors_say_where() {
        let e = parse_value("{\n  a: 1,\n  b: }").unwrap_err();
        assert_eq!(e.located("{\n  a: 1,\n  b: }"), "Line 3, column 6: unexpected '}'");
        assert!(parse_value("{a: 1").unwrap_err().message.contains("text ends"));
        assert!(parse_value("{a: 1, a: 2}").unwrap_err().message.contains("twice"));
        assert!(parse_value("'abc").unwrap_err().message.contains("unclosed string"));
        assert!(parse_value(&"[".repeat(500)).unwrap_err().message.contains("deeply"));
    }

    fn spans(text: &str) -> Vec<&str> {
        split_statements(text).into_iter().map(|(s, e)| &text[s..e]).collect()
    }

    #[test]
    fn statements_split_on_lines_and_semicolons() {
        assert_eq!(spans("show dbs\nuse shop; db.a.find()\n\n"), ["show dbs", "use shop", "db.a.find()"]);
        assert_eq!(
            spans("db.orders.aggregate([\n  { $match: { a: 1 } },\n])\ndb.b.find()"),
            ["db.orders.aggregate([\n  { $match: { a: 1 } },\n])", "db.b.find()"]
        );
        assert_eq!(
            spans("db.a.find()\n  .sort({a: 1})\n  // c\n  .limit(5)\ndb.x"),
            ["db.a.find()\n  .sort({a: 1})\n  // c\n  .limit(5)", "db.x"]
        );
        assert_eq!(
            spans("db.a.find({s: 'a;b\\'\\n'}); db.b.find({r: /[;)]/})"),
            ["db.a.find({s: 'a;b\\'\\n'})", "db.b.find({r: /[;)]/})"]
        );
        assert_eq!(spans("// only a comment\n/* and */"), Vec::<&str>::new());
    }

    #[test]
    fn console_statements() {
        assert_eq!(parse_statement("show dbs").unwrap(), Statement::ShowDbs);
        assert_eq!(parse_statement("show collections;").unwrap(), Statement::ShowCollections);
        assert_eq!(parse_statement("use shop").unwrap(), Statement::Use("shop".into()));
        assert_eq!(parse_statement("db").unwrap(), Statement::CurrentDb);
        let Statement::Call(c) =
            parse_statement("db.orders.find({status: 'paid'}, {_id: 0}).sort({at: -1}).limit(5).skip(10)").unwrap()
        else {
            panic!()
        };
        assert_eq!(c.collection.as_deref(), Some("orders"));
        assert_eq!(c.method, "find");
        assert_eq!(c.args, vec![Bson::Document(doc! {"status": "paid"}), Bson::Document(doc! {"_id": 0})]);
        assert_eq!(
            c.chain,
            vec![
                ("sort".into(), vec![Bson::Document(doc! {"at": -1})]),
                ("limit".into(), vec![Bson::Int32(5)]),
                ("skip".into(), vec![Bson::Int32(10)])
            ]
        );
        let Statement::Call(c) = parse_statement("db.system.users.find()").unwrap() else { panic!() };
        assert_eq!(c.collection.as_deref(), Some("system.users"));
        let Statement::Call(c) = parse_statement("db.getCollection('my-coll').countDocuments({})").unwrap() else {
            panic!()
        };
        assert_eq!((c.collection.as_deref(), c.method.as_str()), (Some("my-coll"), "countDocuments"));
        let Statement::Call(c) = parse_statement("db['odd name'].drop()").unwrap() else { panic!() };
        assert_eq!(c.collection.as_deref(), Some("odd name"));
        let Statement::Call(c) = parse_statement("db.runCommand({ ping: 1 })").unwrap() else { panic!() };
        assert_eq!((c.collection, c.method.as_str()), (None, "runCommand"));
        assert!(parse_statement("db.a.frobnicate()").unwrap_err().message.contains("frobnicate"));
        assert!(parse_statement("db.a.insertOne({}).sort({})").is_err());
        assert!(parse_statement("db.a.find() garbage").is_err());
        assert!(parse_statement("for (;;) {}").unwrap_err().message.contains("isn't a JavaScript shell"));
        assert_eq!(check(&parse_statement("db.a.watch()").unwrap()), Check::Refuse { reason: Refusal::ChangeStream });
    }

    fn check_of(s: &str) -> Check {
        check(&parse_statement(s).unwrap())
    }

    #[test]
    fn dangerous_statements_ask_first() {
        let ask = |reason| Check::Confirm { reason };
        assert_eq!(check_of("db.a.drop()"), ask(Caution::Drop));
        assert_eq!(check_of("db.dropDatabase()"), ask(Caution::Drop));
        assert_eq!(check_of("db.a.dropIndexes()"), ask(Caution::Drop));
        assert_eq!(check_of("db.a.deleteMany({})"), ask(Caution::DeleteAll));
        assert_eq!(check_of("db.a.deleteMany()"), ask(Caution::DeleteAll));
        assert_eq!(check_of("db.a.deleteMany({x: 1})"), Check::Run);
        assert_eq!(check_of("db.a.updateMany({}, {$set: {a: 1}})"), ask(Caution::UpdateAll));
        assert_eq!(check_of("db.a.updateMany({b: 2}, {$set: {a: 1}})"), Check::Run);
        assert_eq!(check_of("db.runCommand({drop: 'a'})"), ask(Caution::Command));
        assert_eq!(check_of("db.adminCommand({shutdown: 1})"), ask(Caution::Command));
        assert_eq!(check_of("db.adminCommand('shutdown')"), ask(Caution::Command));
        assert_eq!(check_of("db.runCommand({delete: 'a', deletes: [{q: {}, limit: 0}]})"), ask(Caution::DeleteAll));
        assert_eq!(
            check_of("db.runCommand({update: 'a', updates: [{q: {}, u: {$set: {x: 1}}, multi: true}]})"),
            ask(Caution::UpdateAll)
        );
        assert_eq!(check_of("db.runCommand({ping: 1})"), Check::Run);
        assert_eq!(check_of("db.a.find({})"), Check::Run);
        assert_eq!(check_of("show dbs"), Check::Run);
    }
}
