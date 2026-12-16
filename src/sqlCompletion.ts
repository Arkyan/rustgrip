import type { ForeignKey } from "./api";
import { t } from "./i18n";
import { quoteName, type Dialect, type SqlContext, type Star, type TableRef } from "./sqlContext";
import { sqlFunctions } from "./sqlFunctions";

/** Completion items for a cursor context (see sqlContext.ts), from cached schema data only.
 *  What isn't cached yet is listed in `missing`: the editor fetches it once and asks again. */

export interface TableLike {
  name: string;
  kind: "table" | "view";
}
export interface ColumnLike {
  name: string;
  dataType?: string;
  primaryKey?: boolean;
}
export interface Relations {
  foreignKeys: ForeignKey[];
  referencedBy: ForeignKey[];
}

/** Synchronous view of the schema cache: undefined = not loaded (yet). */
export interface SchemaLookup {
  namespace: string | null;
  namespaces: string[];
  tables(ns: string | null): TableLike[] | undefined;
  columns(ns: string | null, table: string): ColumnLike[] | undefined;
  relations(ns: string | null, table: string): Relations | undefined;
}

export type Need = { what: "tables"; ns: string } | { what: "columns" | "relations"; ns: string; table: string };

export type SuggestionKind = "column" | "table" | "view" | "schema" | "function" | "keyword" | "join" | "star" | "alias" | "cte";

export interface Suggestion {
  label: string;
  kind: SuggestionKind;
  detail?: string;
  documentation?: string;
  insertText: string;
  /** insertText is a snippet (`$0`). */
  snippet?: boolean;
  filterText?: string;
  sortText: string;
  /** Replace [from, ctx.replaceEnd) instead of the name being typed. */
  from?: number;
}

const KEYWORDS = [
  "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "IN", "IS", "NULL", "LIKE", "BETWEEN", "ORDER BY", "GROUP BY",
  "HAVING", "LIMIT", "OFFSET", "JOIN", "LEFT JOIN", "RIGHT JOIN", "INNER JOIN", "ON", "AS", "DISTINCT", "INSERT INTO",
  "VALUES", "UPDATE", "SET", "DELETE FROM", "CREATE TABLE", "ALTER TABLE", "DROP TABLE", "CREATE INDEX", "UNION",
  "UNION ALL", "CASE", "WHEN", "THEN", "ELSE", "END", "COUNT", "SUM", "AVG", "MIN", "MAX", "COALESCE", "EXISTS",
  "BEGIN", "COMMIT", "ROLLBACK", "EXPLAIN", "WITH", "ASC", "DESC", "PRIMARY KEY", "FOREIGN KEY", "REFERENCES",
  "DEFAULT",
];

/** Keywords that only start a statement (or a DDL clause): not offered inside a query's clauses. */
const STATEMENT_ONLY = new Set([
  "INSERT INTO", "VALUES", "UPDATE", "SET", "DELETE FROM", "CREATE TABLE", "ALTER TABLE", "DROP TABLE", "CREATE INDEX",
  "BEGIN", "COMMIT", "ROLLBACK", "EXPLAIN", "PRIMARY KEY", "FOREIGN KEY", "REFERENCES", "DEFAULT",
]);

const STATEMENT: Record<Dialect, string[]> = {
  mysql: ["SHOW TABLES", "SHOW CREATE TABLE", "DESCRIBE", "USE", "REPLACE INTO"],
  postgres: ["SHOW", "SET search_path TO", "TRUNCATE TABLE", "COPY"],
  sqlite: ["PRAGMA", "VACUUM", "REPLACE INTO"],
};

/** Common data types, for CAST(x AS |) / x::| (MySQL's CAST takes only these). */
const TYPES: Record<Dialect, string[]> = {
  mysql: ["SIGNED", "UNSIGNED", "DECIMAL", "DOUBLE", "FLOAT", "CHAR", "BINARY", "DATE", "DATETIME", "TIME", "YEAR", "JSON"],
  postgres: [
    "INTEGER", "BIGINT", "SMALLINT", "NUMERIC", "REAL", "DOUBLE PRECISION", "TEXT", "VARCHAR", "CHAR", "BOOLEAN", "DATE", "TIME",
    "TIMESTAMP", "TIMESTAMPTZ", "INTERVAL", "UUID", "JSON", "JSONB", "BYTEA",
  ],
  sqlite: ["INTEGER", "REAL", "TEXT", "BLOB", "NUMERIC"],
};

