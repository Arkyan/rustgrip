import { invoke } from "@tauri-apps/api/core";
import { t } from "./i18n";

// ---- backend types and commands (mongo_db.rs) --------------------------------------------------

export interface MongoDb {
  name: string;
  sizeOnDisk: number;
  empty: boolean;
}

export interface MongoColl {
  name: string;
  kind: "collection" | "view" | "timeseries";
  /** estimatedDocumentCount; null for views. */
  count: number | null;
}

export interface MongoIndex {
  name: string;
  /** The index specification as Extended JSON. */
  spec: string;
}

export interface FindRequest {
  db: string;
  collection: string;
  filter: string;
  sort: string;
  projection: string;
  skip: number;
  limit: number;
}

/** Documents are Extended JSON text that reads back to the same BSON (see mongo_shell.rs). */
export interface FindPage {
  docs: string[];
  more: boolean;
  elapsedMs: number;
}

export type MongoReply = { type: "docs"; docs: string[]; cursor: number | null } | { type: "value"; json: string } | { type: "text"; text: string };

export type Caution = "drop" | "deleteAll" | "updateAll" | "command";
export type Refusal = "changeStream";
export type Check = { action: "run" } | { action: "confirm"; reason: Caution } | { action: "refuse"; reason: Refusal };

export interface StatementCheck {
  statement: string;
  check: Check | null;
  error: string | null;
}

export interface ConsoleEntry {
  statement: string;
  db: string;
  reply: MongoReply | null;
  refused: Refusal | null;
  unconfirmed: Caution | null;
  error: string | null;
  elapsedMs: number;
}

export interface ConsoleRun {
  entries: ConsoleEntry[];
  db: string;
  cancelled: boolean;
}

export const mongoApi = {
  databases: (id: string) => invoke<MongoDb[]>("mongo_databases", { id }),
  collections: (id: string, db: string) => invoke<MongoColl[]>("mongo_collections", { id, db }),
  indexes: (id: string, db: string, collection: string) => invoke<MongoIndex[]>("mongo_indexes", { id, db, collection }),
  createIndex: (id: string, db: string, collection: string, keys: string, options: string) =>
    invoke<string>("mongo_create_index", { id, db, collection, keys, options }),
  dropIndex: (id: string, db: string, collection: string, name: string) => invoke<void>("mongo_drop_index", { id, db, collection, name }),
  find: (id: string, request: FindRequest) => invoke<FindPage>("mongo_find", { id, request }),
  count: (id: string, db: string, collection: string, filter: string) => invoke<number>("mongo_count", { id, db, collection, filter }),
  insert: (id: string, db: string, collection: string, document: string) => invoke<string>("mongo_insert", { id, db, collection, document }),
  replace: (id: string, db: string, collection: string, original: string, document: string) =>
    invoke<void>("mongo_replace", { id, db, collection, original, document }),
  delete: (id: string, db: string, collection: string, docId: string) => invoke<void>("mongo_delete", { id, db, collection, docId }),
  check: (text: string) => invoke<StatementCheck[]>("mongo_check", { text }),
  run: (id: string, db: string, text: string, confirmed: boolean) => invoke<ConsoleRun>("mongo_run", { id, db, text, confirmed }),
  more: (id: string, cursor: number) => invoke<{ docs: string[]; more: boolean }>("mongo_more", { id, cursor }),
  release: (id: string, cursor: number) => invoke<void>("mongo_release", { id, cursor }),
};

/** The console's database when the connection names none (mongosh's default). */
export const DEFAULT_DB = "test";

// ---- Extended JSON, in order ------------------------------------------------------------------
// JSON.parse would reorder integer-like keys and round big numbers: documents are read here into
// a tree that keeps the fields in order and the numbers as written.

export type JNode =
  | { t: "obj"; e: [string, JNode][] }
  | { t: "arr"; a: JNode[] }
  | { t: "str"; v: string }
  | { t: "num"; raw: string }
  | { t: "bool"; v: boolean }
  | { t: "null" };

