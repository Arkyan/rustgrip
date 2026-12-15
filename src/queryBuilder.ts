import { quoteIdent, type DbKind, type ForeignKey } from "./api";

/** Visual query editor model: tables on a canvas, joins between their columns,
 *  a grid of output columns and a list of conditions. Turned into SQL by `buildSql`. */

export type JoinType = "INNER" | "LEFT" | "RIGHT" | "FULL";
export type Aggregate = "" | "COUNT" | "COUNT DISTINCT" | "SUM" | "AVG" | "MIN" | "MAX";
export type SortDir = "" | "ASC" | "DESC";
export type Operator =
  | "="
  | "<>"
  | ">"
  | ">="
  | "<"
  | "<="
  | "starts"
  | "contains"
  | "ends"
  | "not contains"
  | "between"
  | "in"
  | "not in"
  | "null"
  | "not null"
  | "sql";

export interface QbTable {
  /** Unique within the query; also the SQL alias. */
  alias: string;
  table: string;
  x: number;
  y: number;
}

export interface ColRef {
  alias: string;
  column: string;
}

export interface QbJoin {
  id: string;
  /** The table on the left of the JOIN keyword is the one reached first; `type` reads from `left`'s side. */
  left: ColRef;
  right: ColRef;
  type: JoinType;
}

export interface QbColumn {
  id: string;
  /** A table column, or `*` for all of the table's columns. */
  ref?: ColRef;
  /** Free SQL expression, used instead of `ref`. */
  expr?: string;
  as: string;
  show: boolean;
  aggregate: Aggregate;
  sort: SortDir;
}

export interface QbCondition {
  id: string;
  /** How this condition joins the previous one (ignored on the first). */
  link: "AND" | "OR";
  ref?: ColRef;
  /** Free SQL expression instead of `ref` (e.g. `lower(u.name)`). */
  expr?: string;
  /** Applies to the aggregated value: goes to HAVING. */
  aggregate: Aggregate;
  op: Operator;
  value: string;
  value2: string;
}

export interface QbQuery {
  tables: QbTable[];
  joins: QbJoin[];
  columns: QbColumn[];
  conditions: QbCondition[];
  distinct: boolean;
  /** 0 = no limit. */
  limit: number;
}

export const emptyQuery = (): QbQuery => ({ tables: [], joins: [], columns: [], conditions: [], distinct: false, limit: 0 });

export const OPERATORS: { op: Operator; label: string; values: 0 | 1 | 2 }[] = [
  { op: "=", label: "is equal to", values: 1 },
  { op: "<>", label: "is different from", values: 1 },
  { op: ">", label: "is greater than", values: 1 },
  { op: ">=", label: "is greater or equal to", values: 1 },
  { op: "<", label: "is less than", values: 1 },
  { op: "<=", label: "is less or equal to", values: 1 },
  { op: "starts", label: "starts with", values: 1 },
  { op: "contains", label: "contains", values: 1 },
  { op: "ends", label: "ends with", values: 1 },
  { op: "not contains", label: "doesn't contain", values: 1 },
  { op: "between", label: "is between", values: 2 },
  { op: "in", label: "is in the list", values: 1 },
  { op: "not in", label: "isn't in the list", values: 1 },
  { op: "null", label: "is empty (NULL)", values: 0 },
  { op: "not null", label: "is not empty", values: 0 },
  { op: "sql", label: "SQL condition…", values: 1 },
];

export const AGGREGATES: Aggregate[] = ["", "COUNT", "COUNT DISTINCT", "SUM", "AVG", "MIN", "MAX"];
export const JOIN_TYPES: JoinType[] = ["INNER", "LEFT", "RIGHT", "FULL"];

let seq = 0;
export const qbId = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

// ---- identifiers -----------------------------------------------------------

const RESERVED = new Set(
  (
    "all and any as asc between by case check column constraint create cross current_date current_time current_timestamp " +
    "default delete desc distinct drop else end exists false fetch for foreign from full group having in index inner insert " +
    "intersect into is join key left like limit natural not null offset on or order outer primary references right select " +
    "set table then to true union unique update user using values when where with window"
  ).split(" "),
);

/** Quotes an identifier only when it has to be: keeps generated SQL readable. */
export function ident(kind: DbKind, name: string): string {
  const plain = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !RESERVED.has(name.toLowerCase());
  // Postgres folds unquoted names to lower case.
  if (plain && !(kind === "postgres" && name !== name.toLowerCase())) return name;
  return quoteIdent(kind, name);
}

