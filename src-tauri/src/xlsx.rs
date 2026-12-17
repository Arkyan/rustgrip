//! Excel workbooks (.xlsx): one sheet, a bold frozen header row, numbers as numbers.
//!
//! An .xlsx file is a zip of XML parts. This writes it as the rows come (no temporary file, no
//! seeking): the sheet is deflated on the fly, and its sizes and CRC follow it in a data
//! descriptor, as zip writers that stream do. Only flate2 is needed (already a dependency of
//! russh), instead of a spreadsheet crate. Limits: Excel's 1,048,576 rows and 32,767 characters
//! a cell, and 4 GiB a part (no ZIP64).

use std::io::Write;

use flate2::write::DeflateEncoder;
use flate2::{Compression, Crc};

use crate::error::{Error, Result};

/// Data rows a sheet can hold (Excel's 1,048,576, the header included).
pub const MAX_ROWS: u64 = 1_048_575;
/// Characters a cell can hold.
const MAX_CELL: usize = 32_767;
/// Rows looked at to size the columns before the sheet is started.
const SAMPLE: usize = 100;

/// A cell of the sheet.
#[derive(Debug, Clone, PartialEq)]
pub enum XCell {
    Null,
    /// A number, as text (exact): written as a number when Excel can hold it, else as text.
    Number(String),
    /// A float (DOUBLE, REAL...): always a number, as Excel's own values are doubles too.
    Float(f64),
    Bool(bool),
    Text(String),
}

/// Whether Excel keeps this number exactly: a plain decimal literal of at most 15 significant
/// digits (Excel's precision). Longer ones (big integers, wide decimals) stay text. Only for
/// exact values: a float is written as a number whatever its digits (see `XCell::Float`).
pub fn excel_number(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = usize::from(b.first() == Some(&b'-'));
    let start = i;
    let mut digits = String::new();
    while i < b.len() && b[i].is_ascii_digit() {
        digits.push(b[i] as char);
        i += 1;
    }
    if i == start || (b[start] == b'0' && i - start > 1) {
        return false;
    }
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let frac = i;
        while i < b.len() && b[i].is_ascii_digit() {
            digits.push(b[i] as char);
            i += 1;
        }
        if i == frac {
            return false;
        }
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let exp = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp {
            return false;
        }
    }
    let significant = digits.trim_start_matches('0').trim_end_matches('0').len();
    i == b.len() && significant <= 15 && s.parse::<f64>().is_ok_and(f64::is_finite)
}

/// A float as an `xsd:double` literal, the shortest that reads back to it: exponent form for very
/// large or small values, which written out in full would take hundreds of digits.
fn float_literal(v: f64) -> String {
    let a = v.abs();
    if a != 0.0 && !(1e-5..1e16).contains(&a) { format!("{v:e}") } else { v.to_string() }
}

/// Column types whose text values are numbers (decimals, big integers), as in the grid.
pub fn numeric_type(type_name: &str) -> bool {
    let t = type_name.to_ascii_lowercase();
    ["int", "serial", "dec", "numeric", "number", "float", "double", "real", "money"].iter().any(|k| t.contains(k))
}

/// `A`, `B`, ... `Z`, `AA`... for a 0-based column.
fn column_name(mut c: usize) -> String {
    let mut s = Vec::new();
    loop {
        s.push(b'A' + (c % 26) as u8);
        if c < 26 {
            break;
        }
        c = c / 26 - 1;
    }
    s.reverse();
    String::from_utf8(s).unwrap_or_default()
}

/// Text for an XML element. Characters XML can't hold (control characters) are written as
/// Excel's `_xHHHH_` escapes, and a literal `_xHHHH_` gets its `_` escaped so it reads back as is.
fn xml_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().take(MAX_CELL).collect();
    for (i, &c) in chars.iter().enumerate() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '_' if looks_escaped(&chars[i..]) => out.push_str("_x005F_"),
            '\t' | '\n' | '\r' => out.push(c),
            c if (c as u32) < 0x20 || c == '\u{FFFE}' || c == '\u{FFFF}' => {
                out.push_str(&format!("_x{:04X}_", c as u32))
            }
            c => out.push(c),
        }
    }
    out
}

