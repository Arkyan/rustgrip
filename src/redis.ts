import { invoke } from "@tauri-apps/api/core";
import { locale, t } from "./i18n";

/** A Redis string (key, value, member...) as the backend sends it: text when it's valid UTF-8,
 *  base64 otherwise, so binary data comes back byte for byte when it's written again. */
export type RBytes = { text: string } | { base64: string };

export interface RedisDb {
  index: number;
  keys: number;
  expires: number;
}

export interface KeyEntry {
  key: RBytes;
  /** string, hash, list, set, zset, stream, or a module's type (ReJSON-RL...). */
  kind: string;
  /** -1: no expiry; -2: gone. */
  ttlMs: number;
  memory: number | null;
}

export interface ScanPage {
  /** "0" once the whole database was walked. */
  cursor: string;
  keys: KeyEntry[];
}

export interface KeyMeta {
  exists: boolean;
  kind: string;
  ttlMs: number;
  length: number | null;
  encoding: string | null;
  memory: number | null;
}

export type ReadRequest =
  | { type: "string"; maxBytes: number }
  | { type: "hash" | "set"; cursor: string; pattern: string; count: number }
  | { type: "list" | "zset"; start: number; count: number }
  | { type: "stream"; after: string | null; count: number };

export type ReadPage =
  | { type: "string"; value: RBytes; size: number; truncated: boolean }
  | { type: "hash"; cursor: string; entries: [RBytes, RBytes][] }
  | { type: "list"; start: number; items: RBytes[] }
  | { type: "set"; cursor: string; members: RBytes[] }
  | { type: "zset"; start: number; entries: [RBytes, string][] }
  | { type: "stream"; entries: StreamEntry[] };

export interface StreamEntry {
  id: string;
  fields: [RBytes, RBytes][];
}

export type Edit =
  | { op: "setString"; value: RBytes }
  | { op: "hashSet"; field: RBytes; value: RBytes }
  | { op: "hashDelete"; field: RBytes }
  | { op: "listSet"; index: number; value: RBytes; expected: RBytes }
  | { op: "listPush"; value: RBytes; head: boolean }
  | { op: "listRemove"; index: number; expected: RBytes }
  | { op: "setAdd" | "setRemove"; member: RBytes }
  | { op: "zsetAdd"; member: RBytes; score: string }
  | { op: "zsetRemove"; member: RBytes }
  | { op: "streamAdd"; id: string | null; fields: [RBytes, RBytes][] }
  | { op: "streamDelete"; id: string }
  | { op: "expire"; ttlMs: number | null }
  | { op: "rename"; to: RBytes }
  | { op: "delete" };

export const KEY_TYPES = ["string", "hash", "list", "set", "zset", "stream"] as const;
export type KeyType = (typeof KEY_TYPES)[number];

export interface NewKey {
  key: RBytes;
  kind: KeyType;
  field?: RBytes | null;
  value: RBytes;
  score?: string | null;
  ttlMs?: number | null;
}

/** A console reply (redis-cli's view of RESP2 / RESP3). Integers come as text. */
export type Reply =
  | { type: "nil" }
  | { type: "int" | "simple" | "double" | "bigNumber"; value: string }
  | { type: "bool"; value: boolean }
  | { type: "bulk"; value: RBytes; size: number; truncated: boolean }
  | { type: "array" | "set"; items: Reply[]; more: number }
  | { type: "map"; entries: [Reply, Reply][]; more: number }
  | { type: "verbatim"; format: string; text: string }
  | { type: "push"; kind: string; items: Reply[] }
  | { type: "error"; message: string };

export type Refusal = "subscribe" | "stream" | "blockForever";
export type Caution = "dangerous" | "keys";
export type Check = { action: "run" } | { action: "refuse"; reason: Refusal } | { action: "confirm"; reason: Caution };

export interface LineCheck {
  line: string;
  check: Check | null;
  error: string | null;
}

export interface ConsoleEntry {
  command: string;
  reply: Reply | null;
  refused: Refusal | null;
  unconfirmed: Caution | null;
  error: string | null;
  elapsedMs: number;
}

