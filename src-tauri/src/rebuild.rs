//! SQLite table rebuild: the "other ALTER TABLE changes" procedure of
//! <https://www.sqlite.org/lang_altertable.html#otheralter> for what `ALTER TABLE` can't do in
//! place (type / NOT NULL / DEFAULT of an existing column, adding or dropping a foreign key or a
//! UNIQUE constraint). The new `CREATE TABLE` is the stored one with only the requested pieces
//! changed: everything else (AUTOINCREMENT, WITHOUT ROWID, STRICT, collations, generated columns,
//! CHECK / UNIQUE constraints) is kept as written. If that SQL can't be read, nothing is done.

use serde::{Deserialize, Serialize};
use sqlx::sqlite::SqliteConnection;
use sqlx::{AssertSqlSafe, Connection, Executor, Row};

use super::{Backend, Session, quote_ansi};
use crate::error::{Error, Result};

/// What the structure editor asks for. Columns are named as the table has them now (`orig`);
/// a new name means a rename, done after the rebuild with `RENAME COLUMN`.
#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct RebuildSpec {
    /// Changed existing columns (by `orig`) and new columns (no `orig`), in order.
    pub columns: Vec<ColumnChange>,
    pub drop_columns: Vec<String>,
    pub drop_foreign_keys: Vec<ForeignKeyRef>,
    pub add_foreign_keys: Vec<NewForeignKey>,
    /// Indexes to drop, including `sqlite_autoindex_*` ones (their UNIQUE constraint goes away).
    pub drop_indexes: Vec<String>,
    pub add_indexes: Vec<NewIndex>,
}

#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct ColumnChange {
    pub orig: Option<String>,
    pub name: String,
    /// `None`: unchanged. For a new column, absent fields mean no type / nullable / no default.
    #[serde(rename = "type")]
    pub data_type: Option<String>,
    pub nullable: Option<bool>,
    /// A SQL expression; `Some("")` removes the default.
    pub default: Option<String>,
}

#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct ForeignKeyRef {
    pub columns: Vec<String>,
    pub ref_table: String,
}

#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct NewForeignKey {
    /// Final column names (a renamed column by its new name).
    pub columns: Vec<String>,
    pub ref_table: String,
    pub ref_columns: Vec<String>,
    pub on_delete: String,
    pub on_update: String,
}

#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct NewIndex {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
}

#[derive(Serialize, Debug)]
pub struct RebuildPlan {
    /// The whole script, as it runs (pragmas and transaction included).
    pub script: Vec<String>,
    pub warnings: Vec<String>,
}

// ---------- lexer ----------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Word,
    /// "x", `x` or [x]
    Ident,
    Str,
    Num,
    Punct,
}

#[derive(Clone, Copy, Debug)]
struct Tok {
    kind: Kind,
    start: usize,
    end: usize,
}

type ParseResult<T> = std::result::Result<T, String>;

fn lex(sql: &str) -> ParseResult<Vec<Tok>> {
    let b = sql.as_bytes();
    let close = |mut j: usize, q: u8| -> ParseResult<usize> {
        j += 1;
        loop {
            match b.get(j) {
                None => return Err("unclosed quote".into()),
                Some(&c) if c == q && b.get(j + 1) == Some(&q) => j += 2,
                Some(&c) if c == q => return Ok(j + 1),
                _ => j += 1,
            }
        }
    };
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_' || c == b'$' || c >= 0x80;
    let mut out = vec![];
    let mut i = 0;
    while i < b.len() {
        let start = i;
        let kind = match b[i] {
            c if c.is_ascii_whitespace() => {
                i += 1;
                continue;
            }
            b'-' if b.get(i + 1) == Some(&b'-') => {
                i = sql[i..].find('\n').map_or(b.len(), |p| i + p);
                continue;
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i = sql[i + 2..].find("*/").map_or(b.len(), |p| i + 2 + p + 2);
                continue;
            }
            b'\'' => {
                i = close(i, b'\'')?;
                Kind::Str
            }
            b'x' | b'X' if b.get(i + 1) == Some(&b'\'') => {
                i = close(i + 1, b'\'')?;
                Kind::Str
            }
            b'"' | b'`' => {
                i = close(i, b[i])?;
                Kind::Ident
            }
            b'[' => {
                i = sql[i..].find(']').map(|p| i + p + 1).ok_or("unclosed [")?;
                Kind::Ident
            }
            c if c.is_ascii_digit() || (c == b'.' && b.get(i + 1).is_some_and(u8::is_ascii_digit)) => {
                i += 1;
                while i < b.len()
                    && (word(b[i]) || b[i] == b'.' || (matches!(b[i], b'+' | b'-') && matches!(b[i - 1], b'e' | b'E')))
                {
                    i += 1;
                }
                Kind::Num
            }
            c if word(c) => {
                while i < b.len() && word(b[i]) {
                    i += 1;
                }
                Kind::Word
            }
            _ => {
                i += 1;
                Kind::Punct
            }
        };
        out.push(Tok { kind, start, end: i });
    }
    Ok(out)
}

/// The name an identifier token stands for.
fn unquote(s: &str) -> String {
    let inner = || &s[1..s.len() - 1];
    match s.as_bytes().first() {
        Some(b'"') => inner().replace("\"\"", "\""),
        Some(b'`') => inner().replace("``", "`"),
        Some(b'\'') => inner().replace("''", "'"),
        Some(b'[') => inner().to_owned(),
        _ => s.to_owned(),
    }
}

/// Does this SQL name `name` as an identifier (outside string literals)? Used to find what a
/// dropped column takes with it; a false positive only skips something, with a warning.
fn mentions(sql: &str, name: &str) -> bool {
    lex(sql).map_or(true, |toks| {
        toks.iter().any(|t| {
            matches!(t.kind, Kind::Word | Kind::Ident) && unquote(&sql[t.start..t.end]).eq_ignore_ascii_case(name)
        })
    })
}

// ---------- CREATE TABLE parser ----------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum ConsKind {
    PrimaryKey { autoincrement: bool },
    NotNull,
    Null,
    Unique,
    Check,
    Default,
    Collate,
    References,
    Generated,
}

