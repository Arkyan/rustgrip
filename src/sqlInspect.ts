import { splitStatements } from "./sql";
import { analyze, isReserved, tokenize, type Dialect, type SqlContext, type TableRef, type Token } from "./sqlContext";
import { findRef, resolveTable, type ColumnLike, type Need, type SchemaLookup } from "./sqlCompletion";
import { sqlFunctions } from "./sqlFunctions";

/** Inspections of the console's SQL before it runs, like DataGrip's: unknown tables, and unknown
 *  columns of known tables. Read with the completion's analysis (sqlContext.ts) on the schema
 *  cache. It only reports what it is sure of: nothing while the schema isn't loaded, nothing for
 *  CTEs, aliases, subqueries, table functions, schemas that aren't loaded, tables created by the
 *  script, or after a `USE` / `SET search_path` that changes where names are looked up. */

export interface Problem {
  /** Offsets in the script. */
  start: number;
  end: number;
  kind: "table" | "column";
  name: string;
  /** For a column: the table it was looked for in (one table in scope, or the qualifier). */
  table?: string;
}

/** Words read as a column name by the analysis that are keywords or built-ins in expressions. */
const NOT_COLUMNS = new Set(
  (
    "ARRAY ROW INTERVAL DATE TIME TIMESTAMP TIMESTAMPTZ YEAR MONTH DAY HOUR MINUTE SECOND WEEK QUARTER MICROSECOND MILLISECOND " +
    "EPOCH DOW DOY ISODOW ISOYEAR CENTURY DECADE MILLENNIUM TIMEZONE TIMEZONE_HOUR TIMEZONE_MINUTE YEAR_MONTH DAY_HOUR DAY_MINUTE " +
    "DAY_SECOND HOUR_MINUTE HOUR_SECOND MINUTE_SECOND CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP LOCALTIME LOCALTIMESTAMP " +
    "CURRENT_USER SESSION_USER SYSTEM_USER USER CURRENT_ROLE CURRENT_SCHEMA CURRENT_CATALOG UTC_DATE UTC_TIME UTC_TIMESTAMP SYSDATE " +
    "UNKNOWN COLLATE LEADING TRAILING BOTH SEPARATOR PRECEDING FOLLOWING UNBOUNDED CURRENT ROWS RANGE GROUPS EXCLUDE TIES OTHERS " +
    "NO FILTER WITHIN ESCAPE SIMILAR OVERLAPS AT ZONE DIV MOD XOR REGEXP RLIKE GLOB MATCH AGAINST BOOLEAN MODE NATURAL LANGUAGE " +
    "QUERY EXPANSION BINARY SIGNED UNSIGNED CHAR CHARACTER VARCHAR INTEGER INT BIGINT SMALLINT DECIMAL NUMERIC REAL FLOAT DOUBLE " +
    "PRECISION TEXT BLOB JSON JSONB UUID BYTEA BOOL DATETIME FIRST LAST NEXT PRIOR ABSOLUTE RELATIVE ANY SOME SYMMETRIC " +
    "ASYMMETRIC OF NOWAIT SKIP LOCKED SHARE MATERIALIZED RECURSIVE ORDINALITY LOCAL GLOBAL TEMPORARY TEMP VARIADIC " +
    "ROWID OID _ROWID_ CTID XMIN XMAX CMIN CMAX TABLEOID EXCLUDED NEW OLD DUAL ROWNUM LEVEL"
  ).split(" "),
);

const eqCi = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Does `written` (quoted or not) name `actual`, by the dialect's rules? Postgres folds unquoted
 *  names to lower case and compares exactly; MySQL / MariaDB and SQLite ignore case (MySQL table
 *  names may be case-sensitive on the server: compared without case, to stay on the safe side). */
export function sameName(dialect: Dialect, written: string, quoted: boolean, actual: string): boolean {
  if (dialect !== "postgres") return eqCi(written, actual);
  return quoted ? written === actual : written.toLowerCase() === actual;
}

const upper = (t: Token | undefined) => (t && t.type === "word" ? t.text.toUpperCase() : "");
const isP = (t: Token | undefined, p: string) => !!t && t.type === "punct" && t.text === p;

/** First keyword of a statement (after opening parentheses). */
function head(tokens: Token[]): string {
  let i = 0;
  while (isP(tokens[i], "(")) i++;
  return upper(tokens[i]);
}