/** u, u2, u3... from the table name; o_i for order_items. */
export function nextAlias(table: string, taken: string[]): string {
  const words = table.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  let base = words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "t").slice(0, 1);
  if (!/^[a-z_]/.test(base)) base = `t${base}`;
  if (RESERVED.has(base)) base = `${base}1`;
  const used = new Set(taken.map((t) => t.toLowerCase()));
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}${i}`)) return `${base}${i}`;
}

// ---- literals ----------------------------------------------------------------

/** A value typed in a condition: numbers stay numbers, `:name` / `?` are parameters,
 *  anything else becomes a string literal. */
export function literal(kind: DbKind, v: string): string {
  const s = v.trim();
  if (/^-?\d+(\.\d+)?$/.test(s) && !/^-?0\d/.test(s)) return s;
  if (/^(:[A-Za-z_]\w*|\?|\$\d+)$/.test(s)) return s;
  if (/^(true|false)$/i.test(s) && kind === "postgres") return s.toUpperCase();
  return stringLiteral(kind, v);
}

export function stringLiteral(kind: DbKind, v: string): string {
  let s = v.replace(/'/g, "''");
  if (kind === "mysql" || kind === "mariadb") s = s.replace(/\\/g, "\\\\");
  return `'${s}'`;
}

/** LIKE pattern: the user's % and _ are matched literally. */
function likeLiteral(kind: DbKind, v: string, before: string, after: string): { sql: string; escape: boolean } {
  const escaped = v.replace(/[\\%_]/g, (c) => `\\${c}`);
  return { sql: stringLiteral(kind, `${before}${escaped}${after}`), escape: escaped !== v };
}

/** "a, b, 'c d'" -> list items; quotes group, commas separate. */
export function splitList(v: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q: string | null = null;
  for (const c of v) {
    if (q) {
      if (c === q) q = null;
      else cur += c;
    } else if (c === "'" || c === '"') q = c;
    else if (c === "," || c === ";" || c === "\n") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// ---- SQL ---------------------------------------------------------------------

export interface BuiltSql {
  sql: string;
  /** Things that make the query wrong or surprising; shown above the SQL. */
  warnings: string[];
}

const colSql = (kind: DbKind, r: ColRef) => (r.column === "*" ? `${ident(kind, r.alias)}.*` : `${ident(kind, r.alias)}.${ident(kind, r.column)}`);

function aggregated(a: Aggregate, inner: string): string {
  if (!a) return inner;
  if (a === "COUNT DISTINCT") return `COUNT(DISTINCT ${inner})`;
  return `${a}(${inner})`;
}

export function columnExpr(kind: DbKind, c: { ref?: ColRef; expr?: string; aggregate: Aggregate }): string {
  const base = c.expr?.trim() ? c.expr.trim() : c.ref ? colSql(kind, c.ref) : "";
  if (c.aggregate === "COUNT" && c.ref?.column === "*") return "COUNT(*)";
  return aggregated(c.aggregate, base);
}

export function conditionSql(kind: DbKind, c: QbCondition): string {
  const left = columnExpr(kind, c);
  if (!left && c.op !== "sql") return "";
  const v = c.value;
  // A condition still being filled in is left out (use "SQL condition" for = '').
  const needs = OPERATORS.find((o) => o.op === c.op)?.values ?? 0;
  if ((needs >= 1 && !v.trim()) || (needs === 2 && !c.value2.trim())) return "";
  switch (c.op) {
    case "null":
      return `${left} IS NULL`;
    case "not null":
      return `${left} IS NOT NULL`;
    case "between":
      return `${left} BETWEEN ${literal(kind, v)} AND ${literal(kind, c.value2)}`;
    case "in":
    case "not in": {
      const items = splitList(v).map((x) => literal(kind, x));
      if (!items.length) return "";
      return `${left} ${c.op === "in" ? "IN" : "NOT IN"} (${items.join(", ")})`;
    }
    case "starts":
    case "contains":
    case "ends":
    case "not contains": {
      const [b, a] = c.op === "starts" ? ["", "%"] : c.op === "ends" ? ["%", ""] : ["%", "%"];
      const l = likeLiteral(kind, v, b, a);
      // MySQL already treats backslash as the LIKE escape; others need ESCAPE.
      const esc = l.escape && kind !== "mysql" && kind !== "mariadb" ? ` ESCAPE '\\'` : "";
      return `${left} ${c.op === "not contains" ? "NOT LIKE" : "LIKE"} ${l.sql}${esc}`;
    }
    case "sql":
      return left ? `${left} ${v.trim()}` : v.trim();
    default:
      return `${left} ${c.op} ${literal(kind, v)}`;
  }
}

function joinConditions(parts: { link: "AND" | "OR"; sql: string }[]): string {
  // AND binds tighter than OR, which is how people read "a AND b OR c". Wrap the OR groups for clarity.
  const groups: string[][] = [[]];
  for (const [i, p] of parts.entries()) {
    if (i > 0 && p.link === "OR") groups.push([]);
    groups[groups.length - 1].push(p.sql);
  }
  if (groups.length === 1) return groups[0].join("\n  AND ");
  return groups.map((g) => (g.length > 1 ? `(${g.join(" AND ")})` : g[0])).join("\n  OR ");
}

/** FROM clause: the first table, then every table reachable through joins, in BFS order. */
function fromClause(kind: DbKind, q: QbQuery, warnings: string[]): { sql: string; leftovers: QbJoin[] } {
  const tableSql = (t: QbTable) => (t.alias === t.table ? ident(kind, t.table) : `${ident(kind, t.table)} ${ident(kind, t.alias)}`);
  const placed = new Set<string>();
  const used = new Set<string>();
  const lines: string[] = [];
  const valid = q.joins.filter((j) => q.tables.some((t) => t.alias === j.left.alias) && q.tables.some((t) => t.alias === j.right.alias));

  for (const start of q.tables) {
    if (placed.has(start.alias)) continue;
    if (lines.length) {
      lines.push(`CROSS JOIN ${tableSql(start)}`);
      warnings.push(`${start.alias} isn't joined to the other tables: every row is combined with every row (CROSS JOIN).`);
    } else lines.push(`FROM ${tableSql(start)}`);
    placed.add(start.alias);
    const queue = [start.alias];
    while (queue.length) {
      const a = queue.shift()!;
      // Joins touching `a` that bring in a new table, grouped by that table.
      const byTable = new Map<string, QbJoin[]>();
      for (const j of valid) {
        if (used.has(j.id)) continue;
        const other = j.left.alias === a ? j.right.alias : j.right.alias === a ? j.left.alias : null;
        if (!other || placed.has(other)) continue;
        if (!byTable.has(other)) byTable.set(other, []);
        byTable.get(other)!.push(j);
      }
      for (const [other, js] of byTable) {
        const t = q.tables.find((x) => x.alias === other)!;
        // Extra joins between tables already placed (cycles) become more ON conditions.
        const extra = valid.filter((j) => !used.has(j.id) && !js.includes(j) && touches(j, other) && (placed.has(j.left.alias === other ? j.right.alias : j.left.alias)));
        const all = [...js, ...extra];
        all.forEach((j) => used.add(j.id));
        const first = js[0];
        // The type is written from the side of the table already in the FROM clause.
        const type = first.left.alias === other ? flip(first.type) : first.type;
        const on = all.map((j) => `${colSql(kind, j.left)} = ${colSql(kind, j.right)}`).join(" AND ");
        lines.push(`${type === "INNER" ? "INNER JOIN" : `${type} JOIN`} ${tableSql(t)} ON ${on}`);
        placed.add(other);
        queue.push(other);
      }
    }
  }
  // Left over: joins of a table with itself (same alias). They filter rows, so they go to WHERE.
  return { sql: lines.join("\n"), leftovers: valid.filter((j) => !used.has(j.id)) };
}

