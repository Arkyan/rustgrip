import type { Cell } from "./api";

/** Pasting rows into an editable grid: the clipboard's text (TSV from Excel or another grid, or
 *  CSV) parsed into rows, then laid out from the selected cell as pending edits. */

/** Delimited text to rows. A field starting with `"` is quoted (`""` is a quote inside it, and it
 *  may hold the separator and line breaks); elsewhere quotes are plain characters. */
export function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  const n = text.length;
  while (i <= n) {
    let field = "";
    if (text[i] === '"') {
      i++;
      while (i < n) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else field += text[i++];
      }
      // Text after the closing quote belongs to the field (lenient, like Excel).
      while (i < n && text[i] !== sep && text[i] !== "\n" && text[i] !== "\r") field += text[i++];
    } else {
      while (i < n && text[i] !== sep && text[i] !== "\n" && text[i] !== "\r") field += text[i++];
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

/** The clipboard's rows: TSV when there is a tab, CSV when several lines all split into the same
 *  number of fields on commas, else one value per line. */
export function parseClipboard(text: string): string[][] {
  if (!text) return [];
  if (text.includes("\t")) return parseDelimited(text, "\t");
  const csv = parseDelimited(text, ",");
  if (csv.length > 1 && csv[0].length > 1 && csv.every((r) => r.length === csv[0].length)) return csv;
  return parseDelimited(text, "\u0000");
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