function contextKeywords(ctx: SqlContext): string[] {
  const pg = ctx.dialect === "postgres";
  const cond = ["AND", "OR", "NOT", "IN", "IS NULL", "IS NOT NULL", "LIKE", ...(pg ? ["ILIKE"] : []), "BETWEEN", "EXISTS", "CASE"];
  const tail = ["GROUP BY", "ORDER BY", "LIMIT", "UNION", "UNION ALL"];
  switch (ctx.expect) {
    case "statement":
      return [
        "SELECT", "INSERT INTO", "UPDATE", "DELETE FROM", "WITH", "EXPLAIN", "CREATE TABLE", "CREATE VIEW", "CREATE INDEX", "ALTER TABLE",
        "DROP TABLE", "BEGIN", "COMMIT", "ROLLBACK", ...STATEMENT[ctx.dialect],
      ];
    case "afterTable":
      switch (ctx.clause) {
        case "join":
          return ["ON", "USING", "AS"];
        case "update":
          return ["SET", "AS"];
        case "into":
          return ["VALUES", "SELECT", "DEFAULT VALUES"];
        case "table":
          return ["ADD COLUMN", "DROP COLUMN", "RENAME TO", "RENAME COLUMN", pg ? "ALTER COLUMN" : ctx.dialect === "mysql" ? "MODIFY COLUMN" : "ADD", "ON", "WHERE"];
        default:
          return ["WHERE", "JOIN", "LEFT JOIN", "INNER JOIN", "RIGHT JOIN", "CROSS JOIN", ...(pg ? ["FULL JOIN"] : []), "AS", ...tail];
      }
    case "keyword":
      switch (ctx.clause) {
        case "group": case "order":
          return ["BY"];
        case "limit":
          return ["OFFSET"];
        case "union":
          return ["SELECT", "ALL"];
        case "with":
          return ["AS", "RECURSIVE", "SELECT"];
        default:
          return [];
      }
    case "column":
      switch (ctx.clause) {
        case "select":
          return ctx.afterOperand ? ["FROM", "AS", ",", "CASE"] : ["DISTINCT", "CASE", "FROM"];
        case "where": case "on": case "having":
          return [...cond, ...(ctx.clause === "on" ? ["JOIN", "LEFT JOIN", "WHERE"] : ctx.clause === "where" ? tail : ["ORDER BY", "LIMIT"])];
        case "groupBy":
          return ["HAVING", "ORDER BY", "LIMIT"];
        case "orderBy":
          return ["ASC", "DESC", ...(ctx.dialect === "mysql" ? [] : ["NULLS FIRST", "NULLS LAST"]), "LIMIT", "OFFSET"];
        case "set":
          return ["WHERE", "DEFAULT", "NULL"];
        case "values":
          return ["DEFAULT", "NULL"];
        default:
          return [];
      }
    default:
      return [];
  }
}

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function buildCompletions(ctx: SqlContext, lookup: SchemaLookup): { items: Suggestion[]; missing: Need[] } {
  const items: Suggestion[] = [];
  const missing: Need[] = [];
  if (ctx.inString || ctx.inComment || ctx.expect === "none" || ctx.expect === "name") return { items, missing };
  const dialect = ctx.dialect;
  const name = (n: string) => quoteName(dialect, n, ctx.quote !== "");
  const filter = (n: string) => (ctx.quote ? ctx.quote + n : n);
  // Columns keep the table order (Monaco sorts equal sortTexts by label).
  let seq = 0;
  const order = () => `1${String(seq++).padStart(4, "0")}`;

  const tablesOf = (ns: string | null): TableLike[] => {
    const list = lookup.tables(ns);
    if (!list && ns) missing.push({ what: "tables", ns });
    return list ?? [];
  };
  const tableItems = (ns: string | null, rank: string) => {
    for (const tb of tablesOf(ns)) {
      items.push({ label: tb.name, kind: tb.kind, detail: t(tb.kind), insertText: name(tb.name), filterText: filter(tb.name), sortText: rank });
    }
  };
  const keywordItems = () => {
    const ctxKw = contextKeywords(ctx).filter((k) => k !== ",");
    const fn = new Set(sqlFunctions(dialect).map((f) => f[0]));
    const ownRank = ctx.afterOperand ? "0" : "4";
    ctxKw.forEach((k, i) => items.push({ label: k, kind: "keyword", insertText: k, sortText: `${ownRank}${String(i).padStart(2, "0")}` }));
    // Inside a query's clauses (`WHERE |`, `FROM t |`...), a keyword that starts another statement can't follow.
    const inQuery = ctx.expect === "column" || ctx.expect === "afterTable" || ctx.expect === "keyword";
    for (const k of KEYWORDS) {
      if (ctxKw.includes(k) || fn.has(k) || (inQuery && STATEMENT_ONLY.has(k))) continue;
      items.push({ label: k, kind: "keyword", insertText: k, sortText: "5" });
    }
  };
  const functionItems = () => {
    for (const [fn, sig, desc] of sqlFunctions(dialect)) {
      items.push({ label: fn, kind: "function", detail: sig, documentation: desc, insertText: `${fn}($0)`, snippet: true, sortText: "3" });
    }
  };

  // `x.` / `schema.table.`
  if (ctx.qualifier.length) {
    const q = ctx.qualifier;
    if (ctx.expect === "table" || (q.length === 1 && isNamespace(lookup, q[0]) && !findRef(ctx, q[0]) && !resolveTable(lookup, null, q[0], missing))) {
      if (q.length === 1 && (!lookup.namespaces.length || isNamespace(lookup, q[0]))) tableItems(realNamespace(lookup, q[0]), "1");
      return { items, missing };
    }
    let cols: { cols: ColumnLike[]; source: string } | null = null;
    if (q.length === 1) {
      const ref = findRef(ctx, q[0]);
      if (ref) cols = { cols: refColumns(ref, lookup, missing) ?? [], source: ref.name };
      else {
        const tb = resolveTable(lookup, null, q[0], missing);
        if (tb) cols = { cols: columnsOf(lookup, tb.ns, tb.name, missing) ?? [], source: tb.name };
      }
    } else if (q.length === 2) {
      const tb = resolveTable(lookup, realNamespace(lookup, q[0]), q[1], missing);
      if (tb) cols = { cols: columnsOf(lookup, tb.ns, tb.name, missing) ?? [], source: tb.name };
    }
    for (const c of cols?.cols ?? []) {
      items.push({ label: c.name, kind: "column", detail: colDetail(c), insertText: name(c.name), filterText: filter(c.name), sortText: order() });
    }
    return { items, missing };
  }

  switch (ctx.expect) {
    case "table": {
      tableItems(lookup.namespace, "1");
      for (const c of ctx.ctes) items.push({ label: c.name, kind: "cte", detail: "CTE", insertText: name(c.name), filterText: filter(c.name), sortText: "0" });
      if (!ctx.quote) {
        for (const ns of lookup.namespaces) {
          if (ns === lookup.namespace) continue;
          items.push({ label: ns, kind: "schema", detail: t("schema"), insertText: name(ns), sortText: "2" });
        }
      }
      return { items, missing };
    }
    case "type":
      TYPES[dialect].forEach((k, i) => items.push({ label: k, kind: "keyword", detail: t("type"), insertText: k, sortText: `1${String(i).padStart(2, "0")}` }));
      return { items, missing };
    case "statement":
    case "keyword":
      keywordItems();
      return { items, missing };
    case "afterTable":
      if (ctx.needsOn) for (const c of joinConditions(ctx, lookup, missing)) items.push({ ...c, label: `ON ${c.label}`, insertText: `ON ${c.insertText}` });
      keywordItems();
      return { items, missing };
  }

  // JOIN x USING (|): the columns x shares with the tables joined before it, unqualified.
  if (ctx.clause === "using") {
    const joined = ctx.scope.filter((r) => r.start < ctx.replaceStart);
    const target = joined.pop();
    if (!target) return { items, missing };
    const left = new Set(joined.flatMap((r) => (refColumns(r, lookup, missing) ?? []).map((c) => c.name.toLowerCase())));
    for (const c of refColumns(target, lookup, missing) ?? []) {
      if (left.has(c.name.toLowerCase())) items.push({ label: c.name, kind: "column", detail: colDetail(c), insertText: name(c.name), filterText: filter(c.name), sortText: order() });
    }
    return { items, missing };
  }

  // OVER (|): the window's clauses first, then the expression items (a named window, columns...).
  if (ctx.windowStart) {
    for (const k of ["PARTITION BY", "ORDER BY"]) items.push({ label: k, kind: "keyword", insertText: k, sortText: "0" });
  }

  // Expressions: columns in scope, then functions, then keywords.
  for (const a of ctx.aliases) {
    items.push({ label: a, kind: "alias", detail: t("Select-list alias"), insertText: name(a), filterText: filter(a), sortText: "0" });
  }
  if (ctx.star) {
    const text = expandStar(ctx, ctx.star, lookup, missing);
    if (text) {
      const short = text.length > 60 ? text.slice(0, 57) + "…" : text;
      items.push({ label: `* → ${short}`, kind: "star", detail: t("Expand * to the column list"), insertText: text, filterText: "*", sortText: "0", from: ctx.star.start });
    }
  }
  if (ctx.joinTarget) items.push(...joinConditions(ctx, lookup, missing));
  if (ctx.clause !== "values" && !ctx.outputOnly) {
    const refs = ctx.scope.length ? ctx.scope : ctx.outer;
    if (refs.length) {
      const perRef = refs.map((r) => ({ ref: r, cols: refColumns(r, lookup, missing) ?? [] }));
      const count = new Map<string, number>();
      for (const { cols } of perRef) for (const c of new Set(cols.map((c) => c.name.toLowerCase()))) count.set(c, (count.get(c) ?? 0) + 1);
      for (const { ref, cols } of perRef) {
        for (const c of cols) {
          const qualify = !ctx.quote && refs.length > 1 && (count.get(c.name.toLowerCase()) ?? 0) > 1 && ref.label;
          // Already offered as a select-list alias of the same name.
          if (!qualify && ctx.aliases.some((a) => eq(a, c.name))) continue;
          items.push({
            label: qualify ? `${ref.label}.${c.name}` : c.name,
            kind: "column",
            detail: `${ref.alias && ref.name !== ref.alias ? `${ref.name} ${ref.alias}` : ref.name} · ${colDetail(c)}`,
            insertText: qualify ? `${ref.label}.${name(c.name)}` : name(c.name),
            filterText: qualify ? `${c.name} ${ref.label}.${c.name}` : filter(c.name),
            sortText: order(),
          });
        }
      }
      if (ctx.clause !== "insertColumns" && !ctx.quote) {
        // The aliases of the enclosing queries too, for correlated subqueries.
        for (const r of refs === ctx.scope ? [...refs, ...ctx.outer.filter((o) => !refs.some((r) => eq(r.label, o.label)))] : refs) if (r.label) items.push({ label: r.label, kind: "alias", detail: r.alias ? r.name : t(r.kind === "cte" ? "CTE" : "table"), insertText: r.label, sortText: "2" });
      }
    } else if (ctx.clause !== "insertColumns") {
      // Nothing in FROM yet: the tables, and the columns already known.
      for (const tb of tablesOf(lookup.namespace)) {
        items.push({ label: tb.name, kind: tb.kind, detail: t(tb.kind), insertText: name(tb.name), filterText: filter(tb.name), sortText: "2" });
        for (const c of lookup.columns(lookup.namespace, tb.name) ?? []) {
          items.push({ label: c.name, kind: "column", detail: `${tb.name} · ${colDetail(c)}`, insertText: name(c.name), filterText: filter(c.name), sortText: "1" });
        }
      }
    }
  }
  if (ctx.clause === "insertColumns" || ctx.quote) return { items, missing };
  // A set operation's ORDER BY takes output column names, not expressions.
  if (!ctx.outputOnly) functionItems();
  keywordItems();
  return { items, missing };
}

