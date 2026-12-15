import { api, type ColumnInfo, type TableInfo, type TableMeta } from "./api";

/** Per-connection cache of introspected schema, shared by the sidebar tree
 *  and the editor autocompletion. */
interface ConnSchema {
  tables: Map<string, TableInfo[]>; // namespace -> tables
  columns: Map<string, ColumnInfo[]>; // "ns.table" -> columns
  meta: Map<string, TableMeta>; // "ns.table" -> foreign keys, indexes
  namespaces?: string[];
}

const cache = new Map<string, ConnSchema>();
const listeners = new Set<(connId: string, ns: string, table: string) => void>();
const tableListeners = new Set<(connId: string, ns: string) => void>();

function entry(connId: string): ConnSchema {
  let e = cache.get(connId);
  if (!e) {
    e = { tables: new Map(), columns: new Map(), meta: new Map() };
    cache.set(connId, e);
  }
  return e;
}

export const schema = {
  async tables(connId: string, ns: string, refresh = false): Promise<TableInfo[]> {
    const e = entry(connId);
    if (!refresh && e.tables.has(ns)) return e.tables.get(ns)!;
    const t = await api.listTables(connId, ns);
    e.tables.set(ns, t);
    return t;
  },

  async columns(connId: string, ns: string, table: string): Promise<ColumnInfo[]> {
    const e = entry(connId);
    const key = `${ns}.${table}`;
    if (e.columns.has(key)) return e.columns.get(key)!;
    const c = await api.listColumns(connId, ns, table);
    e.columns.set(key, c);
    return c;
  },

  /** Foreign keys (both ways) and indexes of a table. */
  async meta(connId: string, ns: string, table: string): Promise<TableMeta> {
    const e = entry(connId);
    const key = `${ns}.${table}`;
    if (e.meta.has(key)) return e.meta.get(key)!;
    const m = await api.tableMeta(connId, ns, table);
    e.meta.set(key, m);
    return m;
  },

  async namespaces(connId: string): Promise<string[]> {
    const e = entry(connId);
    if (!e.namespaces) e.namespaces = await api.listNamespaces(connId);
    return e.namespaces;
  },

  /** Cached values only (undefined = not loaded yet), for the editor completion. */
  peekTables(connId: string, ns: string): TableInfo[] | undefined {
    return cache.get(connId)?.tables.get(ns);
  },
  peekMeta(connId: string, ns: string, table: string): TableMeta | undefined {
    return cache.get(connId)?.meta.get(`${ns}.${table}`);
  },
  peekNamespaces(connId: string): string[] | undefined {
    return cache.get(connId)?.namespaces;
  },

  cachedTables(connId: string, ns: string | null): TableInfo[] {
    const e = cache.get(connId);
    if (!e) return [];
    if (ns && e.tables.has(ns)) return e.tables.get(ns)!;
    return [...e.tables.values()].flat();
  },

  cachedColumns(connId: string, ns: string | null, table: string): ColumnInfo[] | undefined {
    const e = cache.get(connId);
    if (!e) return undefined;
    if (ns) return e.columns.get(`${ns}.${table}`);
    for (const [k, v] of e.columns) if (k.endsWith(`.${table}`)) return v;
    return undefined;
  },

  clear(connId: string) {
    cache.delete(connId);
  },

  /** Forget a table's columns (after a structure change) and tell the views showing it. */
  invalidate(connId: string, ns: string, table: string) {
    cache.get(connId)?.columns.delete(`${ns}.${table}`);
    // Its relations, and those of the tables on the other side of them.
    cache.get(connId)?.meta.clear();
    listeners.forEach((l) => l(connId, ns, table));
  },

  /** Forget a schema's table list (table created / dropped / renamed). */
  invalidateTables(connId: string, ns: string) {
    const e = cache.get(connId);
    if (e) {
      e.tables.delete(ns);
      for (const k of [...e.columns.keys()]) if (k.startsWith(`${ns}.`)) e.columns.delete(k);
      e.meta.clear();
    }
    tableListeners.forEach((l) => l(connId, ns));
  },

  onTablesChanged(l: (connId: string, ns: string) => void) {
    tableListeners.add(l);
    return () => {
      tableListeners.delete(l);
    };
  },

  onInvalidate(l: (connId: string, ns: string, table: string) => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};
