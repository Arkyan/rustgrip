//! Export (CSV / JSON / SQL / Excel), schema dumps and CSV import.
//! Child module of `db`, so it can reach the session's pools directly.

use std::path::Path;

use tokio::fs::File;
use tokio::io::{AsyncWriteExt, BufWriter};

use super::*;

#[path = "pgdump.rs"]
mod pgdump;
#[path = "xlsx.rs"]
pub mod xlsx;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Csv,
    Json,
    Sql,
    Xlsx,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub namespace: String,
    pub table: String,
    pub filter: Option<String>,
    pub format: ExportFormat,
    pub path: String,
    /// CSV: prefix text cells a spreadsheet would run as a formula with `'`.
    #[serde(default)]
    pub safe_csv: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvImport {
    pub namespace: String,
    pub table: String,
    pub path: String,
    pub delimiter: String,
    pub header: bool,
    /// Target column for each CSV column (`None` = skip it).
    pub mapping: Vec<Option<String>>,
    pub empty_as_null: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvPreview {
    pub delimiter: String,
    pub rows: Vec<Vec<String>>,
}

/// A cell read for export: unlike the grid's values, nothing is lossy
/// (big integers stay exact, blobs keep their bytes).
enum Out {
    Null,
    /// Numeric literal, already valid in SQL and JSON.
    Raw(String),
    /// A float's literal (shortest round-trip form): a number to Excel whatever its digits, as
    /// the value is binary already (unlike an exact decimal, which `Raw` keeps).
    Float(String),
    Bool(bool),
    Text(String),
    Bytes(Vec<u8>),
}

fn float_out(v: f64) -> Out {
    if !v.is_finite() {
        return Out::Text(v.to_string());
    }
    // Very large or small values in exponent form: written out in full they'd take hundreds of
    // digits, which MySQL reads as a DECIMAL literal capped at 65 digits (1e300 came back 1e65).
    let a = v.abs();
    if a != 0.0 && !(1e-5..1e16).contains(&a) { Out::Float(format!("{v:e}")) } else { Out::Float(v.to_string()) }
}

macro_rules! export_cascade {
    ($row:expr, $i:expr; $($t:ty => $conv:expr),+ $(,)?) => {{
        let row = $row;
        let i = $i;
        $(
            if let Ok(v) = row.try_get::<Option<$t>, _>(i) {
                return v.map($conv).unwrap_or(Out::Null);
            }
        )+
        // Raw bytes read as text: only if they are text, else they are kept as bytes.
        if let Ok(v) = row.try_get_unchecked::<Option<String>, _>(i)
            && v.as_deref().is_none_or(|s| !s.chars().any(|c| c.is_control() && !c.is_whitespace()))
        {
            return v.map(Out::Text).unwrap_or(Out::Null);
        }
        if let Ok(v) = row.try_get_unchecked::<Option<Vec<u8>>, _>(i) {
            return v.map(Out::Bytes).unwrap_or(Out::Null);
        }
        Out::Null
    }};
}

fn sqlite_out(row: &SqliteRow, i: usize) -> Out {
    export_cascade!(row, i;
        i64 => |v| Out::Raw(v.to_string()),
        f64 => float_out,
        String => Out::Text,
        Vec<u8> => Out::Bytes,
    )
}

/// A value read from a remote sqlite3 shell, as `sqlite_out` makes it.
fn cli_out(v: super::sqlite_cli::CliValue) -> Out {
    use super::sqlite_cli::CliValue;
    match v {
        CliValue::Null => Out::Null,
        CliValue::Int(n) => Out::Raw(n.to_string()),
        CliValue::Real(r) => float_out(r),
        CliValue::Text(s) => Out::Text(s),
        CliValue::Blob(b) => Out::Bytes(b),
    }
}

fn mysql_out(row: &MySqlRow, i: usize) -> Out {
    export_cascade!(row, i;
        i64 => |v| Out::Raw(v.to_string()),
        u64 => |v| Out::Raw(v.to_string()),
        f64 => float_out,
        Decimal => |d| Out::Raw(d.to_string()),
        String => Out::Text,
        NaiveDateTime => |d| Out::Text(d.to_string()),
        DateTime<Utc> => |d| Out::Text(d.naive_utc().to_string()),
        NaiveDate => |d| Out::Text(d.to_string()),
        NaiveTime => |d| Out::Text(d.to_string()),
        serde_json::Value => |j| Out::Text(j.to_string()),
        Vec<u8> => Out::Bytes,
    )
}

fn pg_out(row: &PgRow, i: usize) -> Out {
    if let Some(array) = super::pg_array(row, i) {
        return array.map(Out::Text).unwrap_or(Out::Null);
    }
    export_cascade!(row, i;
        bool => Out::Bool,
        i16 => |v| Out::Raw(v.to_string()),
        i32 => |v| Out::Raw(v.to_string()),
        i64 => |v| Out::Raw(v.to_string()),
        f32 => |v| float_out(v as f64),
        f64 => float_out,
        Decimal => |d| Out::Raw(d.to_string()),
        String => Out::Text,
        uuid::Uuid => |u| Out::Text(u.to_string()),
        NaiveDateTime => |d| Out::Text(d.to_string()),
        DateTime<Utc> => |d| Out::Text(d.to_rfc3339()),
        NaiveDate => |d| Out::Text(d.to_string()),
        NaiveTime => |d| Out::Text(d.to_string()),
        serde_json::Value => |j| Out::Text(j.to_string()),
        Vec<u8> => Out::Bytes,
    )
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02X}")).collect()
}

#[derive(Clone, Copy, PartialEq)]
enum Dialect {
    Sqlite,
    MySql,
    Postgres,
}

/// Turns rows into text for one output format.
struct Formatter {
    format: ExportFormat,
    dialect: Dialect,
    /// Quoted table name used in INSERT statements.
    target: String,
    columns: Vec<String>,
    batch: Vec<String>,
    first: bool,
    /// Postgres: INSERTs give values for `GENERATED ALWAYS` identity columns.
    overriding: bool,
    /// See `spreadsheet_safe`.
    csv_safe: bool,
}

const SQL_BATCH: usize = 100;

impl Formatter {
    fn quote_ident(&self, s: &str) -> String {
        match self.dialect {
            Dialect::MySql => quote_mysql(s),
            _ => quote_ansi(s),
        }
    }

