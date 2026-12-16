//! The line protocol spoken with a remote `sqlite3` command-line shell (SQLite over SSH).
//! Pure functions, no I/O: see `sqlite_ssh.rs` for the process and the session.
//!
//! # Starting the shell
//!
//! The SSH exec request carries a fixed command, [`launcher`]: no user data is ever put on a
//! shell command line. The binary, the database path and its directory are sent on stdin, one
//! per line, read with `IFS= read -r` and only used quoted (`"$b"`, `"$f"`): a path with spaces,
//! quotes, `$`, `;` or backquotes is just a path. (A line break can't be sent that way: such a
//! path is refused, as is a path starting with `-`, which would read as an option, or `file:`,
//! which would read as a URI; relative ones get `./` in front.) The script reports, as
//! `rg:` lines: whether the binary exists, its `-version`, the resolved directory, whether the
//! file exists / is readable / is writable and whether its directory is writable, then waits for
//! `go` (anything else ends it: "Test connection" never creates nor opens anything). On `go` it
//! prints its PID (kept for Stop) and `exec`s `sqlite3 -batch -init /dev/null <path>`, so the
//! PID is sqlite3's and no `~/.sqliterc` changes the output format.
//!
//! # Settings
//!
//! [`SETUP`] then fixes everything the parsing relies on: `.mode quote` (each value printed as
//! an SQL literal, so its type is known: `NULL`, `12`, `1.5`, `'text'`, `X'00ff'`), `.headers on`,
//! `.changes on` (a `changes: N   total_changes: M` line after each successful statement),
//! `.explain off` (EXPLAIN rows printed like any other), `.bail off`, and the same busy
//! timeout (5 s) and `PRAGMA foreign_keys = ON` as local SQLite connections.
//!
//! # One statement at a time
//!
//! A script is split into statements the way the shell itself does it, with
//! `sqlite3_complete` ([`split_script`]); each is sent on its own, followed by two sentinels
//! carrying a random token and a sequence number ([`Framing`]):
//!
//! ```text
//! <statement>
//! .print rg_<token>_<n>        -> stdout: rg_<token>_<n>
//! .rg_<token>_<n>              -> stderr: Error: unknown command ... "rg_<token>_<n>" ...
//! ```
//!
//! stdout and stderr travel separately over SSH (data / extended data), in no guaranteed order
//! between them, hence a sentinel on each: everything on stdout before the first one is the
//! statement's output (header line, rows, `changes:` line); everything on stderr before the
//! line holding the second one is its error message. The shell flushes stdout before reading
//! each input line, so the sentinel comes as soon as the statement ends. Rows are read as they
//! come (a long result is streamed, and reading pauses with the console's paging), and the next
//! statement is only sent once the previous one is done: a failing statement stops the script,
//! as on a local connection. Leading comments are dropped, a statement without its final `;`
//! gets one, an incomplete one (open string, comment or `BEGIN ... END`) is refused before it
//! is sent (it would swallow the sentinels), and so are the shell's dot-commands (`.tables`...),
//! which would break the protocol.
//!
//! # Values
//!
//! Records are split on line breaks outside quotes (a text value may hold raw line breaks),
//! then parsed as SQL literals ([`parse_record`]): integers stay exact (i64), reals are printed by
//! the shell with up to 20 significant digits (or the shortest round trip, 3.47+), so they read
//! back to the same double, `Inf`/`9.0e+999` are infinities, blobs come as hex. Newer shells
//! (3.50+) print text holding control characters as `unistr('...\u000a...')`; that, `char()`,
//! `replace()` and `||` are understood too. The JSON sent to the UI is built by the same
//! functions as for local SQLite (`int`, `float`, `blob` in db.rs). The one loss: the shell reads
//! text through C strings, so a text value holding a NUL character is cut there.

/// Oldest sqlite3 the protocol was checked against (its output formats are stable since).
pub const MIN_VERSION: (u32, u32, u32) = (3, 28, 0);

/// The busy timeout of every remote session, as local connections.
pub const BUSY_TIMEOUT_MS: u32 = 5000;