fn looks_escaped(s: &[char]) -> bool {
    s.len() >= 7 && s[1] == 'x' && s[2..6].iter().all(|c| c.is_ascii_hexdigit()) && s[6] == '_'
}

/// A sheet name: at most 31 characters, none of `[]:*?/\`.
fn sheet_name(name: &str) -> String {
    let clean: String = name.chars().filter(|c| !"[]:*?/\\".contains(*c) && !c.is_control()).take(31).collect();
    let clean = clean.trim_matches('\'').trim().to_owned();
    if clean.is_empty() { "Sheet1".into() } else { clean }
}

// ---- zip --------------------------------------------------------------------------------

struct Entry {
    name: &'static str,
    crc: u32,
    compressed: u64,
    size: u64,
    offset: u64,
    /// Sizes after the data (streamed entry), not in the local header.
    descriptor: bool,
}

/// A zip written front to back into `out`, drained by the caller as it grows.
struct Zip {
    out: Vec<u8>,
    pos: u64,
    entries: Vec<Entry>,
    time: u16,
    date: u16,
}

const LOCAL: u32 = 0x0403_4b50;
const CENTRAL: u32 = 0x0201_4b50;
const END: u32 = 0x0605_4b50;
const DESCRIPTOR: u32 = 0x0807_4b50;
const DEFLATE: u16 = 8;

fn too_big() -> Error {
    Error::msg("The workbook is too large for an .xlsx file (over 4 GB): export to CSV instead")
}

fn u32_of(v: u64) -> Result<u32> {
    u32::try_from(v).map_err(|_| too_big())
}

impl Zip {
    fn new() -> Self {
        use chrono::{Datelike, Timelike};
        let now = chrono::Local::now();
        let time = ((now.hour() << 11) | (now.minute() << 5) | (now.second() / 2)) as u16;
        let year = (now.year().clamp(1980, 2107) - 1980) as u32;
        let date = ((year << 9) | (now.month() << 5) | now.day()) as u16;
        Zip { out: Vec::new(), pos: 0, entries: Vec::new(), time, date }
    }

    fn put(&mut self, b: &[u8]) {
        self.out.extend_from_slice(b);
        self.pos += b.len() as u64;
    }

    fn local_header(&mut self, name: &str, flags: u16, crc: u32, compressed: u32, size: u32) {
        let mut h = Vec::with_capacity(30 + name.len());
        h.extend_from_slice(&LOCAL.to_le_bytes());
        h.extend_from_slice(&20u16.to_le_bytes());
        h.extend_from_slice(&flags.to_le_bytes());
        h.extend_from_slice(&DEFLATE.to_le_bytes());
        h.extend_from_slice(&self.time.to_le_bytes());
        h.extend_from_slice(&self.date.to_le_bytes());
        h.extend_from_slice(&crc.to_le_bytes());
        h.extend_from_slice(&compressed.to_le_bytes());
        h.extend_from_slice(&size.to_le_bytes());
        h.extend_from_slice(&(name.len() as u16).to_le_bytes());
        h.extend_from_slice(&0u16.to_le_bytes());
        h.extend_from_slice(name.as_bytes());
        self.put(&h);
    }

    /// A whole part at once.
    fn add(&mut self, name: &'static str, data: &[u8]) -> Result<()> {
        let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
        enc.write_all(data)?;
        let body = enc.finish()?;
        let mut crc = Crc::new();
        crc.update(data);
        let offset = self.pos;
        self.local_header(name, 0, crc.sum(), u32_of(body.len() as u64)?, u32_of(data.len() as u64)?);
        self.put(&body);
        self.entries.push(Entry {
            name,
            crc: crc.sum(),
            compressed: body.len() as u64,
            size: data.len() as u64,
            offset,
            descriptor: false,
        });
        Ok(())
    }