    fn sql_literal(&self, v: Out) -> String {
        match v {
            Out::Null => "NULL".into(),
            Out::Raw(s) | Out::Float(s) => s,
            Out::Bool(b) => match (self.dialect, b) {
                (Dialect::Sqlite, true) => "1".into(),
                (Dialect::Sqlite, false) => "0".into(),
                (_, true) => "TRUE".into(),
                (_, false) => "FALSE".into(),
            },
            Out::Text(s) => {
                let s = s.replace('\'', "''");
                // MySQL treats backslash as an escape character in string literals.
                if self.dialect == Dialect::MySql { format!("'{}'", s.replace('\\', "\\\\")) } else { format!("'{s}'") }
            }
            Out::Bytes(b) => match self.dialect {
                Dialect::Postgres => format!("'\\x{}'::bytea", hex(&b)),
                _ => format!("X'{}'", hex(&b)),
            },
        }
    }

    fn csv_field(v: Out) -> String {
        let s = match v {
            Out::Null => return String::new(),
            Out::Raw(s) | Out::Float(s) | Out::Text(s) => s,
            Out::Bool(b) => b.to_string(),
            Out::Bytes(b) => format!("0x{}", hex(&b)),
        };
        if s.contains([',', '"', '\n', '\r']) { format!("\"{}\"", s.replace('"', "\"\"")) } else { s }
    }

    /// A CSV cell, made spreadsheet-safe when asked. Only text: numbers (even negative) are data.
    fn csv_cell(&self, v: Out) -> String {
        match v {
            Out::Text(s) if self.csv_safe => Self::csv_field(Out::Text(spreadsheet_safe(s))),
            v => Self::csv_field(v),
        }
    }

    fn json_value(v: Out) -> serde_json::Value {
        match v {
            Out::Null => serde_json::Value::Null,
            // Keep exact numbers; fall back to a string when JSON numbers would round them.
            Out::Raw(s) | Out::Float(s) => match serde_json::from_str::<serde_json::Value>(&s) {
                Ok(serde_json::Value::Number(n)) if n.to_string() == s => serde_json::Value::Number(n),
                _ => serde_json::Value::String(s),
            },
            Out::Bool(b) => serde_json::Value::Bool(b),
            Out::Text(s) => serde_json::Value::String(s),
            Out::Bytes(b) => serde_json::Value::String(format!("0x{}", hex(&b))),
        }
    }

    fn begin(&mut self, columns: Vec<String>) -> String {
        self.columns = columns;
        match self.format {
            ExportFormat::Csv => {
                self.columns.iter().map(|c| self.csv_cell(Out::Text(c.clone()))).collect::<Vec<_>>().join(",") + "\r\n"
            }
            ExportFormat::Json => "[\n".into(),
            // Binary: written by `Sink`.
            ExportFormat::Sql | ExportFormat::Xlsx => String::new(),
        }
    }

    fn row(&mut self, values: Vec<Out>) -> String {
        match self.format {
            ExportFormat::Csv => values.into_iter().map(|v| self.csv_cell(v)).collect::<Vec<_>>().join(",") + "\r\n",
            ExportFormat::Json => {
                let obj: serde_json::Map<String, serde_json::Value> =
                    self.columns.iter().cloned().zip(values.into_iter().map(Self::json_value)).collect();
                let sep = if self.first { "  " } else { ",\n  " };
                self.first = false;
                format!("{sep}{}", serde_json::Value::Object(obj))
            }
            ExportFormat::Sql => {
                let tuple =
                    format!("({})", values.into_iter().map(|v| self.sql_literal(v)).collect::<Vec<_>>().join(", "));
                self.batch.push(tuple);
                if self.batch.len() >= SQL_BATCH { self.flush_sql() } else { String::new() }
            }
            ExportFormat::Xlsx => String::new(),
        }
    }

    fn flush_sql(&mut self) -> String {
        if self.batch.is_empty() {
            return String::new();
        }
        let cols = self.columns.iter().map(|c| self.quote_ident(c)).collect::<Vec<_>>().join(", ");
        let overriding = if self.overriding { " OVERRIDING SYSTEM VALUE" } else { "" };
        let out = format!("INSERT INTO {} ({cols}){overriding} VALUES\n{};\n", self.target, self.batch.join(",\n"));
        self.batch.clear();
        out
    }

    fn end(&mut self) -> String {
        match self.format {
            ExportFormat::Csv | ExportFormat::Xlsx => String::new(),
            ExportFormat::Json => "\n]\n".into(),
            ExportFormat::Sql => self.flush_sql(),
        }
    }
}

/// An export cell in a workbook: numbers stay numbers, blobs are shown as hex (as in CSV).
fn xlsx_cell(v: Out) -> xlsx::XCell {
    match v {
        Out::Null => xlsx::XCell::Null,
        Out::Raw(s) => xlsx::XCell::Number(s),
        Out::Float(s) => s.parse().map_or(xlsx::XCell::Text(s), xlsx::XCell::Float),
        Out::Bool(b) => xlsx::XCell::Bool(b),
        Out::Text(s) => xlsx::XCell::Text(s),
        Out::Bytes(b) => xlsx::XCell::Text(format!("0x{}", hex(&b))),
    }
}

/// Where the formatter's output goes: text formats as they are, Excel through its workbook.
struct Sink {
    sheet: Option<String>,
    book: Option<xlsx::Workbook>,
}

impl Sink {
    fn new(f: &Formatter, sheet: &str) -> Self {
        Sink { sheet: (f.format == ExportFormat::Xlsx).then(|| sheet.to_owned()), book: None }
    }

    fn begin(&mut self, f: &mut Formatter, columns: Vec<String>) -> Result<Vec<u8>> {
        match &self.sheet {
            Some(name) => {
                let mut book = xlsx::Workbook::new(name, columns)?;
                let out = book.take();
                self.book = Some(book);
                Ok(out)
            }
            None => Ok(f.begin(columns).into_bytes()),
        }
    }

    fn row(&mut self, f: &mut Formatter, values: Vec<Out>) -> Result<Vec<u8>> {
        match &mut self.book {
            Some(book) => {
                book.row(values.into_iter().map(xlsx_cell).collect())?;
                Ok(book.take())
            }
            None => Ok(f.row(values).into_bytes()),
        }
    }

    fn end(&mut self, f: &mut Formatter) -> Result<Vec<u8>> {
        match self.book.take() {
            Some(book) => book.finish(),
            None => Ok(f.end().into_bytes()),
        }
    }
}

/// CSV injection: a cell starting with one of these runs as a formula in Excel / LibreOffice
/// (`=HYPERLINK(...)`, `@SUM(...)`, `-2+3`). A leading `'` makes the spreadsheet show it as text.
fn spreadsheet_safe(s: String) -> String {
    if s.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{s}") } else { s }
}