export interface ConsoleRun {
  entries: ConsoleEntry[];
  db: number;
  multi: boolean;
  cancelled: boolean;
}

export const redisApi = {
  databases: (id: string) => invoke<RedisDb[]>("redis_databases", { id }),
  scan: (id: string, request: { db: number; cursor: string; pattern: string; count: number; kind: string | null }) =>
    invoke<ScanPage>("redis_scan", { id, request }),
  keyMeta: (id: string, db: number, key: RBytes) => invoke<KeyMeta>("redis_key_meta", { id, db, key }),
  read: (id: string, db: number, key: RBytes, request: ReadRequest) => invoke<ReadPage>("redis_read", { id, db, key, request }),
  edit: (id: string, db: number, key: RBytes, edit: Edit) => invoke<void>("redis_edit", { id, db, key, edit }),
  createKey: (id: string, db: number, key: NewKey) => invoke<void>("redis_create_key", { id, db, key }),
  check: (lines: string[]) => invoke<LineCheck[]>("redis_check", { lines }),
  run: (id: string, db: number, lines: string[], confirmed: boolean) => invoke<ConsoleRun>("redis_run", { id, db, lines, confirmed }),
};

// ---- bytes ------------------------------------------------------------------

export const text = (s: string): RBytes => ({ text: s });
export const isText = (b: RBytes): b is { text: string } => "text" in b;

export function bytesOf(b: RBytes): Uint8Array {
  if (isText(b)) return new TextEncoder().encode(b.text);
  const bin = atob(b.base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A stable string for a key, to use as a React key / map key (text and base64 never collide). */
export const idOf = (b: RBytes) => (isText(b) ? `t:${b.text}` : `b:${b.base64}`);

export const sameBytes = (a: RBytes, b: RBytes) => idOf(a) === idOf(b);

/** One line as redis-cli writes a string: printable ASCII and UTF-8 as is, the rest escaped
 *  (`\n`, `\t`, `\x00`...). Binary data stays readable and nothing is hidden. */
export function escaped(b: RBytes): string {
  if (isText(b)) return b.text.replace(/[\u0000-\u001f\u007f\\]/g, escapeChar);
  let out = "";
  for (const c of bytesOf(b)) {
    if (c === 0x5c) out += "\\\\";
    else if (c >= 0x20 && c < 0x7f) out += String.fromCharCode(c);
    else out += escapeChar(String.fromCharCode(c));
  }
  return out;
}

function escapeChar(ch: string): string {
  switch (ch) {
    case "\\":
      return "\\\\";
    case "\n":
      return "\\n";
    case "\r":
      return "\\r";
    case "\t":
      return "\\t";
    default:
      return `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`;
  }
}

/** Hex dump: offset, 16 bytes in hex, then the printable characters. */
export function hexDump(bytes: Uint8Array, max = 64 * 1024): string {
  const lines: string[] = [];
  const n = Math.min(bytes.length, max);
  for (let at = 0; at < n; at += 16) {
    const row = bytes.subarray(at, Math.min(at + 16, n));
    const hex = Array.from(row, (b) => b.toString(16).padStart(2, "0")).join(" ");
    const ascii = Array.from(row, (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join("");
    lines.push(`${at.toString(16).padStart(8, "0")}  ${hex.padEnd(47)}  ${ascii}`);
  }
  if (bytes.length > n) lines.push("…");
  return lines.join("\n");
}

/** Text when it's text and parses as a JSON object / array, pretty-printed; else null. */
export function prettyJson(b: RBytes): string | null {
  if (!isText(b)) return null;
  const s = b.text.trimStart();
  if (s[0] !== "{" && s[0] !== "[") return null;
  try {
    return JSON.stringify(JSON.parse(b.text), null, 2);
  } catch {
    return null;
  }
}

// ---- formatting ----------------------------------------------------------------

/** `none` for no expiry, else "45 s", "12 min", "3 h 5 min", "2 d 4 h". */
export function formatTtl(ms: number, none: string): string {
  if (ms < 0) return none;
  const s = Math.round(ms / 1000);
  if (s < 60) return ms < 1000 ? `${ms} ms` : `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${s % 60 ? ` ${s % 60} s` : ""}`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h${m % 60 ? ` ${m % 60} min` : ""}`;
  const d = t("{n} d", { n: Math.floor(h / 24) });
  return `${d}${h % 24 ? ` ${h % 24} h` : ""}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString(locale(), { maximumFractionDigits: v < 10 ? 1 : 0 })} ${units[i]}`;
}

/** A reply as redis-cli prints it (for copying). */
export function replyText(r: Reply, indent = ""): string {
  switch (r.type) {
    case "nil":
      return "(nil)";
    case "int":
      return `(integer) ${r.value}`;
    case "double":
      return `(double) ${r.value}`;
    case "bigNumber":
      return `(big number) ${r.value}`;
    case "bool":
      return `(${r.value ? "true" : "false"})`;
    case "simple":
      return r.value;
    case "error":
      return `(error) ${r.message}`;
    case "bulk":
      return `"${escaped(r.value).replace(/"/g, '\\"')}"${r.truncated ? "…" : ""}`;
    case "verbatim":
      return r.text;
    case "array":
    case "set":
    case "push": {
      const items = r.items;
      if (!items.length) return r.type === "set" ? "(empty set)" : "(empty array)";
      const w = String(items.length).length;
      const lines = items.map((it, i) => {
        const n = `${String(i + 1).padStart(w)}) `;
        return `${i ? indent : ""}${n}${replyText(it, indent + " ".repeat(n.length))}`;
      });
      if (r.type !== "push" && r.more) lines.push(`${indent}… ${r.more}`);
      return lines.join("\n");
    }
    case "map": {
      if (!r.entries.length) return "(empty hash)";
      const w = String(r.entries.length).length;
      const lines = r.entries.map(([k, v], i) => {
        const n = `${String(i + 1).padStart(w)}# `;
        return `${i ? indent : ""}${n}${replyText(k, indent)} => ${replyText(v, indent + " ".repeat(n.length))}`;
      });
      if (r.more) lines.push(`${indent}… ${r.more}`);
      return lines.join("\n");
    }
  }
}