/** Names the script creates (tables, views, temp tables...): their tables and columns aren't checked. */
function createdNames(tokens: Token[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const u = upper(tokens[i]);
    if (u === "CREATE") {
      let j = i + 1;
      while (["OR", "REPLACE", "TEMP", "TEMPORARY", "UNLOGGED", "GLOBAL", "LOCAL", "MATERIALIZED", "VIRTUAL", "RECURSIVE"].includes(upper(tokens[j]))) j++;
      if (!["TABLE", "VIEW"].includes(upper(tokens[j]))) continue;
      j++;
      if (upper(tokens[j]) === "IF") j += 3; // IF NOT EXISTS
      while (isP(tokens[j + 1], ".")) j += 2;
      if (tokens[j] && (tokens[j].type === "word" || tokens[j].type === "ident")) out.push(tokens[j].value.toLowerCase());
    } else if (u === "RENAME" && upper(tokens[i + 1]) === "TO") {
      const t = tokens[i + 2];
      if (t && (t.type === "word" || t.type === "ident")) out.push(t.value.toLowerCase());
    } else if (u === "INTO" && upper(tokens[i - 1]) !== "INSERT" && upper(tokens[i - 1]) !== "REPLACE" && upper(tokens[i - 1]) !== "IGNORE") {
      // SELECT ... INTO new_table (Postgres), INTO @var / OUTFILE (MySQL)
      const t = tokens[i + 1];
      if (t && (t.type === "word" || t.type === "ident")) out.push(t.value.toLowerCase());
    }
  }
  return out;
}

/** Aliases given in a statement (`AS x`, `expr x`): an unknown name that is one of them is skipped. */
function aliasNames(tokens: Token[]): Set<string> {
  const out = new Set<string>();
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== "word" && t.type !== "ident") continue;
    if (t.type === "word" && isReserved(t.text)) continue;
    const prev = tokens[i - 1];
    const implicit =
      prev.type === "ident" || prev.type === "number" || prev.type === "string" || isP(prev, ")") || (prev.type === "word" && !isReserved(prev.text));
    if (upper(prev) === "AS" || implicit) out.add(t.value.toLowerCase());
  }
  return out;
}

const TABLE_CLAUSES = new Set(["from", "join", "update"]);
const CHECKED_STATEMENTS = new Set(["SELECT", "WITH", "INSERT", "UPDATE", "DELETE", "REPLACE"]);
const MAX_STATEMENT_TOKENS = 4000;
const MAX_STATEMENTS = 400;

/** The problems of a script. What the schema cache lacks to say more is added to `missing`. */
export function inspect(sql: string, dialect: Dialect, lookup: SchemaLookup, missing: Need[]): Problem[] {
  const problems: Problem[] = [];
  const spans = splitStatements(sql).slice(0, MAX_STATEMENTS);
  const words = new Set(sqlFunctions(dialect).map((f) => f[0].toUpperCase()));
  // Every statement's tokens first: what the script creates counts wherever it is.
  const all = spans.map((s) => tokenize(sql, dialect, s.start, s.end).filter((t) => t.type !== "comment"));
  const created = new Set(all.flatMap(createdNames));
  /** Unqualified tables are looked up somewhere else after `USE db` / `SET search_path`. */
  let moved = false;

  spans.forEach((span, si) => {
    const tokens = all[si];
    const kind = head(tokens);
    if (kind === "USE" || (kind === "SET" && ["SEARCH_PATH", "SCHEMA"].includes(upper(tokens[1]))) || kind === "ATTACH") moved = true;
    if (!CHECKED_STATEMENTS.has(kind) || tokens.length > MAX_STATEMENT_TOKENS) return;
    const text = sql.slice(span.start, span.end);
    const aliases = aliasNames(tokens);
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.type !== "word" && t.type !== "ident") continue;
      if (t.open || (t.type === "word" && isReserved(t.text))) continue;
      const next = tokens[i + 1];
      const prev = tokens[i - 1];
      // A qualifier (`schema.`, `alias.`), a function call, a typed literal (DATE '...').
      if (isP(next, ".") || next?.type === "string") continue;
      if (isP(next, "(")) {
        // INSERT INTO t (cols): the table, not a function.
        let j = i - 1;
        while (isP(tokens[j], ".") && tokens[j - 1] && tokens[j - 1].type !== "punct") j -= 2;
        if (upper(tokens[j]) !== "INTO") continue;
      }
      // A parameter or variable (`:id`, `@v`, `$x`), a field of a composite value (`(x).f`).
      if (prev && prev.end === t.start && prev.type === "op" && [":", "@", "$"].includes(prev.text)) continue;
      if (isP(prev, ".") && !(tokens[i - 2] && (tokens[i - 2].type === "word" || tokens[i - 2].type === "ident") && tokens[i - 2].end === prev.start)) continue;
      const ctx = analyze(text, t.end - span.start, dialect);
      const quoted = t.type === "ident";
      const at = { start: t.start, end: t.end };
      if (ctx.expect === "table") {
        const intoInsert = ctx.clause === "into" && (kind === "INSERT" || kind === "REPLACE");
        if (!TABLE_CLAUSES.has(ctx.clause) && !intoInsert) continue;
        if (unknownTable(ctx, t.value, quoted, lookup, missing, created, moved)) problems.push({ ...at, kind: "table", name: t.value });
      } else if (ctx.expect === "column" && !ctx.afterOperand && ctx.clause !== "values") {
        if (t.type === "word" && (NOT_COLUMNS.has(t.text.toUpperCase()) || words.has(t.text.toUpperCase()))) continue;
        // MySQL: CONVERT(x USING utf8mb4)
        if (upper(prev) === "USING" && isP(next, ")") && ctx.clause !== "using") continue;
        const table = unknownColumn(ctx, t.value, quoted, lookup, missing, created, aliases);
        if (table !== null) problems.push({ ...at, kind: "column", name: t.value, table: table || undefined });
      }
    }
  });
  return problems;
}

