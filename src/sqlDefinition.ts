import { analyze, tokenize, type Dialect, type TableRef, type Token } from "./sqlContext";
import { findRef, resolveTable, type Need, type SchemaLookup } from "./sqlCompletion";

/** Go to definition in the SQL editor (Ctrl+click, Ctrl+B): what the name under the cursor is.
 *  A table opens its tab, a column its table's Structure tab; an alias, a CTE or a subquery
 *  jumps to where the statement defines it. */
export type Definition =
  | { kind: "table"; ns: string | null; table: string }
  | { kind: "column"; ns: string | null; table: string; column: string }
  /** Offsets in the script. */
  | { kind: "local"; start: number; end: number };

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isName = (t: Token | undefined): t is Token => !!t && (t.type === "word" || t.type === "ident");

/** The first name token of the statement after `from` that is `name`. */
function nameToken(tokens: Token[], name: string, from = -1): Token | undefined {
  return tokens.find((t) => t.start > from && isName(t) && eq(t.value, name));
}

/** A table of the cache by name: in the schema given, else the console's, else (Postgres) any. */
function table(lookup: SchemaLookup, dialect: Dialect, schema: string | undefined, name: string, missing: Need[]): { ns: string | null; name: string } | null {
  const ns = schema ? (lookup.namespaces.find((n) => n === schema) ?? lookup.namespaces.find((n) => eq(n, schema)) ?? schema) : null;
  const found = resolveTable(lookup, ns, name, missing);
  if (found || schema || dialect !== "postgres") return found;
  for (const other of lookup.namespaces) {
    if (other === lookup.namespace) continue;
    const hit = resolveTable(lookup, other, name, missing);
    if (hit) return hit;
  }
  return null;
}

function local(t: Token | undefined): Definition | null {
  return t ? { kind: "local", start: t.start, end: t.end } : null;
}

/** Where a table reference of the statement is defined: its alias, CTE or subquery, else its table. */
function refDefinition(ref: TableRef, name: string, tokens: Token[], ctes: TableRef[], lookup: SchemaLookup, dialect: Dialect, missing: Need[]): Definition | null {
  if (ref.alias && eq(ref.alias, name)) return local(nameToken(tokens, ref.alias, ref.start));
  if (ref.kind === "cte") return local(nameToken(tokens, ref.name));
  if (ref.kind === "subquery") return { kind: "local", start: ref.start, end: ref.start + 1 };
  if (ctes.some((c) => eq(c.name, ref.name)) && !ref.schema) return local(nameToken(tokens, ref.name));
  const tb = table(lookup, dialect, ref.schema, ref.name, missing);
  return tb?.ns ? { kind: "table", ns: tb.ns, table: tb.name } : null;
}

/** What the name ending at or containing `offset` refers to. */
export function definitionAt(sql: string, offset: number, dialect: Dialect, lookup: SchemaLookup, missing: Need[]): Definition | null {
  const ctx = analyze(sql, offset, dialect);
  if (ctx.inString || ctx.inComment) return null;
  const tokens = tokenize(sql, dialect, ctx.statement.start, ctx.statement.end).filter((t) => t.type !== "comment");
  const i = tokens.findIndex((t) => t.start < offset && offset <= t.end);
  const tok = tokens[i];
  if (!isName(tok)) return null;
  const name = tok.value;
  const next = tokens[i + 1];

  // `name.`: an alias, table or CTE qualifying a column.
  if (next && next.type === "punct" && next.text === "." && next.start === tok.end) {
    if (ctx.qualifier.length) return null; // schema.table.column: the table part
    const ref = findRef(ctx, name);
    if (ref) return refDefinition(ref, name, tokens, ctx.ctes, lookup, dialect, missing);
    return null;
  }

  if (ctx.expect === "table") {
    if (!ctx.qualifier.length) {
      const cte = ctx.ctes.find((c) => eq(c.name, name));
      if (cte) return local(nameToken(tokens, cte.name));
    }
    if (ctx.qualifier.length > 1) return null;
    const tb = table(lookup, dialect, ctx.qualifier[0], name, missing);
    return tb?.ns ? { kind: "table", ns: tb.ns, table: tb.name } : null;
  }

  // A column (or an alias / CTE name written alone).
  if (ctx.qualifier.length === 1) {
    const ref = findRef(ctx, ctx.qualifier[0]);
    if (!ref) return null;
    if (ref.kind !== "table" || ctx.ctes.some((c) => eq(c.name, ref.name) && !ref.schema)) {
      return ref.kind === "subquery" ? { kind: "local", start: ref.start, end: ref.start + 1 } : local(nameToken(tokens, ref.kind === "cte" ? ref.name : ref.alias ?? ref.name));
    }
    const tb = table(lookup, dialect, ref.schema, ref.name, missing);
    return tb?.ns ? { kind: "column", ns: tb.ns, table: tb.name, column: name } : null;
  }
  if (ctx.qualifier.length > 1) return null;
  const refs = [...new Set([...ctx.scope, ...ctx.outer])];
  // An alias where it's used alone (`FROM users u ... u` in some dialect functions): its definition.
  const aliased = refs.find((r) => r.alias && eq(r.alias, name));
  if (aliased && aliased.start < tok.start && nameToken(tokens, aliased.alias!, aliased.start) !== tok) return refDefinition(aliased, name, tokens, ctx.ctes, lookup, dialect, missing);
  if (ctx.expect !== "column" && ctx.expect !== "other") return null;
  for (const r of refs) {
    if (r.kind !== "table" || ctx.ctes.some((c) => eq(c.name, r.name) && !r.schema)) {
      if (r.columns?.some((c) => eq(c, name))) return r.kind === "subquery" ? { kind: "local", start: r.start, end: r.start + 1 } : local(nameToken(tokens, r.name));
      continue;
    }
    const tb = table(lookup, dialect, r.schema, r.name, missing);
    if (!tb?.ns) continue;
    const cols = lookup.columns(tb.ns, tb.name);
    if (!cols) {
      missing.push({ what: "columns", ns: tb.ns, table: tb.name });
      continue;
    }
    const col = cols.find((c) => c.name === name) ?? cols.find((c) => eq(c.name, name));
    if (col) return { kind: "column", ns: tb.ns, table: tb.name, column: col.name };
  }
  return null;
}