#[derive(Clone, Debug)]
struct ColCons {
    kind: ConsKind,
    /// Referenced table, for `REFERENCES`.
    ref_table: String,
    src: String,
}

#[derive(Clone, Debug)]
struct ColumnDef {
    name: String,
    name_src: String,
    ty: String,
    cons: Vec<ColCons>,
    src: String,
}

impl ColumnDef {
    fn generated(&self) -> bool {
        self.cons.iter().any(|c| c.kind == ConsKind::Generated)
    }
    fn sql(&self) -> String {
        let mut parts = vec![self.name_src.clone()];
        if !self.ty.is_empty() {
            parts.push(self.ty.clone());
        }
        parts.extend(self.cons.iter().map(|c| c.src.clone()));
        parts.join(" ")
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum TableConsKind {
    PrimaryKey,
    Unique,
    Check,
    ForeignKey,
}

#[derive(Clone, Debug)]
struct TableCons {
    kind: TableConsKind,
    columns: Vec<String>,
    ref_table: String,
    src: String,
}

#[derive(Debug)]
struct TableDef {
    columns: Vec<ColumnDef>,
    constraints: Vec<TableCons>,
    /// `WITHOUT ROWID`, `STRICT`... after the closing parenthesis.
    options: String,
}

impl TableDef {
    fn without_rowid(&self) -> bool {
        lex(&self.options).is_ok_and(|t| {
            t.windows(2).any(|w| {
                self.options[w[0].start..w[0].end].eq_ignore_ascii_case("WITHOUT")
                    && self.options[w[1].start..w[1].end].eq_ignore_ascii_case("ROWID")
            })
        })
    }
}

struct Parser<'a> {
    sql: &'a str,
    t: &'a [Tok],
    i: usize,
}

const COLUMN_CONSTRAINT_START: [&str; 11] =
    ["CONSTRAINT", "PRIMARY", "NOT", "NULL", "UNIQUE", "CHECK", "DEFAULT", "COLLATE", "REFERENCES", "GENERATED", "AS"];

impl<'a> Parser<'a> {
    fn text_of(&self, t: &Tok) -> &'a str {
        &self.sql[t.start..t.end]
    }
    fn kw_at(&self, at: usize, k: &str) -> bool {
        self.t.get(at).is_some_and(|t| t.kind == Kind::Word && self.text_of(t).eq_ignore_ascii_case(k))
    }
    fn kw(&self, k: &str) -> bool {
        self.kw_at(self.i, k)
    }
    fn punct(&self, c: &str) -> bool {
        self.t.get(self.i).is_some_and(|t| t.kind == Kind::Punct && self.text_of(t) == c)
    }
    fn eat(&mut self, k: &str) -> bool {
        let ok = self.kw(k);
        if ok {
            self.i += 1;
        }
        ok
    }
    fn expect(&mut self, k: &str) -> ParseResult<()> {
        if self.eat(k) { Ok(()) } else { Err(format!("expected {k} {}", self.here())) }
    }
    fn here(&self) -> String {
        match self.t.get(self.i) {
            Some(t) => format!("near \"{}\"", self.text_of(t)),
            None => "at the end".into(),
        }
    }
    fn done(&self) -> bool {
        self.i >= self.t.len()
    }
    /// Any one token (a name, a literal).
    fn one(&mut self) -> ParseResult<&'a str> {
        let t = self.t.get(self.i).ok_or_else(|| format!("unexpected end {}", self.here()))?;
        self.i += 1;
        Ok(self.text_of(t))
    }
    fn name(&mut self) -> ParseResult<String> {
        match self.t.get(self.i) {
            Some(t) if matches!(t.kind, Kind::Word | Kind::Ident | Kind::Str) => {
                self.i += 1;
                Ok(unquote(self.text_of(t)))
            }
            _ => Err(format!("expected a name {}", self.here())),
        }
    }
    /// Index of the `)` closing the `(` at `open`.
    fn matching(&self, open: usize) -> ParseResult<usize> {
        let mut depth = 0;
        for (j, t) in self.t.iter().enumerate().skip(open) {
            if t.kind == Kind::Punct {
                match self.text_of(t) {
                    "(" => depth += 1,
                    ")" => {
                        depth -= 1;
                        if depth == 0 {
                            return Ok(j);
                        }
                    }
                    _ => {}
                }
            }
        }
        Err("unbalanced parentheses".into())
    }
    /// Skips a parenthesized group.
    fn group(&mut self) -> ParseResult<()> {
        if !self.punct("(") {
            return Err(format!("expected ( {}", self.here()));
        }
        self.i = self.matching(self.i)? + 1;
        Ok(())
    }
    /// `(a, b COLLATE x DESC)` -> the names.
    fn name_list(&mut self) -> ParseResult<Vec<String>> {
        let open = self.i;
        self.group()?;
        let mut out = vec![];
        let mut first = true;
        let mut depth = 0;
        for t in &self.t[open + 1..self.i - 1] {
            if first {
                out.push(unquote(self.text_of(t)));
                first = false;
            }
            if t.kind == Kind::Punct {
                match self.text_of(t) {
                    "(" => depth += 1,
                    ")" => depth -= 1,
                    "," if depth == 0 => first = true,
                    _ => {}
                }
            }
        }
        Ok(out)
    }
    fn span(&self, from: usize) -> String {
        if from >= self.i {
            return String::new();
        }
        self.sql[self.t[from].start..self.t[self.i - 1].end].to_owned()
    }
    fn conflict_clause(&mut self) -> ParseResult<()> {
        if self.kw("ON") && self.kw_at(self.i + 1, "CONFLICT") {
            self.i += 2;
            self.one()?;
        }
        Ok(())
    }
    /// After `REFERENCES`: table, columns, actions, MATCH, DEFERRABLE. Returns the table.
    fn fk_clause(&mut self) -> ParseResult<String> {
        let table = self.name()?;
        if self.punct("(") {
            self.group()?;
        }
        loop {
            if self.kw("ON") && (self.kw_at(self.i + 1, "DELETE") || self.kw_at(self.i + 1, "UPDATE")) {
                self.i += 2;
                if self.eat("SET") {
                    if !(self.eat("NULL") || self.eat("DEFAULT")) {
                        return Err(format!("expected NULL or DEFAULT {}", self.here()));
                    }
                } else if self.eat("NO") {
                    self.expect("ACTION")?;
                } else if !(self.eat("CASCADE") || self.eat("RESTRICT")) {
                    return Err(format!("unknown foreign key action {}", self.here()));
                }
            } else if self.eat("MATCH") {
                self.one()?;
            } else if self.kw("DEFERRABLE") || (self.kw("NOT") && self.kw_at(self.i + 1, "DEFERRABLE")) {
                self.eat("NOT");
                self.i += 1;
                if self.eat("INITIALLY") {
                    self.one()?;
                }
            } else {
                return Ok(table);
            }
        }
    }

    fn column(&mut self) -> ParseResult<ColumnDef> {
        let start = self.i;
        let name_tok = self.i;
        let name = self.name()?;
        let name_src = self.span(name_tok);
        let ty_start = self.i;
        while !self.done() && !COLUMN_CONSTRAINT_START.iter().any(|k| self.kw(k)) {
            if self.punct("(") {
                self.group()?;
            } else if matches!(self.t[self.i].kind, Kind::Word | Kind::Ident | Kind::Str) {
                self.i += 1;
            } else {
                return Err(format!("unexpected {} in the type of \"{name}\"", self.here()));
            }
        }
        let ty = self.span(ty_start);
        let mut cons = vec![];
        while !self.done() {
            let from = self.i;
            if self.eat("CONSTRAINT") {
                self.name()?;
            }
            let mut ref_table = String::new();
            let kind = if self.eat("PRIMARY") {
                self.expect("KEY")?;
                let _ = self.eat("ASC") || self.eat("DESC");
                self.conflict_clause()?;
                ConsKind::PrimaryKey { autoincrement: self.eat("AUTOINCREMENT") }
            } else if self.kw("NOT") && self.kw_at(self.i + 1, "NULL") {
                self.i += 2;
                self.conflict_clause()?;
                ConsKind::NotNull
            } else if self.eat("NULL") {
                self.conflict_clause()?;
                ConsKind::Null
            } else if self.eat("UNIQUE") {
                self.conflict_clause()?;
                ConsKind::Unique
            } else if self.eat("CHECK") {
                self.group()?;
                ConsKind::Check
            } else if self.eat("DEFAULT") {
                if self.punct("(") {
                    self.group()?;
                } else {
                    if self.punct("+") || self.punct("-") {
                        self.i += 1;
                    }
                    self.one()?;
                }
                ConsKind::Default
            } else if self.eat("COLLATE") {
                self.one()?;
                ConsKind::Collate
            } else if self.eat("REFERENCES") {
                ref_table = self.fk_clause()?;
                ConsKind::References
            } else if self.eat("GENERATED") || self.kw("AS") {
                if self.kw_at(self.i - 1, "GENERATED") {
                    self.expect("ALWAYS")?;
                }
                self.expect("AS")?;
                self.group()?;
                let _ = self.eat("STORED") || self.eat("VIRTUAL");
                ConsKind::Generated
            } else {
                return Err(format!("unexpected {} in column \"{name}\"", self.here()));
            };
            cons.push(ColCons { kind, ref_table, src: self.span(from) });
        }
        Ok(ColumnDef { name, name_src, ty, cons, src: self.span(start) })
    }

    fn table_constraint(&mut self) -> ParseResult<TableCons> {
        let from = self.i;
        if self.eat("CONSTRAINT") {
            self.name()?;
        }
        let (kind, columns, ref_table) = if self.eat("PRIMARY") {
            self.expect("KEY")?;
            (TableConsKind::PrimaryKey, self.name_list()?, String::new())
        } else if self.eat("UNIQUE") {
            (TableConsKind::Unique, self.name_list()?, String::new())
        } else if self.eat("CHECK") {
            self.group()?;
            (TableConsKind::Check, vec![], String::new())
        } else if self.eat("FOREIGN") {
            self.expect("KEY")?;
            let cols = self.name_list()?;
            self.expect("REFERENCES")?;
            (TableConsKind::ForeignKey, cols, self.fk_clause()?)
        } else {
            return Err(format!("unknown table constraint {}", self.here()));
        };
        if kind != TableConsKind::ForeignKey {
            self.conflict_clause()?;
        }
        if !self.done() {
            return Err(format!("unexpected {} in a table constraint", self.here()));
        }
        Ok(TableCons { kind, columns, ref_table, src: self.span(from) })
    }
}