/// Fixed command line of the SSH exec request (see the module docs). Free of `'` and `\`, so it
/// reads the same in any login shell (sh, bash, zsh, dash, ash, fish, csh) inside single quotes.
const SCRIPT: &str = concat!(
    "IFS= read -r b || exit 90; IFS= read -r f || exit 90; IFS= read -r d || exit 90; ",
    "if command -v \"$b\" >/dev/null 2>&1; then :; else echo rg:nobin; exit 0; fi; ",
    "v=$(\"$b\" -version </dev/null 2>&1); printf \"rg:version:%s\\n\" \"$v\"; ",
    "a=$(cd \"$d\" 2>/dev/null && pwd -P); printf \"rg:dir:%s\\n\" \"$a\"; ",
    "dw=0; [ -w \"$d\" ] && dw=1; ",
    "if [ -d \"$f\" ]; then echo rg:file:dir; ",
    "elif [ -e \"$f\" ]; then r=0; w=0; [ -r \"$f\" ] && r=1; [ -w \"$f\" ] && w=1; echo \"rg:file:exists:$r:$w:$dw\"; ",
    "else echo \"rg:file:missing:$dw\"; fi; ",
    "IFS= read -r go || exit 0; [ \"$go\" = go ] || exit 0; ",
    "echo \"rg:pid:$$\"; exec \"$b\" -batch -init /dev/null \"$f\""
);

/// The command of the SSH exec request.
pub fn launcher() -> String {
    format!("sh -c '{SCRIPT}'")
}

/// What the launcher reports before starting sqlite3.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileState {
    Directory,
    Missing { dir_writable: bool },
    Exists { readable: bool, writable: bool, dir_writable: bool },
}

/// Parses an `rg:file:...` line (without the `rg:file:` prefix).
pub fn parse_file_state(s: &str) -> Option<FileState> {
    let parts: Vec<&str> = s.trim().split(':').collect();
    let flag = |i: usize| parts.get(i).map(|p| *p == "1");
    match *parts.first()? {
        "dir" => Some(FileState::Directory),
        "missing" => Some(FileState::Missing { dir_writable: flag(1)? }),
        "exists" => Some(FileState::Exists { readable: flag(1)?, writable: flag(2)?, dir_writable: flag(3)? }),
        _ => None,
    }
}

/// The path as sent to the server, its directory, and its file name. `~/x` and relative paths
/// are relative to the SSH user's home (where the exec request starts).
pub fn remote_path(path: &str) -> Result<(String, String, String), String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("Enter the path of the database file on the server".into());
    }
    if path.contains(['\n', '\r', '\0']) {
        return Err("The path of the database file can't contain line breaks".into());
    }
    let path = if path == "~" {
        return Err("The path names the home folder: add the database file's name".into());
    } else if let Some(rest) = path.strip_prefix("~/") {
        rest.trim_start_matches('/').to_owned()
    } else if path.starts_with('~') {
        return Err("Only ~/ (your own home folder) is understood in the path: write the full path instead".into());
    } else {
        path.to_owned()
    };
    if path.ends_with('/') || path.is_empty() {
        return Err("The path names a folder: add the database file's name".into());
    }
    // Relative: `./` keeps `-x.db` from reading as an option and `file:x` as a URI.
    let path = if path.starts_with('/') || path.starts_with("./") { path } else { format!("./{path}") };
    let (dir, name) = match path.rfind('/') {
        Some(0) => ("/".to_owned(), path[1..].to_owned()),
        Some(i) => (path[..i].to_owned(), path[i + 1..].to_owned()),
        None => (".".to_owned(), path.clone()),
    };
    Ok((path, dir, name))
}

/// `3.45.3 2024-04-15 ...` -> (3, 45, 3).
pub fn parse_version(s: &str) -> Option<(u32, u32, u32)> {
    let first = s.split_whitespace().next()?;
    let mut it = first.split('.').map(|p| p.parse::<u32>());
    let major = it.next()?.ok()?;
    let minor = it.next()?.ok()?;
    let patch = it.next().unwrap_or(Ok(0)).ok()?;
    Some((major, minor, patch))
}

/// Shell settings sent once the shell runs (see the module docs).
pub const SETUP: &str = ".bail off\n.echo off\n.headers on\n.mode quote\n.nullvalue NULL\n.changes on\n\
                         .explain off\n.timer off\n.eqp off\n.stats off\n.timeout 5000\n";

/// The sentinels of one exchange.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Framing {
    pub mark: String,
}

impl Framing {
    pub fn new(token: &str, seq: u64) -> Self {
        Framing { mark: format!("rg_{token}_{seq}") }
    }