export function parseJson(text: string): JNode {
  let i = 0;
  const ws = () => {
    while (i < text.length && /\s/.test(text[i])) i++;
  };
  const fail = (what: string): never => {
    throw new Error(`Invalid JSON at ${i}: ${what}`);
  };
  const str = (): string => {
    let out = "";
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === "\\") {
        const e = text[i + 1];
        i += 2;
        if (e === "u") {
          out += String.fromCharCode(parseInt(text.slice(i, i + 4), 16));
          i += 4;
        } else out += ({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" } as Record<string, string>)[e] ?? e;
      } else out += text[i++];
    }
    if (text[i] !== '"') fail("unclosed string");
    i++;
    return out;
  };
  const value = (): JNode => {
    ws();
    const c = text[i];
    if (c === "{") {
      i++;
      const e: [string, JNode][] = [];
      ws();
      if (text[i] === "}") {
        i++;
        return { t: "obj", e };
      }
      for (;;) {
        ws();
        if (text[i] !== '"') fail("expected a key");
        const k = str();
        ws();
        if (text[i++] !== ":") fail("expected ':'");
        e.push([k, value()]);
        ws();
        if (text[i] === ",") i++;
        else if (text[i] === "}") {
          i++;
          return { t: "obj", e };
        } else fail("expected ',' or '}'");
      }
    }
    if (c === "[") {
      i++;
      const a: JNode[] = [];
      ws();
      if (text[i] === "]") {
        i++;
        return { t: "arr", a };
      }
      for (;;) {
        a.push(value());
        ws();
        if (text[i] === ",") i++;
        else if (text[i] === "]") {
          i++;
          return { t: "arr", a };
        } else fail("expected ',' or ']'");
      }
    }
    if (c === '"') return { t: "str", v: str() };
    const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    if (m) {
      i += m[0].length;
      return { t: "num", raw: m[0] };
    }
    for (const [w, n] of [
      ["true", { t: "bool", v: true }],
      ["false", { t: "bool", v: false }],
      ["null", { t: "null" }],
    ] as const) {
      if (text.startsWith(w, i)) {
        i += w.length;
        return n as JNode;
      }
    }
    return fail("unexpected character");
  };
  const v = value();
  ws();
  if (i < text.length) fail("unexpected text after the value");
  return v;
}

