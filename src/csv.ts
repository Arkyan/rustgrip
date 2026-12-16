import type { Cell, StatementResult } from "./api";

export const csvField = (v: Cell) => {
  if (v === null) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Column types whose values are numbers, even when they arrive as strings (decimals, big integers). */
export const NUMERIC_TYPE = /int|serial|dec|numeric|number|float|double|real|money/i;

/** CSV injection: a text cell starting with one of these runs as a formula in Excel / LibreOffice.
 *  A leading `'` makes the spreadsheet show it as text. Numbers (even negative) are left alone. */
export function spreadsheetSafe(v: Cell, typeName = ""): Cell {
  if (typeof v !== "string" || NUMERIC_TYPE.test(typeName)) return v;
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

/** CSV text of a result: header + rows, CRLF line ends. `safe`: see `spreadsheetSafe`. */
export function resultCsv(result: Pick<StatementResult, "columns" | "rows">, safe = false): string {
  const header = result.columns.map((c) => csvField(safe ? spreadsheetSafe(c.name) : c.name));
  const cell = (v: Cell, c: number) => csvField(safe ? spreadsheetSafe(v, result.columns[c]?.typeName) : v);
  return [header.join(","), ...result.rows.map((r) => r.map(cell).join(","))].join("\r\n") + "\r\n";
}