const colDetail = (c: ColumnLike) => [c.dataType, c.primaryKey ? "PK" : ""].filter(Boolean).join(" · ");

function isNamespace(lookup: SchemaLookup, s: string) {
  return lookup.namespaces.some((n) => eq(n, s));
}

function realNamespace(lookup: SchemaLookup, s: string) {
  return lookup.namespaces.find((n) => n === s) ?? lookup.namespaces.find((n) => eq(n, s)) ?? s;
}

/** Table (or alias / CTE / subquery) of the statement named `name`, the cursor's query first. */
export function findRef(ctx: SqlContext, name: string): TableRef | undefined {
  for (const refs of [ctx.scope, ctx.outer]) {
    const r = refs.find((r) => (r.alias ? eq(r.alias, name) : eq(r.name, name)));
    if (r) return r;
  }
  const cte = ctx.ctes.find((c) => eq(c.name, name));
  return cte;
}

/** A table of the schema cache, by exact name, else case-insensitively. */
export function resolveTable(lookup: SchemaLookup, schema: string | null, name: string, missing: Need[]): { ns: string | null; name: string } | null {
  const ns = schema ?? lookup.namespace;
  const list = lookup.tables(ns);
  if (!list) {
    if (ns) missing.push({ what: "tables", ns });
    return null;
  }
  const tb = list.find((x) => x.name === name) ?? list.find((x) => eq(x.name, name));
  return tb ? { ns, name: tb.name } : null;
}

