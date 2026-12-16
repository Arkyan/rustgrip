// Browser-only stand-in for a MongoDB server (see tauriMock.ts): a "shop" database of nested
// documents (ObjectIds, dates, decimals, arrays), the collection view's commands, and a console
// that answers a few statements. Filters understand equality and $gt/$gte/$lt/$lte/$in/$regex
// on (dotted) fields: enough to try the UI, not a query engine.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { compactJson, idOf, parseJson, splitStatements, type JNode } from "../mongo";

const now = Date.UTC(2026, 11, 1, 9, 30);
const hex = (n: number, seed: number) => (seed.toString(16).padStart(8, "0") + n.toString(16).padStart(16, "0")).slice(0, 24);
const oid = (n: number, seed: number) => ({ $oid: hex(n, seed) });
const date = (ms: number) => ({ $date: new Date(ms).toISOString() });
const dec = (v: string) => ({ $numberDecimal: v });
const pick = <T,>(a: T[], i: number) => a[i % a.length];

const first = ["Ada", "Grace", "Alan", "Linus", "Margaret", "Ken", "Barbara", "Dennis", "Frances", "Edsger", "Radia", "Tim"];
const last = ["Lovelace", "Hopper", "Turing", "Torvalds", "Hamilton", "Thompson", "Liskov", "Ritchie", "Allen", "Dijkstra", "Perlman", "Berners-Lee"];
const cities = [
  ["Lyon", "FR", "69002"],
  ["Berlin", "DE", "10115"],
  ["Montréal", "CA", "H2X 1Y4"],
  ["Osaka", "JP", "530-0001"],
  ["Austin", "US", "78701"],
];
const products = [
  ["Mechanical keyboard", "KB-87-BRN", "89.90", ["peripherals", "keyboards"]],
  ["4K monitor 27\"", "MON-27-4K", "329.00", ["displays"]],
  ["USB-C dock", "DOCK-C-11", "149.50", ["peripherals", "docks"]],
  ["Noise-cancelling headset", "HS-NC-700", "199.99", ["audio"]],
  ["Ergonomic mouse", "MS-ERGO-2", "59.00", ["peripherals"]],
  ["Laptop stand", "STD-ALU-1", "39.95", ["accessories"]],
  ["Webcam 1080p", "CAM-1080", "74.90", ["video", "peripherals"]],
  ["Thunderbolt cable 2m", "CBL-TB4-2", "34.00", ["cables"]],
];

const customers = Array.from({ length: 64 }, (_, i) => {
  const [city, country, zip] = pick(cities, i);
  const doc: any = {
    _id: oid(i + 1, 0x65a1b2c3),
    name: { first: pick(first, i), last: pick(last, i * 5 + 1) },
    email: `${pick(first, i).toLowerCase()}.${pick(last, i * 5 + 1).toLowerCase().replace(/\W/g, "")}${i}@example.com`,
    address: { street: `${10 + i} Rue de la Paix`, city, zip, country },
    tags: i % 4 === 0 ? ["vip", "newsletter"] : i % 3 === 0 ? ["newsletter"] : [],
    signedUpAt: date(now - (i + 1) * 86_400_000 * 9),
    loyaltyPoints: (i * 137) % 2000,
    active: i % 7 !== 0,
  };
  if (i % 5 === 0) doc.notes = null;
  if (i % 6 === 0) doc.preferences = { language: pick(["fr", "en", "de"], i), currency: pick(["EUR", "USD"], i), marketing: { email: true, sms: i % 12 === 0 } };
  return doc;
});

const productDocs = products.map(([name, sku, price, cats], i) => ({
  _id: oid(i + 1, 0x65a1b2c4),
  sku,
  name,
  price: dec(price as string),
  categories: cats,
  stock: { warehouse: 40 - i * 4, reserved: i % 3 },
  rating: 3.5 + (i % 4) * 0.25 + 0.01,
  dimensionsCm: [30.5 + i, 12.25, 4.0 + i / 2],
  updatedAt: date(now - i * 3_600_000),
}));

