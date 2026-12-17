import type { Span } from "./sql";
import { tokenize, type Dialect } from "./sqlContext";

/** Query parameters of a console statement, DataGrip-style: found before running, filled in a
 *  dialog, then sent to the backend as real bind parameters (never pasted into the SQL).
 *
 *  What counts as a parameter, by dialect:
 *  - `:name` everywhere (SQLite's own syntax; a common client convention elsewhere). Not `::type`
 *    casts, `:=`, or array slices (`a[lo:hi]`, Postgres).
 *  - `@name` on SQLite only: on MySQL / MariaDB it's a user variable (`SET @n = 1`), on Postgres
 *    an operator (`@>`, `@@`).
 *  - `?` on MySQL, MariaDB and SQLite (`?NNN` too on SQLite). Never on Postgres, where `?`, `?|`
 *    and `?&` are jsonb operators.
 *  - `$1`, `$2`... on Postgres.
 *  Nothing inside strings, comments, quoted names or `$$` bodies. */

export type ParamKind = "named" | "positional" | "numbered";

export interface ParamRef {
  /** Identifies the value: `:id`, `@id`, `$1`, `?1` (the first `?` of the script), `?3` (SQLite `?3`). */
  key: string;
  kind: ParamKind;
  /** Offsets in the text given (the placeholder as written). */
  start: number;
  end: number;
}

const BEFORE_NAMED = /[\w$\])"`'.:@]/;

/** The parameters of `sql`, in order. `?` placeholders are numbered from `firstPositional`. */
export function findParams(sql: string, dialect: Dialect, firstPositional = 1): ParamRef[] {
  const out: ParamRef[] = [];
  const tokens = tokenize(sql, dialect);
  let brackets = 0;
  let positional = firstPositional;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== "op") continue;
    const next = tokens[i + 1];
    const adjacent = !!next && next.start === t.end;
    if (t.text === "[") brackets++;
    else if (t.text === "]") brackets = Math.max(0, brackets - 1);
    else if (t.text === ":" || (t.text === "@" && dialect === "sqlite")) {
      if (!adjacent || next.type !== "word") continue;
      if (t.text === ":" && brackets > 0 && dialect === "postgres") continue; // a[lo:hi]
      const before = sql[t.start - 1] ?? "";
      if (BEFORE_NAMED.test(before)) continue; // x::int, label:, @@var
      out.push({ key: t.text + next.text, kind: "named", start: t.start, end: next.end });
      i++;
    } else if (t.text === "?" && dialect !== "postgres") {
      if (dialect === "sqlite" && adjacent && next.type === "number" && /^\d+$/.test(next.text)) {
        out.push({ key: "?" + Number(next.text), kind: "numbered", start: t.start, end: next.end });
        i++;
      } else {
        out.push({ key: "?" + positional++, kind: "positional", start: t.start, end: t.end });
      }
    } else if (t.text === "$" && dialect === "postgres" && adjacent && next.type === "number" && /^\d+$/.test(next.text)) {
      const before = sql[t.start - 1] ?? "";
      if (/[\w$]/.test(before)) continue;
      out.push({ key: "$" + Number(next.text), kind: "numbered", start: t.start, end: next.end });
      i++;
    }
  }
  return out;
}

/** `PREPARE p(int) AS ... $1` and routine bodies (`CREATE FUNCTION ... BEGIN ATOMIC ... $1`): their
 *  placeholders are their own parameters, not the console's. */
function definesParams(text: string, dialect: Dialect): boolean {
  const words = tokenize(text, dialect, 0, Math.min(text.length, 400))
    .filter((t) => t.type === "word")
    .slice(0, 6)
    .map((t) => t.text.toUpperCase());
  if (words[0] === "PREPARE") return true;
  if (words[0] !== "CREATE") return false;
  return words.slice(1).some((w) => ["FUNCTION", "PROCEDURE", "TRIGGER", "RULE"].includes(w));
}