fn parse_create_table(sql: &str) -> ParseResult<TableDef> {
    let toks = lex(sql)?;
    let mut p = Parser { sql, t: &toks, i: 0 };
    p.expect("CREATE")?;
    let _ = p.eat("TEMP") || p.eat("TEMPORARY");
    p.expect("TABLE")?;
    if p.eat("IF") {
        p.expect("NOT")?;
        p.expect("EXISTS")?;
    }
    p.name()?;
    if p.punct(".") {
        p.i += 1;
        p.name()?;
    }
    if !p.punct("(") {
        return Err(format!("expected the column list {}", p.here()));
    }
    let open = p.i;
    let close = p.matching(open)?;
    // Split the body on top-level commas.
    let mut items = vec![];
    let mut from = open + 1;
    let mut depth = 0;
    for (j, t) in toks.iter().enumerate().take(close + 1).skip(open + 1) {
        if t.kind != Kind::Punct {
            continue;
        }
        match &sql[t.start..t.end] {
            "(" => depth += 1,
            ")" if depth > 0 => depth -= 1,
            "," | ")" if depth == 0 => {
                items.push(from..j);
                from = j + 1;
            }
            _ => {}
        }
    }
    let mut def = TableDef { columns: vec![], constraints: vec![], options: String::new() };
    for range in items {
        if range.is_empty() {
            return Err("empty column definition".into());
        }
        let mut item = Parser { sql, t: &toks[range], i: 0 };
        if ["CONSTRAINT", "PRIMARY", "UNIQUE", "CHECK", "FOREIGN"].iter().any(|k| item.kw(k)) {
            def.constraints.push(item.table_constraint()?);
        } else {
            def.columns.push(item.column()?);
        }
    }
    def.options = sql[toks[close].end..].trim().trim_end_matches(';').trim().to_owned();
    Ok(def)
}

