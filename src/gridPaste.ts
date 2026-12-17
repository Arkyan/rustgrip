import type { Cell } from "./api";

/** Pasting rows into an editable grid: the clipboard's text (TSV from Excel or another grid, or
 *  CSV) parsed into rows, then laid out from the selected cell as pending edits. */

/** Delimited text to rows (`sep` null: one value per line). A field is quoted only when it is
 *  quoted whole: it starts with `"`, and its closing quote ends it (separator, line end or end of
 *  text follows); `""` is a quote inside it, and it may hold the separator and line breaks.
 *  Anything else is plain text, quotes included (`"hello" world`, or an opening quote never
 *  closed). With `onlyNeeded`, quotes are also kept when the field didn't need them (no
 *  separator, line break or `""` inside), as Excel and the grid only quote such fields. */
export function parseDelimited(text: string, sep: string | null, onlyNeeded = false): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  const n = text.length;
  const ends = (j: number) => j >= n || text[j] === sep || text[j] === "\n" || text[j] === "\r";
  while (i <= n) {
    const quoted = text[i] === '"' ? readQuoted(text, i, ends) : null;
    let field = "";
    if (quoted && (!onlyNeeded || quoted.needed)) {
      field = quoted.value;
      i = quoted.end;
    } else {
      while (!ends(i)) field += text[i++];
    }
    row.push(field);
    if (i >= n) {
      rows.push(row);
      break;
    }
    if (text[i] === sep) {
      i++;
      continue;
    }
    // Line end: \r\n, \n or \r.
    i += text[i] === "\r" && text[i + 1] === "\n" ? 2 : 1;
    rows.push(row);
    row = [];
    if (i >= n) break;
  }
  return rows;
}

/** The quoted field starting at `start`, if it is quoted whole: its value, where it ends, and
 *  whether it needed its quotes (a separator, line break or quote inside). */
function readQuoted(text: string, start: number, ends: (j: number) => boolean): { value: string; end: number; needed: boolean } | null {
  let value = "";
  let needed = false;
  for (let i = start + 1; i < text.length; ) {
    if (text[i] !== '"') {
      if (ends(i)) needed = true;
      value += text[i++];
    } else if (text[i + 1] === '"') {
      value += '"';
      needed = true;
      i += 2;
    } else return ends(i + 1) ? { value, end: i + 1, needed } : null;
  }
  return null;
}

/** The clipboard's rows: TSV when there is a tab, CSV when several lines all split into the same
 *  number of fields on commas, else one value per line. TSV and lines only unquote fields that
 *  needed quotes (as Excel writes them), so a value that merely starts with a quote is kept. */
export function parseClipboard(text: string): string[][] {
  if (!text) return [];
  if (text.includes("\t")) return parseDelimited(text, "\t", true);
  const csv = parseDelimited(text, ",");
  if (csv.length > 1 && csv[0].length > 1 && csv.every((r) => r.length === csv[0].length)) return csv;
  return parseDelimited(text, null, true);
}

/** Ctrl/Cmd+V on the grid itself (not in a field inside it). The grid handles the key: WebKit
 *  (macOS, Linux) sends no `paste` event to a focus that can't be edited. */
export function isPasteKey(
  e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean },
  target: { closest?: (selector: string) => unknown } | null,
): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "v") return false;
  return !target?.closest?.("input, textarea, select, [contenteditable]");
}

export interface PasteOptions {
  /** View index and column of the selected cell. */
  start: { r: number; c: number };
  /** Data row of each view index (sorted / filtered order). */
  view: number[];
  columns: string[];
  /** Rows of the result: new rows get the indices after them. */
  rowCount: number;
  /** New rows can be added (table tabs) for what goes past the last row. */
  addRows: boolean;
  editable: (row: number, col: number) => boolean;
  /** Several cells selected: one pasted value fills them all. */
  selection?: { rows: number[]; cols: number[] };
}

export interface PastePlan {
  /** The first line was the column names, and was skipped. */
  header: boolean;
  /** Rows and columns pasted. */
  height: number;
  width: number;
  cells: { row: number; col: number; value: Cell }[];
  newRows: number;
  /** Values on cells that can't be edited, skipped. */
  readOnly: number;
  /** Values past the last column, skipped. */
  outside: number;
  /** Rows past the last row when no row can be added, skipped. */
  dropped: number;
}

/** Where each value goes. An empty field is NULL; on a new row it leaves the cell to its DEFAULT. */
export function planPaste(data: string[][], o: PasteOptions): PastePlan {
  let grid = data;
  const lower = o.columns.map((c) => c.toLowerCase());
  const header =
    grid.length > 1 && grid[0].length > 1 && grid[0].every((v, j) => lower[o.start.c + j] !== undefined && v.trim().toLowerCase() === lower[o.start.c + j]);
  if (header) grid = grid.slice(1);
  const height = grid.length;
  const width = Math.max(0, ...grid.map((r) => r.length));
  const plan: PastePlan = { header, height, width, cells: [], newRows: 0, readOnly: 0, outside: 0, dropped: 0 };

  // One value over a multi-cell selection fills it.
  if (height === 1 && width === 1 && o.selection && o.selection.rows.length * o.selection.cols.length > 1) {
    const value = grid[0][0] === "" ? null : grid[0][0];
    for (const row of o.selection.rows)
      for (const col of o.selection.cols) {
        if (!o.editable(row, col)) plan.readOnly++;
        else plan.cells.push({ row, col, value });
      }
    return plan;
  }

  grid.forEach((line, i) => {
    const vr = o.start.r + i;
    let row: number;
    let fresh = false;
    if (vr < o.view.length) row = o.view[vr];
    else if (o.addRows) {
      row = o.rowCount + plan.newRows;
      plan.newRows++;
      fresh = true;
    } else {
      plan.dropped++;
      return;
    }
    line.forEach((text, j) => {
      const col = o.start.c + j;
      if (col >= o.columns.length) {
        plan.outside++;
        return;
      }
      if (fresh && text === "") return;
      if (!o.editable(row, col)) {
        plan.readOnly++;
        return;
      }
      plan.cells.push({ row, col, value: text === "" ? null : text });
    });
  });
  return plan;
}

/** Ask before pasting: many values, or a column count that doesn't fit. */
export function needsConfirm(plan: PastePlan, start: { c: number }, columnCount: number): boolean {
  const mismatch = plan.outside > 0 || (start.c === 0 && plan.height > 1 && plan.width !== columnCount);
  return mismatch || plan.cells.length > 500 || plan.newRows > 50 || plan.dropped > 0 || plan.readOnly > 0;
}
