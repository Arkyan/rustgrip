//! Export (CSV / JSON / SQL), schema dumps and CSV import.
//! Child module of `db`, so it can reach the session's pools directly.

use std::path::Path;

use tokio::fs::File;
use tokio::io::{AsyncWriteExt, BufWriter};

use super::ddl::PgRelation;
use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Csv,
    Json,
    Sql,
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
    Bool(bool),
    Text(String),
    Bytes(Vec<u8>),
}

fn float_out(v: f64) -> Out {
    if v.is_finite() { Out::Raw(v.to_string()) } else { Out::Text(v.to_string()) }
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
            Out::Raw(s) => s,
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
            Out::Raw(s) | Out::Text(s) => s,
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
            Out::Raw(s) => match serde_json::from_str::<serde_json::Value>(&s) {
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
            ExportFormat::Sql => String::new(),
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
            ExportFormat::Csv => String::new(),
            ExportFormat::Json => "\n]\n".into(),
            ExportFormat::Sql => self.flush_sql(),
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
            Backend::Sqlite { .. } => Dialect::Sqlite,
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
    ) -> Result<u64> {
        macro_rules! stream {
            ($pool:expr, $out:expr) => {{
                let mut rows = sqlx::query(AssertSqlSafe(sql)).fetch($pool);
                let mut n = 0u64;
                let mut began = false;
                while let Some(row) = rows.try_next().await? {
                    if !began {
                        let cols = row.columns().iter().map(|c| c.name().to_owned()).collect();
                        w.write_all(f.begin(cols).as_bytes()).await?;
                        began = true;
                    }
                    let values = (0..row.len()).map(|i| $out(&row, i)).collect();
                    w.write_all(f.row(values).as_bytes()).await?;
                    n += 1;
                }
                (n, began)
            }};
        }
        let (n, began) = match &self.backend {
            Backend::Sqlite { pool, .. } => stream!(pool, sqlite_out),
            Backend::MySql { pool, .. } => stream!(pool, mysql_out),
            Backend::Postgres { pool, .. } => stream!(pool, pg_out),
        };
        if !began {
            w.write_all(f.begin(fallback_columns).as_bytes()).await?;
        }
        w.write_all(f.end().as_bytes()).await?;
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
        let n = self.stream_rows(sql, columns, &mut f, &mut w).await?;
        w.flush().await?;
        Ok(n)
    }

    /// Writes a SQL dump of a schema: structure, and data when `include_data`.
    pub async fn dump_schema(&self, ns: &str, path: &str, include_data: bool) -> Result<u64> {
        let tables: Vec<String> =
            self.tables(ns).await?.into_iter().filter(|t| t.kind == "table").map(|t| t.name).collect();
        let dialect = self.dialect();
        let mut w = create(path).await?;
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
        let (ns_c, version_c) = (comment(ns), comment(&self.version));
        w.write_all(format!("-- Rustgrip dump of {ns_c}\n-- {version_c}\n-- {now}\n\n").as_bytes()).await?;
        match dialect {
            Dialect::MySql => w.write_all(b"SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n").await?,
            Dialect::Sqlite => w.write_all(b"PRAGMA foreign_keys = OFF;\nBEGIN TRANSACTION;\n\n").await?,
            Dialect::Postgres => {
                w.write_all(
                    b"-- Structure rebuilt from the catalogs: tables, columns, constraints, indexes, comments and the\n\
                      -- sequences the defaults use. Not included: types, functions, triggers, views, grants.\n\
                      -- Foreign keys and indexes are added after the data.\nBEGIN;\n\n",
                )
                .await?
            }
        }

        let mut total = 0;
        if dialect == Dialect::Postgres {
            total = self.dump_postgres(ns, &tables, include_data, &mut w).await?;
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
                let sql = format!("SELECT * FROM {}", self.qualified(ns, table));
                total += self.stream_rows(sql, vec![], &mut f, &mut w).await?;
                w.write_all(b"\n").await?;
            }
        }

        match dialect {
            Dialect::MySql => w.write_all(b"SET FOREIGN_KEY_CHECKS = 1;\n").await?,
            Dialect::Sqlite | Dialect::Postgres => w.write_all(b"COMMIT;\n").await?,
        }
        w.flush().await?;
        Ok(total)
    }

    /// Postgres dump body: every table created (without foreign keys) and filled, then the
    /// foreign keys, indexes and comments, so the order of the tables doesn't matter.
    async fn dump_postgres(
        &self,
        ns: &str,
        tables: &[String],
        include_data: bool,
        w: &mut BufWriter<File>,
    ) -> Result<u64> {
        let mut rels: Vec<PgRelation> = Vec::with_capacity(tables.len());
        for t in tables {
            rels.push(self.pg_relation(ns, t).await?);
        }
        w.write_all(format!("CREATE SCHEMA IF NOT EXISTS {};\n", quote_ansi(ns)).as_bytes()).await?;
        if !rels.is_empty() {
            // One statement, so foreign keys between these tables don't block it.
            let names = rels.iter().map(PgRelation::qualified).collect::<Vec<_>>().join(", ");
            w.write_all(format!("DROP TABLE IF EXISTS {names};\n").as_bytes()).await?;
        }
        w.write_all(b"\n").await?;

        let mut total = 0;
        for rel in &rels {
            w.write_all(section(&rel.name).as_bytes()).await?;
            for ddl in rel.create(false) {
                w.write_all(format!("{ddl};\n").as_bytes()).await?;
            }
            w.write_all(b"\n").await?;
            if !include_data {
                continue;
            }
            // Generated columns can't be inserted into: the server computes them again.
            let columns: Vec<String> =
                rel.columns.iter().filter(|c| c.generated.is_empty()).map(|c| quote_ansi(&c.name)).collect();
            if !columns.is_empty() {
                let mut f = Formatter {
                    format: ExportFormat::Sql,
                    dialect: Dialect::Postgres,
                    target: rel.qualified(),
                    columns: vec![],
                    batch: vec![],
                    first: true,
                    overriding: rel.columns.iter().any(|c| c.identity == "a"),
                    csv_safe: false,
                };
                let sql = format!("SELECT {} FROM {}", columns.join(", "), rel.qualified());
                total += self.stream_rows(sql, vec![], &mut f, w).await?;
            }
            for s in rel.sequence_values() {
                w.write_all(format!("{s};\n").as_bytes()).await?;
            }
            w.write_all(b"\n").await?;
        }

        let parts: [(&str, Vec<String>); 3] = [
            ("Foreign keys", rels.iter().flat_map(PgRelation::foreign_keys).collect()),
            ("Indexes", rels.iter().flat_map(|r| r.indexes.clone()).collect()),
            ("Comments", rels.iter().flat_map(PgRelation::comments).collect()),
        ];
        for (title, all) in parts {
            if all.is_empty() {
                continue;
            }
            w.write_all(section(title).as_bytes()).await?;
            for s in all {
                w.write_all(format!("{s};\n").as_bytes()).await?;
            }
            w.write_all(b"\n").await?;
        }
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
                let mut out = vec![format!("DROP TABLE IF EXISTS {}", self.quote(table))];
                out.extend(self.sqlite_ddl(ns, table).await?);
                out
            }
            // See dump_postgres.
            Dialect::Postgres => vec![],
        })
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