/// Text for a `-- ...` line of a dump. Names and the server's version string come from
/// the database: a line break in them would end the comment and run as SQL on restore.
fn comment(s: &str) -> String {
    s.chars().map(|c| if c.is_control() || c == '\u{2028}' || c == '\u{2029}' { ' ' } else { c }).collect()
}

/// Banner before each table (or part) of a dump; the name goes through `comment`.
fn section(name: &str) -> String {
    format!("-- ----------------------------\n-- {}\n-- ----------------------------\n", comment(name))
}

/// A MySQL `SHOW CREATE VIEW` without its `DEFINER=user@host` clause.
fn without_definer(create: &str) -> String {
    let Some(at) = create.find(" DEFINER=") else { return create.to_owned() };
    match create[at..].find(" SQL SECURITY ") {
        Some(end) => format!("{}{}", &create[..at], &create[at + end..]),
        None => create.to_owned(),
    }
}

async fn create(path: &str) -> Result<BufWriter<File>> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err(Error::msg("Export path must be absolute"));
    }
    Ok(BufWriter::with_capacity(256 * 1024, File::create(p).await?))
}

impl Session {
    fn dialect(&self) -> Dialect {
        match self.backend {
            Backend::Sqlite { .. } | Backend::SqliteSsh(_) => Dialect::Sqlite,
            Backend::MySql { .. } => Dialect::MySql,
            Backend::Postgres { .. } => Dialect::Postgres,
        }
    }

    /// Streams the rows of `sql` through the formatter into `w`. Returns the row count.
    async fn stream_rows(
        &self,
        sql: String,
        fallback_columns: Vec<String>,
        f: &mut Formatter,
        w: &mut BufWriter<File>,
        sheet: &str,
    ) -> Result<u64> {
        let mut sink = Sink::new(f, sheet);
        macro_rules! stream {
            ($pool:expr, $out:expr) => {{
                let mut rows = sqlx::query(AssertSqlSafe(sql)).fetch($pool);
                let mut n = 0u64;
                let mut began = false;
                while let Some(row) = rows.try_next().await? {
                    if !began {
                        let cols = row.columns().iter().map(|c| c.name().to_owned()).collect();
                        w.write_all(&sink.begin(f, cols)?).await?;
                        began = true;
                    }
                    let values = (0..row.len()).map(|i| $out(&row, i)).collect();
                    w.write_all(&sink.row(f, values)?).await?;
                    n += 1;
                }
                (n, began)
            }};
        }
        let (n, began) = match &self.backend {
            Backend::Sqlite { pool, .. } => stream!(pool, sqlite_out),
            Backend::MySql { pool, .. } => stream!(pool, mysql_out),
            Backend::Postgres { pool, .. } => stream!(pool, pg_out),
            Backend::SqliteSsh(remote) => {
                let mut rows = remote.stream(&sql).await?;
                let (mut n, mut began) = (0u64, false);
                while let Some(values) = rows.next().await? {
                    if !began {
                        w.write_all(&sink.begin(f, rows.names().to_vec())?).await?;
                        began = true;
                    }
                    w.write_all(&sink.row(f, values.into_iter().map(cli_out).collect())?).await?;
                    n += 1;
                }
                (n, began)
            }
        };
        if !began {
            w.write_all(&sink.begin(f, fallback_columns)?).await?;
        }
        w.write_all(&sink.end(f)?).await?;
        Ok(n)
    }

    /// Exports a whole table (optionally filtered) to a file.
    pub async fn export_table(&self, req: ExportRequest) -> Result<u64> {
        let filter = req.filter.as_deref().map(str::trim).filter(|f| !f.is_empty());
        let sql = format!(
            "SELECT * FROM {}{}",
            self.qualified(&req.namespace, &req.table),
            filter.map(|f| format!(" WHERE {f}")).unwrap_or_default()
        );
        let columns = self.columns(&req.namespace, &req.table).await?.into_iter().map(|c| c.name).collect();
        let mut f = Formatter {
            format: req.format,
            dialect: self.dialect(),
            target: self.quote(&req.table),
            columns: vec![],
            batch: vec![],
            first: true,
            overriding: false,
            csv_safe: req.safe_csv,
        };
        let mut w = create(&req.path).await?;
        let n = self.stream_rows(sql, columns, &mut f, &mut w, &req.table).await?;
        w.flush().await?;
        Ok(n)
    }

    /// Writes a SQL dump of a schema: structure, and data when `include_data`.
    pub async fn dump_schema(&self, ns: &str, path: &str, include_data: bool) -> Result<u64> {
        let dialect = self.dialect();
        // Postgres reads its relations from the catalogs (see pgdump).
        let tables: Vec<String> = if dialect == Dialect::Postgres {
            vec![]
        } else {
            self.tables(ns).await?.into_iter().filter(|t| t.kind == "table").map(|t| t.name).collect()
        };
        let mut w = create(path).await?;
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
        let (ns_c, version_c) = (comment(ns), comment(&self.version));
        w.write_all(format!("-- RustGrip dump of {ns_c}\n-- {version_c}\n-- {now}\n\n").as_bytes()).await?;
        match dialect {
            Dialect::MySql => w.write_all(b"SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n").await?,
            Dialect::Sqlite => w.write_all(b"PRAGMA foreign_keys = OFF;\nBEGIN TRANSACTION;\n\n").await?,
            Dialect::Postgres => w.write_all(format!("{}BEGIN;\n", pgdump::HEADER).as_bytes()).await?,
        }

        let mut total = 0;
        if dialect == Dialect::Postgres {
            total = self.dump_postgres(ns, include_data, &mut w).await?;
        }
        // Views and triggers come after every table's rows (so restoring doesn't fire the
        // triggers); views are dropped first, as a table's DROP doesn't reach them.
        let (views, triggers) = match dialect {
            Dialect::MySql => (self.mysql_views(ns).await?, self.mysql_triggers(ns, None).await?),
            Dialect::Sqlite => self.sqlite_views_and_triggers(ns).await?,
            Dialect::Postgres => (vec![], vec![]),
        };
        for (view, _) in &views {
            w.write_all(format!("DROP VIEW IF EXISTS {};\n", self.quote(view)).as_bytes()).await?;
        }
        if !views.is_empty() {
            w.write_all(b"\n").await?;
        }
        for table in tables.iter().filter(|_| dialect != Dialect::Postgres) {
            w.write_all(section(table).as_bytes()).await?;
            for ddl in self.dump_ddl(ns, table).await? {
                w.write_all(format!("{ddl};\n").as_bytes()).await?;
            }
            w.write_all(b"\n").await?;
            if include_data {
                let mut f = Formatter {
                    format: ExportFormat::Sql,
                    dialect,
                    target: self.quote(table),
                    columns: vec![],
                    batch: vec![],
                    first: true,
                    overriding: false,
                    csv_safe: false,
                };
                // Generated columns can't take a value: their rows are written without them.
                let columns = match self.insertable_columns(ns, table).await? {
                    None => "*".to_owned(),
                    Some(cols) => cols.iter().map(|c| self.quote(c)).collect::<Vec<_>>().join(", "),
                };
                let sql = format!("SELECT {columns} FROM {}", self.qualified(ns, table));
                total += self.stream_rows(sql, vec![], &mut f, &mut w, "").await?;
                w.write_all(b"\n").await?;
            }
        }
        if !views.is_empty() {
            w.write_all(section("views").as_bytes()).await?;
            for (_, create) in &views {
                w.write_all(format!("{create};\n").as_bytes()).await?;
            }
            w.write_all(b"\n").await?;
        }
        if !triggers.is_empty() {
            w.write_all(section("triggers").as_bytes()).await?;
            for t in &triggers {
                w.write_all(format!("{t};\n").as_bytes()).await?;
            }
            w.write_all(b"\n").await?;
        }

        match dialect {
            Dialect::MySql => w.write_all(b"SET FOREIGN_KEY_CHECKS = 1;\n").await?,
            Dialect::Sqlite | Dialect::Postgres => w.write_all(b"COMMIT;\n").await?,
        }
        w.flush().await?;
        Ok(total)
    }

