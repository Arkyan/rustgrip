import type { Cell, ResultSource, SourceReadOnly, StatementResult } from "./api";
import { isBinaryType, parseEditKey, pendingCount, type Edits } from "./rowEdits";
import { splitStatements } from "./sql";
import { t } from "./i18n";

/** Editing a console result in place. The backend says which table each column comes from
 *  (`source`); the statement's text is checked here too, since the drivers can't tell a join
 *  that only shows one table's columns, a UNION (SQLite) or a view (SQLite reports its base table). */

export type ReadOnlyReason =
  | SourceReadOnly
  /** Not a plain SELECT (WITH, VALUES, SHOW, a procedure...). */
  | "notSelect"
  | "combined"
  | "joined"
  | "grouped"
  | "subquery"
  /** The FROM clause names another table than the columns' (a view on SQLite). */
  | "otherTable"
  /** The result can't be matched to its statement. */
  | "noStatement"
  /** The backend sent no source information. */
  | "unknown";

export type Editability = { source: ResultSource } | { reason: ReadOnlyReason };

type Token = { kind: "word" | "ident" | "punct" | "other"; text: string };

/** Words, quoted identifiers and punctuation, without comments and string contents. */
export function tokens(sql: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = sql.length;
  const closing = (q: string, from: number) => {
    let j = from;
    while (j < n) {
      if (sql[j] === "\\" && q === "'") j += 2;
      else if (sql[j] === q) {
        if (sql[j + 1] === q) j += 2;
        else return j;
      } else j++;
    }
    return n;
  };
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (/\s/.test(c)) i++;
    else if ((c === "-" && next === "-") || c === "#") {
      const nl = sql.indexOf("\n", i);
      i = nl < 0 ? n : nl + 1;
    } else if (c === "/" && next === "*") {
      const close = sql.indexOf("*/", i + 2);
      i = close < 0 ? n : close + 2;
    } else if (c === "'") {
      i = closing("'", i + 1) + 1;
      out.push({ kind: "other", text: "''" });
    } else if (c === '"' || c === "`") {
      const end = closing(c, i + 1);
      out.push({ kind: "ident", text: sql.slice(i + 1, end).split(c + c).join(c) });
      i = end + 1;
    } else if (c === "[") {
      const end = sql.indexOf("]", i + 1);
      out.push({ kind: "ident", text: sql.slice(i + 1, end < 0 ? n : end) });
      i = end < 0 ? n : end + 1;
    } else if (c === "$" && /^\$[A-Za-z_]*\$/.test(sql.slice(i, i + 64))) {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i, i + 64))![0];
      const close = sql.indexOf(tag, i + tag.length);
      i = close < 0 ? n : close + tag.length;
      out.push({ kind: "other", text: "''" });
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(i, i + 256))!;
      out.push({ kind: "word", text: m[0] });
      i += m[0].length;
    } else if (/[0-9]/.test(c)) {
      const m = /^[0-9][0-9A-Za-z_.]*/.exec(sql.slice(i, i + 256))!;
      out.push({ kind: "other", text: m[0] });
      i += m[0].length;
    } else {
      out.push({ kind: "punct", text: c });
      i++;
    }
  }
  return out;
}

const AGGREGATES = new Set(
  "count sum avg min max total group_concat string_agg array_agg json_agg jsonb_agg json_group_array json_group_object json_arrayagg json_objectagg bool_and bool_or every bit_and bit_or bit_xor stddev stddev_pop stddev_samp variance var_pop var_samp std".split(" "),
);
/** Keywords that end the FROM clause. */
const AFTER_FROM = new Set("where group having order limit offset fetch for window union intersect except lock into procedure qualify".split(" "));

export type Shape = { from: { namespace: string | null; table: string; quoted: boolean } } | { reason: ReadOnlyReason };

/** Whether a statement is a plain `SELECT ... FROM one_table [WHERE ...] [ORDER BY ...] [LIMIT ...]`, and its table. */
export function statementShape(sql: string): Shape {
  const toks = tokens(sql);
  const word = (i: number) => (toks[i]?.kind === "word" ? toks[i].text.toLowerCase() : null);
  if (word(0) !== "select") return { reason: "notSelect" };
  let depth = 0;
  let from: Extract<Shape, { from: unknown }>["from"] | null = null;
  let inFrom = false;
  for (let i = 1; i < toks.length; i++) {
    const tk = toks[i];
    if (tk.kind === "punct") {
      if (tk.text === "(") depth++;
      else if (tk.text === ")") depth--;
      else if (tk.text === "," && depth === 0 && inFrom) return { reason: "joined" };
      continue;
    }
    const w = word(i);
    if (w && AGGREGATES.has(w) && toks[i + 1]?.text === "(" && !from) return { reason: "grouped" };
    if (depth !== 0 || !w) continue;
    if (w === "union" || w === "intersect" || w === "except") return { reason: "combined" };
    if (w === "join") return { reason: "joined" };
    if (w === "distinct" || w === "group" || w === "having") return { reason: "grouped" };
    if (AFTER_FROM.has(w)) inFrom = false;
    if (w === "from" && !from) {
      let j = i + 1;
      if (word(j) === "only") j++;
      if (toks[j]?.text === "(") return { reason: "subquery" };
      const parts: Token[] = [];
      while (toks[j] && (toks[j].kind === "word" || toks[j].kind === "ident")) {
        parts.push(toks[j]);
        if (toks[j + 1]?.text !== ".") break;
        j += 2;
      }
      if (!parts.length || parts.length > 2) return { reason: "notSelect" };
      const last = parts[parts.length - 1];
      from = { namespace: parts.length === 2 ? parts[0].text : null, table: last.text, quoted: last.kind === "ident" };
      inFrom = true;
      i = j;
    }
  }
  return from ? { from } : { reason: "computed" };
}