const touches = (j: QbJoin, alias: string) => j.left.alias === alias || j.right.alias === alias;
const flip = (t: JoinType): JoinType => (t === "LEFT" ? "RIGHT" : t === "RIGHT" ? "LEFT" : t);

export function buildSql(kind: DbKind, q: QbQuery): BuiltSql {
  const warnings: string[] = [];
  if (!q.tables.length) return { sql: "", warnings: ["Add a table to start."] };

  const shown = q.columns.filter((c) => c.show && (c.ref || c.expr?.trim()));
  const select = shown.map((c) => {
    const e = columnExpr(kind, c);
    return c.as.trim() ? `${e} AS ${ident(kind, c.as.trim())}` : e;
  });
  const anyAggregate = shown.some((c) => c.aggregate) || q.conditions.some((c) => c.aggregate);

  const { sql: from, leftovers } = fromClause(kind, q, warnings);

  const where = q.conditions
    .filter((c) => !c.aggregate)
    .map((c) => ({ link: c.link, sql: conditionSql(kind, c) }))
    .filter((c) => c.sql);
  for (const j of leftovers) where.push({ link: "AND", sql: `${colSql(kind, j.left)} = ${colSql(kind, j.right)}` });
  const having = q.conditions
    .filter((c) => c.aggregate)
    .map((c) => ({ link: c.link, sql: conditionSql(kind, c) }))
    .filter((c) => c.sql);

  // Every non-aggregated output column is grouped as soon as something is aggregated.
  const groupBy = anyAggregate ? shown.filter((c) => !c.aggregate).map((c) => columnExpr(kind, c)) : [];
  if (groupBy.some((g) => g.endsWith(".*"))) warnings.push("All columns (*) can't be grouped: pick the columns to group by.");

  const order = q.columns
    .filter((c) => c.sort && (c.ref || c.expr?.trim()))
    .map((c) => {
      // Sorting on an output column by its alias keeps the expression in one place.
      const e = c.show && c.as.trim() ? ident(kind, c.as.trim()) : columnExpr(kind, c);
      return `${e} ${c.sort}`;
    });

  if (kind === "mysql" || kind === "mariadb") {
    if (q.joins.some((j) => j.type === "FULL")) warnings.push("MySQL / MariaDB don't support FULL JOIN.");
  }

  let sql = `SELECT ${q.distinct ? "DISTINCT " : ""}${select.length ? select.join(",\n       ") : "*"}\n${from}`;
  if (where.length) sql += `\nWHERE ${joinConditions(where)}`;
  if (groupBy.length) sql += `\nGROUP BY ${groupBy.join(", ")}`;
  if (having.length) sql += `\nHAVING ${joinConditions(having)}`;
  if (order.length) sql += `\nORDER BY ${order.join(", ")}`;
  if (q.limit > 0) sql += `\nLIMIT ${Math.floor(q.limit)}`;
  return { sql, warnings };
}