    /// DROP + CREATE statements for one MySQL / SQLite table.
    async fn dump_ddl(&self, ns: &str, table: &str) -> Result<Vec<String>> {
        Ok(match self.dialect() {
            Dialect::MySql => {
                let rows = self.meta_dynamic(format!("SHOW CREATE TABLE {}", self.qualified(ns, table))).await?;
                let create = rows.into_iter().next().and_then(|r| r.into_iter().nth(1).flatten()).unwrap_or_default();
                vec![format!("DROP TABLE IF EXISTS {}", self.quote(table)), create]
            }
            Dialect::Sqlite => {
                // The table and its indexes: its triggers come after the data (sqlite_views_and_triggers).
                let (_, triggers) = self.sqlite_views_and_triggers(ns).await?;
                let mut out = vec![format!("DROP TABLE IF EXISTS {}", self.quote(table))];
                out.extend(self.sqlite_ddl(ns, table).await?.into_iter().filter(|s| !triggers.contains(s)));
                out
            }
            // See dump_postgres.
            Dialect::Postgres => vec![],
        })
    }

    /// The columns to read for a table's rows in a dump, when some can't be written back
    /// (generated columns); None when they all can (`SELECT *`).
    async fn insertable_columns(&self, ns: &str, table: &str) -> Result<Option<Vec<String>>> {
        let rows = match self.dialect() {
            Dialect::MySql => {
                self.meta_strings(
                    "SELECT COLUMN_NAME, CASE WHEN EXTRA LIKE '%STORED GENERATED%' OR EXTRA LIKE '%VIRTUAL GENERATED%' \
                       OR EXTRA LIKE '%PERSISTENT GENERATED%' THEN 1 ELSE 0 END \
                     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
                    &[ns, table],
                )
                .await?
            }
            // hidden: 2 = virtual generated column, 3 = stored generated column.
            Dialect::Sqlite => {
                self.meta_strings(
                    "SELECT name, CASE WHEN hidden IN (2, 3) THEN 1 ELSE 0 END FROM pragma_table_xinfo(?, ?) ORDER BY cid",
                    &[table, ns],
                )
                .await?
            }
            Dialect::Postgres => return Ok(None),
        };
        let generated = |r: &Vec<Option<String>>| r.get(1).cloned().flatten().as_deref() == Some("1");
        if !rows.iter().any(generated) {
            return Ok(None);
        }
        Ok(Some(rows.iter().filter(|r| !generated(r)).filter_map(|r| r.first().cloned().flatten()).collect()))
    }

    /// A MySQL / MariaDB schema's views, `(name, CREATE VIEW)`, each after the views it reads.
    /// The statements name no schema (they restore into the database the dump runs in) and
    /// no DEFINER (the user restoring becomes it).
    async fn mysql_views(&self, ns: &str) -> Result<Vec<(String, String)>> {
        let names: Vec<String> =
            self.tables(ns).await?.into_iter().filter(|t| t.kind == "view").map(|t| t.name).collect();
        let prefix = format!("{}.", quote_mysql(ns));
        let mut views = Vec::new();
        for name in &names {
            let rows = self.meta_dynamic(format!("SHOW CREATE VIEW {}", self.qualified(ns, name))).await?;
            let create = rows.into_iter().next().and_then(|r| r.into_iter().nth(1).flatten()).unwrap_or_default();
            // The views it reads, named schema-qualified in the stored definition.
            let deps: Vec<String> = names
                .iter()
                .filter(|n| *n != name && create.contains(&format!("{prefix}{}", quote_mysql(n))))
                .cloned()
                .collect();
            views.push((name.clone(), without_definer(&create).replace(&prefix, ""), deps));
        }
        // Dependency order; a cycle (impossible for views) would keep the remaining ones as they are.
        let mut out: Vec<(String, String)> = Vec::new();
        while !views.is_empty() {
            let ready = views.iter().position(|(_, _, deps)| deps.iter().all(|d| out.iter().any(|(n, _)| n == d)));
            let (name, create, _) = views.remove(ready.unwrap_or(0));
            out.push((name, create));
        }
        Ok(out)
    }

    /// A SQLite schema's views `(name, CREATE VIEW)` and triggers, in creation order.
    async fn sqlite_views_and_triggers(&self, ns: &str) -> Result<(Vec<(String, String)>, Vec<String>)> {
        let rows = self
            .meta_dynamic(format!(
                "SELECT type, name, sql FROM {}.sqlite_master WHERE type IN ('view', 'trigger') AND sql IS NOT NULL \
                 ORDER BY rowid",
                quote_ansi(ns)
            ))
            .await?;
        let (mut views, mut triggers) = (Vec::new(), Vec::new());
        for r in rows {
            let get = |i: usize| r.get(i).cloned().flatten().unwrap_or_default();
            match get(0).as_str() {
                "view" => views.push((get(1), get(2))),
                _ => triggers.push(get(2)),
            }
        }
        Ok((views, triggers))
    }