// ---------- plan ----------

/// What the plan needs from the database.
#[derive(Default, Debug)]
struct Gathered {
    table_sql: String,
    indexes: Vec<IndexDef>,
    /// (name, sql)
    triggers: Vec<(String, String)>,
    views: Vec<(String, String)>,
    /// Other tables with a foreign key to this one.
    incoming: Vec<String>,
    temp_name: String,
}

#[derive(Default, Debug)]
struct IndexDef {
    name: String,
    /// "c" (CREATE INDEX), "u" (UNIQUE constraint), "pk".
    origin: String,
    columns: Vec<String>,
    sql: Option<String>,
}

#[derive(Debug, Default)]
struct Steps {
    /// Run inside the transaction.
    body: Vec<String>,
    /// `legacy_alter_table` is turned back off before the column renames.
    renames: bool,
    /// Tables to run `foreign_key_check` on before committing.
    checks: Vec<String>,
    /// Views on the table, read once before committing to be sure they still work.
    views: Vec<String>,
    warnings: Vec<String>,
}

const FK_ACTIONS: [&str; 5] = ["NO ACTION", "RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT"];

fn literal(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn same(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

fn same_list(a: &[String], b: &[String]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| same(x, y))
}

/// SQLite wants a DEFAULT to be a literal, a signed number or parenthesized.
fn default_clause(expr: &str) -> Result<String> {
    let toks = lex(expr).map_err(|e| Error::msg(format!("Invalid default {expr}: {e}")))?;
    let text = |t: &Tok| &expr[t.start..t.end];
    let simple = match toks.as_slice() {
        [t] => t.kind != Kind::Punct,
        [s, n] => matches!(text(s), "+" | "-") && n.kind == Kind::Num,
        [first, .., last] => {
            let p = Parser { sql: expr, t: &toks, i: 0 };
            text(first) == "(" && text(last) == ")" && p.matching(0).ok() == Some(toks.len() - 1)
        }
        [] => true,
    };
    Ok(if simple { format!("DEFAULT {expr}") } else { format!("DEFAULT ({expr})") })
}

/// Puts the schema in front of the name of a stored `CREATE INDEX` / `CREATE TRIGGER`.
fn qualify_create(sql: &str, ns: &str) -> String {
    if same(ns, "main") {
        return sql.to_owned();
    }
    let Ok(toks) = lex(sql) else { return sql.to_owned() };
    let p = Parser { sql, t: &toks, i: 0 };
    let Some(kw) = (0..toks.len().min(4)).find(|&j| p.kw_at(j, "INDEX") || p.kw_at(j, "TRIGGER")) else {
        return sql.to_owned();
    };
    let mut at = kw + 1;
    if p.kw_at(at, "IF") {
        at += 3;
    }
    match toks.get(at) {
        Some(t) if !toks.get(at + 1).is_some_and(|n| &sql[n.start..n.end] == ".") => {
            format!("{}{}.{}", &sql[..t.start], quote_ansi(ns), &sql[t.start..])
        }
        _ => sql.to_owned(),
    }
}

fn plan(ns: &str, table: &str, spec: &RebuildSpec, g: &Gathered) -> Result<Steps> {
    let q = quote_ansi;
    let target = format!("{}.{}", q(ns), q(table));
    let temp = format!("{}.{}", q(ns), q(&g.temp_name));
    if lex(&g.table_sql)
        .is_ok_and(|t| t.get(1).is_some_and(|t| g.table_sql[t.start..t.end].eq_ignore_ascii_case("VIRTUAL")))
    {
        return Err(Error::msg("Virtual tables can't be rebuilt"));
    }
    let mut def = parse_create_table(&g.table_sql)
        .map_err(|e| Error::msg(format!("Can't rebuild this table: its SQL couldn't be read ({e})")))?;
    let mut steps = Steps::default();
    let find = |def: &TableDef, name: &str| def.columns.iter().position(|c| same(&c.name, name));

    // Dropped columns.
    let dropped: Vec<String> = spec.drop_columns.clone();
    for d in &dropped {
        find(&def, d).ok_or_else(|| Error::msg(format!("Unknown column \"{d}\"")))?;
    }
    let is_dropped = |name: &str| dropped.iter().any(|d| same(d, name));
    for c in def.columns.iter().filter(|c| !is_dropped(&c.name) && c.generated()) {
        if let Some(d) =
            dropped.iter().find(|d| c.cons.iter().any(|k| k.kind == ConsKind::Generated && mentions(&k.src, d)))
        {
            return Err(Error::msg(format!("The generated column \"{}\" uses the dropped column \"{d}\"", c.name)));
        }
    }

    // Changes to existing columns.
    let mut renames = vec![];
    for ch in spec.columns.iter() {
        let Some(orig) = &ch.orig else { continue };
        let at = find(&def, orig).ok_or_else(|| Error::msg(format!("Unknown column \"{orig}\"")))?;
        let col = &mut def.columns[at];
        if ch.name != col.name {
            renames.push((col.name.clone(), ch.name.clone()));
        }
        let changes = ch.data_type.is_some() || ch.nullable.is_some() || ch.default.is_some();
        if changes && col.generated() {
            return Err(Error::msg(format!(
                "\"{}\" is a generated column: its definition can't be changed here",
                col.name
            )));
        }
        if let Some(ty) = &ch.data_type {
            col.ty = ty.trim().to_owned();
        }
        if let Some(nullable) = ch.nullable {
            col.cons.retain(|c| !matches!(c.kind, ConsKind::NotNull | ConsKind::Null));
            if !nullable {
                col.cons.push(ColCons { kind: ConsKind::NotNull, ref_table: String::new(), src: "NOT NULL".into() });
            }
        }
        if let Some(d) = &ch.default {
            col.cons.retain(|c| c.kind != ConsKind::Default);
            if !d.trim().is_empty() {
                col.cons.push(ColCons {
                    kind: ConsKind::Default,
                    ref_table: String::new(),
                    src: default_clause(d.trim())?,
                });
            }
        }
        if changes {
            col.src = col.sql();
        }
    }

    // Dropped relations: a REFERENCES on the column or a table-level FOREIGN KEY.
    for fk in &spec.drop_foreign_keys {
        let mut found = false;
        if let [col] = fk.columns.as_slice()
            && let Some(at) = find(&def, col)
        {
            let c = &mut def.columns[at];
            let before = c.cons.len();
            c.cons.retain(|k| !(k.kind == ConsKind::References && same(&k.ref_table, &fk.ref_table)));
            if c.cons.len() != before {
                c.src = c.sql();
                found = true;
            }
        }
        if !found {
            let before = def.constraints.len();
            def.constraints.retain(|k| {
                !(k.kind == TableConsKind::ForeignKey
                    && same(&k.ref_table, &fk.ref_table)
                    && same_list(&k.columns, &fk.columns))
            });
            found = def.constraints.len() != before;
        }
        if !found {
            return Err(Error::msg(format!(
                "Couldn't find the relation {} → {} in the table's SQL",
                fk.columns.join(", "),
                fk.ref_table
            )));
        }
    }

    // Dropped indexes. An autoindex is a UNIQUE constraint: that constraint goes.
    for name in &spec.drop_indexes {
        let Some(ix) = g.indexes.iter().find(|i| same(&i.name, name)) else { continue };
        if ix.sql.is_some() {
            continue;
        }
        if ix.origin != "u" {
            return Err(Error::msg("The primary key index can't be dropped from here."));
        }
        let mut found = false;
        if let [col] = ix.columns.as_slice()
            && let Some(at) = find(&def, col)
        {
            let c = &mut def.columns[at];
            if let Some(k) = c.cons.iter().position(|k| k.kind == ConsKind::Unique) {
                c.cons.remove(k);
                c.src = c.sql();
                found = true;
            }
        }
        if !found
            && let Some(k) = def
                .constraints
                .iter()
                .position(|k| k.kind == TableConsKind::Unique && same_list(&k.columns, &ix.columns))
        {
            def.constraints.remove(k);
            found = true;
        }
        if !found {
            return Err(Error::msg(format!("Couldn't find the UNIQUE constraint of {name} in the table's SQL")));
        }
    }

    // Constraints of the dropped columns.
    for d in &dropped {
        for c in def.columns.iter_mut().filter(|c| !same(&c.name, d)) {
            let before = c.cons.len();
            c.cons.retain(|k| !(k.kind == ConsKind::Check && mentions(&k.src, d)));
            if c.cons.len() != before {
                steps
                    .warnings
                    .push(format!("A CHECK of \"{}\" uses the dropped column \"{d}\": it goes away with it", c.name));
                c.src = c.sql();
            }
        }
        let mut kept = vec![];
        for k in std::mem::take(&mut def.constraints) {
            let uses = match k.kind {
                TableConsKind::Check => mentions(&k.src, d),
                _ => k.columns.iter().any(|c| same(c, d)),
            };
            if !uses {
                kept.push(k);
            } else if k.kind == TableConsKind::PrimaryKey {
                return Err(Error::msg(format!("The primary key uses the dropped column \"{d}\"")));
            } else {
                steps
                    .warnings
                    .push(format!("The constraint {} uses the dropped column \"{d}\": it goes away with it", k.src));
            }
        }
        def.constraints = kept;
    }
    def.columns.retain(|c| !is_dropped(&c.name));
    let copied: Vec<String> = def.columns.iter().filter(|c| !c.generated()).map(|c| c.name.clone()).collect();

    // New columns.
    for ch in spec.columns.iter().filter(|c| c.orig.is_none() && !c.name.trim().is_empty()) {
        let mut c = ColumnDef {
            name: ch.name.clone(),
            name_src: q(&ch.name),
            ty: ch.data_type.clone().unwrap_or_default().trim().to_owned(),
            cons: vec![],
            src: String::new(),
        };
        if ch.nullable == Some(false) {
            c.cons.push(ColCons { kind: ConsKind::NotNull, ref_table: String::new(), src: "NOT NULL".into() });
        }
        if let Some(d) = ch.default.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            c.cons.push(ColCons { kind: ConsKind::Default, ref_table: String::new(), src: default_clause(d)? });
        }
        c.src = c.sql();
        def.columns.push(c);
    }
    for (i, c) in def.columns.iter().enumerate() {
        if def.columns[..i].iter().any(|o| same(&o.name, &c.name)) {
            return Err(Error::msg(format!("Column \"{}\" appears twice in the rebuilt table", c.name)));
        }
    }

    // New relations, on the columns' names in the rebuilt table (renames come after).
    let build_name = |final_name: &str| -> String {
        renames.iter().find(|(_, to)| same(to, final_name)).map_or(final_name.to_owned(), |(from, _)| from.clone())
    };
    for fk in &spec.add_foreign_keys {
        let cols: Vec<String> = fk.columns.iter().map(|c| build_name(c)).collect();
        for c in &cols {
            find(&def, c).ok_or_else(|| Error::msg(format!("Unknown column \"{c}\"")))?;
        }
        let list = |v: &[String]| v.iter().map(|c| q(c)).collect::<Vec<_>>().join(", ");
        let mut src = format!("FOREIGN KEY ({}) REFERENCES {}", list(&cols), q(&fk.ref_table));
        let ref_cols: Vec<String> = fk.ref_columns.iter().filter(|c| !c.is_empty()).cloned().collect();
        if !ref_cols.is_empty() {
            src += &format!(" ({})", list(&ref_cols));
        }
        for (what, action) in [("DELETE", &fk.on_delete), ("UPDATE", &fk.on_update)] {
            let action = action.trim().to_uppercase();
            if action.is_empty() || action == "NO ACTION" {
                continue;
            }
            if !FK_ACTIONS.contains(&action.as_str()) {
                return Err(Error::msg(format!("Unsupported foreign key action: {action}")));
            }
            src += &format!(" ON {what} {action}");
        }
        def.constraints.push(TableCons {
            kind: TableConsKind::ForeignKey,
            columns: cols,
            ref_table: fk.ref_table.clone(),
            src,
        });
    }

    // 1. The new table, filled from the old one.
    let items: Vec<String> =
        def.columns.iter().map(|c| c.src.clone()).chain(def.constraints.iter().map(|k| k.src.clone())).collect();
    let options = if def.options.is_empty() { String::new() } else { format!(" {}", def.options) };
    steps.body.push(format!("CREATE TABLE {temp} (\n  {}\n){options}", items.join(",\n  ")));

    // Keep the rowids of a rowid table without an INTEGER PRIMARY KEY (the alias copies itself).
    let integer_pk = def
        .columns
        .iter()
        .any(|c| same(&c.ty, "INTEGER") && c.cons.iter().any(|k| matches!(k.kind, ConsKind::PrimaryKey { .. })))
        || def.constraints.iter().any(|k| {
            k.kind == TableConsKind::PrimaryKey
                && k.columns.len() == 1
                && def.columns.iter().any(|c| same(&c.name, &k.columns[0]) && same(&c.ty, "INTEGER"))
        });
    let alias_taken = def.columns.iter().any(|c| ["rowid", "oid", "_rowid_"].iter().any(|a| same(a, &c.name)));
    let mut copy: Vec<String> = copied.iter().map(|c| q(c)).collect();
    if !def.without_rowid() && !integer_pk && !alias_taken {
        copy.insert(0, "rowid".into());
    }
    if copy.is_empty() {
        return Err(Error::msg("Can't rebuild this table: no column is left to copy"));
    }
    let copy = copy.join(", ");
    steps.body.push(format!("INSERT INTO {temp} ({copy}) SELECT {copy} FROM {target}"));

    // AUTOINCREMENT: carry the counter over (deleted rows' ids stay used).
    let autoincrement =
        def.columns.iter().any(|c| c.cons.iter().any(|k| k.kind == ConsKind::PrimaryKey { autoincrement: true }));
    if autoincrement
        && parse_create_table(&g.table_sql).is_ok_and(|old| {
            old.columns.iter().any(|c| c.cons.iter().any(|k| k.kind == ConsKind::PrimaryKey { autoincrement: true }))
        })
    {
        let seq = format!("{}.sqlite_sequence", q(ns));
        let (old, new) = (literal(table), literal(&g.temp_name));
        steps.body.push(format!(
            "UPDATE {seq} SET seq = max(seq, coalesce((SELECT seq FROM {seq} WHERE name = {old}), 0)) WHERE name = {new}"
        ));
        steps.body.push(format!(
            "INSERT INTO {seq} (name, seq) SELECT {new}, seq FROM {seq} WHERE name = {old} \
             AND NOT EXISTS (SELECT 1 FROM {seq} WHERE name = {new})"
        ));
    }

    // 2. Swap.
    steps.body.push(format!("DROP TABLE {target}"));
    steps.body.push(format!("ALTER TABLE {temp} RENAME TO {}", q(table)));

    // 3. Indexes and triggers of the old table.
    for ix in &g.indexes {
        let Some(sql) = &ix.sql else { continue };
        if spec.drop_indexes.iter().any(|d| same(d, &ix.name)) {
            continue;
        }
        let cols = sql.find('(').map_or(sql.as_str(), |p| &sql[p..]);
        if let Some(d) = dropped.iter().find(|d| mentions(cols, d)) {
            steps
                .warnings
                .push(format!("Index \"{}\" uses the dropped column \"{d}\": it won't be recreated", ix.name));
            continue;
        }
        steps.body.push(qualify_create(sql, ns));
    }
    for (name, sql) in &g.triggers {
        if let Some(d) = dropped.iter().find(|d| mentions(sql, d)) {
            steps
                .warnings
                .push(format!("Trigger \"{name}\" mentions the dropped column \"{d}\": it won't be recreated"));
            continue;
        }
        steps.body.push(qualify_create(sql, ns));
    }

    // 4. Renames (they update indexes, triggers and views), then the new indexes.
    if !renames.is_empty() {
        steps.renames = true;
        steps.body.push("PRAGMA legacy_alter_table = OFF".into());
        for (from, to) in &renames {
            steps.body.push(format!("ALTER TABLE {target} RENAME COLUMN {} TO {}", q(from), q(to)));
        }
    }
    for ix in spec.add_indexes.iter().filter(|i| !i.columns.is_empty()) {
        let cols = ix.columns.iter().map(|c| q(c)).collect::<Vec<_>>().join(", ");
        let unique = if ix.unique { "UNIQUE " } else { "" };
        steps.body.push(format!("CREATE {unique}INDEX {}.{} ON {} ({cols})", q(ns), q(&ix.name), q(table)));
    }

    steps.checks.push(table.to_owned());
    for t in &g.incoming {
        if !steps.checks.iter().any(|c| same(c, t)) {
            steps.checks.push(t.clone());
        }
    }
    steps.views = g.views.iter().filter(|(_, sql)| mentions(sql, table)).map(|(n, _)| n.clone()).collect();
    Ok(steps)
}

