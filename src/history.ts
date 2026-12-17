import type { DbKind } from "./api";
import { redactSecrets } from "./redact";

/** Executed queries, newest first, kept in the WebView's local storage
 *  (app data on disk, per user). Re-running the same SQL bumps the entry. */
export interface HistoryEntry {
  id: string;
  connId: string;
  connName: string;
  namespace: string | null;
  sql: string;
  at: number;
  ms: number;
  rows: number | null;
  error: string | null;
  cancelled: boolean;
  runs: number;
  /** The kind of database (Redis commands are redacted with their own rules). */
  kind?: DbKind;
}

const KEY = "rustgrip.history.v1";
const MAX = 2000;
const listeners = new Set<() => void>();

function read(): HistoryEntry[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}

let entries: HistoryEntry[] = read();
// Entries saved before passwords were redacted: scrub them once.
if (entries.some((e) => redactSecrets(e.sql, e.kind) !== e.sql)) {
  entries = entries.map((e) => ({ ...e, sql: redactSecrets(e.sql, e.kind) }));
  try {
    localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    /* scrubbed in memory for this session */
  }
}

function write() {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    // Quota or storage disabled: keep the in-memory list for this session.
  }
  listeners.forEach((l) => l());
}

const normalize = (sql: string) => sql.trim().replace(/\s+/g, " ");
// Normalized SQL per entry, so adding a query doesn't re-normalize the whole history.
const normalized = new WeakMap<HistoryEntry, string>();
const normalizedOf = (e: HistoryEntry) => {
  let n = normalized.get(e);
  if (n === undefined) normalized.set(e, (n = normalize(e.sql)));
  return n;
};

export const history = {
  all: () => entries,

  /** Passwords in the SQL (CREATE USER ... IDENTIFIED BY 'pw'...) are stored as '***', those of
   *  Redis commands (AUTH, CONFIG SET requirepass...) as ***. */
  add(e: Omit<HistoryEntry, "id" | "runs">, kind?: DbKind) {
    const sql = redactSecrets(e.sql.trim(), kind);
    if (!sql) return;
    const key = normalize(sql);
    const same = entries.findIndex((x) => x.connId === e.connId && normalizedOf(x) === key);
    const runs = same >= 0 ? entries[same].runs + 1 : 1;
    if (same >= 0) entries.splice(same, 1);
    entries.unshift({ ...e, sql, runs, ...(kind ? { kind } : {}), id: `${e.at.toString(36)}${Math.random().toString(36).slice(2, 6)}` });
    if (entries.length > MAX) entries = entries.slice(0, MAX);
    write();
  },

  remove(id: string) {
    entries = entries.filter((e) => e.id !== id);
    write();
  },

  clear(connId?: string) {
    entries = connId ? entries.filter((e) => e.connId !== connId) : [];
    write();
  },

  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};

/** Tiny app-wide command bus: lets the command palette, menus and shortcuts
 *  trigger actions owned by other components. */
type Command = "history:open" | "palette:open" | "update:check" | "favorites:open" | "favorites:save" | "console:format" | "explain:plain" | "explain:analyze" | "settings:open" | "templates:open" | "tx:commit" | "tx:rollback" | "tx:toggle";
const commandListeners = new Map<Command, Set<() => void>>();

export const commands = {
  emit(c: Command) {
    commandListeners.get(c)?.forEach((l) => l());
  },
  on(c: Command, l: () => void) {
    if (!commandListeners.has(c)) commandListeners.set(c, new Set());
    commandListeners.get(c)!.add(l);
    return () => {
      commandListeners.get(c)!.delete(l);
    };
  },
};
