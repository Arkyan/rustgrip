import { quoteIdent, sqlString, type Cell, type DbKind } from "./api";
import { csvField, NUMERIC_TYPE } from "./csv";
import { isBinaryType } from "./rowEdits";

/** "Copy as" / "Save as" formats of the result grid. Pure functions over the cells shown (pending
 *  edits included), kept apart from the component for the tests. */

export type CopyFormat = "tsv" | "csv" | "insert" | "update" | "json" | "markdown" | "html";

export interface GridColumn {
  name: string;
  typeName: string;
}

/** Where SQL statements go: the dialect, and the table when the result comes from one. */
export interface SqlTarget {
  kind: DbKind | null;
  /** Unquoted table name; null: a placeholder name. */
  table: string | null;
  /** Table column of each result column (null: computed, left out of INSERTs). */
  columns?: (string | null)[] | null;
  /** Columns identifying a row: UPDATE statements need them. */
  key?: string[] | null;
}

export const PLACEHOLDER_TABLE = "my_table";

/** A JSON / SQL number literal. */
const NUMBER_TEXT = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;
const INT_TEXT = /^-?\d+$/;

/** The number a cell holds, as text: JS numbers, and strings of numeric columns (big integers and
 *  decimals arrive as strings so they aren't rounded). Null when the cell isn't a number. */
export function numericText(v: Cell, typeName: string): string | null {
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  if (typeof v === "string" && NUMERIC_TYPE.test(typeName) && NUMBER_TEXT.test(v)) return v;
  return null;
}

/** Whether a JS number reads that text back without rounding (integers within 2^53, decimals of
 *  at most 15 significant digits). */
export function exactInJs(text: string): boolean {
  if (!Number.isFinite(Number(text))) return false;
  if (INT_TEXT.test(text)) return Math.abs(Number(text)) <= Number.MAX_SAFE_INTEGER;
  const digits = text.replace(/^-/, "").replace(/[eE].*$/, "").replace(".", "").replace(/^0+/, "");
  return digits.replace(/0+$/, "").length <= 15;
}

/** A binary cell as the grid shows it: `0x0001FF (3 bytes)`, or cut after 32 bytes (`0xAB…`). */
const BINARY = /^0x([0-9A-F]*)(…)? \((\d+) bytes?\)$/;
export function binaryOf(v: string): { hex: string; complete: boolean; bytes: number } | null {
  const m = BINARY.exec(v);
  return m ? { hex: m[1], complete: !m[2], bytes: Number(m[3]) } : null;
}

// ---- SQL -------------------------------------------------------------------

const dialect = (kind: DbKind | null): DbKind => kind ?? "postgres";

export function sqlLiteral(v: Cell, col: GridColumn, kind: DbKind | null): string {
  if (v === null) return "NULL";
  if (typeof v === "boolean") return kind === "sqlite" ? (v ? "1" : "0") : v ? "TRUE" : "FALSE";
  const num = numericText(v, col.typeName);
  if (num !== null) return num;
  const s = String(v);
  const bin = isBinaryType(col.typeName) ? binaryOf(s) : null;
  if (bin) {
    // The grid only holds the first 32 bytes of a longer value: never write a cut value.
    if (!bin.complete) return `NULL /* ${bin.bytes} bytes not loaded */`;
    return kind === "postgres" ? `'\\x${bin.hex}'::bytea` : `X'${bin.hex}'`;
  }
  return sqlString(dialect(kind), s);
}

const tableName = (t: SqlTarget) => (t.table ? quoteIdent(dialect(t.kind), t.table) : PLACEHOLDER_TABLE);

/** One `INSERT` per row. Computed columns of a known table are left out. */
export function toInsert(columns: GridColumn[], rows: Cell[][], target: SqlTarget): string {
  const kind = dialect(target.kind);
  let idx = columns.map((_, i) => i);
  const mapped = target.columns ? idx.filter((i) => target.columns![i] != null) : idx;
  if (mapped.length) idx = mapped;
  const names = idx.map((i) => quoteIdent(kind, target.columns?.[i] ?? columns[i].name)).join(", ");
  const head = `INSERT INTO ${tableName(target)} (${names}) VALUES (`;
  return rows.map((r) => head + idx.map((i) => sqlLiteral(r[i], columns[i], target.kind)).join(", ") + ");").join("\n");
}

export interface UpdateRow {
  /** The cells shown (pending edits included). */
  values: Cell[];
  /** The key values as read, in `target.key` order. */
  key: Cell[];
}

export interface UpdateStatements {
  statements: string[];
  /** Binary values the grid holds only the start of, left out of the statements (a comment after
   *  each statement names them). A row with nothing else to set gets no statement. */
  leftOut: number;
}

/** One `UPDATE` per row, on its key as read. Null when the target has no key. Key columns are
 *  only set when their value was changed; rows whose key is NULL (new rows) are left out. A
 *  binary value the grid didn't load in full is never set: writing it would cut or erase it. */