    /// Like `meta_strings`, for SQL built at runtime (identifiers already quoted).
    pub(super) async fn meta_dynamic(&self, sql: String) -> Result<Vec<Vec<Option<String>>>> {
        macro_rules! run {
            ($pool:expr, $cell:expr) => {{
                let rows = sqlx::query(AssertSqlSafe(sql)).fetch_all($pool).await?;
                rows.iter().map(|r| (0..r.len()).map(|i| text($cell(r, i))).collect()).collect()
            }};
        }
        Ok(match &self.backend {
            Backend::Sqlite { pool, .. } => run!(pool, sqlite_cell),
            Backend::MySql { pool, .. } => run!(pool, mysql_cell),
            Backend::Postgres { pool, .. } => run!(pool, pg_cell),
            Backend::SqliteSsh(remote) => remote.query_text(&sql, &[]).await?,
        })
    }

    /// Inserts the rows of a CSV file, all in one transaction. Returns the inserted count.
    pub async fn import_csv(&self, req: CsvImport) -> Result<u64> {
        let delimiter = single_byte(&req.delimiter)?;
        let path = req.path.clone();
        let header = req.header;
        let records = tokio::task::spawn_blocking(move || -> Result<Vec<csv::StringRecord>> {
            let mut rdr = csv::ReaderBuilder::new()
                .delimiter(delimiter)
                .has_headers(header)
                .flexible(true)
                .from_path(path)
                .map_err(|e| Error::msg(e.to_string()))?;
            rdr.records().collect::<std::result::Result<_, _>>().map_err(|e| Error::msg(format!("CSV: {e}")))
        })
        .await
        .map_err(|e| Error::msg(e.to_string()))??;

        let targets: Vec<(usize, String)> =
            req.mapping.iter().enumerate().filter_map(|(i, m)| m.clone().map(|c| (i, c))).collect();
        if targets.is_empty() {
            return Err(Error::msg("Map at least one CSV column to a table column"));
        }
        let is_pg = matches!(self.backend, Backend::Postgres { .. });
        let types: std::collections::HashMap<String, String> = if is_pg {
            self.columns(&req.namespace, &req.table).await?.into_iter().map(|c| (c.name, c.data_type)).collect()
        } else {
            Default::default()
        };
        // Stay well under every driver's bind-parameter limit.
        let per_batch = (30_000 / targets.len()).clamp(1, 500);
        let cols = targets.iter().map(|(_, c)| self.quote(c)).collect::<Vec<_>>().join(", ");
        let target = self.qualified(&req.namespace, &req.table);
        let first_line = if req.header { 2 } else { 1 };

        let batches: Vec<(usize, String, Vec<Option<String>>)> = records
            .chunks(per_batch)
            .enumerate()
            .map(|(bi, chunk)| {
                let mut n = 0;
                let mut binds = Vec::with_capacity(chunk.len() * targets.len());
                let tuples: Vec<String> = chunk
                    .iter()
                    .map(|rec| {
                        let ph: Vec<String> = targets
                            .iter()
                            .map(|(i, col)| {
                                let v = rec.get(*i).unwrap_or("");
                                binds.push(if v.is_empty() && req.empty_as_null { None } else { Some(v.to_owned()) });
                                n += 1;
                                if is_pg {
                                    format!("${n}::{}", types.get(col).map(String::as_str).unwrap_or("text"))
                                } else {
                                    "?".to_owned()
                                }
                            })
                            .collect();
                        format!("({})", ph.join(", "))
                    })
                    .collect();
                let sql = format!("INSERT INTO {target} ({cols}) VALUES {}", tuples.join(", "));
                (first_line + bi * per_batch, sql, binds)
            })
            .collect();

        macro_rules! apply {
            ($pool:expr) => {{
                let mut tx = $pool.begin().await?;
                let mut total = 0;
                for (line, sql, binds) in batches {
                    let count = binds.len() / targets.len();
                    let mut q = sqlx::query(AssertSqlSafe(sql));
                    for b in binds {
                        q = q.bind(b);
                    }
                    total += q
                        .execute(&mut *tx)
                        .await
                        .map_err(|e| {
                            Error::msg(format!("Lines {line}–{}: {e}. Nothing was imported.", line + count - 1))
                        })?
                        .rows_affected();
                }
                tx.commit().await?;
                total
            }};
        }
        Ok(match &self.backend {
            Backend::Sqlite { pool, .. } => apply!(pool),
            Backend::MySql { pool, .. } => apply!(pool),
            Backend::Postgres { pool, .. } => apply!(pool),
            Backend::SqliteSsh(remote) => {
                // No bind parameters in the shell: the values go in as quoted literals.
                let mut sqls = Vec::with_capacity(batches.len());
                for (_, sql, binds) in &batches {
                    sqls.push(super::sqlite_cli::inline_binds(sql, binds).map_err(Error::msg)?);
                }
                remote.transaction(&sqls, |_, _| Ok(())).await.map_err(|(i, e)| match i {
                    Some(i) => {
                        let (line, _, binds) = &batches[i];
                        let count = binds.len() / targets.len();
                        Error::msg(format!("Lines {line}–{}: {e}. Nothing was imported.", line + count - 1))
                    }
                    None => Error::msg(format!("{e}. Nothing was imported.")),
                })?
            }
        })
    }
}

fn single_byte(s: &str) -> Result<u8> {
    match s.as_bytes() {
        [b] => Ok(*b),
        _ if s == "\\t" => Ok(b'\t'),
        _ => Err(Error::msg("The delimiter must be a single character")),
    }
}

