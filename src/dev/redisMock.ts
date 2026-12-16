// Browser-only stand-in for a Redis server (see tauriMock.ts): a few databases of realistic keys
// of each type, the key browser's commands, and a console that answers a handful of commands.
/* eslint-disable @typescript-eslint/no-explicit-any */

type B = { text: string } | { base64: string };
type Value =
  | { type: "string"; v: B }
  | { type: "hash"; v: [string, string][] }
  | { type: "list"; v: string[] }
  | { type: "set"; v: string[] }
  | { type: "zset"; v: [string, number][] }
  | { type: "stream"; v: { id: string; fields: [string, string][] }[] };
interface Key {
  value: Value;
  /** Absolute expiry (Date.now() based), or null. */
  expires: number | null;
}

const now = Date.now();
const dbs: Map<string, Key>[] = Array.from({ length: 16 }, () => new Map());
const db0 = dbs[0];
const put = (k: string, value: Value, ttlS?: number) => db0.set(k, { value, expires: ttlS ? now + ttlS * 1000 : null });

const names = ["alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi", "ivan", "judy"];
for (let i = 1; i <= 120; i++) {
  put(`session:${(0x5f3a00 + i * 7919).toString(16)}`, { type: "string", v: { text: JSON.stringify({ userId: i, name: names[i % names.length], roles: i % 9 ? ["user"] : ["user", "admin"], createdAt: new Date(now - i * 60_000).toISOString() }) } }, 1800 - i * 7);
}
for (let i = 1; i <= 40; i++) {
  put(`cart:${1000 + i}`, { type: "hash", v: [["sku:TSHIRT-RED-M", String(1 + (i % 3))], ["sku:MUG-LOGO", String(i % 2)], ["updatedAt", new Date(now - i * 3_600_000).toISOString()], ["currency", "EUR"]] }, i % 4 ? undefined : 86400 * 3);
}
for (let i = 1; i <= 30; i++) {
  put(`user:${i}:profile`, { type: "hash", v: [["name", names[i % names.length]], ["email", `${names[i % names.length]}${i}@example.com`], ["plan", i % 5 ? "free" : "pro"], ["visits", String(i * 13)]] });
  put(`user:${i}:tags`, { type: "set", v: ["newsletter", i % 2 ? "beta" : "early-adopter", i % 3 ? "mobile" : "desktop"] });
}
put("leaderboard:weekly", { type: "zset", v: names.map((n, i): [string, number] => [n, 1500 - i * 97.5]).concat(Array.from({ length: 300 }, (_, i): [string, number] => [`player${i}`, (i * 37) % 900])).sort((a, b) => a[1] - b[1]) });
put("queue:emails", { type: "list", v: Array.from({ length: 520 }, (_, i) => JSON.stringify({ to: `${names[i % names.length]}@example.com`, template: i % 3 ? "welcome" : "invoice", attempt: 1 + (i % 2) })) });
put("events:orders", {
  type: "stream",
  v: Array.from({ length: 260 }, (_, i) => ({ id: `${now - (260 - i) * 61_000}-0`, fields: [["order", String(5000 + i)], ["status", ["created", "paid", "shipped"][i % 3]], ["amount", (19.9 + i).toFixed(2)]] })),
});
put("config:feature-flags", { type: "string", v: { text: '{"newCheckout":true,"darkMode":"beta","maxCart":50}' } });
put("rate:api:203.0.113.7", { type: "string", v: { text: "17" } }, 42);
put("lock:invoice-batch", { type: "string", v: { text: "worker-3" } }, 9);
put("counter:visits", { type: "string", v: { text: "1048576" } });
// A PNG header and some bytes: binary, shown escaped / in hex, read-only.
put("thumb:product:42", { type: "string", v: { base64: "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAABmJLR0QA/wD/AP+gvaeTAAAA" } });
dbs[1].set("jobs:pending", { value: { type: "list", v: ["resize:42", "resize:43", "email:9"] }, expires: null });
dbs[1].set("jobs:stats", { value: { type: "hash", v: [["done", "1289"], ["failed", "3"]] }, expires: null });