/// The statements run before `BEGIN`, and the whole script as displayed.
struct Script {
    pre: Vec<String>,
    lines: Vec<String>,
}

fn script(ns: &str, steps: &Steps, foreign_keys: bool, legacy: bool) -> Script {
    let mut pre = vec![];
    if foreign_keys {
        pre.push("PRAGMA foreign_keys = OFF".to_owned());
    }
    pre.push("PRAGMA legacy_alter_table = ON".to_owned());
    let mut lines = pre.clone();
    lines.push("BEGIN".into());
    lines.extend(steps.body.iter().cloned());
    lines
        .extend(steps.checks.iter().map(|t| format!("PRAGMA {}.foreign_key_check({})", quote_ansi(ns), quote_ansi(t))));
    lines.push("COMMIT".into());
    // The renames turned legacy_alter_table back off already.
    if steps.renames == legacy {
        lines.push(format!("PRAGMA legacy_alter_table = {}", if legacy { "ON" } else { "OFF" }));
    }
    if foreign_keys {
        lines.push("PRAGMA foreign_keys = ON".to_owned());
    }
    Script { pre, lines }
}

// ---------- running it ----------

/// What a rebuild runs its SQL on: a local connection, or a remote sqlite3 shell (over SSH).
pub(crate) trait Runner: Send {
    /// The rows of a query with `?` / `?N` text parameters, every cell as text.
    fn rows(
        &mut self,
        sql: &str,
        binds: &[&str],
    ) -> impl std::future::Future<Output = Result<Vec<Vec<Option<String>>>>> + Send;
    /// Runs a statement; Err: its error message.
    fn run(&mut self, sql: &str) -> impl std::future::Future<Output = std::result::Result<(), String>> + Send;
}

