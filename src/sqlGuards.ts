import { splitStatements } from "./sql";
import { tokenize, type Dialect, type Token } from "./sqlContext";

/** Statements that are asked about before they run: a `DELETE` or `UPDATE` without a `WHERE` (on
 *  every row), `TRUNCATE` and `DROP`. Read from the tokens, so comments, strings and quoted names
 *  don't fool it; the `WHERE` must be the statement's own (not a subquery's). Data-modifying
 *  CTEs (`WITH d AS (DELETE FROM t RETURNING *) ...`) and `EXPLAIN ANALYZE` (which runs the
 *  statement) are checked too. */

export type DangerKind = "delete" | "update" | "truncate" | "drop";

export interface Danger {
  kind: DangerKind;
  /** Offsets of the statement in the script. */
  start: number;
  end: number;
}

const GUARD_KEY = "rustgrip.guards.off";

/** The preference: ask before such statements (the default). */
export function guardsEnabled(): boolean {
  try {
    return localStorage.getItem(GUARD_KEY) !== "1";
  } catch {
    return true;
  }
}

export function setGuardsEnabled(on: boolean) {
  try {
    if (on) localStorage.removeItem(GUARD_KEY);
    else localStorage.setItem(GUARD_KEY, "1");
  } catch {
    /* no storage */
  }
}

const upper = (t: Token | undefined) => (t && t.type === "word" ? t.text.toUpperCase() : "");
const isP = (t: Token | undefined, p: string) => !!t && t.type === "punct" && t.text === p;

/** Index of the `)` closing the `(` at `i` (or the end). */
function closing(tokens: Token[], i: number, end: number): number {
  let depth = 0;
  for (let j = i; j < end; j++) {
    if (isP(tokens[j], "(")) depth++;
    else if (isP(tokens[j], ")") && --depth === 0) return j;
  }
  return end;
}

/** What's dangerous in the statement (or CTE body) `tokens[from, to)`. */
function check(tokens: Token[], from: number, to: number, out: DangerKind[]) {
  let i = from;
  // A parenthesized query: `(DELETE ...)` doesn't exist, but `(SELECT ...)` / `(WITH ...)` do.
  while (i < to && isP(tokens[i], "(")) i++;
  if (upper(tokens[i]) === "WITH") {
    i++;
    if (upper(tokens[i]) === "RECURSIVE") i++;
    while (i < to) {
      i++; // the CTE's name
      if (isP(tokens[i], "(")) i = closing(tokens, i, to) + 1; // its column list
      if (upper(tokens[i]) !== "AS") return;
      i++;
      while (upper(tokens[i]) === "NOT" || upper(tokens[i]) === "MATERIALIZED") i++;
      if (!isP(tokens[i], "(")) return;
      const close = closing(tokens, i, to);
      check(tokens, i + 1, close, out);
      i = close + 1;
      // SEARCH / CYCLE clauses (Postgres 14+) come before the next `,`.
      while (i < to && !isP(tokens[i], ",") && !["SELECT", "INSERT", "UPDATE", "DELETE", "MERGE", "VALUES", "TABLE"].includes(upper(tokens[i]))) {
        i = isP(tokens[i], "(") ? closing(tokens, i, to) + 1 : i + 1;
      }
      if (!isP(tokens[i], ",")) break;
      i++;
    }
  }
  const head = upper(tokens[i]);
  if (head === "EXPLAIN") {
    // EXPLAIN ANALYZE (Postgres, MySQL), ANALYZE (MariaDB) run the statement.
    let j = i + 1;
    let analyze = false;
    for (; j < to; j++) {
      const u = upper(tokens[j]);
      if (u === "ANALYZE" || u === "ANALYSE") analyze = true;
      else if (isP(tokens[j], "(")) {
        const close = closing(tokens, j, to);
        if (tokens.slice(j, close).some((t) => ["ANALYZE", "ANALYSE"].includes(upper(t)))) analyze = true;
        j = close;
      } else if (["SELECT", "INSERT", "UPDATE", "DELETE", "WITH", "REPLACE", "MERGE"].includes(u)) break;
    }
    if (analyze) check(tokens, j, to, out);
    return;
  }
  if (head === "ANALYZE" && ["SELECT", "UPDATE", "DELETE", "INSERT", "WITH"].includes(upper(tokens[i + 1]))) return check(tokens, i + 1, to, out);
  if (head === "TRUNCATE") return void out.push("truncate");
  if (head === "DROP") return void out.push("drop");
  if (head !== "DELETE" && head !== "UPDATE") return;
  let depth = 0;
  for (let j = i + 1; j < to; j++) {
    const t = tokens[j];
    if (isP(t, "(")) depth++;
    else if (isP(t, ")")) depth--;
    else if (depth === 0 && upper(t) === "WHERE") return;
  }
  out.push(head === "DELETE" ? "delete" : "update");
}

/** The dangerous statements of a script, each once (its first danger). */
export function findDangers(sql: string, dialect: Dialect): Danger[] {
  const out: Danger[] = [];
  for (const s of splitStatements(sql)) {
    const tokens = tokenize(sql, dialect, s.start, s.end).filter((t) => t.type !== "comment");
    const kinds: DangerKind[] = [];
    check(tokens, 0, tokens.length, kinds);
    if (kinds.length) out.push({ kind: kinds[0], start: s.start, end: s.end });
  }
  return out;
}