    /// The statement followed by its two sentinels.
    pub fn wrap(&self, statement: &str) -> String {
        format!("{statement}\n.print {m}\n.{m}\n", m = self.mark)
    }
}

// ---- statements ------------------------------------------------------------

/// `sqlite3_complete`: whether `sql` ends a statement (as the shell decides when to run it).
pub fn complete(sql: &str) -> bool {
    let Ok(c) = std::ffi::CString::new(sql) else { return false };
    // SAFETY: a valid NUL-terminated string; sqlite3_complete only reads it.
    unsafe { libsqlite3_sys::sqlite3_complete(c.as_ptr()) != 0 }
}

/// Splits a script into statements, each ending with its `;` (the last one may lack it).
pub fn split_script(script: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut start = 0;
    for (i, _) in script.match_indices(';') {
        let piece = &script[start..=i];
        if complete(piece) {
            out.push(piece.to_owned());
            start = i + 1;
        }
    }
    if !strip_leading(&script[start..]).is_empty() {
        out.push(script[start..].to_owned());
    }
    out.retain(|p| !matches!(strip_leading(p), "" | ";"));
    out
}

/// `sql` without its leading white space and comments.
pub fn strip_leading(sql: &str) -> &str {
    let mut s = sql;
    loop {
        let t = s.trim_start();
        if let Some(rest) = t.strip_prefix("--") {
            s = rest.find('\n').map(|i| &rest[i + 1..]).unwrap_or("");
        } else if let Some(rest) = t.strip_prefix("/*") {
            s = rest.find("*/").map(|i| &rest[i + 2..]).unwrap_or("");
        } else {
            return t;
        }
    }
}

/// A statement ready to send: leading comments dropped, the final `;` there. Errors for what
/// can't be sent: dot-commands, NUL characters, incomplete statements.
pub fn prepare(piece: &str) -> Result<String, String> {
    let s = strip_leading(piece);
    if s.contains('\0') {
        return Err("SQL sent over SSH can't contain NUL characters".into());
    }
    if s.starts_with('.') {
        return Err("sqlite3 dot-commands (.tables, .schema...) aren't available here: use SQL \
             (e.g. SELECT name FROM sqlite_master)"
            .into());
    }
    if s.starts_with('#') {
        return Err("near \"#\": syntax error".into());
    }
    if complete(s) {
        return Ok(s.to_owned());
    }
    let closed = format!("{s}\n;");
    if complete(&closed) {
        Ok(closed)
    } else {
        Err("incomplete input (an unterminated string, comment or BEGIN ... END block)".into())
    }
}

/// Whether the statement returns rows that a view could describe (SELECT, WITH, VALUES).
pub fn is_query(stmt: &str) -> bool {
    let word: String = strip_leading(stmt).chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    matches!(word.to_ascii_uppercase().as_str(), "SELECT" | "WITH" | "VALUES")
}

/// A prepared statement without its final `;`, to wrap it in another one.
pub fn body(stmt: &str) -> &str {
    let t = stmt.trim_end();
    t.strip_suffix(';').unwrap_or(t)
}

/// A text value as an SQL literal (`NULL` for none). Two characters can't go through the shell's
/// line reader as they are: NUL (ends a C string) and CR (dropped before a line break): they are
/// written `char(0)` / `char(13)`, concatenated.
pub fn literal(v: Option<&str>) -> String {
    let Some(s) = v else { return "NULL".into() };
    let quoted = |part: &str| format!("'{}'", part.replace('\'', "''"));
    if !s.contains(['\0', '\r']) {
        return quoted(s);
    }
    let mut parts = Vec::new();
    let mut rest = s;
    while let Some(i) = rest.find(['\0', '\r']) {
        parts.push(quoted(&rest[..i]));
        parts.push(format!("char({})", rest.as_bytes()[i]));
        rest = &rest[i + 1..];
    }
    parts.push(quoted(rest));
    format!("({})", parts.join(" || "))
}