impl Runner for SqliteConnection {
    async fn rows(&mut self, sql: &str, binds: &[&str]) -> Result<Vec<Vec<Option<String>>>> {
        let mut q = sqlx::query(AssertSqlSafe(sql.to_owned()));
        for b in binds {
            q = q.bind(b.to_string());
        }
        let rows = q.fetch_all(&mut *self).await?;
        Ok(rows.iter().map(|r| (0..r.len()).map(|i| super::text(super::sqlite_cell(r, i))).collect()).collect())
    }

    async fn run(&mut self, sql: &str) -> std::result::Result<(), String> {
        self.execute(sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))).await.map(|_| ()).map_err(|e| e.to_string())
    }
}

impl Runner for super::sqlite_ssh::Proc {
    async fn rows(&mut self, sql: &str, binds: &[&str]) -> Result<Vec<Vec<Option<String>>>> {
        let binds: Vec<Option<String>> = binds.iter().map(|b| Some((*b).to_owned())).collect();
        let sql = super::sqlite_cli::inline_binds(sql, &binds).map_err(Error::msg)?;
        let c = self.query(&sql).await.map_err(Error::msg)?;
        Ok(c.rows.iter().map(|r| r.iter().map(super::sqlite_cli::CliValue::text).collect()).collect())
    }