function columnsOf(lookup: SchemaLookup, ns: string | null, table: string, missing: Need[]) {
  const cols = lookup.columns(ns, table);
  if (!cols && ns) missing.push({ what: "columns", ns, table });
  return cols;
}

function refColumns(ref: TableRef, lookup: SchemaLookup, missing: Need[]): ColumnLike[] | undefined {
  if (ref.kind !== "table") return ref.columns?.map((name) => ({ name }));
  const tb = resolveTable(lookup, ref.schema ? realNamespace(lookup, ref.schema) : null, ref.name, missing);
  return tb ? columnsOf(lookup, tb.ns, tb.name, missing) : undefined;
}

/** The explicit column list for a `*` / `t.*` of the select list (qualified when several tables are
 *  in scope), or null while some columns aren't known. */
export function expandStar(ctx: SqlContext, star: Star, lookup: SchemaLookup, missing: Need[] = []): string | null {
  const refs = star.qualifier ? [findRef(ctx, star.qualifier)].filter((r): r is TableRef => !!r) : ctx.scope;
  if (!refs.length) return null;
  const parts: string[] = [];
  for (const r of refs) {
    const cols = refColumns(r, lookup, missing);
    if (!cols?.length) return null;
    const q = (star.qualifier || refs.length > 1) && r.label ? `${r.label}.` : "";
    for (const c of cols) parts.push(q + quoteName(ctx.dialect, c.name));
  }
  return parts.join(", ");
}