/// Replaces the `?` / `?NNN` parameters of `sql` with literals of `binds` (SQLite numbering: a
/// bare `?` takes the next number after the largest used so far). Strings, quoted identifiers
/// and comments are left alone.
pub fn inline_binds(sql: &str, binds: &[Option<String>]) -> Result<String, String> {
    let b = sql.as_bytes();
    let mut out = String::with_capacity(sql.len() + 16 * binds.len());
    let mut i = 0;
    let mut last = 0; // start of the text not copied yet
    let mut max = 0usize;
    while i < b.len() {
        match b[i] {
            q @ (b'\'' | b'"' | b'`') => {
                i += 1;
                while i < b.len() {
                    if b[i] == q {
                        if b.get(i + 1) == Some(&q) {
                            i += 2;
                            continue;
                        }
                        break;
                    }
                    i += 1;
                }
                i += 1;
            }
            b'[' => {
                while i < b.len() && b[i] != b']' {
                    i += 1;
                }
                i += 1;
            }
            b'-' if b.get(i + 1) == Some(&b'-') => {
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i += 2;
                while i < b.len() && !(b[i] == b'*' && b.get(i + 1) == Some(&b'/')) {
                    i += 1;
                }
                i += 2;
            }
            b'?' => {
                out.push_str(&sql[last..i]);
                let digits = b[i + 1..].iter().take_while(|c| c.is_ascii_digit()).count();
                let n = if digits > 0 {
                    sql[i + 1..i + 1 + digits].parse::<usize>().map_err(|e| e.to_string())?
                } else {
                    max + 1
                };
                max = max.max(n);
                let v = binds.get(n.wrapping_sub(1)).ok_or_else(|| format!("No value for parameter ?{n}"))?;
                out.push_str(&literal(v.as_deref()));
                i += 1 + digits;
                last = i;
            }
            _ => i += 1,
        }
    }
    out.push_str(&sql[last.min(sql.len())..]);
    Ok(out)
}

// ---- output ----------------------------------------------------------------

/// A value as the shell printed it.
#[derive(Debug, Clone, PartialEq)]
pub enum CliValue {
    Null,
    Int(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
}

impl CliValue {
    /// The storage class, as `typeof()` names it (upper case, like sqlx's type names).
    pub fn type_name(&self) -> &'static str {
        match self {
            CliValue::Null => "NULL",
            CliValue::Int(_) => "INTEGER",
            CliValue::Real(_) => "REAL",
            CliValue::Text(_) => "TEXT",
            CliValue::Blob(_) => "BLOB",
        }
    }

    /// The text of the value (`None` for NULL), as local introspection queries render it.
    pub fn text(&self) -> Option<String> {
        super::text(super::sqlite_ssh::to_json(self.clone()))
    }
}

/// Splits the shell's stdout into records: a line break ends one unless it is inside quotes.
#[derive(Default, Debug)]
pub struct RecordScanner {
    scanned: usize,
    in_quote: bool,
}

impl RecordScanner {
    /// The length of the first record of `buf` (without its line break), if it is complete.
    /// Bytes already looked at aren't looked at again; call `reset` once the record is taken.
    pub fn find(&mut self, buf: &[u8]) -> Option<usize> {
        while self.scanned < buf.len() {
            let c = buf[self.scanned];
            if c == b'\'' {
                self.in_quote = !self.in_quote;
            } else if c == b'\n' && !self.in_quote {
                return Some(self.scanned);
            }
            self.scanned += 1;
        }
        None
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

/// `changes: 2   total_changes: 7` -> (2, 7).
pub fn parse_changes(line: &[u8]) -> Option<(i64, i64)> {
    let s = std::str::from_utf8(line).ok()?;
    let rest = s.strip_prefix("changes:")?;
    let (changes, total) = rest.split_once("total_changes:")?;
    Some((changes.trim().parse().ok()?, total.trim().parse().ok()?))
}

/// One record of `.mode quote` output: comma-separated SQL literals.
pub fn parse_record(line: &[u8]) -> Result<Vec<CliValue>, String> {
    let mut p = Parser { b: line, i: 0 };
    let mut out = Vec::new();
    if line.is_empty() {
        return Ok(out);
    }
    loop {
        out.push(p.expr()?);
        p.ws();
        match p.peek() {
            None => return Ok(out),
            Some(b',') => p.i += 1,
            Some(c) => return Err(p.error(&format!("unexpected '{}'", c as char))),
        }
    }
}

struct Parser<'a> {
    b: &'a [u8],
    i: usize,
}

impl Parser<'_> {
    fn peek(&self) -> Option<u8> {
        self.b.get(self.i).copied()
    }

    fn ws(&mut self) {
        while self.peek().is_some_and(|c| c == b' ') {
            self.i += 1;
        }
    }

