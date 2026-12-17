import type { Cell } from "./api";
import { gridFontSize, monoStack } from "./appearance";

/** Column widths of the result grid, fitted to the header (name and type) and to the values of
 *  the first rows, within [MIN_COL_W, MAX_COL_W]. Text is measured by a `Measure` function: the
 *  grid's canvas in the app, a per-character estimate in tests (and where there is no canvas). */

export type Font = "cell" | "head" | "type";
export type Measure = (text: string, font: Font) => number;

export const MIN_COL_W = 64;
export const MAX_COL_W = 420;
/** Rows looked at for the initial widths. */
export const SAMPLE_ROWS = 100;
/** Rows looked at when fitting one column (double-click on its edge). */
export const FIT_ROWS = 2000;
/** Longer values are measured on their first characters only (the cell cuts them anyway). */
const MAX_CHARS = 80;
/** Horizontal padding of a cell (8 + 8) and of a header (8 + 8), plus the borders. */
const CELL_PAD = 18;
const HEAD_PAD = 18;
/** Gap between the header's parts, width of its icons (key, link, sort arrow). */
const HEAD_GAP = 6;
const HEAD_ICON = 11 + 5;
const SORT_ICON = 12 + 6;
/** The type may take this much of the header; past it, the header shows the name alone. */
const MAX_TYPE_W = 120;
/** The braces icon shown before JSON values. */
const JSON_ICON = 16;

const CHAR_W: Record<Font, number> = { cell: 7.6, head: 7.1, type: 6.4 };

/** Per-character estimate (monospace cells; good enough for the proportional header). */
export const estimate: Measure = (text, font) => text.length * CHAR_W[font];

export const cellText = (v: Cell) => (v === null ? "NULL" : String(v));
const isJson = (v: Cell) => typeof v === "string" && (v[0] === "{" || v[0] === "[");

/** Width the header needs to show the name and the whole type (lowercased as shown). */
export function headerWidth(name: string, typeName: string, icons: number, measure: Measure = estimate): number {
  const type = typeName ? HEAD_GAP + Math.min(MAX_TYPE_W, measure(typeName.toLowerCase(), "type")) : 0;
  return Math.ceil(HEAD_PAD + measure(name, "head") + type + icons * HEAD_ICON + SORT_ICON);
}

/** Width the widest of `values` needs. */
export function contentWidth(values: Iterable<Cell>, measure: Measure = estimate): number {
  let w = 0;
  for (const v of values) {
    const s = cellText(v);
    const text = s.length > MAX_CHARS ? s.slice(0, MAX_CHARS) : s;
    w = Math.max(w, measure(text, "cell") + (isJson(v) ? JSON_ICON : 0));
  }
  return Math.ceil(w + CELL_PAD);
}

export interface FitColumn {
  name: string;
  typeName: string;
  /** Icons in the header before the name (primary key, foreign key). */
  icons?: number;
}

/** The fitted width of a column for `values`: header and content, clamped. */
export function fitWidth(col: FitColumn, values: Iterable<Cell>, measure: Measure = estimate): number {
  const w = Math.max(headerWidth(col.name, col.typeName, col.icons ?? 0, measure), contentWidth(values, measure));
  return Math.round(Math.min(MAX_COL_W, Math.max(MIN_COL_W, w)));
}

/** The values of column `c` in the first `limit` rows (in `order` when given: the rows on screen). */
export function* columnValues(rows: Cell[][], c: number, limit: number, order?: number[]): Generator<Cell> {
  const n = Math.min(limit, order ? order.length : rows.length);
  for (let i = 0; i < n; i++) yield rows[order ? order[i] : i][c];
}

/** Widths of every column, fitted to the first SAMPLE_ROWS rows. */
export function initialWidths(
  columns: FitColumn[],
  rows: Cell[][],
  measure: Measure = estimate,
  icons?: (c: number) => number,
): number[] {
  return columns.map((col, c) => fitWidth({ ...col, icons: icons?.(c) ?? col.icons }, columnValues(rows, c, SAMPLE_ROWS), measure));
}

let ctx: CanvasRenderingContext2D | null | undefined;
/** The grid's fonts, as styles.css draws them: the monospace ones follow the appearance settings. */
const fonts = (): Record<Font, string> => ({
  cell: `${gridFontSize()}px ${monoStack()}`,
  head: `600 12px "Inter", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`,
  type: `${gridFontSize() - 2}px ${monoStack()}`,
});

/** Measures with a canvas in the grid's fonts; falls back to the estimate without one (tests). */
export const canvasMeasure: Measure = (text, font) => {
  if (ctx === undefined) {
    try {
      ctx = typeof document !== "undefined" && !/jsdom/i.test(navigator.userAgent) ? document.createElement("canvas").getContext("2d") : null;
    } catch {
      ctx = null;
    }
  }
  if (!ctx) return estimate(text, font);
  ctx.font = fonts()[font];
  return ctx.measureText(text).width;
};

/** Widths after a change of the grid's font size (`ratio` = new / old), keeping each column's
 *  proportion, widths set by hand included; never below MIN_COL_W. */
export function scaleWidths(widths: number[], ratio: number): number[] {
  return widths.map((w) => Math.max(MIN_COL_W, Math.round(w * ratio)));
}