    async fn run(&mut self, sql: &str) -> std::result::Result<(), String> {
        self.query(sql).await.map(|_| ())
    }
}

fn cell(r: &[Option<String>], i: usize) -> Option<String> {
    r.get(i).cloned().flatten()
}

async fn gather<R: Runner>(conn: &mut R, ns: &str, table: &str) -> Result<Gathered> {
    let master = format!("{}.sqlite_master", quote_ansi(ns));
    let sql = format!("SELECT sql FROM {master} WHERE type = 'table' AND name = ?");
    let table_sql = conn.rows(&sql, &[table]).await?.first().and_then(|r| cell(r, 0));
    let table_sql = table_sql.ok_or_else(|| Error::msg("No such table or view"))?;

    let rows = conn
        .rows(
            "SELECT il.name, il.origin, ii.name FROM pragma_index_list(?1, ?2) il \
             LEFT JOIN pragma_index_info(il.name, ?2) ii ORDER BY il.seq, ii.seqno",
            &[table, ns],
        )
        .await?;
    let mut indexes: Vec<IndexDef> = vec![];
    for r in rows {
        let name = cell(&r, 0).unwrap_or_default();
        if indexes.last().is_none_or(|i| i.name != name) {
            indexes.push(IndexDef { name, origin: cell(&r, 1).unwrap_or_default(), ..Default::default() });
        }
        indexes.last_mut().unwrap().columns.extend(cell(&r, 2));
    }
    let sql = format!(
        "SELECT name, sql FROM {master} WHERE type = 'index' AND sql IS NOT NULL AND tbl_name = ? COLLATE NOCASE"
    );
    for r in conn.rows(&sql, &[table]).await? {
        let name = cell(&r, 0).unwrap_or_default();
        if let Some(ix) = indexes.iter_mut().find(|i| i.name == name) {
            ix.sql = cell(&r, 1);
        }
    }

    let pairs = |rows: Vec<Vec<Option<String>>>| -> Vec<(String, String)> {
        rows.iter().map(|r| (cell(r, 0).unwrap_or_default(), cell(r, 1).unwrap_or_default())).collect()
    };
    let sql = format!(
        "SELECT name, sql FROM {master} WHERE type = 'trigger' AND sql IS NOT NULL AND tbl_name = ? COLLATE NOCASE ORDER BY rowid"
    );
    let triggers = pairs(conn.rows(&sql, &[table]).await?);
    let sql = format!("SELECT name, sql FROM {master} WHERE type = 'view' AND sql IS NOT NULL ORDER BY rowid");
    let views = pairs(conn.rows(&sql, &[]).await?);
    let sql = format!(
        "SELECT DISTINCT m.name FROM {master} m JOIN pragma_foreign_key_list(m.name, ?) f \
         WHERE m.type = 'table' AND f.\"table\" = ? COLLATE NOCASE AND m.name <> ? COLLATE NOCASE ORDER BY m.name"
    );
    let incoming: Vec<String> = conn.rows(&sql, &[ns, table, table]).await?.iter().filter_map(|r| cell(r, 0)).collect();

    let sql = format!("SELECT count(*) FROM {master} WHERE name = ? COLLATE NOCASE");
    let mut temp_name = format!("_rustgrip_new_{table}");
    for n in 2.. {
        let taken = conn.rows(&sql, &[&temp_name]).await?.first().and_then(|r| cell(r, 0));
        if taken.as_deref() == Some("0") {
            break;
        }
        temp_name = format!("_rustgrip_new{n}_{table}");
    }
    Ok(Gathered { table_sql, indexes, triggers, views, incoming, temp_name })
}

/// Runs the body, the checks and the view reads inside the transaction.
async fn run_body<R: Runner>(tx: &mut R, ns: &str, steps: &Steps, first_line: usize) -> Result<()> {
    for (i, sql) in steps.body.iter().enumerate() {
        tx.run(sql)
            .await
            .map_err(|e| Error::msg(format!("Statement {} failed: {e}. Nothing was changed.", first_line + i)))?;
    }
    let mut violations = vec![];
    for (i, t) in steps.checks.iter().enumerate() {
        let rows = tx
            .rows("SELECT \"table\", rowid, parent FROM pragma_foreign_key_check(?, ?)", &[t, ns])
            .await
            .map_err(|e| {
                Error::msg(format!("Statement {} failed: {e}. Nothing was changed.", first_line + steps.body.len() + i))
            })?;
        for r in rows {
            let (child, rowid, parent) =
                (cell(&r, 0).unwrap_or_default(), cell(&r, 1), cell(&r, 2).unwrap_or_default());
            violations.push(match rowid {
                Some(id) => format!("{child} rowid {id} → {parent}"),
                None => format!("{child} → {parent}"),
            });
        }
    }
    if !violations.is_empty() {
        let n = violations.len();
        violations.truncate(10);
        if n > 10 {
            violations.push(format!("+{}", n - 10));
        }
        return Err(Error::msg(format!("Foreign key violations: {}. Nothing was changed.", violations.join("; "))));
    }
    for v in &steps.views {
        let sql = format!("SELECT * FROM {}.{} LIMIT 0", quote_ansi(ns), quote_ansi(v));
        tx.run(&sql)
            .await
            .map_err(|e| Error::msg(format!("The view \"{v}\" would break: {e}. Nothing was changed.")))?;
    }
    Ok(())
}