const tx = (b: B) => ("text" in b ? b.text : atob(b.base64));
const live = (db: number) => {
  const m = dbs[db] ?? new Map();
  for (const [k, v] of m) if (v.expires !== null && v.expires <= Date.now()) m.delete(k);
  return m;
};
const ttlOf = (k: Key) => (k.expires === null ? -1 : Math.max(0, k.expires - Date.now()));
const glob = (p: string) => new RegExp(`^${p.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
const lengthOf = (v: Value) => (v.type === "string" ? tx(v.v).length : v.v.length);
const enc = (v: Value) => ({ string: /^\d+$/.test(v.type === "string" ? tx(v.v) : "") ? "int" : "embstr", hash: "listpack", list: "quicklist", set: "listpack", zset: lengthOf(v) > 128 ? "skiplist" : "listpack", stream: "stream" })[v.type];
const get = (db: number, key: B) => {
  const k = live(db).get(tx(key));
  if (!k) throw "The key no longer exists";
  return k;
};

export const redisHandlers: Record<string, (a: any) => unknown> = {
  redis_databases: () =>
    dbs.map((_, index) => {
      const keys = live(index);
      return { index, keys: keys.size, expires: [...keys.values()].filter((k) => k.expires !== null).length };
    }),
  redis_scan: ({ request }) => {
    const all = [...live(request.db).entries()].filter(([k, v]) => glob(request.pattern).test(k) && (!request.kind || v.value.type === request.kind));
    const start = Number(request.cursor);
    const page = all.slice(start, start + request.count);
    const next = start + request.count < all.length ? String(start + request.count) : "0";
    return { cursor: next, keys: page.map(([k, v]) => ({ key: { text: k }, kind: v.value.type, ttlMs: ttlOf(v), memory: 56 + JSON.stringify(v.value.v).length })) };
  },
  redis_key_meta: ({ db, key }) => {
    const k = live(db).get(tx(key));
    if (!k) return { exists: false, kind: "none", ttlMs: -2, length: null, encoding: null, memory: null };
    return { exists: true, kind: k.value.type, ttlMs: ttlOf(k), length: lengthOf(k.value), encoding: enc(k.value), memory: 56 + JSON.stringify(k.value.v).length };
  },
  redis_read: ({ db, key, request }) => {
    const v = get(db, key).value;
    switch (v.type) {
      case "string":
        return { type: "string", value: v.v, size: lengthOf(v), truncated: false };
      case "hash": {
        const rows = v.v.filter(([f]) => glob(request.pattern).test(f));
        const at = Number(request.cursor);
        return { type: "hash", cursor: at + request.count < rows.length ? String(at + request.count) : "0", entries: rows.slice(at, at + request.count).map(([f, x]) => [{ text: f }, { text: x }]) };
      }
      case "set": {
        const rows = v.v.filter((m) => glob(request.pattern).test(m));
        const at = Number(request.cursor);
        return { type: "set", cursor: at + request.count < rows.length ? String(at + request.count) : "0", members: rows.slice(at, at + request.count).map((m) => ({ text: m })) };
      }
      case "list":
        return { type: "list", start: request.start, items: v.v.slice(request.start, request.start + request.count).map((x) => ({ text: x })) };
      case "zset":
        return { type: "zset", start: request.start, entries: v.v.slice(request.start, request.start + request.count).map(([m, s]) => [{ text: m }, String(s)]) };
      case "stream": {
        const from = request.after ? v.v.findIndex((e) => e.id === request.after) + 1 : 0;
        return { type: "stream", entries: v.v.slice(from, from + request.count).map((e) => ({ id: e.id, fields: e.fields.map(([f, x]) => [{ text: f }, { text: x }]) })) };
      }
    }
  },
  redis_edit: ({ db, key, edit }) => {
    const m = live(db);
    const k = get(db, key);
    const v = k.value as any;
    const name = tx(key);
    switch (edit.op) {
      case "setString":
        v.v = edit.value;
        break;
      case "hashSet": {
        const row = v.v.find((r: [string, string]) => r[0] === tx(edit.field));
        if (row) row[1] = tx(edit.value);
        else v.v.push([tx(edit.field), tx(edit.value)]);
        break;
      }
      case "hashDelete":
        v.v = v.v.filter((r: [string, string]) => r[0] !== tx(edit.field));
        break;
      case "listSet":
        if (v.v[edit.index] !== tx(edit.expected)) throw "The list changed meanwhile: refresh it and try again";
        v.v[edit.index] = tx(edit.value);
        break;
      case "listPush":
        if (edit.head) v.v.unshift(tx(edit.value));
        else v.v.push(tx(edit.value));
        break;
      case "listRemove":
        v.v.splice(edit.index, 1);
        break;
      case "setAdd":
        if (!v.v.includes(tx(edit.member))) v.v.push(tx(edit.member));
        break;
      case "setRemove":
      case "zsetRemove":
        v.v = v.v.filter((x: any) => (Array.isArray(x) ? x[0] : x) !== tx(edit.member));
        break;
      case "zsetAdd": {
        const score = Number(edit.score);
        if (!Number.isFinite(score)) throw `"${edit.score}" isn't a number`;
        v.v = v.v.filter((x: [string, number]) => x[0] !== tx(edit.member)).concat([[tx(edit.member), score]]).sort((a: any, b: any) => a[1] - b[1]);
        break;
      }
      case "streamAdd":
        v.v.push({ id: edit.id || `${Date.now()}-0`, fields: edit.fields.map(([f, x]: [B, B]) => [tx(f), tx(x)]) });
        break;
      case "streamDelete":
        v.v = v.v.filter((e: any) => e.id !== edit.id);
        break;
      case "expire":
        k.expires = edit.ttlMs === null ? null : Date.now() + edit.ttlMs;
        break;
      case "rename":
        if (m.has(tx(edit.to))) throw `A key named "${tx(edit.to)}" already exists`;
        m.delete(name);
        m.set(tx(edit.to), k);
        break;
      case "delete":
        m.delete(name);
        break;
    }
    if (["hash", "list", "set", "zset", "stream"].includes(v.type) && !v.v.length) m.delete(name);
  },
  redis_create_key: ({ db, key }) => {
    const m = live(db);
    const name = tx(key.key);
    if (m.has(name)) throw `A key named "${name}" already exists`;
    const value = tx(key.value);
    const v: Value =
      key.kind === "string"
        ? { type: "string", v: key.value }
        : key.kind === "hash"
          ? { type: "hash", v: [[tx(key.field), value]] }
          : key.kind === "list"
            ? { type: "list", v: [value] }
            : key.kind === "set"
              ? { type: "set", v: [value] }
              : key.kind === "zset"
                ? { type: "zset", v: [[value, Number(key.score)]] }
                : { type: "stream", v: [{ id: `${Date.now()}-0`, fields: [[tx(key.field), value]] }] };
    m.set(name, { value: v, expires: key.ttlMs ? Date.now() + key.ttlMs : null });
  },
  redis_check: ({ lines }) =>
    lines.map((line: string) => {
      const cmd = line.trim().split(/\s+/)[0]?.toUpperCase();
      const check = /^(P|S)?SUBSCRIBE$/.test(cmd)
        ? { action: "refuse", reason: "subscribe" }
        : cmd === "MONITOR"
          ? { action: "refuse", reason: "stream" }
          : ["FLUSHALL", "FLUSHDB", "SHUTDOWN", "DEBUG"].includes(cmd)
            ? { action: "confirm", reason: "dangerous" }
            : cmd === "KEYS"
              ? { action: "confirm", reason: "keys" }
              : { action: "run" };
      return { line, check, error: null };
    }),
  redis_run: ({ db, lines, confirmed }) => {
    let current = db;
    let multi = consoleMulti;
    const entries = lines.map((line: string) => {
      const started = performance.now();
      const [cmdRaw, ...args] = line.trim().split(/\s+/);
      const cmd = cmdRaw.toUpperCase();
      const entry = (reply: any, extra: any = {}) => ({ command: line, reply, refused: null, unconfirmed: null, error: null, elapsedMs: performance.now() - started + 0.2, ...extra });
      const [check] = (redisHandlers.redis_check({ lines: [line] }) as any[]).map((c) => c.check);
      if (check.action === "refuse") return entry(null, { refused: check.reason });
      if (check.action === "confirm" && !confirmed) return entry(null, { unconfirmed: check.reason });
      const bulk = (s: string) => ({ type: "bulk", value: { text: s }, size: s.length, truncated: false });
      if (multi && !["EXEC", "DISCARD", "MULTI"].includes(cmd)) return entry({ type: "simple", value: "QUEUED" });
      const keys = live(current);
      switch (cmd) {
        case "PING":
          return entry(args[0] ? bulk(args[0]) : { type: "simple", value: "PONG" });
        case "ECHO":
          return entry(bulk(args.join(" ")));
        case "SELECT":
          current = Number(args[0]) || 0;
          return entry({ type: "simple", value: "OK" });
        case "DBSIZE":
          return entry({ type: "int", value: String(keys.size) });
        case "MULTI":
          multi = true;
          return entry({ type: "simple", value: "OK" });
        case "EXEC":
          multi = false;
          return entry({ type: "array", items: [], more: 0 });
        case "DISCARD":
          multi = false;
          return entry({ type: "simple", value: "OK" });
        case "GET": {
          const k = keys.get(args[0]);
          if (!k) return entry({ type: "nil" });
          if (k.value.type !== "string") return entry({ type: "error", message: "WRONGTYPE Operation against a key holding the wrong kind of value" });
          return entry("text" in k.value.v ? bulk(k.value.v.text) : { type: "bulk", value: k.value.v, size: 40, truncated: false });
        }
        case "SET":
          keys.set(args[0], { value: { type: "string", v: { text: args.slice(1).join(" ") } }, expires: null });
          return entry({ type: "simple", value: "OK" });
        case "TYPE":
          return entry({ type: "simple", value: keys.get(args[0])?.value.type ?? "none" });
        case "TTL":
        case "PTTL": {
          const k = keys.get(args[0]);
          const ms = k ? ttlOf(k) : -2;
          return entry({ type: "int", value: String(ms < 0 || cmd === "PTTL" ? ms : Math.ceil(ms / 1000)) });
        }
        case "HGETALL": {
          const k = keys.get(args[0]);
          return entry({ type: "map", entries: k?.value.type === "hash" ? k.value.v.map(([f, x]) => [bulk(f), bulk(x)]) : [], more: 0 });
        }
        case "ZRANGE": {
          const k = keys.get(args[0]);
          const items = k?.value.type === "zset" ? k.value.v.slice(Number(args[1]) || 0, (Number(args[2]) ?? -1) + 1 || undefined).map(([m]) => bulk(m)) : [];
          return entry({ type: "array", items, more: 0 });
        }
        case "SCAN": {
          const page = redisHandlers.redis_scan({ request: { db: current, cursor: args[0] ?? "0", pattern: "*", count: 10, kind: null } }) as any;
          return entry({ type: "array", items: [bulk(page.cursor), { type: "array", items: page.keys.map((k: any) => bulk(k.key.text)), more: 0 }], more: 0 });
        }
        case "KEYS":
          return entry({ type: "array", items: [...keys.keys()].filter((k) => glob(args[0] ?? "*").test(k)).slice(0, 50).map(bulk), more: Math.max(0, keys.size - 50) });
        case "INFO":
          return entry({ type: "verbatim", format: "txt", text: `# Server\r\nredis_version:7.4.1 (mock)\r\nredis_mode:standalone\r\n\r\n# Keyspace\r\n${dbs.map((m, i) => (m.size ? `db${i}:keys=${m.size},expires=0\r\n` : "")).join("")}` });
        case "HELLO":
          return entry({ type: "map", entries: [[bulk("server"), bulk("redis")], [bulk("version"), bulk("7.4.1")], [bulk("proto"), { type: "int", value: args[0] ?? "3" }]], more: 0 });
        case "FLUSHDB":
          keys.clear();
          return entry({ type: "simple", value: "OK" });
        default:
          return entry({ type: "error", message: `ERR unknown command '${cmdRaw}' (the browser mock answers a few commands only)` });
      }
    });
    consoleMulti = multi;
    return { entries, db: current, multi, cancelled: false };
  },
};

let consoleMulti = false;
