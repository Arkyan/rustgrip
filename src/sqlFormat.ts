import { formatDialect, mariadb, mysql, postgresql, sqlite, type DialectOptions, type FormatOptionsWithDialect } from "sql-formatter";
import { tokenize, type Dialect, type Token } from "./sqlContext";
import type { KeywordCase } from "./formatPrefs";

/** SQL formatting for the console (Format button, Shift+Alt+F, command palette), on top of
 *  `sql-formatter`. A formatter that breaks SQL is worse than none, so every result is checked
 *  against the input with our own tokenizer (`sameSql`): if anything other than whitespace (and
 *  keyword case, when asked) differs, the text is left as it was and the reason is reported. */

export type FormatDialect = "mysql" | "mariadb" | "postgres" | "sqlite";

export interface FormatSettings {
  keywordCase: KeywordCase;
  /** Spaces per indentation level. */
  indent: number;
  /** Line number of the text's first line in the editor, for the line in a parse error. */
  firstLine?: number;
}

export type FormatResult = { ok: true; text: string } | { ok: false; reason: string; detail?: string };

const DIALECTS: Record<FormatDialect, DialectOptions> = { mysql, mariadb, postgres: postgresql, sqlite };

/** Bind parameters each dialect may hold: `?`, `$1`, `:name`, `@name`… (sql-formatter refuses unknown ones). */
const PARAMS: Record<FormatDialect, FormatOptionsWithDialect["paramTypes"]> = {
  mysql: { positional: true, named: [":"] },
  mariadb: { positional: true, named: [":"] },
  // No positional `?` on Postgres: with it, sql-formatter splits the JSON operators `?|` / `?&`.
  postgres: { numbered: ["$"], named: [":"] },
  // sql-formatter's SQLite default: ?, ?1, :name, @name, $name.
  sqlite: undefined,
};

/** Our tokenizer's dialect (MariaDB lexes like MySQL). */
const lexer = (d: FormatDialect): Dialect => (d === "mariadb" ? "mysql" : d);

/** Why a script is left alone. The `reason` is English, translated by the caller with t(). */
export const REASONS = {
  delimiter: "Scripts with DELIMITER (stored procedures) are left unchanged",
  parse: "The SQL could not be parsed, it was left unchanged",
  changed: "Formatting would change more than the layout, the SQL was left unchanged",
} as const;

export function formatSql(sql: string, dialect: FormatDialect, settings: FormatSettings): FormatResult {
  if (!sql.trim()) return { ok: true, text: sql };
  const lex = lexer(dialect);
  if (lex === "mysql" && hasDelimiter(sql)) return { ok: false, reason: REASONS.delimiter };
  // Leading / trailing blank space is kept as it is: only the SQL in between is formatted.
  const lead = /^\s*/.exec(sql)![0];
  const trail = /\s*$/.exec(sql)![0];
  const core = sql.slice(lead.length, sql.length - trail.length);
  let out: string;
  try {
    out = formatDialect(core, {
      dialect: DIALECTS[dialect],
      tabWidth: settings.indent,
      useTabs: false,
      keywordCase: settings.keywordCase,
      dataTypeCase: settings.keywordCase,
      functionCase: "preserve",
      identifierCase: "preserve",
      paramTypes: PARAMS[dialect],
    });
  } catch (e) {
    // sql-formatter counts lines from the start of `core`.
    const shift = (settings.firstLine ?? 1) - 1 + (lead.match(/\n/g)?.length ?? 0);
    return { ok: false, reason: REASONS.parse, detail: firstLine(e).replace(/\bline (\d+)/, (_, n) => `line ${Number(n) + shift}`) };
  }
  out = reglue(core, out, lex);
  if (!sameSql(core, out, lex, settings.keywordCase !== "preserve")) return { ok: false, reason: REASONS.changed };
  return { ok: true, text: lead + out + trail };
}

function firstLine(e: unknown) {
  return String(e instanceof Error ? e.message : e)
    .split("\n")[0]
    .trim();
}

/** Formats a selection. `before`: the text of its first line before it. The formatted lines are
 *  indented like that first line (when the selection starts after code on its line, like the
 *  line's own indentation). */
export function formatSelection(text: string, before: string, dialect: FormatDialect, settings: FormatSettings): FormatResult {
  const r = formatSql(text, dialect, settings);
  if (!r.ok) return r;
  const lead = /^\s*/.exec(text)![0];
  const nl = lead.lastIndexOf("\n");
  const indent = nl >= 0 ? lead.slice(nl + 1) : (/^\s*$/.test(before) ? before : /^\s*/.exec(before)![0]) + lead;
  if (!indent || !/^[ \t]*$/.test(indent)) return r;
  const trail = /\s*$/.exec(text)![0];
  const core = r.text.slice(lead.length, r.text.length - trail.length);
  return { ok: true, text: lead + indentRest(core, indent, dialect) + trail };
}

