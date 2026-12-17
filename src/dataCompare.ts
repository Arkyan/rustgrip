// Data compare: which tables go together, on which key, in which order the sync script
// touches them. The rows themselves are compared by the backend (src-tauri/src/datacmp.rs).

import type { ForeignKey, SnapshotTable } from "./api";

/** The columns that identify a row: the primary key, else a unique index on NOT NULL columns
 *  (the shortest), else null (the user picks them). */
export function defaultKey(table: SnapshotTable): string[] | null {
  const pk = table.indexes.find((i) => i.primary)?.columns ?? table.columns.filter((c) => c.primaryKey).map((c) => c.name);
  if (pk.length) return pk;
  const notNull = new Set(table.columns.filter((c) => !c.nullable).map((c) => c.name));
  const unique = table.indexes
    .filter((i) => i.unique && i.columns.length && i.columns.every((c) => notNull.has(c)))
    .sort((a, b) => a.columns.length - b.columns.length);
  return unique[0]?.columns ?? null;
}

/** The target's name for a source name: the same, else the same regardless of case when only one matches. */
export function matchName(name: string, names: string[]): string | null {
  if (names.includes(name)) return name;
  const same = names.filter((n) => n.toLowerCase() === name.toLowerCase());
  return same.length === 1 ? same[0] : null;
}

/** Columns of the source found in the target too (source names). */
export function commonColumns(source: SnapshotTable, target: SnapshotTable): string[] {
  const names = target.columns.map((c) => c.name);
  return source.columns.map((c) => c.name).filter((n) => matchName(n, names) !== null);
}

/** Usual "last changed" columns, which differ between copies of the same data. */
const VOLATILE = /^(updated_at|modified_at|last_modified|updated|modified|changed_at|last_update|date_modified|updatedat|modifiedat)$/i;

export const volatileColumns = (columns: string[]) => columns.filter((c) => VOLATILE.test(c));

export interface TablePair {
  source: string;
  target: string;
  /** Key columns (source names), null when there's none to propose. */
  key: string[] | null;
  /** Columns present on both sides (source names). */
  columns: string[];
}

export interface Pairing {
  pairs: TablePair[];
  onlySource: string[];
  onlyTarget: string[];
}

/** Tables (not views) matched by name, in an order where referenced tables come first. */
export function pairTables(source: SnapshotTable[], target: SnapshotTable[]): Pairing {
  const src = source.filter((t) => t.kind === "table");
  const tgt = target.filter((t) => t.kind === "table");
  const tgtNames = tgt.map((t) => t.name);
  const pairs: TablePair[] = [];
  const used = new Set<string>();
  const onlySource: string[] = [];
  for (const s of src) {
    const name = matchName(s.name, tgtNames.filter((n) => !used.has(n)));
    if (name === null) {
      onlySource.push(s.name);
      continue;
    }
    used.add(name);
    const t = tgt.find((x) => x.name === name)!;
    const columns = commonColumns(s, t);
    const key = defaultKey(s);
    pairs.push({ source: s.name, target: name, key: key && key.every((k) => columns.includes(k)) ? key : null, columns });
  }
  const order = dependencyOrder(
    pairs.map((p) => p.source),
    src.flatMap((t) => t.foreignKeys),
  );
  pairs.sort((a, b) => order.indexOf(a.source) - order.indexOf(b.source));
  return { pairs, onlySource, onlyTarget: tgtNames.filter((n) => !used.has(n)) };
}

/** Tables ordered so that each comes after the tables its foreign keys point to (when there's no
 *  cycle; a cycle keeps the remaining tables in name order). Self references are ignored. */
export function dependencyOrder(tables: string[], foreignKeys: ForeignKey[]): string[] {
  const set = new Set(tables);
  const deps = new Map<string, Set<string>>(tables.map((t) => [t, new Set<string>()]));
  for (const fk of foreignKeys) {
    if (set.has(fk.table) && set.has(fk.refTable) && fk.table !== fk.refTable) deps.get(fk.table)!.add(fk.refTable);
  }
  const out: string[] = [];
  const left = [...tables].sort();
  while (left.length) {
    const i = left.findIndex((t) => [...deps.get(t)!].every((d) => out.includes(d)));
    out.push(...left.splice(i < 0 ? 0 : i, 1));
  }
  return out;
}

/** The backend comparisons kept for `pairs` (each holds its differing rows until released),
 *  except `running`, still in progress. */
export const jobsOf = (pairs: { job?: number }[], running: number | null = null): number[] =>
  pairs.flatMap((p) => (p.job !== undefined && p.job !== running ? [p.job] : []));