export function toUpdate(columns: GridColumn[], rows: UpdateRow[], target: SqlTarget): UpdateStatements | null {
  const key = target.key;
  if (!key?.length || !target.table) return null;
  const kind = dialect(target.kind);
  const tableCol = (i: number) => (target.columns ? target.columns[i] : columns[i].name);
  const out: UpdateStatements = { statements: [], leftOut: 0 };
  for (const row of rows) {
    if (row.key.some((k) => k === null)) continue;
    const sets: string[] = [];
    const cut: string[] = [];
    columns.forEach((col, i) => {
      const name = tableCol(i);
      if (name == null) return;
      const k = key.indexOf(name);
      if (k >= 0 && String(row.values[i]) === String(row.key[k])) return;
      const v = row.values[i];
      const bin = typeof v === "string" && isBinaryType(col.typeName) ? binaryOf(v) : null;
      if (bin && !bin.complete) {
        cut.push(`${quoteIdent(kind, name).replace(/[\r\n]+/g, " ")} (${bin.bytes} bytes)`);
        return;
      }
      sets.push(`${quoteIdent(kind, name)} = ${sqlLiteral(v, col, target.kind)}`);
    });
    out.leftOut += cut.length;
    if (!sets.length) continue;
    const where = key.map((k, j) => {
      const i = columns.findIndex((_, c) => tableCol(c) === k);
      const col = i >= 0 ? columns[i] : { name: k, typeName: "" };
      return `${quoteIdent(kind, k)} = ${sqlLiteral(row.key[j], col, target.kind)}`;
    });
    const note = cut.length ? ` -- not set, not loaded in full: ${cut.join(", ")}` : "";
    out.statements.push(`UPDATE ${tableName(target)} SET ${sets.join(", ")} WHERE ${where.join(" AND ")};${note}`);
  }
  return out;
}

// ---- text formats ------------------------------------------------------------

/** Tab-separated: a field with a tab, a line break or a leading quote is quoted (as Excel does). */
export function tsvField(v: Cell): string {
  if (v === null) return "";
  const s = String(v);
  return /[\t\r\n]/.test(s) || s.startsWith('"') ? `"${s.replace(/"/g, '""')}"` : s;
}

export const toTsv = (columns: GridColumn[], rows: Cell[][], header = true) =>
  [...(header ? [columns.map((c) => tsvField(c.name))] : []), ...rows.map((r) => r.map(tsvField))].map((l) => l.join("\t")).join("\n");

export const toCsv = (columns: GridColumn[], rows: Cell[][]) =>
  [columns.map((c) => csvField(c.name)), ...rows.map((r) => r.map(csvField))].map((l) => l.join(",")).join("\n");

/** A JSON value: numbers stay numbers unless a JS reader would round them (then text), JSON
 *  columns are embedded as JSON, NULL is null. */
export function jsonValue(v: Cell, col: GridColumn): string {
  if (v === null || typeof v === "boolean") return String(v);
  if (typeof v === "number") return Number.isFinite(v) ? JSON.stringify(v) : JSON.stringify(String(v));
  const num = numericText(v, col.typeName);
  if (num !== null) return exactInJs(num) ? num : JSON.stringify(num);
  if (/json/i.test(col.typeName)) {
    try {
      JSON.parse(v);
      // As written: parsing and writing it again would round its big numbers.
      return v.trim();
    } catch {
      /* not JSON after all: text */
    }
  }
  return JSON.stringify(v);
}

/** Object keys: a name used twice (a join's two `id`s) gets `_2`, `_3`... */
export function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((n) => {
    let name = n;
    for (let i = 2; seen.has(name); i++) name = `${n}_${i}`;
    seen.add(name);
    return name;
  });
}

export function toJson(columns: GridColumn[], rows: Cell[][]): string {
  if (!rows.length) return "[]";
  const keys = uniqueNames(columns.map((c) => c.name)).map((k) => JSON.stringify(k));
  const objects = rows.map((r) => `  {\n${keys.map((k, i) => `    ${k}: ${jsonValue(r[i], columns[i])}`).join(",\n")}\n  }`);
  return `[\n${objects.join(",\n")}\n]`;
}

const isNumericColumn = (col: GridColumn, rows: Cell[][], i: number) =>
  NUMERIC_TYPE.test(col.typeName) || (rows.length > 0 && rows.every((r) => r[i] === null || typeof r[i] === "number"));

const mdCell = (v: Cell) => (v === null ? "NULL" : String(v).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n|\r/g, "<br>"));

export function toMarkdown(columns: GridColumn[], rows: Cell[][]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const align = columns.map((c, i) => (isNumericColumn(c, rows, i) ? "---:" : "---"));
  return [line(columns.map((c) => mdCell(c.name))), line(align), ...rows.map((r) => line(r.map(mdCell)))].join("\n");
}

const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const htmlCell = (v: Cell) => (v === null ? "<i>NULL</i>" : html(String(v)).replace(/\r?\n|\r/g, "<br>"));

export function toHtml(columns: GridColumn[], rows: Cell[][]): string {
  const right = columns.map((c, i) => isNumericColumn(c, rows, i));
  const td = (v: Cell, i: number) => (right[i] ? `<td align="right">${htmlCell(v)}</td>` : `<td>${htmlCell(v)}</td>`);
  return [
    "<table>",
    "  <thead>",
    `    <tr>${columns.map((c) => `<th>${html(c.name)}</th>`).join("")}</tr>`,
    "  </thead>",
    "  <tbody>",
    ...rows.map((r) => `    <tr>${r.map(td).join("")}</tr>`),
    "  </tbody>",
    "</table>",
  ].join("\n");
}

/** Names shown in menus and toasts. */
export const FORMAT_LABEL: Record<CopyFormat, string> = {
  tsv: "TSV",
  csv: "CSV",
  insert: "SQL INSERT",
  update: "SQL UPDATE",
  json: "JSON",
  markdown: "Markdown",
  html: "HTML",
};