export interface TextChange {
  start: number;
  end: number;
  text: string;
}

/** The changes from `a` to its formatted `b` (same tokens): the blanks between tokens and the
 *  tokens whose text changed (keyword case, a comment's indentation). Small edits instead of one
 *  big replacement keep the cursor on its token, and still make one undo step. */
export function layoutChanges(a: string, b: string, dialect: FormatDialect): TextChange[] {
  const ta = tokenize(a, lexer(dialect));
  const tb = tokenize(b, lexer(dialect));
  if (ta.length !== tb.length) return a === b ? [] : [{ start: 0, end: a.length, text: b }];
  const out: TextChange[] = [];
  const put = (start: number, end: number, text: string) => {
    if (a.slice(start, end) !== text) out.push({ start, end, text });
  };
  let pa = 0;
  let pb = 0;
  for (let i = 0; i < ta.length; i++) {
    put(pa, ta[i].start, b.slice(pb, tb[i].start));
    put(ta[i].start, ta[i].end, tb[i].text);
    pa = ta[i].end;
    pb = tb[i].end;
  }
  put(pa, a.length, b.slice(pb));
  return out;
}

/** sql-formatter splits a few things it shouldn't: `N'abc'` on MariaDB (then a column aliased
 *  'abc'), and `f (1)` for functions it doesn't know (on MySQL a blank after some built-in
 *  function names is an error). Where the input had them glued, they're glued back. */
function reglue(a: string, b: string, dialect: Dialect): string {
  const ta = tokenize(a, dialect);
  const tb = tokenize(b, dialect);
  if (ta.length !== tb.length) return b;
  let out = "";
  let from = 0;
  for (let i = 1; i < ta.length; i++) {
    if (ta[i - 1].end !== ta[i].start || tb[i - 1].end === tb[i].start) continue;
    const call = (ta[i - 1].type === "word" || ta[i - 1].type === "ident") && ta[i].text === "(" && !b.slice(tb[i - 1].end, tb[i].start).includes("\n");
    if (call || (mayMatter(ta[i - 1], ta[i]) && !splitAllowed(ta, i, dialect))) {
      out += b.slice(from, tb[i - 1].end);
      from = tb[i].start;
    }
  }
  return out + b.slice(from);
}

/** A MySQL client `DELIMITER //` line (outside strings and comments): `DELIMITER` then one word. */
function hasDelimiter(sql: string) {
  return tokenize(sql, "mysql").some((tk) => {
    if (tk.type !== "word" || !/^delimiter$/i.test(tk.text)) return false;
    const lineStart = sql.lastIndexOf("\n", tk.start - 1) + 1;
    let lineEnd = sql.indexOf("\n", tk.start);
    if (lineEnd < 0) lineEnd = sql.length;
    return /^\s*delimiter[ \t]+\S+\s*$/i.test(sql.slice(lineStart, lineEnd));
  });
}

/** Indents every line after the first by `indent`, except lines that start inside a string or
 *  comment (that would change a string's value). For a selection that starts indented. */
export function indentRest(text: string, indent: string, dialect: FormatDialect): string {
  if (!indent) return text;
  const inside = tokenize(text, lexer(dialect)).filter((tk) => (tk.type === "string" || tk.type === "ident" || tk.type === "comment") && tk.text.includes("\n"));
  let out = "";
  let from = 0;
  for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n", nl + 1)) {
    const at = nl + 1;
    out += text.slice(from, at);
    from = at;
    const quoted = inside.some((tk) => tk.start < at && at < tk.end);
    // Blank lines stay empty.
    if (!quoted && at < text.length && text[at] !== "\n" && text[at] !== "\r") out += indent;
  }
  return out + text.slice(from);
}

/** Do `a` and `b` hold the same SQL, up to whitespace (and the case of words, with `ignoreCase`)?
 *  Same tokens in the same order; strings and quoted identifiers byte for byte; comments up to
 *  whitespace; and tokens glued together (`:=`, `$1`, `E'…'`, `@x`) still glued, while tokens
 *  apart are not glued (`< >` is not `<>`). Only splits that SQL lexers ignore are allowed:
 *  before a unary sign (`=-1` -> `= -1`), after a plain operator (`-a` -> `- a`), and after a
 *  MySQL charset introducer (`_utf8mb4'x'`). */