// ---- editing helpers --------------------------------------------------------

/** Adds a table and joins it, through the schema's foreign keys, to the tables already there. */
export function addTable(q: QbQuery, table: string, fks: ForeignKey[], at: { x: number; y: number }): QbQuery {
  const alias = nextAlias(table, q.tables.map((t) => t.alias));
  const joins = [...q.joins];
  for (const other of q.tables) {
    for (const f of fks) {
      if (f.columns.length !== 1) continue;
      const refCol = f.refColumns[0];
      if (!refCol) continue;
      // The new table points at one already there, or the other way round.
      if (f.table === table && f.refTable === other.table)
        joins.push({ id: qbId("j"), left: { alias: other.alias, column: refCol }, right: { alias, column: f.columns[0] }, type: "INNER" });
      else if (f.table === other.table && f.refTable === table && table !== other.table)
        joins.push({ id: qbId("j"), left: { alias: other.alias, column: f.columns[0] }, right: { alias, column: refCol }, type: "INNER" });
    }
  }
  // Only one automatic join per table pair: the first foreign key wins, others would over-constrain.
  const seen = new Set<string>();
  const deduped = joins.filter((j) => {
    if (q.joins.includes(j)) return true;
    const k = [j.left.alias, j.right.alias].sort().join("|");
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { ...q, tables: [...q.tables, { alias, table, ...at }], joins: deduped };
}

export function removeTable(q: QbQuery, alias: string): QbQuery {
  const keep = (r?: ColRef) => !r || r.alias !== alias;
  return {
    ...q,
    tables: q.tables.filter((t) => t.alias !== alias),
    joins: q.joins.filter((j) => j.left.alias !== alias && j.right.alias !== alias),
    columns: q.columns.filter((c) => keep(c.ref)),
    conditions: q.conditions.filter((c) => keep(c.ref)),
  };
}

export function toggleColumn(q: QbQuery, ref: ColRef): QbQuery {
  const i = q.columns.findIndex((c) => c.ref && c.ref.alias === ref.alias && c.ref.column === ref.column);
  if (i >= 0) return { ...q, columns: q.columns.filter((_, k) => k !== i) };
  return { ...q, columns: [...q.columns, newColumn(ref)] };
}

export const newColumn = (ref?: ColRef, expr?: string): QbColumn => ({ id: qbId("c"), ref, expr, as: "", show: true, aggregate: "", sort: "" });

export const newCondition = (ref?: ColRef): QbCondition => ({ id: qbId("w"), link: "AND", ref, aggregate: "", op: "=", value: "", value2: "" });

export function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}