    fn error(&self, what: &str) -> String {
        let shown = String::from_utf8_lossy(&self.b[..self.b.len().min(200)]);
        format!("Unexpected output from sqlite3 ({what} at byte {}): {shown}", self.i)
    }

    /// term ('||' term)*
    fn expr(&mut self) -> Result<CliValue, String> {
        let mut v = self.term()?;
        loop {
            self.ws();
            if self.b[self.i..].starts_with(b"||") {
                self.i += 2;
                self.ws();
                let rhs = self.term()?;
                v = CliValue::Text(format!("{}{}", as_text(&v), as_text(&rhs)));
            } else {
                return Ok(v);
            }
        }
    }

    fn quoted(&mut self) -> Result<Vec<u8>, String> {
        // At the opening quote.
        self.i += 1;
        let mut out = Vec::new();
        loop {
            match self.peek() {
                None => return Err(self.error("unterminated string")),
                Some(b'\'') if self.b.get(self.i + 1) == Some(&b'\'') => {
                    out.push(b'\'');
                    self.i += 2;
                }
                Some(b'\'') => {
                    self.i += 1;
                    return Ok(out);
                }
                Some(c) => {
                    out.push(c);
                    self.i += 1;
                }
            }
        }
    }

    fn term(&mut self) -> Result<CliValue, String> {
        self.ws();
        let rest = &self.b[self.i..];
        match self.peek() {
            Some(b'\'') => Ok(CliValue::Text(String::from_utf8_lossy(&self.quoted()?).into_owned())),
            Some(b'X' | b'x') if rest.get(1) == Some(&b'\'') => {
                self.i += 1;
                let hex = self.quoted()?;
                decode_hex(&hex).map(CliValue::Blob).ok_or_else(|| self.error("bad blob"))
            }
            Some(b'(') => {
                self.i += 1;
                let v = self.expr()?;
                self.ws();
                if self.peek() != Some(b')') {
                    return Err(self.error("expected ')'"));
                }
                self.i += 1;
                Ok(v)
            }
            Some(c) if c.is_ascii_digit() || c == b'-' || c == b'+' || c == b'.' => self.number(),
            Some(c) if c.is_ascii_alphabetic() => {
                let len = rest.iter().take_while(|c| c.is_ascii_alphanumeric() || **c == b'_').count();
                let word = String::from_utf8_lossy(&rest[..len]).to_ascii_lowercase();
                if word == "null" {
                    self.i += len;
                    return Ok(CliValue::Null);
                }
                if word == "inf" || word == "infinity" {
                    self.i += len;
                    return Ok(CliValue::Real(f64::INFINITY));
                }
                self.i += len;
                self.ws();
                if self.peek() != Some(b'(') {
                    return Err(self.error(&format!("unknown word {word}")));
                }
                self.i += 1;
                let mut args = Vec::new();
                loop {
                    self.ws();
                    if self.peek() == Some(b')') {
                        self.i += 1;
                        break;
                    }
                    args.push(self.expr()?);
                    self.ws();
                    match self.peek() {
                        Some(b',') => self.i += 1,
                        Some(b')') => {
                            self.i += 1;
                            break;
                        }
                        _ => return Err(self.error("expected ',' or ')'")),
                    }
                }
                call(&word, &args).ok_or_else(|| self.error(&format!("unknown function {word}")))
            }
            _ => Err(self.error("expected a value")),
        }
    }

    fn number(&mut self) -> Result<CliValue, String> {
        let start = self.i;
        let neg_inf = |s: &[u8]| s.eq_ignore_ascii_case(b"-inf") || s.eq_ignore_ascii_case(b"-infinity");
        while self.peek().is_some_and(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'+')) {
            self.i += 1;
        }
        let tok = &self.b[start..self.i];
        if neg_inf(tok) {
            return Ok(CliValue::Real(f64::NEG_INFINITY));
        }
        let s = std::str::from_utf8(tok).map_err(|_| self.error("bad number"))?;
        let is_real = s.contains(['.', 'e', 'E']);
        if !is_real && let Ok(n) = s.parse::<i64>() {
            return Ok(CliValue::Int(n));
        }
        s.parse::<f64>().map(CliValue::Real).map_err(|_| self.error("bad number"))
    }
}