export function sameSql(a: string, b: string, dialect: Dialect, ignoreCase = false): boolean {
  const ta = tokenize(a, dialect);
  const tb = tokenize(b, dialect);
  if (ta.length !== tb.length) return false;
  for (let i = 0; i < ta.length; i++) {
    const x = ta[i];
    const y = tb[i];
    if (x.type !== y.type || x.open !== y.open) return false;
    if (!sameText(x, y, ignoreCase)) return false;
    if (i === 0) continue;
    const gluedA = ta[i - 1].end === x.start;
    const gluedB = tb[i - 1].end === y.start;
    if (gluedB && !gluedA && mayMatter(tb[i - 1], y)) return false;
    if (gluedA && !gluedB && mayMatter(ta[i - 1], x) && !splitAllowed(ta, i, dialect)) return false;
  }
  return true;
}

function sameText(x: Token, y: Token, ignoreCase: boolean) {
  if (x.text === y.text) return true;
  if (x.type === "comment") {
    const norm = (s: string) => s.replace(/\s+/g, " ").trim();
    return norm(x.text) === norm(y.text);
  }
  return ignoreCase && x.type === "word" && x.text.toLowerCase() === y.text.toLowerCase();
}

/** Whether gluing / splitting these two neighbours could change how SQL reads them. */
function mayMatter(p: Token, x: Token) {
  if (p.type === "comment" || x.type === "comment") return false;
  if (p.type === "punct" || x.type === "punct") return false;
  // word word / word number can't be glued (they would be one token): whitespace there is required.
  return p.type === "op" || x.type === "op" || x.type === "string" || x.type === "ident";
}

/** Operator characters that make Postgres keep a trailing - or + in the operator (`#-`, `@-@`). */
const PG_OP_SPECIAL = /[~!@#%^&|`?\\]/;

function splitAllowed(ts: Token[], i: number, dialect: Dialect) {
  const p = ts[i - 1];
  const x = ts[i];
  const unicodeEscape = (k: number) => ts[k]?.text === "&" && k > 0 && /^u$/i.test(ts[k - 1].text) && ts[k - 1].end === ts[k].start;
  // `_utf8mb4'x'` -> `_utf8mb4 'x'`: MySQL allows blanks after a charset introducer.
  if (p.type === "word" && p.text.startsWith("_") && x.type === "string") return true;
  // `a=1` -> `a = 1`, `'{}'::jsonb`, `f(x)||'a'`; but not `U&"x"`.
  if (x.type === "op" && p.type !== "op") return !unicodeEscape(i);
  if (p.type === "op" && x.type === "op") {
    // `=$1`, `=:name`, `=@x`, `=?`: a parameter / variable after an operator. Postgres takes @ and ?
    // into operators (`<@`, `?|`), and has no such variables: only `$1` and `:name` there.
    if ((dialect === "postgres" ? /^[$:]$/ : /^[$:@?]$/).test(x.text) && !/^[$:@?]$/.test(p.text)) {
      const nx = ts[i + 1];
      const named = !!nx && nx.start === x.end && (nx.type === "word" || nx.type === "number" || (x.text === "@" && nx.text === "@"));
      return named || x.text === "?";
    }
    if (x.text !== "-" && x.text !== "+") return false;
    // A sign after an operator is unary (`=-1`, `->-1`, `<>+1`) unless the operator run takes it:
    // Postgres keeps a trailing sign in an operator holding one of ~!@#%^&|`? (`#-`, `@-@`).
    let run = "";
    for (let j = i - 1; j >= 0 && ts[j].type === "op" && (j === i - 1 || ts[j].end === ts[j + 1].start); j--) run = ts[j].text + run;
    return !PG_OP_SPECIAL.test(run);
  }
  if (p.type === "op") {
    // `-a` -> `- a` is fine; `$1`, `:name`, `@x`, `?1`, `U&"x"` must stay glued. On Postgres, @ and ?
    // end operators (`<@b`, `j?'k'`), and `::int` may become `:: int`.
    if (unicodeEscape(i - 1)) return false;
    if (dialect !== "postgres") return !/^[$:@?]$/.test(p.text);
    const cast = p.text === ":" && i >= 2 && ts[i - 2].text === ":" && ts[i - 2].end === p.start;
    return !/^[$:]$/.test(p.text) || cast;
  }
  // A word glued to a string or quoted identifier: E'…', N'…', X'…', B'…': must stay glued.
  return false;
}