const statuses = ["pending", "paid", "shipped", "delivered", "cancelled"];
const orders = Array.from({ length: 180 }, (_, i) => {
  const c = customers[(i * 7) % customers.length];
  const items = Array.from({ length: 1 + (i % 3) }, (_, k) => {
    const p = products[(i + k * 3) % products.length];
    return { sku: p[1], name: p[0], qty: 1 + ((i + k) % 2), unitPrice: dec(p[2] as string) };
  });
  const total = items.reduce((s, it) => s + Number(it.unitPrice.$numberDecimal) * it.qty, 0);
  const status = pick(statuses, i * 3 + (i >> 2));
  const doc: any = {
    _id: oid(i + 1, 0x65a1b2c5),
    number: 10_000 + i,
    customerId: c._id,
    status,
    items,
    total: dec(total.toFixed(2)),
    currency: c.address.country === "US" ? "USD" : "EUR",
    createdAt: date(now - (180 - i) * 5_400_000),
  };
  if (status === "shipped" || status === "delivered") doc.shipping = { carrier: pick(["DHL", "UPS", "La Poste"], i), tracking: `TRK${(i * 7919).toString(36).toUpperCase()}`, shippedAt: date(now - (180 - i) * 5_400_000 + 86_400_000) };
  if (status === "cancelled") doc.cancelReason = pick(["customer request", "payment failed", "out of stock"], i);
  return doc;
});

const events = Array.from({ length: 300 }, (_, i) => ({
  _id: oid(i + 1, 0x65a1b2c6),
  ts: date(now - i * 47_000),
  type: pick(["page_view", "add_to_cart", "checkout", "login"], i * 5 + (i >> 3)),
  session: { $binary: { base64: btoa(String.fromCharCode(...Array.from({ length: 16 }, (_, k) => (i * 31 + k * 7) & 255))), subType: "04" } },
  meta: { path: pick(["/", "/cart", "/product/KB-87-BRN", "/checkout"], i), ms: (i * 13) % 900 },
}));

type Coll = { docs: string[]; indexes: [string, string][]; view?: string };
const s = (d: unknown) => JSON.stringify(d).replace(/":/g, '": ').replace(/,"/g, ', "');
const index = (name: string, key: unknown, extra = "") => [name, `{"v": 2, "key": ${s(key)}, "name": "${name}"${extra}}`] as [string, string];
const ID: [string, string] = index("_id_", { _id: 1 });
const dbs: Record<string, Record<string, Coll>> = {
  shop: {
    customers: { docs: customers.map(s), indexes: [ID, index("email_1", { email: 1 }, ', "unique": true')] },
    orders: { docs: orders.map(s), indexes: [ID, index("customerId_1_createdAt_-1", { customerId: 1, createdAt: -1 }), index("status_1", { status: 1 })] },
    products: { docs: productDocs.map(s), indexes: [ID, index("sku_1", { sku: 1 }, ', "unique": true')] },
    paidOrders: { docs: [], indexes: [], view: "orders" },
  },
  analytics: { events: { docs: events.map(s), indexes: [ID, index("ts_-1", { ts: -1 })] } },
  admin: { "system.version": { docs: ['{"_id": "featureCompatibilityVersion", "version": "8.0"}'], indexes: [ID] } },
};

// ---- a few query operators -----------------------------------------------------------------

/** Relaxed JSON (unquoted keys, single quotes, ObjectId("…")) to strict JSON, well enough for the demo. */
function relaxed(text: string): JNode | null {
  if (!text.trim()) return null;
  const strict = text
    .replace(/ObjectId\(\s*["']([0-9a-f]{24})["']\s*\)/gi, '{"$oid": "$1"}')
    .replace(/ISODate\(\s*["']([^"']+)["']\s*\)/gi, '{"$date": "$1"}')
    .replace(/'((?:[^'\\]|\\.)*)'/g, (_m, x: string) => JSON.stringify(x.replace(/\\'/g, "'")))
    .replace(/([{,]\s*)([A-Za-z_$][\w$.]*)\s*:/g, '$1"$2":')
    .replace(/,\s*([}\]])/g, "$1");
  return parseJson(strict);
}

const field = (n: JNode, path: string): JNode | undefined =>
  path.split(".").reduce<JNode | undefined>((cur, k) => {
    if (cur?.t === "obj") return cur.e.find(([x]) => x === k)?.[1];
    if (cur?.t === "arr" && /^\d+$/.test(k)) return cur.a[Number(k)];
    return undefined;
  }, n);

/** A comparable value: numbers (decimals, longs) as numbers, dates as ms, the rest as text. */
function scalar(n: JNode | undefined): number | string | boolean | null | undefined {
  if (!n) return undefined;
  if (n.t === "num") return Number(n.raw);
  if (n.t === "str" || n.t === "bool") return n.v;
  if (n.t === "null") return null;
  if (n.t === "obj" && n.e.length === 1) {
    const [k, v] = n.e[0];
    if (k === "$numberDecimal" || k === "$numberLong" || k === "$numberDouble" || k === "$numberInt") return Number(scalar(v));
    if (k === "$date") return v.t === "str" ? Date.parse(v.v) : Number(scalar(field(v, "$numberLong")));
    if (k === "$oid") return scalar(v);
  }
  return compactJson(n);
}