    fn finish(&mut self) -> Result<()> {
        let start = self.pos;
        let mut cd = Vec::new();
        for e in &self.entries {
            cd.extend_from_slice(&CENTRAL.to_le_bytes());
            cd.extend_from_slice(&20u16.to_le_bytes()); // made by
            cd.extend_from_slice(&20u16.to_le_bytes()); // needed
            cd.extend_from_slice(&(if e.descriptor { 8u16 } else { 0 }).to_le_bytes());
            cd.extend_from_slice(&DEFLATE.to_le_bytes());
            cd.extend_from_slice(&self.time.to_le_bytes());
            cd.extend_from_slice(&self.date.to_le_bytes());
            cd.extend_from_slice(&e.crc.to_le_bytes());
            cd.extend_from_slice(&u32_of(e.compressed)?.to_le_bytes());
            cd.extend_from_slice(&u32_of(e.size)?.to_le_bytes());
            cd.extend_from_slice(&(e.name.len() as u16).to_le_bytes());
            cd.extend_from_slice(&[0; 8]); // extra, comment, disk, internal attributes
            cd.extend_from_slice(&0u32.to_le_bytes()); // external attributes
            cd.extend_from_slice(&u32_of(e.offset)?.to_le_bytes());
            cd.extend_from_slice(e.name.as_bytes());
        }
        let n = self.entries.len() as u16;
        let mut end = Vec::new();
        end.extend_from_slice(&END.to_le_bytes());
        end.extend_from_slice(&[0; 4]); // disk numbers
        end.extend_from_slice(&n.to_le_bytes());
        end.extend_from_slice(&n.to_le_bytes());
        end.extend_from_slice(&u32_of(cd.len() as u64)?.to_le_bytes());
        end.extend_from_slice(&u32_of(start)?.to_le_bytes());
        end.extend_from_slice(&0u16.to_le_bytes());
        self.put(&cd);
        self.put(&end);
        Ok(())
    }
}

// ---- workbook ------------------------------------------------------------------------------

const NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SHEET: &str = "xl/worksheets/sheet1.xml";

fn content_types() -> String {
    let ct = "application/vnd.openxmlformats-officedocument.spreadsheetml";
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="{ct}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="{ct}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="{ct}.styles+xml"/></Types>"#
    )
}

const ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;

const WORKBOOK_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;

/// Style 1: bold (the header row).
fn styles() -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="{NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#
    )
}

fn workbook(name: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="{NS}" xmlns:r="{REL}"><sheets><sheet name="{}" sheetId="1" r:id="rId1"/></sheets></workbook>"#,
        xml_text(&sheet_name(name)).replace('"', "&quot;")
    )
}

/// A workbook being written: `begin`, rows, `finish`; `take` drains the bytes written so far.
pub struct Workbook {
    zip: Zip,
    columns: Vec<String>,
    letters: Vec<String>,
    /// Rows held back until the columns are sized (the first `SAMPLE` rows).
    held: Vec<String>,
    widths: Vec<usize>,
    started: bool,
    rows: u64,
    enc: DeflateEncoder<Vec<u8>>,
    crc: Crc,
    /// Bytes of sheet XML (the CRC's own count is 32 bits).
    size: u64,
    sheet_offset: u64,
}

impl Workbook {
    pub fn new(sheet: &str, columns: Vec<String>) -> Result<Self> {
        let mut zip = Zip::new();
        zip.add("[Content_Types].xml", content_types().as_bytes())?;
        zip.add("_rels/.rels", ROOT_RELS.as_bytes())?;
        zip.add("xl/workbook.xml", workbook(sheet).as_bytes())?;
        zip.add("xl/_rels/workbook.xml.rels", WORKBOOK_RELS.as_bytes())?;
        zip.add("xl/styles.xml", styles().as_bytes())?;
        let widths = columns.iter().map(|c| c.chars().count() + 2).collect();
        Ok(Workbook {
            zip,
            letters: (0..columns.len()).map(column_name).collect(),
            columns,
            held: Vec::new(),
            widths,
            started: false,
            rows: 0,
            enc: DeflateEncoder::new(Vec::new(), Compression::fast()),
            crc: Crc::new(),
            size: 0,
            sheet_offset: 0,
        })
    }