// ---- key tree ---------------------------------------------------------------------

export interface KeyFolder {
  /** Path of the folder, with a trailing separator: "user:42:". */
  path: string;
  name: string;
  folders: Map<string, KeyFolder>;
  keys: { label: string; entry: KeyEntry }[];
  /** Keys loaded inside, sub-folders included. */
  count: number;
}

/** Groups loaded keys by their `sep`-separated prefixes: "user:42:cart" goes in user → 42. */
export function buildKeyTree(keys: KeyEntry[], sep = ":"): KeyFolder {
  const root: KeyFolder = { path: "", name: "", folders: new Map(), keys: [], count: 0 };
  for (const entry of keys) {
    const name = escaped(entry.key);
    const parts = sep ? name.split(sep) : [name];
    let at = root;
    at.count++;
    let path = "";
    for (const part of parts.slice(0, -1)) {
      path += part + sep;
      let next = at.folders.get(part);
      if (!next) {
        next = { path, name: part, folders: new Map(), keys: [], count: 0 };
        at.folders.set(part, next);
      }
      next.count++;
      at = next;
    }
    at.keys.push({ label: parts[parts.length - 1], entry });
  }
  return root;
}

export type TreeRow =
  | { kind: "folder"; depth: number; folder: KeyFolder; open: boolean }
  | { kind: "key"; depth: number; label: string; entry: KeyEntry };

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The visible rows: folders first (natural order), then keys; a folder's content when open. */
export function flattenTree(root: KeyFolder, isOpen: (path: string) => boolean): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (f: KeyFolder, depth: number) => {
    for (const sub of [...f.folders.values()].sort((a, b) => byName.compare(a.name, b.name))) {
      const open = isOpen(sub.path);
      rows.push({ kind: "folder", depth, folder: sub, open });
      if (open) walk(sub, depth + 1);
    }
    for (const k of [...f.keys].sort((a, b) => byName.compare(a.label, b.label))) rows.push({ kind: "key", depth, label: k.label, entry: k.entry });
  };
  walk(root, 0);
  return rows;
}