/** The text of each statement of a script, when it maps one to one onto its `count` results. */
export function statementsOf(sql: string | undefined, count: number): string[] | null {
  if (!sql) return null;
  const spans = splitStatements(sql);
  return spans.length >= count ? spans.map((s) => sql.slice(s.start, s.end)) : null;
}

const same = (a: string, b: string, exact: boolean) => (exact ? a === b : a.toLowerCase() === b.toLowerCase());

/** Whether a result can be edited, from the backend's source and the statement that gave it. */
export function editability(set: StatementResult, statement: string | null): Editability {
  if (set.readOnly) return { reason: set.readOnly };
  if (!set.source) return { reason: "unknown" };
  if (statement === null) return { reason: "noStatement" };
  const shape = statementShape(statement);
  if ("reason" in shape) return shape;
  const { from } = shape;
  const { source } = set;
  if (!same(from.table, source.table, from.quoted) || (from.namespace !== null && from.namespace.toLowerCase() !== source.namespace.toLowerCase())) {
    return { reason: "otherTable" };
  }
  return { source };
}

/** Tooltip / toast text for a read-only result. */
export function reasonText(reason: ReadOnlyReason): string {
  switch (reason) {
    case "computed":
      return t("Read-only: no column of the result comes from a table");
    case "severalTables":
    case "joined":
      return t("Read-only: the result joins several tables");
    case "view":
    case "otherTable":
      return t("Read-only: the result comes from a view, not a table");
    case "temporary":
      return t("Read-only: temporary tables can't be edited from here");
    case "unknownTable":
      return t("Read-only: the table the result comes from wasn't found");
    case "noKey":
      return t("Read-only: the table has no primary key (or unique NOT NULL key) to identify its rows");
    case "keyMissing":
      return t("Read-only: the result doesn't include the table's primary key columns");
    case "notSelect":
      return t("Read-only: only a plain SELECT from one table can be edited");
    case "combined":
      return t("Read-only: the query combines several results (UNION, INTERSECT, EXCEPT)");
    case "grouped":
      return t("Read-only: the result groups rows (GROUP BY, DISTINCT or an aggregate)");
    case "subquery":
      return t("Read-only: the result comes from a subquery");
    case "noStatement":
      return t("Read-only: the statement that gave this result couldn't be found");
    case "unknown":
      return t("Read-only: the database didn't say where the result comes from");
  }
}

export const qualifiedName = (s: ResultSource) => (s.namespace ? `${s.namespace}.${s.table}` : s.table);

/** Why a cell of an editable result can't be edited, or null if it can. */
export function cellReadOnly(set: StatementResult, source: ResultSource, deleted: Set<number>, r: number, c: number): string | null {
  if (source.columns[c] == null) return t("Read-only: {column} isn't a column of {table}", { column: set.columns[c].name, table: source.table });
  if (isBinaryType(set.columns[c].typeName)) return t("Read-only: binary values can't be edited here");
  if (deleted.has(r)) return t("This row is marked for deletion (press Delete again to keep it)");
  if (keyColumns(source).some((i) => set.rows[r]?.[i] == null)) return t("Read-only: this row's key is NULL");
  return null;
}

/** Result column indexes of the key columns. */
export const keyColumns = (source: ResultSource) => source.key.map((k) => source.columns.indexOf(k));

/** The result as saved: edited values in, deleted rows out. */
export function applySaved(set: StatementResult, edits: Edits, deleted: Set<number>): StatementResult {
  const rows = set.rows.map((row) => row.slice());
  for (const [k, v] of edits) {
    const [r, c] = parseEditKey(k);
    if (!rows[r]) continue;
    // Keep numbers numbers (sorting, alignment) when the text is one.
    const num = typeof set.rows[r][c] === "number" && v !== null && String(Number(v)) === String(v);
    rows[r][c] = num ? Number(v) : (v as Cell);
  }
  return { ...set, rows: rows.filter((_, i) => !deleted.has(i)) };
}

// ---- pending edits per console ---------------------------------------------

/** Pending edits of one result. Kept outside the component so they survive switching tabs. */
export interface ResultEdits {
  edits: Edits;
  deleted: Set<number>;
}

export const NO_EDITS: ResultEdits = { edits: new Map(), deleted: new Set() };

const store = new Map<string, Map<number, ResultEdits>>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const resultEdits = {
  get: (tabId: string, index: number): ResultEdits => store.get(tabId)?.get(index) ?? NO_EDITS,
  set(tabId: string, index: number, next: ResultEdits) {
    const tab = new Map(store.get(tabId));
    if (next.edits.size || next.deleted.size) tab.set(index, next);
    else tab.delete(index);
    store.set(tabId, tab);
    emit();
  },
  clear(tabId: string) {
    if (store.delete(tabId)) emit();
  },
  /** Changes not saved yet, over every result of the console. */
  pending: (tabId: string) => [...(store.get(tabId)?.values() ?? [])].reduce((n, e) => n + pendingCount(e.edits, e.deleted), 0),
  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};