/** The statements of a script, as the database reads them: strings, comments and quoted names
 *  of the dialect (`#` comments and backslash escapes on MySQL only, `E'...'` and `$$` bodies on
 *  Postgres), and the `;` inside a compound body kept in it: `CREATE TRIGGER ... BEGIN ... END`
 *  (SQLite, MySQL), `BEGIN ... END` blocks of MySQL routines (with their `CASE ... END CASE`),
 *  `BEGIN ATOMIC ... END` (Postgres), parentheses. A `BEGIN` opening a statement is a transaction.
 *  With parameters, each statement runs on its own: a cut in the wrong place would break it. */
export function splitScript(sql: string, dialect: Dialect): Span[] {
  const spans: Span[] = [];
  const tokens = tokenize(sql, dialect);
  const word = (i: number) => (tokens[i]?.type === "word" ? tokens[i].text.toUpperCase() : "");
  let start = 0;
  let code = false;
  let first = "";
  let blocks = 0;
  let parens = 0;
  const push = (end: number) => {
    let s = start;
    let e = end;
    while (s < e && /\s/.test(sql[s])) s++;
    while (e > s && /\s/.test(sql[e - 1])) e--;
    if (code && e > s) spans.push({ start: s, end: e });
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "comment") continue;
    if (t.type === "punct" && t.text === ";" && blocks === 0 && parens === 0) {
      push(t.start);
      start = t.end;
      code = false;
      first = "";
      continue;
    }
    code = true;
    if (t.type === "punct") {
      if (t.text === "(") parens++;
      else if (t.text === ")") parens = Math.max(0, parens - 1);
      continue;
    }
    const w = word(i);
    if (!w || tokens[i - 1]?.text === ".") continue; // new.end: a column
    if (!first) {
      first = w;
      continue;
    }
    if (blocks > 0) {
      if (w === "BEGIN" || w === "CASE") blocks++;
      else if (w === "END") {
        const next = word(i + 1);
        // END IF / LOOP / WHILE / REPEAT close what wasn't counted; END CASE closes a CASE.
        if (["IF", "LOOP", "WHILE", "REPEAT"].includes(next)) i++;
        else {
          blocks--;
          if (next === "CASE") i++;
        }
      }
    } else if (w === "BEGIN" && first === "CREATE" && (dialect !== "postgres" || word(i + 1) === "ATOMIC")) {
      blocks = 1;
    }
  }
  push(sql.length);
  return spans;
}

export interface StatementParams {
  start: number;
  end: number;
  /** Offsets relative to the whole script. */
  refs: ParamRef[];
}

/** The statements of a script with their parameters, and every parameter once, in order. */
export function scriptParams(sql: string, dialect: Dialect): { statements: StatementParams[]; keys: string[] } {
  const statements: StatementParams[] = [];
  const keys: string[] = [];
  let positional = 1;
  for (const s of splitScript(sql, dialect)) {
    const text = sql.slice(s.start, s.end);
    const refs = definesParams(text, dialect) ? [] : findParams(text, dialect, positional).map((r) => ({ ...r, start: r.start + s.start, end: r.end + s.start }));
    positional += refs.filter((r) => r.kind === "positional").length;
    for (const r of refs) if (!keys.includes(r.key)) keys.push(r.key);
    statements.push({ start: s.start, end: s.end, refs });
  }
  return { statements, keys };
}

/** One statement for the backend: `parts` joined by the placeholders (`slots[i]` is the 1-based
 *  index in `values` of the placeholder after `parts[i]`). The backend writes the placeholders
 *  in its dialect's form (`?` or `$n`) and binds the values (text, or NULL). */
export interface BoundStatement {
  parts: string[];
  slots: number[];
  values: (string | null)[];
}

/** The script's statements with their values, for `execute`. */
export function bindScript(sql: string, statements: StatementParams[], values: Record<string, string | null>): BoundStatement[] {
  return statements.map((s) => {
    const parts: string[] = [];
    const slots: number[] = [];
    const own: string[] = [];
    let at = s.start;
    for (const r of s.refs) {
      parts.push(sql.slice(at, r.start));
      let k = own.indexOf(r.key);
      if (k < 0) k = own.push(r.key) - 1;
      slots.push(k + 1);
      at = r.end;
    }
    parts.push(sql.slice(at, s.end));
    return { parts, slots, values: own.map((key) => values[key] ?? null) };
  });
}