fn as_text(v: &CliValue) -> String {
    match v {
        CliValue::Null => String::new(),
        CliValue::Int(n) => n.to_string(),
        CliValue::Real(r) => r.to_string(),
        CliValue::Text(s) => s.clone(),
        CliValue::Blob(b) => String::from_utf8_lossy(b).into_owned(),
    }
}

/// The functions newer shells use to print text: unistr(), char(), replace().
fn call(name: &str, args: &[CliValue]) -> Option<CliValue> {
    match (name, args) {
        ("unistr", [s]) => Some(CliValue::Text(unistr(&as_text(s))?)),
        ("char", codes) => codes
            .iter()
            .map(|c| match c {
                CliValue::Int(n) => char::from_u32(u32::try_from(*n).ok()?),
                _ => None,
            })
            .collect::<Option<String>>()
            .map(CliValue::Text),
        ("replace", [s, from, to]) => {
            let (s, from, to) = (as_text(s), as_text(from), as_text(to));
            Some(CliValue::Text(if from.is_empty() { s } else { s.replace(&from, &to) }))
        }
        _ => None,
    }
}

/// SQLite's unistr(): `\\`, `\XXXX`, `\uXXXX`, `\+XXXXXX`, `\UXXXXXXXX`.
fn unistr(s: &str) -> Option<String> {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        let digits = match chars.peek()? {
            '\\' => {
                chars.next();
                out.push('\\');
                continue;
            }
            'u' => {
                chars.next();
                4
            }
            '+' => {
                chars.next();
                6
            }
            'U' => {
                chars.next();
                8
            }
            _ => 4,
        };
        let hex: String = (0..digits).filter_map(|_| chars.next()).collect();
        out.push(char::from_u32(u32::from_str_radix(&hex, 16).ok()?).unwrap_or('\u{FFFD}'));
    }
    Some(out)
}

fn decode_hex(hex: &[u8]) -> Option<Vec<u8>> {
    if !hex.len().is_multiple_of(2) {
        return None;
    }
    hex.chunks(2).map(|p| u8::from_str_radix(std::str::from_utf8(p).ok()?, 16).ok()).collect()
}