function matches(doc: JNode, filter: JNode | null): boolean {
  if (!filter || filter.t !== "obj") return true;
  return filter.e.every(([k, cond]) => {
    if (k === "$or" && cond.t === "arr") return cond.a.some((f) => matches(doc, f));
    if (k === "$and" && cond.t === "arr") return cond.a.every((f) => matches(doc, f));
    const v = field(doc, k);
    const values = v?.t === "arr" ? [v, ...v.a] : [v];
    const ops = cond.t === "obj" && cond.e.length && cond.e.every(([o]) => o.startsWith("$") && !["$oid", "$date", "$numberDecimal", "$numberLong"].includes(o));
    if (!ops) return values.some((x) => scalar(x) === scalar(cond));
    return (cond as Extract<JNode, { t: "obj" }>).e.every(([op, arg]) => {
      const a = scalar(arg);
      return values.some((x) => {
        const b = scalar(x);
        switch (op) {
          case "$eq":
            return b === a;
          case "$ne":
            return b !== a;
          case "$gt":
            return b != null && a != null && b > a;
          case "$gte":
            return b != null && a != null && b >= a;
          case "$lt":
            return b != null && a != null && b < a;
          case "$lte":
            return b != null && a != null && b <= a;
          case "$in":
            return arg.t === "arr" && arg.a.some((y) => scalar(y) === b);
          case "$exists":
            return (x !== undefined) === !!a;
          case "$regex":
            return typeof b === "string" && new RegExp(String(a), "i").test(b);
          default:
            return true;
        }
      });
    });
  });
}

function sortDocs(docs: JNode[], sort: JNode | null) {
  if (!sort || sort.t !== "obj") return docs;
  return [...docs].sort((x, y) => {
    for (const [k, dir] of sort.e) {
      const a = scalar(field(x, k));
      const b = scalar(field(y, k));
      if (a === b) continue;
      const d = a == null ? -1 : b == null ? 1 : a < b ? -1 : 1;
      return Number(scalar(dir)) < 0 ? -d : d;
    }
    return 0;
  });
}

function project(doc: JNode, proj: JNode | null): JNode {
  if (!proj || proj.t !== "obj" || !proj.e.length || doc.t !== "obj") return doc;
  const keep = proj.e.filter(([, v]) => scalar(v) !== 0 && scalar(v) !== false).map(([k]) => k);
  const drop = proj.e.filter(([, v]) => scalar(v) === 0 || scalar(v) === false).map(([k]) => k);
  if (keep.length) return { t: "obj", e: doc.e.filter(([k]) => (k === "_id" && !drop.includes("_id")) || keep.includes(k)) };
  return { t: "obj", e: doc.e.filter(([k]) => !drop.includes(k)) };
}

const collOf = (db: string, name: string): Coll => {
  const c = dbs[db]?.[name];
  if (!c) throw `NamespaceNotFound: ${db}.${name} doesn't exist (mock)`;
  return c;
};
const docsOf = (db: string, name: string): string[] => {
  const c = collOf(db, name);
  if (c.view === "orders") return collOf(db, "orders").docs.filter((d) => /"status": "(paid|shipped|delivered)"/.test(d));
  return c.docs;
};

function query(db: string, coll: string, filter: string, sort = "", projection = "") {
  const f = relaxed(filter);
  const all = docsOf(db, coll).map((text) => ({ text, n: parseJson(text) }));
  const hit = all.filter((d) => matches(d.n, f));
  const sorted = sort.trim() ? sortDocs(hit.map((d) => d.n), relaxed(sort)).map((n) => compactJson(n)) : hit.map((d) => d.text);
  const proj = relaxed(projection);
  return proj ? sorted.map((t) => compactJson(project(parseJson(t), proj))) : sorted;
}

// ---- console ---------------------------------------------------------------------------------

const cursors = new Map<number, string[]>();
let nextCursor = 1;
const PAGE = 50;
const page = (docs: string[]) => {
  if (docs.length <= PAGE) return { type: "docs", docs, cursor: null };
  const id = nextCursor++;
  cursors.set(id, docs.slice(PAGE));
  return { type: "docs", docs: docs.slice(0, PAGE), cursor: id };
};