function tablesOf(lookup: SchemaLookup, ns: string, missing: Need[]) {
  const list = lookup.tables(ns);
  if (!list) missing.push({ what: "tables", ns });
  return list;
}

/** Is this table name certainly unknown? */
function unknownTable(ctx: SqlContext, name: string, quoted: boolean, lookup: SchemaLookup, missing: Need[], created: Set<string>, moved: boolean): boolean {
  const d = ctx.dialect;
  if (ctx.qualifier.length > 1 || created.has(name.toLowerCase())) return false;
  if (ctx.ctes.some((c) => sameName(d, name, quoted, c.name) || eqCi(c.name, name))) return false;
  let namespaces: string[];
  if (ctx.qualifier.length === 1) {
    const ns = lookup.namespaces.find((n) => n === ctx.qualifier[0]) ?? lookup.namespaces.find((n) => eqCi(n, ctx.qualifier[0]));
    // A schema (or database) that isn't listed: nothing known about it (temp, attached, system...).
    if (!ns) return false;
    namespaces = [ns];
  } else {
    if (moved) return false;
    const low = name.toLowerCase();
    if (d === "sqlite" && low.startsWith("sqlite_")) return false;
    if (d === "postgres" && (low.startsWith("pg_") || low === "information_schema")) return false;
    if (d === "mysql" && low === "dual") return false;
    // Postgres looks along the search_path: any schema of the database may hold it.
    if (d === "postgres") namespaces = lookup.namespaces.slice(0, 40);
    else namespaces = lookup.namespace ? [lookup.namespace] : [];
  }
  if (!namespaces.length) return false;
  let loaded = true;
  for (const ns of namespaces) {
    const list = tablesOf(lookup, ns, missing);
    if (!list) loaded = false;
    else if (list.some((tb) => sameName(d, name, quoted, tb.name))) return false;
  }
  return loaded;
}

/** The columns of a table reference, or undefined when they can't be known for sure. */
function refColumns(ref: TableRef, lookup: SchemaLookup, missing: Need[], created: Set<string>): ColumnLike[] | undefined {
  if (ref.kind !== "table") return ref.columns?.map((name) => ({ name }));
  if (created.has(ref.name.toLowerCase())) return undefined;
  const ns = ref.schema ? (lookup.namespaces.find((n) => n === ref.schema) ?? lookup.namespaces.find((n) => eqCi(n, ref.schema!))) : null;
  if (ref.schema && !ns) return undefined;
  const tb = resolveTable(lookup, ns ?? null, ref.name, missing);
  if (!tb) return undefined;
  const cols = lookup.columns(tb.ns, tb.name);
  if (!cols && tb.ns) missing.push({ what: "columns", ns: tb.ns, table: tb.name });
  return cols;
}

/** null: known (or can't tell); else the table it was looked for in ("" for several). */
function unknownColumn(
  ctx: SqlContext,
  name: string,
  quoted: boolean,
  lookup: SchemaLookup,
  missing: Need[],
  created: Set<string>,
  aliases: Set<string>,
): string | null {
  const d = ctx.dialect;
  if (ctx.qualifier.length > 1) return null;
  if (ctx.qualifier.length === 1) {
    const ref = findRef(ctx, ctx.qualifier[0]);
    if (!ref) return null;
    const cols = refColumns(ref, lookup, missing, created);
    if (!cols) return null;
    return cols.some((c) => sameName(d, name, quoted, c.name)) ? null : ref.kind === "table" ? ref.name : ref.label || ref.name;
  }
  const refs = [...new Set([...ctx.scope, ...ctx.outer])];
  if (!refs.length) return null;
  if (aliases.has(name.toLowerCase()) || ctx.aliases.some((a) => eqCi(a, name))) return null;
  for (const r of refs) {
    const cols = refColumns(r, lookup, missing, created);
    if (!cols) return null;
    if (cols.some((c) => sameName(d, name, quoted, c.name))) return null;
  }
  return refs.length === 1 ? refs[0].name : "";
}
