import type { Cell, KeyValue, TableChanges } from "./api";
import { t, tn } from "./i18n";

/** Pending edits of a grid, shared by table tabs and console results. */

/** Pending edits, keyed by `${rowIndex}:${colIndex}` (indices into result.rows). */
export type Edits = Map<string, Cell>;
export const editKey = (r: number, c: number) => `${r}:${c}`;
export const parseEditKey = (k: string): [number, number] => k.split(":").map(Number) as [number, number];

export const cellText = (v: Cell): string | null => (v === null ? null : String(v));
export const isBinaryType = (typeName: string) => /blob|binary|bytea|geometry|point/i.test(typeName);

/** Records an edit. With `original` (the row as read), setting a cell back to its value drops the edit. */
export function withEdit(prev: Edits, r: number, c: number, v: Cell, original?: Cell[]): Edits {
  const next = new Map(prev);
  if (original && cellText(original[c]) === cellText(v)) next.delete(editKey(r, c));
  else next.set(editKey(r, c), v);
  return next;
}

/** Records many edits at once (a paste), as `withEdit` does one by one. */
export function withEdits(prev: Edits, cells: { row: number; col: number; value: Cell }[], original?: (r: number) => Cell[] | undefined): Edits {
  const next = new Map(prev);
  for (const { row, col, value } of cells) {
    const o = original?.(row);
    if (o && cellText(o[col]) === cellText(value)) next.delete(editKey(row, col));
    else next.set(editKey(row, col), value);
  }
  return next;
}

/** Marks rows for deletion; pressing Delete again on rows all already marked restores them. */
export function toggleRows(prev: Set<number>, rows: number[]): Set<number> {
  const next = new Set(prev);
  const restore = rows.every((r) => next.has(r));
  for (const r of rows) {
    if (restore) next.delete(r);
    else next.add(r);
  }
  return next;
}

/** Edited cells of existing rows (those before `base`) + rows to delete + new rows. */
export function pendingCount(edits: Edits, deleted: Set<number>, base = Infinity, newRows = 0): number {
  return [...edits.keys()].filter((k) => parseEditKey(k)[0] < base).length + deleted.size + newRows;
}

export interface ChangeInput {
  /** The rows as read: the key values come from here, not from the edits. */
  rows: Cell[][];
  /** Table column of each grid column (null: not a table column). */
  columns: (string | null)[];
  /** Columns identifying a row. */
  key: string[];
  edits: Edits;
  deleted: Set<number>;
  /** Rows from `base` on are new rows (inserts). */
  base?: number;
  newRows?: number;
}

/** Updates (one per edited cell) and deletes keyed on the key values as read, inserts with their set cells. */
export function buildChanges({ rows, columns, key, edits, deleted, base = rows.length, newRows = 0 }: ChangeInput): TableChanges {
  const keyOf = (r: number): KeyValue[] => key.map((name) => ({ column: name, value: cellText(rows[r][columns.indexOf(name)]) }));
  const changes: TableChanges = { updates: [], deletes: [...deleted].sort((a, b) => a - b).map(keyOf), inserts: Array.from({ length: newRows }, () => []) };
  for (const [k, v] of edits) {
    const [r, c] = parseEditKey(k);
    const column = columns[c];
    if (column == null) continue;
    const cell = { column, value: cellText(v) };
    if (r >= base) changes.inserts[r - base]?.push(cell);
    else if (!deleted.has(r)) changes.updates.push({ key: keyOf(r), ...cell });
  }
  // A row's other cells are matched on its key as read: change the key columns last.
  changes.updates.sort((a, b) => Number(key.includes(a.column)) - Number(key.includes(b.column)));
  return changes;
}

/** "Saved: 2 rows updated, 1 row deleted" (updated rows counted once however many cells changed). */
export function savedSummary(changes: TableChanges): string {
  const updated = new Set(changes.updates.map((u) => JSON.stringify(u.key))).size;
  const parts = [
    updated && tn(updated, "{n} row updated", "{n} rows updated"),
    changes.inserts.length && tn(changes.inserts.length, "{n} row inserted", "{n} rows inserted"),
    changes.deletes.length && tn(changes.deletes.length, "{n} row deleted", "{n} rows deleted"),
  ].filter(Boolean);
  return t("Saved: {changes}", { changes: parts.join(", ") });
}