/** Extended JSON back to text, indented, numbers as they were written. */
export function printJson(n: JNode, indent = "  ", at = ""): string {
  const inner = at + indent;
  switch (n.t) {
    case "obj":
      if (!n.e.length) return "{}";
      // Extended JSON wrappers ({"$oid": ...}) stay on one line.
      if (n.e.length <= 2 && n.e[0][0].startsWith("$")) return `{${n.e.map(([k, v]) => `${JSON.stringify(k)}: ${printJson(v, "", "")}`).join(", ")}}`;
      return `{\n${n.e.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${printJson(v, indent, inner)}`).join(",\n")}\n${at}}`;
    case "arr":
      if (!n.a.length) return "[]";
      return `[\n${n.a.map((v) => inner + printJson(v, indent, inner)).join(",\n")}\n${at}]`;
    case "str":
      return JSON.stringify(n.v).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
    case "num":
      return n.raw;
    case "bool":
      return String(n.v);
    case "null":
      return "null";
  }
}

/** On one line, as the backend writes it: `{"a": 1, "b": [2]}`. */
export function compactJson(n: JNode): string {
  switch (n.t) {
    case "obj":
      return `{${n.e.map(([k, v]) => `${JSON.stringify(k)}: ${compactJson(v)}`).join(", ")}}`;
    case "arr":
      return `[${n.a.map(compactJson).join(", ")}]`;
    default:
      return printJson(n);
  }
}

/** A document's text indented for reading and editing (the same BSON as `text`). */
export const prettyDoc = (text: string) => {
  try {
    return printJson(parseJson(text));
  } catch {
    return text;
  }
};

// ---- BSON values for display ------------------------------------------------------------------

export type BVal =
  | { k: "doc"; e: [string, BVal][] }
  | { k: "arr"; a: BVal[] }
  | { k: "str"; v: string }
  | { k: "int" | "long" | "double" | "decimal"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "null" }
  | { k: "oid"; v: string }
  | { k: "date"; iso: string | null; ms: string }
  | { k: "binary"; b64: string; sub: string }
  | { k: "uuid"; v: string }
  | { k: "regex"; pattern: string; options: string }
  | { k: "timestamp"; t: string; i: string }
  /** Code, symbol, MinKey, MaxKey, undefined, DBPointer: shown as they are written. */
  | { k: "other"; label: string; text: string };

const field = (n: JNode, k: string) => (n.t === "obj" ? n.e.find(([x]) => x === k)?.[1] : undefined);
const strOf = (n: JNode | undefined) => (n?.t === "str" ? n.v : n?.t === "num" ? n.raw : "");

function base64Hex(b64: string): string {
  try {
    return Array.from(atob(b64), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  } catch {
    return "";
  }
}

export function bsonOf(n: JNode): BVal {
  switch (n.t) {
    case "arr":
      return { k: "arr", a: n.a.map(bsonOf) };
    case "str":
      return { k: "str", v: n.v };
    case "num":
      return { k: /[.eE]/.test(n.raw) ? "double" : "int", v: n.raw };
    case "bool":
      return { k: "bool", v: n.v };
    case "null":
      return { k: "null" };
    case "obj":
      break;
  }
  const keys = n.e.map(([k]) => k).sort().join(",");
  const inner = n.e[0]?.[1];
  switch (keys) {
    case "$oid":
      return { k: "oid", v: strOf(inner) };
    case "$numberLong":
      return { k: "long", v: strOf(inner) };
    case "$numberInt":
      return { k: "int", v: strOf(inner) };
    case "$numberDouble":
      return { k: "double", v: strOf(inner) };
    case "$numberDecimal":
      return { k: "decimal", v: strOf(inner) };
    case "$date":
      return inner?.t === "str" ? { k: "date", iso: inner.v, ms: String(Date.parse(inner.v)) } : { k: "date", iso: null, ms: strOf(field(inner!, "$numberLong")) };
    case "$binary": {
      const b64 = strOf(field(inner!, "base64"));
      const sub = strOf(field(inner!, "subType"));
      const hex = base64Hex(b64);
      if (sub === "04" && hex.length === 32) return { k: "uuid", v: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` };
      return { k: "binary", b64, sub };
    }
    case "$regularExpression":
      return { k: "regex", pattern: strOf(field(inner!, "pattern")), options: strOf(field(inner!, "options")) };
    case "$timestamp":
      return { k: "timestamp", t: strOf(field(inner!, "t")), i: strOf(field(inner!, "i")) };
    case "$minKey":
      return { k: "other", label: "MinKey", text: "MinKey()" };
    case "$maxKey":
      return { k: "other", label: "MaxKey", text: "MaxKey()" };
    case "$undefined":
      return { k: "other", label: "undefined", text: "undefined" };
    case "$symbol":
      return { k: "other", label: "Symbol", text: JSON.stringify(strOf(inner)) };
    case "$code":
      return { k: "other", label: "Code", text: `Code(${JSON.stringify(strOf(inner))})` };
    case "$code,$scope":
      return { k: "other", label: "Code", text: `Code(${JSON.stringify(strOf(field(n, "$code")))}, ${printJson(field(n, "$scope")!, "")})` };
    case "$dbPointer":
      return { k: "other", label: "DBPointer", text: `DBPointer(${JSON.stringify(strOf(field(inner!, "$ref")))}, ${strOf(field(field(inner!, "$id")!, "$oid"))})` };
  }
  return { k: "doc", e: n.e.map(([k, v]) => [k, bsonOf(v)]) };
}

export const docOf = (text: string): BVal => bsonOf(parseJson(text));

/** The BSON type's name, as `$type` names it. */
export function typeName(v: BVal): string {
  switch (v.k) {
    case "doc":
      return "object";
    case "arr":
      return "array";
    case "str":
      return "string";
    case "int":
      return "int";
    case "long":
      return "long";
    case "double":
      return "double";
    case "decimal":
      return "decimal";
    case "bool":
      return "bool";
    case "null":
      return "null";
    case "oid":
      return "objectId";
    case "date":
      return "date";
    case "binary":
      return "binData";
    case "uuid":
      return "uuid";
    case "regex":
      return "regex";
    case "timestamp":
      return "timestamp";
    case "other":
      return v.label;
  }
}