    /// Bytes of the file written so far.
    pub fn take(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.zip.out)
    }

    fn sheet(&mut self, xml: &str) -> Result<()> {
        self.crc.update(xml.as_bytes());
        self.size += xml.len() as u64;
        self.enc.write_all(xml.as_bytes())?;
        let chunk = std::mem::take(self.enc.get_mut());
        self.zip.put(&chunk);
        Ok(())
    }

    /// The sheet's start: column widths, frozen header, the header row, the rows held back.
    fn start(&mut self) -> Result<()> {
        self.started = true;
        self.sheet_offset = self.zip.pos;
        self.zip.local_header(SHEET, 8, 0, 0, 0);
        let mut head = format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="{NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>"#
        );
        if !self.columns.is_empty() {
            head.push_str("<cols>");
            for (i, w) in self.widths.iter().enumerate() {
                head.push_str(&format!(
                    r#"<col min="{0}" max="{0}" width="{1}" customWidth="1"/>"#,
                    i + 1,
                    (*w).clamp(8, 60)
                ));
            }
            head.push_str("</cols>");
        }
        head.push_str(r#"<sheetData><row r="1">"#);
        for (i, name) in self.columns.iter().enumerate() {
            head.push_str(&format!(
                r#"<c r="{}1" s="1" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#,
                self.letters[i],
                xml_text(name)
            ));
        }
        head.push_str("</row>");
        self.sheet(&head)?;
        for row in std::mem::take(&mut self.held) {
            self.sheet(&row)?;
        }
        Ok(())
    }

    pub fn row(&mut self, cells: Vec<XCell>) -> Result<()> {
        if self.rows >= MAX_ROWS {
            return Err(Error::msg(
                "An Excel sheet holds at most 1,048,575 rows (and its header): export to CSV instead, or add a filter",
            ));
        }
        self.rows += 1;
        let r = self.rows + 1;
        let mut xml = format!(r#"<row r="{r}">"#);
        for (i, cell) in cells.into_iter().enumerate().take(self.columns.len()) {
            let at = format!("{}{r}", self.letters[i]);
            let shown = match cell {
                XCell::Null => continue,
                XCell::Bool(b) => {
                    xml.push_str(&format!(r#"<c r="{at}" t="b"><v>{}</v></c>"#, u8::from(b)));
                    5
                }
                XCell::Number(n) if excel_number(&n) => {
                    xml.push_str(&format!(r#"<c r="{at}"><v>{n}</v></c>"#));
                    n.len()
                }
                XCell::Float(v) if v.is_finite() => {
                    let n = float_literal(v);
                    xml.push_str(&format!(r#"<c r="{at}"><v>{n}</v></c>"#));
                    n.len().min(17)
                }
                XCell::Float(v) => {
                    let s = v.to_string();
                    xml.push_str(&format!(r#"<c r="{at}" t="inlineStr"><is><t xml:space="preserve">{s}</t></is></c>"#));
                    s.len()
                }
                XCell::Number(s) | XCell::Text(s) => {
                    xml.push_str(&format!(
                        r#"<c r="{at}" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#,
                        xml_text(&s)
                    ));
                    s.chars().count().min(80)
                }
            };
            if !self.started {
                self.widths[i] = self.widths[i].max(shown + 2);
            }
        }
        xml.push_str("</row>");
        if self.started {
            self.sheet(&xml)
        } else {
            self.held.push(xml);
            if self.held.len() >= SAMPLE { self.start() } else { Ok(()) }
        }
    }

    /// Ends the sheet and writes the zip's directory.
    pub fn finish(mut self) -> Result<Vec<u8>> {
        if !self.started {
            self.start()?;
        }
        self.sheet("</sheetData></worksheet>")?;
        let size = self.size;
        let crc = self.crc.sum();
        let rest = self.enc.finish()?;
        self.zip.put(&rest);
        let compressed = self.zip.pos - self.sheet_offset - 30 - SHEET.len() as u64;
        let mut d = Vec::with_capacity(16);
        d.extend_from_slice(&DESCRIPTOR.to_le_bytes());
        d.extend_from_slice(&crc.to_le_bytes());
        d.extend_from_slice(&u32_of(compressed)?.to_le_bytes());
        d.extend_from_slice(&u32_of(size)?.to_le_bytes());
        self.zip.put(&d);
        self.zip.entries.push(Entry {
            name: SHEET,
            crc,
            compressed,
            size,
            offset: self.sheet_offset,
            descriptor: true,
        });
        self.zip.finish()?;
        Ok(std::mem::take(&mut self.zip.out))
    }
}

/// A cell of a result held by the interface (JSON values; numeric columns send big integers and
/// decimals as strings).
pub fn json_cell(v: serde_json::Value, type_name: &str) -> XCell {
    match v {
        serde_json::Value::Null => XCell::Null,
        serde_json::Value::Bool(b) => XCell::Bool(b),
        // Integers stay exact (text past 15 digits); a JSON double was a float already.
        serde_json::Value::Number(n) if n.is_f64() => n.as_f64().map_or(XCell::Null, XCell::Float),
        serde_json::Value::Number(n) => XCell::Number(n.to_string()),
        serde_json::Value::String(s) if numeric_type(type_name) => XCell::Number(s),
        serde_json::Value::String(s) => XCell::Text(s),
        other => XCell::Text(other.to_string()),
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultColumn {
    pub name: String,
    pub type_name: String,
}

/// A result held by the interface, to a workbook file.
pub fn write_result(path: &str, columns: Vec<ResultColumn>, rows: Vec<Vec<serde_json::Value>>) -> Result<()> {
    let types: Vec<String> = columns.iter().map(|c| c.type_name.clone()).collect();
    let mut wb = Workbook::new("Result", columns.into_iter().map(|c| c.name).collect())?;
    let mut file = std::io::BufWriter::new(std::fs::File::create(path)?);
    for row in rows {
        wb.row(row.into_iter().enumerate().map(|(i, v)| json_cell(v, types.get(i).map_or("", |t| t))).collect())?;
        file.write_all(&wb.take())?;
    }
    file.write_all(&wb.finish()?)?;
    file.flush()?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use flate2::read::DeflateDecoder;
    use std::io::Read;

    /// The parts of a zip, read from its central directory, each checked against its CRC.
    pub(crate) fn unzip(b: &[u8]) -> Vec<(String, String)> {
        let u16_at = |i: usize| u16::from_le_bytes([b[i], b[i + 1]]) as usize;
        let u32_at = |i: usize| u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]) as usize;
        let end = b.len() - 22;
        assert_eq!(u32_at(end) as u32, END, "end of central directory");
        let (count, mut at) = (u16_at(end + 10), u32_at(end + 16));
        let mut parts = Vec::new();
        for _ in 0..count {
            assert_eq!(u32_at(at) as u32, CENTRAL);
            let (crc, compressed, size) = (u32_at(at + 16) as u32, u32_at(at + 20), u32_at(at + 24));
            let name_len = u16_at(at + 28);
            let name = String::from_utf8(b[at + 46..at + 46 + name_len].to_vec()).unwrap();
            let local = u32_at(at + 42);
            assert_eq!(u32_at(local) as u32, LOCAL, "{name}: local header");
            assert_eq!(u16_at(local + 26), name_len);
            let data = local + 30 + name_len + u16_at(local + 28);
            let mut text = String::new();
            DeflateDecoder::new(&b[data..data + compressed]).read_to_string(&mut text).unwrap();
            assert_eq!(text.len(), size, "{name}: size");
            let mut c = Crc::new();
            c.update(text.as_bytes());
            assert_eq!(c.sum(), crc, "{name}: CRC");
            parts.push((name, text));
            at += 46 + name_len;
        }
        parts
    }

    pub(crate) fn part<'a>(parts: &'a [(String, String)], name: &str) -> &'a str {
        &parts.iter().find(|(n, _)| n == name).unwrap_or_else(|| panic!("no {name}")).1
    }

    fn book(rows: Vec<Vec<XCell>>) -> Vec<(String, String)> {
        let mut wb = Workbook::new("t", vec!["id".into(), "name & <note>".into(), "ok".into()]).unwrap();
        let mut bytes = wb.take();
        for r in rows {
            wb.row(r).unwrap();
            bytes.extend(wb.take());
        }
        bytes.extend(wb.finish().unwrap());
        unzip(&bytes)
    }

    #[test]
    fn writes_a_valid_workbook_with_typed_cells() {
        let parts = book(vec![
            vec![XCell::Number("1".into()), XCell::Text("a\tb\nc".into()), XCell::Bool(true)],
            vec![XCell::Number("9007199254740993".into()), XCell::Null, XCell::Bool(false)],
            vec![XCell::Number("12.50".into()), XCell::Text("x\u{1}y _x0041_ <&>".into()), XCell::Null],
        ]);
        let names: Vec<&str> = parts.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(
            names,
            [
                "[Content_Types].xml",
                "_rels/.rels",
                "xl/workbook.xml",
                "xl/_rels/workbook.xml.rels",
                "xl/styles.xml",
                SHEET
            ]
        );
        let sheet = part(&parts, SHEET);
        // Bold header (style 1), frozen.
        assert!(
            sheet.contains(
                r#"<c r="B1" s="1" t="inlineStr"><is><t xml:space="preserve">name &amp; &lt;note&gt;</t></is></c>"#
            ),
            "{sheet}"
        );
        assert!(sheet.contains(r#"state="frozen""#));
        assert!(part(&parts, "xl/styles.xml").contains("<font><b/>"));
        // Numbers are numbers, unless Excel would round them.
        assert!(sheet.contains(r#"<c r="A2"><v>1</v></c>"#), "{sheet}");
        assert!(sheet.contains(r#"<c r="A3" t="inlineStr"><is><t xml:space="preserve">9007199254740993</t></is></c>"#));
        assert!(sheet.contains(r#"<c r="A4"><v>12.50</v></c>"#));
        assert!(sheet.contains(r#"<c r="C2" t="b"><v>1</v></c>"#));
        assert!(sheet.contains(r#"<c r="C3" t="b"><v>0</v></c>"#));
        // NULL: no cell. Line breaks and tabs kept; control characters and literal escapes escaped.
        assert!(!sheet.contains(r#"r="B3""#));
        assert!(sheet.contains("a\tb\nc"));
        assert!(sheet.contains("x_x0001_y _x005F_x0041_ &lt;&amp;&gt;"), "{sheet}");
        assert!(sheet.ends_with("</sheetData></worksheet>"));
        assert!(part(&parts, "xl/workbook.xml").contains(r#"<sheet name="t""#));
    }

    #[test]
    fn streams_many_rows_and_sizes_columns() {
        let mut wb = Workbook::new("big", vec!["n".into(), "email".into()]).unwrap();
        let mut bytes = wb.take();
        for i in 0..5000 {
            wb.row(vec![XCell::Number(i.to_string()), XCell::Text(format!("someone{i}@example.com"))]).unwrap();
            bytes.extend(wb.take());
        }
        bytes.extend(wb.finish().unwrap());
        let parts = unzip(&bytes);
        let sheet = part(&parts, SHEET);
        assert!(sheet.contains(r#"<row r="5001"><c r="A5001"><v>4999</v></c>"#));
        assert!(sheet.contains(r#"<col min="2" max="2" width="23" customWidth="1"/>"#), "widths from the first rows");
        assert!(bytes.len() < sheet.len() / 4, "deflated");
    }

    #[test]
    fn an_empty_result_still_opens() {
        let parts = book(vec![]);
        assert!(part(&parts, SHEET).contains(r#"<sheetData><row r="1">"#));
    }

    #[test]
    fn excel_numbers() {
        for ok in ["0", "-1", "12.50", "1e10", "-2.5E-3", "123456789012345", "0.000001"] {
            assert!(excel_number(ok), "{ok}");
        }
        for no in
            ["", "-", "01", "1.", ".5", "1e", "NaN", "1 000", "1234567890123456", "9007199254740993", "1e400", "0x1F"]
        {
            assert!(!excel_number(no), "{no}");
        }
    }

    #[test]
    fn floats_are_numbers_whatever_their_digits() {
        let mut wb = Workbook::new("t", ["a", "b", "c", "d", "e"].map(String::from).to_vec()).unwrap();
        wb.row(vec![
            XCell::Float(0.1 + 0.2),
            XCell::Float(std::f64::consts::PI),
            XCell::Float(1e300),
            XCell::Float(f64::NAN),
            XCell::Number("0.30000000000000004".into()),
        ])
        .unwrap();
        let mut bytes = wb.take();
        bytes.extend(wb.finish().unwrap());
        let parts = unzip(&bytes);
        let sheet = part(&parts, SHEET);
        assert!(sheet.contains(r#"<c r="A2"><v>0.30000000000000004</v></c>"#), "{sheet}");
        assert!(sheet.contains(r#"<c r="B2"><v>3.141592653589793</v></c>"#), "{sheet}");
        assert!(sheet.contains(r#"<c r="C2"><v>1e300</v></c>"#), "{sheet}");
        assert!(sheet.contains(r#"<c r="D2" t="inlineStr"><is><t xml:space="preserve">NaN</t></is></c>"#), "{sheet}");
        assert!(sheet.contains(r#"<c r="E2" t="inlineStr">"#), "an exact decimal past 15 digits stays text: {sheet}");
    }

    #[test]
    fn names_and_columns() {
        assert_eq!(column_name(0), "A");
        assert_eq!(column_name(25), "Z");
        assert_eq!(column_name(26), "AA");
        assert_eq!(column_name(701), "ZZ");
        assert_eq!(column_name(702), "AAA");
        assert_eq!(sheet_name("a/b:c*?[x]"), "abcx");
        assert_eq!(sheet_name(""), "Sheet1");
        assert_eq!(sheet_name(&"x".repeat(40)).len(), 31);
    }

    #[test]
    fn results_from_the_interface() {
        let dir = std::env::temp_dir().join(format!("rustgrip-xlsx-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("r.xlsx");
        let col = |n: &str, t: &str| ResultColumn { name: n.into(), type_name: t.into() };
        write_result(
            path.to_str().unwrap(),
            vec![col("id", "BIGINT"), col("price", "DECIMAL(10,2)"), col("code", "TEXT"), col("ratio", "DOUBLE")],
            vec![vec![
                serde_json::json!(1),
                serde_json::json!("19.90"),
                serde_json::json!("007"),
                serde_json::json!(0.1 + 0.2),
            ]],
        )
        .unwrap();
        let parts = unzip(&std::fs::read(&path).unwrap());
        let sheet = part(&parts, SHEET);
        assert!(sheet.contains(r#"<c r="B2"><v>19.90</v></c>"#), "{sheet}");
        assert!(
            sheet.contains(r#"<c r="C2" t="inlineStr"><is><t xml:space="preserve">007</t></is></c>"#),
            "text stays text"
        );
        assert!(sheet.contains(r#"<c r="D2"><v>0.30000000000000004</v></c>"#), "a double is a number: {sheet}");
        std::fs::remove_dir_all(&dir).ok();
    }
}