/// The message of an error the shell printed on stderr: its first line, without the shell's
/// `Parse error near line 12:` prefix (line numbers of the shell's input mean nothing here)
/// nor the extended error code it appends.
pub fn clean_error(stderr: &str) -> String {
    let first = stderr.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("unknown error");
    let mut msg = first.strip_prefix("Error: ").unwrap_or(first);
    for prefix in ["Parse error near line ", "Runtime error near line ", "Error near line ", "near line "] {
        if let Some(rest) = msg.strip_prefix(prefix)
            && let Some((_, m)) = rest.split_once(": ")
        {
            msg = m;
            break;
        }
    }
    for prefix in ["Parse error: ", "Runtime error: ", "in prepare, "] {
        msg = msg.strip_prefix(prefix).unwrap_or(msg);
    }
    // "UNIQUE constraint failed: t.id (19)" -> without " (19)".
    let msg = match msg.rsplit_once(" (") {
        Some((m, code)) if code.strip_suffix(')').is_some_and(|c| c.parse::<u32>().is_ok()) => m,
        _ => msg,
    };
    if msg.contains("database is locked") || msg.contains("database table is locked") {
        return format!(
            "{msg}: another process (the application?) kept the database locked for more than {} s. Try again.",
            BUSY_TIMEOUT_MS / 1000
        );
    }
    msg.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(s: &str) -> Vec<CliValue> {
        parse_record(s.as_bytes()).unwrap()
    }

    #[test]
    fn values_of_every_shell_version() {
        use CliValue::*;
        // 3.45 (and 3.28, 3.34): raw line breaks in quotes, 20-digit reals, Inf.
        assert_eq!(
            rec(
                "1,'NULL',NULL,9223372036854775807,0.10000000000000000555,Inf,-Inf,2.0,X'00ff41','it''s\nmulti\\n\rx','é😀','',X''"
            ),
            vec![
                Int(1),
                Text("NULL".into()),
                Null,
                Int(i64::MAX),
                Real(0.1),
                Real(f64::INFINITY),
                Real(f64::NEG_INFINITY),
                Real(2.0),
                Blob(vec![0, 0xff, 0x41]),
                Text("it's\nmulti\\n\rx".into()),
                Text("é😀".into()),
                Text(String::new()),
                Blob(vec![]),
            ]
        );
        // 3.55: shortest reals, 9.0e+999, lower-case blobs, unistr() for control characters.
        assert_eq!(
            rec(
                r"0.1,9.0e+999,-9.0e+999,0.33333333333333332,x'00ff41',unistr('it''s\u000amulti\\nline\u000dx'),unistr('a\u0001b')"
            ),
            vec![
                Real(0.1),
                Real(f64::INFINITY),
                Real(f64::NEG_INFINITY),
                Real(1.0 / 3.0),
                Blob(vec![0, 0xff, 0x41]),
                Text("it's\nmulti\\nline\rx".into()),
                Text("a\u{1}b".into()),
            ]
        );
        assert_eq!(rec("-9223372036854775808,-0.5,1e-300"), vec![Int(i64::MIN), Real(-0.5), Real(1e-300)]);
        assert_eq!(
            rec("replace(replace('a\\r\\nb','\\r',char(13)),'\\n',char(10)),'x'||char(0)"),
            vec![Text("a\r\nb".into()), Text("x\0".into())]
        );
        assert_eq!(rec("unistr('\\U0001F600\\+01F600\\0041')"), vec![Text("😀😀A".into())]);
        assert_eq!(rec("'1','a,b','x''y'"), vec![Text("1".into()), Text("a,b".into()), Text("x'y".into())]);
        assert!(rec("").is_empty());
        assert!(parse_record(b"1,'open").is_err());
        assert!(parse_record(b"1 2").is_err());
        assert!(parse_record(b"bogus(1)").is_err());
    }

    #[test]
    fn exact_reals_read_back_to_the_same_double() {
        for r in [0.1f64, 1.0 / 3.0, 1e308, 5e-324, -123.456e-7, 2f64.powi(60) + 1024.0] {
            // What %!.20g prints.
            let printed = format!("{r:.19e}");
            assert_eq!(rec(&printed), vec![CliValue::Real(r)], "{printed}");
        }
    }

    #[test]
    fn records_split_on_line_breaks_outside_quotes() {
        let buf = b"'a\nb',1\nchanges: 0   total_changes: 0\nrest";
        let mut s = RecordScanner::default();
        let n = s.find(buf).unwrap();
        assert_eq!(&buf[..n], b"'a\nb',1");
        s.reset();
        let rest = &buf[n + 1..];
        let m = s.find(rest).unwrap();
        assert_eq!(parse_changes(&rest[..m]), Some((0, 0)));
        s.reset();
        assert_eq!(s.find(&rest[m + 1..]), None, "incomplete record");
        // Fed in pieces: the state carries over.
        let mut s = RecordScanner::default();
        assert_eq!(s.find(b"'x\n"), None);
        assert_eq!(s.find(b"'x\ny'\n"), Some(5));
        assert_eq!(parse_changes(b"changes:   3   total_changes: 12"), Some((3, 12)));
        assert_eq!(parse_changes(b"'changes: 1'"), None);
    }

    #[test]
    fn scripts_split_like_the_shell() {
        let parts = split_script(
            "-- intro\nSELECT 1; SELECT 'a;b';\nCREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1; SELECT 2; END;\n\
             /* c */ ;; SELECT 3 -- no semicolon",
        );
        assert_eq!(parts.len(), 4, "{parts:?}");
        assert_eq!(prepare(&parts[0]).unwrap(), "SELECT 1;");
        assert_eq!(prepare(&parts[1]).unwrap(), "SELECT 'a;b';");
        assert!(prepare(&parts[2]).unwrap().ends_with("END;"));
        assert_eq!(prepare(&parts[3]).unwrap(), "SELECT 3 -- no semicolon\n;");
        assert!(split_script("  -- only a comment\n").is_empty());
        assert!(prepare(".tables").unwrap_err().contains("dot-commands"));
        assert!(prepare("/* x */ .shell rm -rf /").unwrap_err().contains("dot-commands"));
        assert!(prepare("SELECT 'open").unwrap_err().contains("incomplete"));
        assert!(prepare("SELECT 1 /* open").unwrap_err().contains("incomplete"));
        assert!(prepare("SELECT 'a\0'").unwrap_err().contains("NUL"));
        assert!(is_query("/* c */ with x as (select 1) select * from x"));
        assert!(is_query("VALUES (1)"));
        assert!(!is_query("INSERT INTO t VALUES (1)"));
        assert_eq!(body("SELECT 1 -- c\n;"), "SELECT 1 -- c\n");
    }

    #[test]
    fn literals_and_parameters() {
        assert_eq!(literal(None), "NULL");
        assert_eq!(literal(Some("it's")), "'it''s'");
        assert_eq!(literal(Some("a\0b")), "('a' || char(0) || 'b')");
        assert_eq!(literal(Some("x\r\n")), "('x' || char(13) || '\n')");
        assert_eq!(literal(Some("x';\n.shell id\n--")), "'x'';\n.shell id\n--'");
        let sql = inline_binds(
            "UPDATE t SET \"a?\" = ? WHERE k = ? AND s = '?' -- ?\n AND j = ?",
            &[Some("v'1".into()), None, Some("2".into())],
        )
        .unwrap();
        assert_eq!(sql, "UPDATE t SET \"a?\" = 'v''1' WHERE k = NULL AND s = '?' -- ?\n AND j = '2'");
        let numbered =
            inline_binds("SELECT ?2, ?1, ?, ?2 /* ? */", &[Some("a".into()), Some("b".into()), Some("c".into())])
                .unwrap();
        assert_eq!(numbered, "SELECT 'b', 'a', 'c', 'b' /* ? */");
        assert!(inline_binds("SELECT ?, ?", &[None]).unwrap_err().contains("?2"));
    }

    #[test]
    fn errors_lose_the_shell_prefixes() {
        assert_eq!(
            clean_error("Parse error near line 17: no such table: nope\n  SELECT\n  ^--- here\n"),
            "no such table: nope"
        );
        assert_eq!(
            clean_error("Runtime error near line 23: UNIQUE constraint failed: t.id (19)"),
            "UNIQUE constraint failed: t.id"
        );
        assert_eq!(clean_error("Error: near line 3: integer overflow"), "integer overflow");
        assert_eq!(clean_error("Error near line 23: integer overflow"), "integer overflow");
        assert_eq!(clean_error("Error: in prepare, no such table: z"), "no such table: z");
        assert_eq!(
            clean_error("Parse error near line 2: near \"SELEC\": syntax error"),
            "near \"SELEC\": syntax error"
        );
        assert!(clean_error("Runtime error near line 4: database is locked (5)").contains("more than 5 s"));
    }

    #[test]
    fn launcher_and_paths() {
        assert!(!SCRIPT.contains('\''), "the script goes inside single quotes");
        assert!(!SCRIPT.contains("\\\\"), "no escaped backslash: fish reads those differently");
        assert!(launcher().starts_with("sh -c '"));
        let ok = |p: &str| remote_path(p).unwrap();
        assert_eq!(ok("/var/www/app/database/database.sqlite").1, "/var/www/app/database");
        assert_eq!(
            ok("~/app/database/database.sqlite"),
            ("./app/database/database.sqlite".into(), "./app/database".into(), "database.sqlite".into())
        );
        assert_eq!(ok("db.sqlite"), ("./db.sqlite".into(), ".".into(), "db.sqlite".into()));
        assert_eq!(ok("-rf.db").0, "./-rf.db", "never an option");
        assert_eq!(ok("file:x.db?mode=memory").0, "./file:x.db?mode=memory", "never a URI");
        assert_eq!(ok("/x.db").1, "/");
        assert_eq!(ok("/my dir/it's $HOME; `id`.db").2, "it's $HOME; `id`.db");
        for bad in ["", "  ", "~", "~root/x.db", "/a/\nb", "/a/dir/"] {
            assert!(remote_path(bad).is_err(), "{bad:?}");
        }
        assert_eq!(parse_version("3.45.3 2024-04-15 13:34:05 8653b75 (64-bit)"), Some((3, 45, 3)));
        assert_eq!(parse_version("3.8 x"), Some((3, 8, 0)));
        assert_eq!(parse_version("sh: sqlite3: not found"), None);
        assert_eq!(
            parse_file_state("exists:1:0:1"),
            Some(FileState::Exists { readable: true, writable: false, dir_writable: true })
        );
        assert_eq!(parse_file_state("missing:0"), Some(FileState::Missing { dir_writable: false }));
        assert_eq!(parse_file_state("dir"), Some(FileState::Directory));
        assert_eq!(Framing::new("ab", 3).wrap("SELECT 1;"), "SELECT 1;\n.print rg_ab_3\n.rg_ab_3\n");
    }
}
