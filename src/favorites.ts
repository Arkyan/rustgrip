/** Saved ("favorite") queries, kept in the WebView's local storage like the history.
 *  Names are unique, compared without case and surrounding spaces. */
export interface Favorite {
  id: string;
  name: string;
  sql: string;
  /** Connection it was saved from: shown, and used when the favorite is opened. */
  connId: string | null;
  createdAt: number;
  updatedAt: number;
}

/** Stored as `{ version, items }` so the format can evolve; bump VERSION and migrate in read(). */
const KEY = "rustgrip.favorites";
const VERSION = 1;
const listeners = new Set<() => void>();

const key = (name: string) => name.trim().toLowerCase();
const sort = (list: Favorite[]) => list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));

const isFavorite = (x: unknown): x is Favorite => {
  const f = x as Favorite;
  return (
    !!f &&
    typeof f === "object" &&
    typeof f.id === "string" &&
    typeof f.name === "string" &&
    !!f.name.trim() &&
    typeof f.sql === "string" &&
    (f.connId === null || typeof f.connId === "string") &&
    typeof f.createdAt === "number" &&
    typeof f.updatedAt === "number"
  );
};

function read(): Favorite[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
    if (raw === null) return [];
    const data = JSON.parse(raw);
    if (!data || data.version !== VERSION || !Array.isArray(data.items)) throw new Error("unknown format");
    // Drop malformed entries (hand-edited or damaged storage) and keep the first of any duplicate name.
    const seen = new Set<string>();
    return (data.items as unknown[]).filter((f): f is Favorite => {
      if (!isFavorite(f) || seen.has(key(f.name))) return false;
      seen.add(key(f.name));
      return true;
    });
  } catch {
    // Unreadable (or from a newer version): set it aside instead of losing it at the next save.
    try {
      if (raw !== null) localStorage.setItem(`${KEY}.unreadable`, raw);
    } catch {
      /* nothing more to do */
    }
    return [];
  }
}

let items: Favorite[] = sort(read());

function write() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ version: VERSION, items }));
  } catch {
    // Quota or storage disabled: keep the in-memory list for this session.
  }
  listeners.forEach((l) => l());
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const favorites = {
  /** Sorted by name. */
  all: () => items,

  find: (name: string) => items.find((f) => key(f.name) === key(name)),

  /** Saves under `name`; an existing favorite with that name gets the new SQL and connection (ask first). */
  save(f: { name: string; sql: string; connId: string | null }): Favorite | null {
    const name = f.name.trim();
    const sql = f.sql.trim();
    if (!name || !sql) return null;
    const now = Date.now();
    const old = favorites.find(name);
    const saved: Favorite = old ? { ...old, name, sql, connId: f.connId, updatedAt: now } : { id: newId(), name, sql, connId: f.connId, createdAt: now, updatedAt: now };
    items = sort([...items.filter((x) => x !== old), saved]);
    write();
    return saved;
  },

  /** False when the name is empty or taken by another favorite. */
  rename(id: string, name: string): boolean {
    name = name.trim();
    const other = favorites.find(name);
    if (!name || (other && other.id !== id) || !items.some((f) => f.id === id)) return false;
    items = sort(items.map((f) => (f.id === id ? { ...f, name, updatedAt: Date.now() } : f)));
    write();
    return true;
  },

  /** Replaces the SQL (and the connection, when given). */
  update(id: string, sql: string, connId?: string | null) {
    sql = sql.trim();
    if (!sql) return;
    items = items.map((f) => (f.id === id ? { ...f, sql, connId: connId === undefined ? f.connId : connId, updatedAt: Date.now() } : f));
    write();
  },

  remove(id: string) {
    items = items.filter((f) => f.id !== id);
    write();
  },

  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};