/// First rows of a CSV file, with a guessed delimiter, for the import dialog.
pub fn preview_csv(path: &str, delimiter: Option<String>) -> Result<CsvPreview> {
    let text = std::fs::read(path)?;
    let head = String::from_utf8_lossy(&text[..text.len().min(64 * 1024)]).into_owned();
    let delimiter = match delimiter {
        Some(d) => d,
        None => {
            let first = head.lines().next().unwrap_or_default();
            [',', ';', '\t', '|'].into_iter().max_by_key(|d| first.matches(*d).count()).unwrap_or(',').to_string()
        }
    };
    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(single_byte(&delimiter)?)
        .has_headers(false)
        .flexible(true)
        .from_reader(head.as_bytes());
    let rows = rdr.records().take(21).filter_map(|r| r.ok()).map(|r| r.iter().map(str::to_owned).collect()).collect();
    Ok(CsvPreview { delimiter, rows })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn sqlite_dump_keeps_views_triggers_and_generated_columns() {
        let dir = std::env::temp_dir().join(format!("rustgrip-dumpvt-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let open = |name: &str| {
            let mut cfg = super::super::tests::sqlite_cfg(&dir.join(name));
            cfg.id = name.into();
            async move { Session::open(&cfg, None, None).await.unwrap() }
        };
        let s = open("src.db").await;
        let setup = s
            .execute(
                "CREATE TABLE item (id INTEGER PRIMARY KEY, price REAL, twice REAL GENERATED ALWAYS AS (price * 2) STORED,
                   half REAL AS (price / 2), note TEXT);
                 CREATE TABLE log (item_id INTEGER, what TEXT);
                 CREATE TRIGGER item_log AFTER INSERT ON item BEGIN INSERT INTO log VALUES (NEW.id, 'added'); END;
                 INSERT INTO item (price, note) VALUES (1.5, 'a'), (1e300, NULL);
                 CREATE VIEW cheap AS SELECT id, price FROM item WHERE price < 10;
                 CREATE VIEW cheapest AS SELECT id FROM cheap ORDER BY price LIMIT 1;"
                    .into(),
                None,
            )
            .await;
        assert_eq!(setup.error, None);
        let dump = dir.join("dump.sql").to_string_lossy().into_owned();
        s.dump_schema("main", &dump, true).await.unwrap();
        let text = std::fs::read_to_string(&dump).unwrap();
        assert!(text.contains("INSERT INTO \"item\" (\"id\", \"price\", \"note\") VALUES"), "{text}");
        assert!(text.contains("1e300"), "{text}");
        assert!(text.find("INSERT INTO \"log\"").unwrap() < text.find("CREATE TRIGGER").unwrap(), "{text}");
        assert!(text.find("CREATE VIEW cheap ").unwrap() < text.find("CREATE VIEW cheapest").unwrap(), "{text}");

        async fn snapshot(s: &Session) -> Vec<Vec<Vec<Value>>> {
            let mut out = Vec::new();
            for sql in [
                "SELECT id, price, twice, half, note FROM item ORDER BY id",
                "SELECT * FROM log ORDER BY item_id",
                "SELECT * FROM cheapest",
            ] {
                let r = s.execute(sql.into(), None).await;
                assert_eq!(r.error, None, "{sql}");
                out.push(r.results[0].rows.clone());
            }
            out
        }
        let before = snapshot(&s).await;
        let t = open("target.db").await;
        // Into an empty database, then over itself: the trigger didn't log the restored rows twice.
        for round in 0..2 {
            let r = t.execute(text.clone(), None).await;
            assert_eq!(r.error, None, "round {round}");
            assert_eq!(snapshot(&t).await, before, "round {round}");
        }
        let r = t.execute("INSERT INTO item (price) VALUES (3); SELECT count(*) FROM log".into(), None).await;
        assert_eq!(r.results.last().unwrap().rows[0][0], Value::from(3), "the trigger works after the restore");
        s.close().await;
        t.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn sqlite_export_dump_import_roundtrip() {
        let dir = std::env::temp_dir().join(format!("rustgrip-transfer-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut cfg = super::super::tests::sqlite_cfg(&dir.join("a.db"));
        cfg.id = "x".into();
        let s = Session::open(&cfg, None, None).await.unwrap();
        s.execute(
            "CREATE TABLE item (id INTEGER PRIMARY KEY, name TEXT, price REAL, big INTEGER, raw BLOB);
             INSERT INTO item (name, price, big, raw) VALUES
               ('plain', 1.5, 9007199254740993, x'00FF'),
               ('with \"quotes\", comma', NULL, 2, NULL),
               ('O''Reilly
newline', 3, 3, NULL);"
                .into(),
            None,
        )
        .await;

        let p = |n: &str| dir.join(n).to_string_lossy().into_owned();
        let export = |format, path: String, filter: Option<&str>| ExportRequest {
            namespace: "main".into(),
            table: "item".into(),
            filter: filter.map(Into::into),
            format,
            path,
            safe_csv: false,
        };

        assert_eq!(s.export_table(export(ExportFormat::Csv, p("i.csv"), None)).await.unwrap(), 3);
        let csv = std::fs::read_to_string(p("i.csv")).unwrap();
        assert!(csv.starts_with("id,name,price,big,raw\r\n1,plain,1.5,9007199254740993,0x00FF\r\n"));
        assert!(csv.contains("\"with \"\"quotes\"\", comma\""));

        assert_eq!(s.export_table(export(ExportFormat::Json, p("i.json"), Some("id = 1"))).await.unwrap(), 1);
        let json: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(p("i.json")).unwrap()).unwrap();
        assert_eq!(json[0]["big"].to_string(), "9007199254740993", "big integers stay exact");
        assert_eq!(json[0]["raw"], "0x00FF");

        // Excel: the table streamed into a workbook, opened again (unzipped, CRCs checked).
        assert_eq!(s.export_table(export(ExportFormat::Xlsx, p("i.xlsx"), None)).await.unwrap(), 3);
        let parts = xlsx::tests::unzip(&std::fs::read(p("i.xlsx")).unwrap());
        assert!(xlsx::tests::part(&parts, "xl/workbook.xml").contains(r#"<sheet name="item""#));
        let sheet = xlsx::tests::part(&parts, "xl/worksheets/sheet1.xml");
        assert!(
            sheet.contains(r#"<c r="E1" s="1" t="inlineStr"><is><t xml:space="preserve">raw</t></is></c>"#),
            "{sheet}"
        );
        assert!(sheet.contains(r#"<c r="C2"><v>1.5</v></c>"#), "{sheet}");
        // 2^53 + 1: beyond Excel's 15 digits, kept exact as text.
        assert!(sheet.contains(r#"<c r="D2" t="inlineStr"><is><t xml:space="preserve">9007199254740993</t></is></c>"#));
        assert!(sheet.contains(r#"<t xml:space="preserve">0x00FF</t>"#));
        assert!(sheet.contains("O'Reilly\nnewline"));
        assert!(!sheet.contains(r#"r="C3""#), "NULL: no cell");

        // Dump, then restore into a fresh database: same data back.
        s.dump_schema("main", &p("dump.sql"), true).await.unwrap();
        let mut cfg2 = super::super::tests::sqlite_cfg(&dir.join("b.db"));
        cfg2.id = "y".into();
        let s2 = Session::open(&cfg2, None, None).await.unwrap();
        let restore = s2.execute(std::fs::read_to_string(p("dump.sql")).unwrap(), None).await;
        assert_eq!(restore.error, None);
        let q = "SELECT id, name, price, big, hex(raw) FROM item ORDER BY id";
        assert_eq!(s.execute(q.into(), None).await.results[0].rows, s2.execute(q.into(), None).await.results[0].rows);

        // CSV import back into an empty copy of the table, empty cells -> NULL.
        s2.execute("DELETE FROM item".into(), None).await;
        let preview = preview_csv(&p("i.csv"), None).unwrap();
        assert_eq!(preview.delimiter, ",");
        assert_eq!(preview.rows[0], ["id", "name", "price", "big", "raw"]);
        let n = s2
            .import_csv(CsvImport {
                namespace: "main".into(),
                table: "item".into(),
                path: p("i.csv"),
                delimiter: ",".into(),
                header: true,
                mapping: vec![Some("id".into()), Some("name".into()), Some("price".into()), Some("big".into()), None],
                empty_as_null: true,
            })
            .await
            .unwrap();
        assert_eq!(n, 3);
        let r = s2.execute("SELECT name, price FROM item ORDER BY id".into(), None).await;
        assert_eq!(r.results[0].rows[1], vec![Value::from("with \"quotes\", comma"), Value::Null]);
        assert_eq!(r.results[0].rows[2][0], Value::from("O'Reilly\nnewline"));

        s.close().await;
        s2.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod format_tests {
    use super::*;

    fn fmt(format: ExportFormat, dialect: Dialect) -> Formatter {
        Formatter {
            format,
            dialect,
            target: "\"t\"".into(),
            columns: vec![],
            batch: vec![],
            first: true,
            overriding: false,
            csv_safe: false,
        }
    }

    #[test]
    fn floats_keep_their_value_in_a_short_form() {
        let raw = |v: f64| match float_out(v) {
            Out::Float(s) => s,
            _ => panic!("{v}"),
        };
        assert_eq!(raw(0.1), "0.1");
        assert_eq!(raw(-1.0), "-1");
        assert_eq!(raw(0.0), "0");
        assert_eq!(raw(123456789012345.0), "123456789012345");
        assert_eq!(raw(1e300), "1e300");
        assert_eq!(raw(-2.5e-300), "-2.5e-300");
        assert_eq!(raw(f64::MAX).parse::<f64>().unwrap(), f64::MAX);
        assert_eq!(raw(f64::MIN_POSITIVE).parse::<f64>().unwrap(), f64::MIN_POSITIVE);
    }

    #[test]
    fn sql_literals_per_dialect() {
        let my = fmt(ExportFormat::Sql, Dialect::MySql);
        let pg = fmt(ExportFormat::Sql, Dialect::Postgres);
        let lite = fmt(ExportFormat::Sql, Dialect::Sqlite);

        assert_eq!(pg.sql_literal(Out::Null), "NULL");
        assert_eq!(pg.sql_literal(Out::Raw("12.50".into())), "12.50");
        assert_eq!(pg.sql_literal(Out::Text("O'Reilly".into())), "'O''Reilly'");
        assert_eq!(pg.sql_literal(Out::Text("a\\b".into())), "'a\\b'", "backslash is literal in standard SQL");
        assert_eq!(my.sql_literal(Out::Text("a\\b'c".into())), "'a\\\\b''c'", "MySQL escapes backslashes");

        assert_eq!(lite.sql_literal(Out::Bool(true)), "1");
        assert_eq!(lite.sql_literal(Out::Bool(false)), "0");
        assert_eq!(pg.sql_literal(Out::Bool(true)), "TRUE");
        assert_eq!(my.sql_literal(Out::Bool(false)), "FALSE");

        assert_eq!(pg.sql_literal(Out::Bytes(vec![0, 0xFF])), "'\\x00FF'::bytea");
        assert_eq!(my.sql_literal(Out::Bytes(vec![0, 0xFF])), "X'00FF'");
        assert_eq!(lite.sql_literal(Out::Bytes(vec![0x0A])), "X'0A'");
    }

    #[test]
    fn csv_fields_are_quoted_only_when_needed() {
        assert_eq!(Formatter::csv_field(Out::Null), "");
        assert_eq!(Formatter::csv_field(Out::Text("plain".into())), "plain");
        assert_eq!(Formatter::csv_field(Out::Text("a,b".into())), "\"a,b\"");
        assert_eq!(Formatter::csv_field(Out::Text("say \"hi\"".into())), "\"say \"\"hi\"\"\"");
        assert_eq!(Formatter::csv_field(Out::Text("two\nlines".into())), "\"two\nlines\"");
        assert_eq!(Formatter::csv_field(Out::Bool(true)), "true");
        assert_eq!(Formatter::csv_field(Out::Bytes(vec![1, 2])), "0x0102");
    }

    #[test]
    fn json_numbers_stay_exact() {
        assert_eq!(Formatter::json_value(Out::Raw("42".into())), serde_json::json!(42));
        assert_eq!(Formatter::json_value(Out::Raw("1.5".into())).to_string(), "1.5");
        // Would lose digits as an f64: kept as a string.
        assert_eq!(
            Formatter::json_value(Out::Raw("0.10000000000000000001".into())),
            serde_json::json!("0.10000000000000000001")
        );
        assert_eq!(Formatter::json_value(Out::Raw("12.50".into())), serde_json::json!("12.50"), "trailing zero kept");
        assert_eq!(Formatter::json_value(Out::Bytes(vec![0xAB])), serde_json::json!("0xAB"));
        assert_eq!(Formatter::json_value(Out::Null), serde_json::Value::Null);
    }

    #[test]
    fn json_output_is_a_valid_array() {
        let mut f = fmt(ExportFormat::Json, Dialect::Sqlite);
        let mut out = f.begin(vec!["id".into(), "name".into()]);
        out += &f.row(vec![Out::Raw("1".into()), Out::Text("a".into())]);
        out += &f.row(vec![Out::Raw("2".into()), Out::Null]);
        out += &f.end();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v, serde_json::json!([{ "id": 1, "name": "a" }, { "id": 2, "name": null }]));

        let mut empty = fmt(ExportFormat::Json, Dialect::Sqlite);
        let out = empty.begin(vec!["id".into()]) + &empty.end();
        assert_eq!(serde_json::from_str::<serde_json::Value>(&out).unwrap(), serde_json::json!([]));
    }

    #[test]
    fn sql_inserts_are_batched() {
        let mut f = fmt(ExportFormat::Sql, Dialect::Postgres);
        assert_eq!(f.begin(vec!["id".into(), "name".into()]), "");
        let mut out = String::new();
        for i in 0..SQL_BATCH + 1 {
            out += &f.row(vec![Out::Raw(i.to_string()), Out::Text(format!("n{i}"))]);
        }
        assert_eq!(out.matches("INSERT INTO").count(), 1, "a full batch is flushed");
        out += &f.end();
        assert_eq!(out.matches("INSERT INTO \"t\" (\"id\", \"name\") VALUES").count(), 2, "the rest on end()");
        assert!(out.ends_with(&format!("({SQL_BATCH}, 'n{SQL_BATCH}');\n")));
        assert_eq!(f.end(), "", "nothing left to flush");
    }

    #[test]
    fn csv_header_row() {
        let mut f = fmt(ExportFormat::Csv, Dialect::Sqlite);
        assert_eq!(f.begin(vec!["id".into(), "a,b".into()]), "id,\"a,b\"\r\n");
        assert_eq!(f.row(vec![Out::Raw("1".into()), Out::Null]), "1,\r\n");
    }

    #[test]
    fn csv_cells_safe_for_spreadsheets() {
        for formula in ["=1+1", "+1", "-1+2", "@SUM(A1)", "\tx", "\rx", "=HYPERLINK(\"http://x\",\"y\")"] {
            assert_eq!(spreadsheet_safe(formula.into()), format!("'{formula}"));
        }
        assert_eq!(spreadsheet_safe("plain".into()), "plain");
        assert_eq!(spreadsheet_safe("a=b".into()), "a=b", "only the first character counts");
        assert_eq!(spreadsheet_safe(String::new()), "");

        let mut safe = fmt(ExportFormat::Csv, Dialect::Sqlite);
        safe.csv_safe = true;
        assert_eq!(safe.begin(vec!["id".into(), "=name".into()]), "id,'=name\r\n", "headers are text too");
        assert_eq!(
            safe.row(vec![Out::Raw("-5".into()), Out::Text("-5".into()), Out::Text("=a,b".into()), Out::Null]),
            "-5,'-5,\"'=a,b\",\r\n",
            "a negative number stays a number; text is prefixed, then quoted as usual"
        );
        assert_eq!(safe.row(vec![Out::Bool(true), Out::Bytes(vec![1])]), "true,0x01\r\n");
        assert_eq!(safe.row(vec![Out::Text("\rx".into())]), "\"'\rx\"\r\n");

        let mut plain = fmt(ExportFormat::Csv, Dialect::Sqlite);
        plain.begin(vec!["a".into()]);
        assert_eq!(plain.row(vec![Out::Text("=1+1".into())]), "=1+1\r\n", "opt-in only");
    }

    #[test]
    fn postgres_inserts_override_identity() {
        let mut f = fmt(ExportFormat::Sql, Dialect::Postgres);
        f.overriding = true;
        f.begin(vec!["id".into()]);
        f.row(vec![Out::Raw("1".into())]);
        assert_eq!(f.end(), "INSERT INTO \"t\" (\"id\") OVERRIDING SYSTEM VALUE VALUES\n(1);\n");
    }

    #[test]
    fn view_definer_is_left_out() {
        assert_eq!(
            without_definer("CREATE ALGORITHM=UNDEFINED DEFINER=`root`@`%` SQL SECURITY DEFINER VIEW `v` AS select 1"),
            "CREATE ALGORITHM=UNDEFINED SQL SECURITY DEFINER VIEW `v` AS select 1"
        );
        assert_eq!(without_definer("CREATE VIEW v AS SELECT 1"), "CREATE VIEW v AS SELECT 1");
    }

    #[test]
    fn dump_comments_cannot_break_out() {
        assert_eq!(comment("users"), "users");
        assert_eq!(comment("x\nDROP TABLE users;--"), "x DROP TABLE users;--");
        assert_eq!(comment("a\r\nb\u{2028}c"), "a  b c");
    }

    #[tokio::test]
    async fn dump_of_a_hostile_table_name_restores_safely() {
        let dir = std::env::temp_dir().join(format!("rustgrip-dumpname-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut cfg = super::super::tests::sqlite_cfg(&dir.join("a.db"));
        cfg.id = "h".into();
        let s = Session::open(&cfg, None, None).await.unwrap();
        let r = s
            .execute(
                "CREATE TABLE keep (id INTEGER); INSERT INTO keep VALUES (1);
                 CREATE TABLE \"x\nDELETE FROM keep;\" (id INTEGER);"
                    .into(),
                None,
            )
            .await;
        assert_eq!(r.error, None);
        let path = dir.join("d.sql").to_string_lossy().into_owned();
        s.dump_schema("main", &path, true).await.unwrap();
        // The name also appears, quoted, in DROP / CREATE TABLE: harmless there. What matters
        // is that restoring the dump runs no statement hidden in it.
        let dump = std::fs::read_to_string(&path).unwrap();

        let mut cfg2 = super::super::tests::sqlite_cfg(&dir.join("b.db"));
        cfg2.id = "h2".into();
        let s2 = Session::open(&cfg2, None, None).await.unwrap();
        assert_eq!(s2.execute(dump, None).await.error, None);
        let n = s2.execute("SELECT COUNT(*) FROM keep".into(), None).await;
        assert_eq!(n.results[0].rows[0][0], Value::from(1));
        s.close().await;
        s2.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn delimiters() {
        assert_eq!(single_byte(",").unwrap(), b',');
        assert_eq!(single_byte("\\t").unwrap(), b'\t');
        assert_eq!(single_byte("\t").unwrap(), b'\t');
        assert!(single_byte("ab").is_err());
        assert!(single_byte("").is_err());
        assert!(single_byte("é").is_err(), "multi-byte characters are refused");
    }

    #[test]
    fn preview_guesses_the_delimiter() {
        let dir = std::env::temp_dir().join(format!("rustgrip-preview-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("p.csv");
        let p = path.to_string_lossy().into_owned();

        std::fs::write(&path, "id;name;city\n1;Ada;\"Paris; FR\"\n").unwrap();
        let pv = preview_csv(&p, None).unwrap();
        assert_eq!(pv.delimiter, ";");
        assert_eq!(pv.rows[1], ["1", "Ada", "Paris; FR"]);

        std::fs::write(&path, "a\tb\n1\t2\n").unwrap();
        assert_eq!(preview_csv(&p, None).unwrap().delimiter, "\t");

        // An explicit delimiter wins over the guess.
        std::fs::write(&path, "a,b|c\n").unwrap();
        assert_eq!(preview_csv(&p, Some("|".into())).unwrap().rows[0], ["a,b", "c"]);

        // At most a header + 20 rows.
        let many: String = (0..100).map(|i| format!("{i},x\n")).collect();
        std::fs::write(&path, many).unwrap();
        assert_eq!(preview_csv(&p, None).unwrap().rows.len(), 21);

        let _ = std::fs::remove_dir_all(dir);
    }
}