/** `l.user_id = u.id` for each foreign key between the joined table and the tables joined before it. */
export function joinConditions(ctx: SqlContext, lookup: SchemaLookup, missing: Need[] = []): Suggestion[] {
  const target = ctx.joinTarget;
  if (!target || target.kind !== "table") return [];
  const tgt = resolveTable(lookup, target.schema ? realNamespace(lookup, target.schema) : null, target.name, missing);
  if (!tgt) return [];
  const rel = lookup.relations(tgt.ns, tgt.name);
  if (!rel) {
    if (tgt.ns) missing.push({ what: "relations", ns: tgt.ns, table: tgt.name });
    return [];
  }
  const others = ctx.scope
    .filter((r) => r !== target && r.kind === "table" && r.start < target.start)
    .map((r) => ({ r, tb: resolveTable(lookup, r.schema ? realNamespace(lookup, r.schema) : null, r.name, missing) }));
  const pk = (ns: string | null, table: string) => (columnsOf(lookup, ns, table, missing) ?? []).filter((c) => c.primaryKey).map((c) => c.name);
  const refCols = (fk: ForeignKey) => (fk.refColumns.every((c) => c) ? fk.refColumns : pk(fk.refNamespace || tgt.ns, fk.refTable));
  const col = (label: string, c: string) => `${label}.${quoteName(ctx.dialect, c)}`;
  const out: Suggestion[] = [];
  const add = (fk: ForeignKey, left: TableRef, right: TableRef) => {
    const rc = refCols(fk);
    if (rc.length !== fk.columns.length) return;
    const text = fk.columns.map((c, i) => `${col(left.label, c)} = ${col(right.label, rc[i])}`).join(" AND ");
    if (out.some((o) => o.insertText === text)) return;
    out.push({ label: text, kind: "join", detail: t("Foreign key {name}", { name: fk.name }), insertText: text, filterText: text, sortText: "0" });
  };
  for (const { r, tb } of others) {
    if (!tb) continue;
    for (const fk of rel.foreignKeys) if (eq(fk.refTable, tb.name)) add(fk, target, r);
    for (const fk of rel.referencedBy) if (eq(fk.table, tb.name)) add(fk, r, target);
  }
  return out;
}