/** A value as mongosh shows it: `ObjectId('…')`, `ISODate('…')`, `Long('5')`... Nested
 *  documents and arrays are summarised unless `deep`. */
export function shellText(v: BVal, deep = false): string {
  switch (v.k) {
    case "doc":
      return deep ? `{ ${v.e.map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${shellText(x, true)}`).join(", ")} }` : `{…} ${tFields(v.e.length)}`;
    case "arr":
      return deep ? `[ ${v.a.map((x) => shellText(x, true)).join(", ")} ]` : `[…] ${tItems(v.a.length)}`;
    case "str":
      return deep ? `'${v.v.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'` : v.v;
    case "int":
      return v.v;
    case "double":
      return /^-?\d+\.0$/.test(v.v) ? v.v.slice(0, -2) : v.v;
    case "long":
      return `Long('${v.v}')`;
    case "decimal":
      return `Decimal128('${v.v}')`;
    case "bool":
      return String(v.v);
    case "null":
      return "null";
    case "oid":
      return `ObjectId('${v.v}')`;
    case "date":
      return v.iso ? `ISODate('${v.iso}')` : `new Date(${v.ms})`;
    case "uuid":
      return `UUID('${v.v}')`;
    case "binary":
      return `Binary.createFromBase64('${v.b64}', ${parseInt(v.sub, 16)})`;
    case "regex":
      return `/${v.pattern}/${v.options}`;
    case "timestamp":
      return `Timestamp({ t: ${v.t}, i: ${v.i} })`;
    case "other":
      return v.text;
  }
}

const tFields = (n: number) => (n === 1 ? t("1 field") : t("{n} fields", { n }));
const tItems = (n: number) => (n === 1 ? t("1 item") : t("{n} items", { n }));

/** The top-level fields of documents, `_id` first, then in the order they first appear. */
export function columnsOf(docs: BVal[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of docs) {
    if (d.k !== "doc") continue;
    for (const [k] of d.e) {
      if (!seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    }
  }
  const id = out.indexOf("_id");
  if (id > 0) out.unshift(...out.splice(id, 1));
  return out;
}

/** The `_id` of a document's text, as Extended JSON (what deleting by `_id` sends). */
export function idOf(text: string): string | null {
  try {
    const n = parseJson(text);
    const id = field(n, "_id");
    return id ? compactJson(id) : null;
  } catch {
    return null;
  }
}

// ---- console text -----------------------------------------------------------------------------

/** Where each statement starts and ends, as the backend splits them (mongo_shell::split_statements):
 *  at `;` or at the end of a line unless brackets are open or the next line starts with `.`. */
export function splitStatements(text: string): [number, number][] {
  const out: [number, number][] = [];
  let depth = 0;
  let start = 0;
  let last = "(";
  const push = (s: number, e: number) => {
    const slice = text.slice(s, e);
    const lead = slice.length - slice.trimStart().length;
    const trimmed = slice.trim();
    if (trimmed && !onlyComments(trimmed)) out.push([s + lead, s + lead + trimmed.length]);
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      i++;
      while (i < text.length && text[i] !== c) {
        if (text[i] === "\\") i++;
        else if (text[i] === "\n" && c !== "`") break;
        i++;
      }
      last = c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    } else if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      i = e < 0 ? text.length : e + 2;
      continue;
    } else if (c === "/" && "(,:[{=".includes(last)) {
      i++;
      let cls = false;
      while (i < text.length && text[i] !== "\n") {
        if (text[i] === "\\") i++;
        else if (text[i] === "[") cls = true;
        else if (text[i] === "]") cls = false;
        else if (text[i] === "/" && !cls) break;
        i++;
      }
      last = "/";
    } else if ("([{".includes(c)) {
      depth++;
      last = c;
    } else if (")]}".includes(c)) {
      depth--;
      last = c;
    } else if (c === ";" && depth <= 0) {
      push(start, i);
      start = i + 1;
      depth = 0;
      last = "(";
    } else if (c === "\n" && depth <= 0) {
      const next = text
        .slice(i + 1)
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith("//"));
      if (!next?.startsWith(".")) {
        push(start, i);
        start = i + 1;
        depth = 0;
        last = "(";
      }
    } else if (!/\s/.test(c)) last = c;
    i++;
  }
  push(start, text.length);
  return out;
}