/// A rebuild over SSH, on the app's sqlite3 process: the same steps as below, with
/// BEGIN / COMMIT sent as statements.
async fn remote_rebuild(
    p: &mut super::sqlite_ssh::Proc,
    ns: &str,
    table: &str,
    spec: RebuildSpec,
    apply: bool,
) -> Result<RebuildPlan> {
    let flag = |rows: Vec<Vec<Option<String>>>| rows.first().and_then(|r| cell(r, 0)).is_some_and(|v| v != "0");
    let foreign_keys = flag(p.rows("PRAGMA foreign_keys", &[]).await?);
    let legacy = flag(p.rows("PRAGMA legacy_alter_table", &[]).await?);
    if !apply {
        let steps = plan(ns, table, &spec, &gather(p, ns, table).await?)?;
        let script = script(ns, &steps, foreign_keys, legacy);
        return Ok(RebuildPlan { script: script.lines, warnings: steps.warnings });
    }
    let mut outcome = Ok(None);
    for sql in script(ns, &Steps::default(), foreign_keys, legacy).pre {
        if let Err(e) = p.run(&sql).await {
            outcome = Err(Error::msg(e));
            break;
        }
    }
    if outcome.is_ok() {
        outcome = match p.run("BEGIN").await {
            Err(e) => Err(Error::msg(e)),
            Ok(()) => {
                let run = async {
                    let steps = plan(ns, table, &spec, &gather(p, ns, table).await?)?;
                    let script = script(ns, &steps, foreign_keys, legacy);
                    run_body(p, ns, &steps, script.pre.len() + 2).await?;
                    Ok::<_, Error>(RebuildPlan { script: script.lines, warnings: steps.warnings })
                }
                .await;
                match run {
                    Ok(plan) => p.run("COMMIT").await.map(|()| Some(plan)).map_err(Error::msg),
                    Err(e) => {
                        let _ = p.run("ROLLBACK").await;
                        Err(e)
                    }
                }
            }
        };
    }
    // Back to how the process was, whatever happened.
    for sql in [
        format!("PRAGMA legacy_alter_table = {}", if legacy { "ON" } else { "OFF" }),
        format!("PRAGMA foreign_keys = {}", if foreign_keys { "ON" } else { "OFF" }),
    ] {
        let _ = p.run(&sql).await;
    }
    outcome.map(|plan| plan.expect("set when applied"))
}

impl Session {
    /// Plans (and with `apply`, runs) a SQLite table rebuild. The plan is made from the schema
    /// as it is when it runs, inside the transaction.
    pub async fn sqlite_rebuild(&self, ns: &str, table: &str, spec: RebuildSpec, apply: bool) -> Result<RebuildPlan> {
        let pool = match &self.backend {
            Backend::Sqlite { pool, .. } => pool,
            Backend::SqliteSsh(remote) => {
                return remote.with_proc(async move |p| remote_rebuild(p, ns, table, spec, apply).await).await;
            }
            _ => return Err(Error::msg("Table rebuilds are for SQLite")),
        };
        let mut conn = pool.acquire().await?;
        let foreign_keys: i64 = sqlx::query_scalar("PRAGMA foreign_keys").fetch_one(&mut *conn).await?;
        let legacy: i64 = sqlx::query_scalar("PRAGMA legacy_alter_table").fetch_one(&mut *conn).await?;
        let (foreign_keys, legacy) = (foreign_keys != 0, legacy != 0);
        if !apply {
            let steps = plan(ns, table, &spec, &gather(&mut *conn, ns, table).await?)?;
            let script = script(ns, &steps, foreign_keys, legacy);
            return Ok(RebuildPlan { script: script.lines, warnings: steps.warnings });
        }

        // foreign_keys can't change inside a transaction: switch it before BEGIN.
        let mut pre_failed = None;
        for sql in script(ns, &Steps::default(), foreign_keys, legacy).pre {
            if let Err(e) = conn.execute(sqlx::raw_sql(AssertSqlSafe(sql))).await {
                pre_failed = Some(e);
                break;
            }
        }
        let outcome = match pre_failed {
            Some(e) => Err(e.into()),
            None => {
                async {
                    let mut tx = conn.begin().await?;
                    let run = async {
                        let steps = plan(ns, table, &spec, &gather(&mut *tx, ns, table).await?)?;
                        let script = script(ns, &steps, foreign_keys, legacy);
                        // Line numbers of the displayed script: pre, BEGIN, then the body.
                        run_body(&mut *tx, ns, &steps, script.pre.len() + 2).await?;
                        Ok::<_, Error>(RebuildPlan { script: script.lines, warnings: steps.warnings })
                    }
                    .await;
                    match run {
                        Ok(plan) => {
                            tx.commit().await?;
                            Ok(plan)
                        }
                        Err(e) => {
                            let _ = tx.rollback().await;
                            Err(e)
                        }
                    }
                }
                .await
            }
        };

        // Back to how the connection was, whatever happened; a connection that can't be
        // restored isn't returned to the pool.
        let restore = [
            format!("PRAGMA legacy_alter_table = {}", if legacy { "ON" } else { "OFF" }),
            format!("PRAGMA foreign_keys = {}", if foreign_keys { "ON" } else { "OFF" }),
        ];
        for sql in restore {
            if conn.execute(sqlx::raw_sql(AssertSqlSafe(sql))).await.is_err() {
                conn.close_on_drop();
                break;
            }
        }
        outcome
    }
}

#[cfg(test)]
#[path = "rebuild_tests.rs"]
mod tests;