/** The arguments between the outer parentheses of `name(…)`. */
const argsOf = (text: string) => {
  const open = text.indexOf("(");
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ("([{".includes(text[i])) depth++;
    if (")]}".includes(text[i]) && --depth === 0) return text.slice(open + 1, i);
  }
  return "";
};
/** Splits `a, b` at top-level commas. */
const topLevel = (text: string) => {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if ("([{".includes(text[i])) depth++;
    else if (")]}".includes(text[i])) depth--;
    else if (text[i] === "," && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (text.slice(start).trim()) out.push(text.slice(start));
  return out.map((x) => x.trim());
};

function runOne(statement: string, db: string): { reply: any; db: string } {
  const st = statement.trim();
  if (/^show\s+(dbs|databases)$/i.test(st)) return { db, reply: { type: "text", text: Object.keys(dbs).map((d) => `${d.padEnd(12)} ${(docsCount(d) / 8).toFixed(2)} KiB`).join("\n") } };
  if (/^show\s+collections$/i.test(st)) return { db, reply: { type: "text", text: Object.keys(dbs[db] ?? {}).join("\n") } };
  const use = /^use\s+([\w-]+)$/i.exec(st);
  if (use) return { db: use[1], reply: { type: "text", text: `switched to db ${use[1]}` } };
  if (st === "db") return { db, reply: { type: "text", text: db } };
  const m = /^db\.(?:getCollection\(\s*["']([^"']+)["']\s*\)|([\w$]+))\.(\w+)\(/.exec(st);
  if (!m) throw `The demo console answers find, findOne, countDocuments, distinct, getIndexes, show dbs / collections and use (mock)`;
  const coll = m[1] ?? m[2];
  const method = m[3];
  const args = topLevel(argsOf(st.slice(m[0].length - 1)));
  const chain = st.slice(m[0].length - 1 + argsOf(st.slice(m[0].length - 1)).length + 2);
  const sort = /\.sort\(([^)]*)\)/.exec(chain)?.[1] ?? "";
  const limit = Number(/\.limit\((\d+)\)/.exec(chain)?.[1] ?? 0);
  const skip = Number(/\.skip\((\d+)\)/.exec(chain)?.[1] ?? 0);
  switch (method) {
    case "find": {
      let docs = query(db, coll, args[0] ?? "", sort, args[1] ?? "").slice(skip);
      if (limit) docs = docs.slice(0, limit);
      return { db, reply: page(docs) };
    }
    case "findOne":
      return { db, reply: { type: "value", json: query(db, coll, args[0] ?? "", "", args[1] ?? "")[0] ?? "null" } };
    case "countDocuments":
      return { db, reply: { type: "value", json: String(query(db, coll, args[0] ?? "").length) } };
    case "estimatedDocumentCount":
      return { db, reply: { type: "value", json: String(docsOf(db, coll).length) } };
    case "distinct": {
      const name = JSON.parse(args[0].replace(/'/g, '"'));
      const seen = new Map<string, JNode>();
      for (const d of query(db, coll, args[1] ?? "")) {
        const v = field(parseJson(d), name);
        for (const x of v?.t === "arr" ? v.a : v ? [v] : []) seen.set(compactJson(x), x);
      }
      return { db, reply: { type: "value", json: `[${[...seen.keys()].join(", ")}]` } };
    }
    case "getIndexes":
      return { db, reply: { type: "value", json: `[${collOf(db, coll).indexes.map(([, spec]) => spec).join(", ")}]` } };
    default:
      throw `${method}() isn't simulated in the demo: connect to a real MongoDB server to run it (mock)`;
  }
}
const docsCount = (db: string) => Object.values(dbs[db] ?? {}).reduce((n, c) => n + c.docs.length, 0);

const DANGEROUS = /\.(drop|dropDatabase|dropIndexes)\(|\.(deleteMany|updateMany)\(\s*\{\s*\}/;

export const mongoHandlers: Record<string, (a: any) => unknown> = {
  mongo_databases: () => Object.keys(dbs).map((name) => ({ name, sizeOnDisk: docsCount(name) * 160, empty: !docsCount(name) })),
  mongo_collections: ({ db }) =>
    Object.entries(dbs[db] ?? {})
      .map(([name, c]) => ({ name, kind: c.view ? "view" : "collection", count: c.view ? null : c.docs.length }))
      .sort((a, b) => Number(a.name.startsWith("system.")) - Number(b.name.startsWith("system.")) || a.name.localeCompare(b.name)),
  mongo_indexes: ({ db, collection }) => collOf(db, collection).indexes.map(([name, spec]) => ({ name, spec })),
  mongo_create_index: ({ db, collection, keys, options }) => {
    const k = relaxed(keys);
    if (!k || k.t !== "obj" || !k.e.length) throw "Give the index's keys, like { email: 1 }";
    const name = k.e.map(([f, v]) => `${f}_${scalar(v)}`).join("_");
    const unique = /unique\s*["']?\s*:\s*true/.test(options) ? ', "unique": true' : "";
    collOf(db, collection).indexes.push([name, `{"v": 2, "key": ${compactJson(k)}, "name": "${name}"${unique}}`]);
    return name;
  },
  mongo_drop_index: ({ db, collection, name }) => {
    if (name === "_id_") throw "The _id index can't be dropped";
    const c = collOf(db, collection);
    c.indexes = c.indexes.filter(([n]) => n !== name);
  },
  mongo_find: ({ request: r }) => {
    const started = performance.now();
    const all = query(r.db, r.collection, r.filter, r.sort, r.projection);
    return { docs: all.slice(r.skip, r.skip + r.limit), more: all.length > r.skip + r.limit, elapsedMs: Math.round(performance.now() - started) + 3 };
  },
  mongo_count: ({ db, collection, filter }) => query(db, collection, filter).length,
  mongo_insert: ({ db, collection, document }) => {
    const n = relaxed(document);
    if (!n || n.t !== "obj") throw "A document is a JSON object: { ... }";
    const c = collOf(db, collection);
    if (c.view) throw "CommandNotSupportedOnView: a view is read-only";
    let id = n.e.find(([k]) => k === "_id")?.[1];
    if (!id) {
      id = { t: "obj", e: [["$oid", { t: "str", v: hex(c.docs.length + 1000, 0x65ffffff) }]] };
      n.e.unshift(["_id", id]);
    }
    c.docs.push(compactJson(n));
    return compactJson(id);
  },
  mongo_replace: ({ db, collection, original, document }) => {
    const c = collOf(db, collection);
    const at = c.docs.indexOf(original);
    if (at < 0) throw c.docs.some((d) => idOf(d) === idOf(original)) ? "The document changed meanwhile: reload it and edit it again" : "The document no longer exists";
    const n = relaxed(document);
    if (!n || n.t !== "obj") throw "A document is a JSON object: { ... }";
    const id = n.e.find(([k]) => k === "_id")?.[1];
    if (id && compactJson(id) !== idOf(original)) throw "The _id of a document can't change: insert a copy with the new _id and delete this one";
    if (!id) n.e.unshift(["_id", parseJson(idOf(original)!)]);
    c.docs[at] = compactJson(n);
  },
  mongo_delete: ({ db, collection, docId }) => {
    const c = collOf(db, collection);
    const before = c.docs.length;
    c.docs = c.docs.filter((d) => idOf(d) !== compactJson(parseJson(docId)));
    if (c.docs.length === before) throw "The document no longer exists";
  },
  mongo_check: ({ text }) =>
    splitStatements(text).map(([a, b]) => {
      const statement = text.slice(a, b);
      if (/\.watch\(/.test(statement)) return { statement, check: { action: "refuse", reason: "changeStream" }, error: null };
      const m = DANGEROUS.exec(statement);
      return { statement, check: m ? { action: "confirm", reason: m[1] ? "drop" : m[2] === "deleteMany" ? "deleteAll" : "updateAll" } : { action: "run" }, error: null };
    }),
  mongo_run: ({ db, text, confirmed }) => {
    const entries: any[] = [];
    let current = db;
    for (const [a, b] of splitStatements(text)) {
      const statement = text.slice(a, b);
      const base = { statement, db: current, reply: null, refused: null, unconfirmed: null, error: null, elapsedMs: 0 };
      if (DANGEROUS.test(statement) && !confirmed) {
        entries.push({ ...base, unconfirmed: "drop" });
        break;
      }
      const started = performance.now();
      try {
        const r = runOne(statement, current);
        entries.push({ ...base, reply: r.reply, elapsedMs: Math.round(performance.now() - started) + 2 });
        current = r.db;
      } catch (e) {
        entries.push({ ...base, error: String(e) });
        break;
      }
    }
    return { entries, db: current, cancelled: false };
  },
  mongo_more: ({ cursor }) => {
    const rest = cursors.get(cursor) ?? [];
    cursors.set(cursor, rest.slice(PAGE));
    if (rest.length <= PAGE) cursors.delete(cursor);
    return { docs: rest.slice(0, PAGE), more: rest.length > PAGE };
  },
  mongo_release: ({ cursor }) => {
    cursors.delete(cursor);
  },
};

export const mongoDatabases = () => Object.keys(dbs);