function onlyComments(s: string): boolean {
  return !s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").trim();
}

/** The statement at `offset` (or the nearest one before it, the cursor being after its end). */
export function statementAt(text: string, offset: number): [number, number] | null {
  const spans = splitStatements(text);
  let best: [number, number] | null = null;
  for (const s of spans) {
    if (s[0] <= offset) best = s;
    if (s[0] <= offset && offset <= s[1]) return s;
  }
  return best ?? spans[0] ?? null;
}

// ---- URIs and redaction -----------------------------------------------------------------------

/** A URI's user and password taken out of it (as the backend does when saving): the password goes
 *  to the password field, the user to the user field. */
export function takeUriCredentials(uri: string): { uri: string; user: string | null; password: string | null } {
  const m = /^(\s*mongodb(?:\+srv)?:\/\/)([^/?]*)(.*)$/i.exec(uri);
  if (!m) return { uri, user: null, password: null };
  const at = m[2].lastIndexOf("@");
  if (at < 0) return { uri, user: null, password: null };
  const info = m[2].slice(0, at);
  const colon = info.indexOf(":");
  const dec = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  return {
    uri: m[1] + m[2].slice(at + 1) + m[3],
    user: dec(colon < 0 ? info : info.slice(0, colon)) || null,
    password: colon < 0 ? null : dec(info.slice(colon + 1)),
  };
}

export const MONGO_REDACTED = "***";

/** Console text for the history: passwords of `createUser` / `updateUser` (`pwd: '...'`), of
 *  `db.auth(user, pw)` and of URIs (`mongodb://user:pw@host`) become ***. */
export function redactMongo(text: string): string {
  return text
    .replace(/(mongodb(?:\+srv)?:\/\/[^:@/\s'"]*:)[^@\s'"]*@/gi, `$1${MONGO_REDACTED}@`)
    .replace(/((?:\bpwd|["']pwd["'])\s*:\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^,}\s]+)/g, `$1"${MONGO_REDACTED}"`)
    .replace(/(\bdb\.auth\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*,\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g, `$1"${MONGO_REDACTED}"`);
}

// ---- console log ------------------------------------------------------------------------------

export interface MongoLogEntry extends ConsoleEntry {
  id: number;
  /** Documents fetched after the first page (Load more). */
  more?: string[];
  /** The cursor still has documents. */
  open?: boolean;
}

export interface MongoLog {
  entries: MongoLogEntry[];
}

const MAX_ENTRIES = 300;
let nextId = 1;

export function appendMongoRun(log: MongoLog | undefined, run: ConsoleRun): MongoLog {
  const added = run.entries.map((e): MongoLogEntry => ({ ...e, id: nextId++, open: e.reply?.type === "docs" && e.reply.cursor !== null }));
  return { entries: [...(log?.entries ?? []), ...added].slice(-MAX_ENTRIES) };
}

export function cautionText(c: Caution): string {
  switch (c) {
    case "drop":
      return t("it drops a collection, a database or indexes");
    case "deleteAll":
      return t("its empty filter deletes every document of the collection");
    case "updateAll":
      return t("its empty filter updates every document of the collection");
    case "command":
      return t("this server command can drop data, stop the server or change the cluster");
  }
}

export function refusalText(r: Refusal): string {
  switch (r) {
    case "changeStream":
      return t("Refused: watch() opens a change stream that never ends, which the console doesn't show. Use mongosh for change streams.");
  }
}

/** The statements that need a confirmation, with why. */
export function toConfirm(checks: StatementCheck[]): { statement: string; reason: Caution }[] {
  return checks.flatMap((c) => (c.check?.action === "confirm" ? [{ statement: c.statement, reason: c.check.reason }] : []));
}

/** The first problem of a run, for the history (null when everything went through). */
export function mongoRunError(run: ConsoleRun): string | null {
  for (const e of run.entries) {
    if (e.error) return e.error;
    if (e.refused) return refusalText(e.refused);
    if (e.unconfirmed) return t("Not run: {why}", { why: cautionText(e.unconfirmed) });
  }
  return null;
}
