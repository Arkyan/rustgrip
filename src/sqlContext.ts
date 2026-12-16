import { splitStatements } from "./sql";

/** Where the cursor is in a SQL script, for the editor's completion: which clause, the tables in
 *  scope (with their aliases), what was typed before a `.`. Pure and tokenizer-light: no full SQL
 *  grammar, just enough structure (statements, parentheses, clauses, FROM / JOIN lists, CTEs). */

export type Dialect = "mysql" | "postgres" | "sqlite";

export function dialectOf(languageId: string): Dialect {
  return languageId === "mysql" ? "mysql" : languageId === "pgsql" ? "postgres" : "sqlite";
}

export interface Token {
  type: "word" | "ident" | "string" | "number" | "comment" | "punct" | "op";
  /** Raw text, quotes included. */
  text: string;
  /** Identifier without its quotes (quoted identifiers), else the text. */
  value: string;
  start: number;
  end: number;
  /** Unterminated string / quoted identifier / block comment. */
  open: boolean;
}

const WORD_START = /[A-Za-z_À-￿]/;
const WORD_PART = /[\w$À-￿]/;

/** Tokens of `sql[from, to)`, comments included. Quoted identifiers stop at a line end. */
export function tokenize(sql: string, dialect: Dialect, from = 0, to = sql.length): Token[] {
  const out: Token[] = [];
  const push = (type: Token["type"], start: number, end: number, open = false, value = sql.slice(start, end)) =>
    out.push({ type, text: sql.slice(start, end), value, start, end, open });
  let i = from;
  while (i < to) {
    const c = sql[i];
    const n = sql[i + 1];
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
    } else if ((c === "-" && n === "-") || (c === "#" && dialect === "mysql")) {
      let j = sql.indexOf("\n", i);
      if (j < 0 || j > to) j = to;
      push("comment", i, j);
      i = j;
    } else if (c === "/" && n === "*") {
      const close = sql.indexOf("*/", i + 2);
      const open = close < 0 || close + 2 > to;
      const j = open ? to : close + 2;
      push("comment", i, j, open);
      i = j;
    } else if ((c === "E" || c === "e") && n === "'" && dialect === "postgres" && !WORD_PART.test(sql[i - 1] ?? "")) {
      // Postgres escape string E'it\'s': backslashes escape.
      const [j, open] = scanQuoted(sql, i + 1, "'", to, true, false);
      push("string", i, j, open);
      i = j;
    } else if (c === "'" || (c === '"' && dialect === "mysql")) {
      const [j, open] = scanQuoted(sql, i, c, to, dialect === "mysql", false);
      push("string", i, j, open);
      i = j;
    } else if (c === '"' || c === "`" || (c === "[" && dialect === "sqlite")) {
      const q = c === "[" ? "]" : c;
      const [j, open] = scanQuoted(sql, i, q, to, false, true);
      push("ident", i, j, open, sql.slice(i + 1, open ? j : j - 1).split(q + q).join(q));
      i = j;
    } else if (c === "$" && dialect === "postgres" && /^\$[A-Za-z_]*\$/.test(sql.slice(i, i + 64))) {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i, i + 64))![0];
      const close = sql.indexOf(tag, i + tag.length);
      const open = close < 0 || close + tag.length > to;
      const j = open ? to : close + tag.length;
      push("string", i, j, open);
      i = j;
    } else if (WORD_START.test(c)) {
      let j = i + 1;
      while (j < to && WORD_PART.test(sql[j])) j++;
      push("word", i, j);
      i = j;
    } else if (c >= "0" && c <= "9") {
      let j = i + 1;
      while (j < to && /[\w.]/.test(sql[j])) j++;
      push("number", i, j);
      i = j;
    } else if ("(),;.".includes(c)) {
      push("punct", i, i + 1);
      i++;
    } else {
      push("op", i, i + 1);
      i++;
    }
  }
  return out;
}

function scanQuoted(sql: string, i: number, q: string, to: number, backslash: boolean, stopAtLine: boolean): [number, boolean] {
  let j = i + 1;
  while (j < to) {
    const c = sql[j];
    if (backslash && c === "\\") j += 2;
    else if (c === q) {
      if (sql[j + 1] === q && j + 1 < to) j += 2;
      else return [j + 1, false];
    } else if (stopAtLine && c === "\n") return [j, true];
    else j++;
  }
  return [to, true];
}

export interface TableRef {
  schema?: string;
  name: string;
  alias?: string;
  /** How the statement refers to it (alias, else the table name), as written: used to qualify columns. */
  label: string;
  kind: "table" | "cte" | "subquery";
  /** Output columns of a CTE / subquery, when its select list is simple enough to read them. */
  columns?: string[];
  start: number;
}

export interface Star {
  start: number;
  end: number;
  /** `u` for `u.*`. */
  qualifier?: string;
}

export type Clause =
  | "start" | "select" | "from" | "join" | "on" | "using" | "where" | "group" | "groupBy" | "having" | "order" | "orderBy"
  | "limit" | "set" | "update" | "into" | "insertColumns" | "values" | "returning" | "table" | "with" | "union" | "other";

export type Expect =
  | "none" // inside a string / comment / number, or nothing sensible
  | "name" // a new name (alias, CTE name): nothing to suggest
  | "statement" // start of a statement
  | "table" // a table name
  | "afterTable" // after a table reference: alias or the next keyword
  | "column" // an expression: columns, functions, keywords
  | "keyword" // a keyword is expected (GROUP |BY, LIMIT 10 |...)
  | "type" // a data type: CAST(x AS |), x::|
  | "other"; // anything else (DDL...): columns in scope, keywords

export interface SqlContext {
  dialect: Dialect;
  inString: boolean;
  inComment: boolean;
  expect: Expect;
  clause: Clause;
  /** The partial name being typed (without its opening quote). */
  prefix: string;
  /** Opening quote of a quoted name being typed, else "". */
  quote: string;
  /** Text to replace by a suggestion: [replaceStart, replaceEnd) (absolute offsets). */
  replaceStart: number;
  replaceEnd: number;
  /** `u.` -> ["u"], `public.users.` -> ["public", "users"]. */
  qualifier: string[];
  /** FROM / JOIN / UPDATE / INTO tables of the query the cursor is in. */
  scope: TableRef[];
  /** Tables of the enclosing queries (correlated subqueries). */
  outer: TableRef[];
  ctes: TableRef[];
  /** Right after `JOIN x ON` (or `JOIN x` when `needsOn`): the joined table. */
  joinTarget: TableRef | null;
  needsOn: boolean;
  /** The cursor follows a complete operand (`WHERE a |`): keywords (AND, =, ...) first. */
  afterOperand: boolean;
  /** `*` (or `t.*`) of the select list right before the cursor. */
  star: Star | null;
  /** Every `*` of the select list of the query the cursor is in. */
  stars: Star[];
  /** Aliases of the select list, in that query's ORDER BY / GROUP BY. */
  aliases: string[];
  /** Right after `OVER (`: a window definition starts (PARTITION BY / ORDER BY first). */
  windowStart: boolean;
  /** ORDER BY of a UNION / INTERSECT / EXCEPT: only the output columns (`aliases`) are valid. */
  outputOnly: boolean;
  statement: { start: number; end: number };
}

/** Words that are never a table alias. */
const RESERVED = new Set(
  (
    "SELECT FROM WHERE JOIN LEFT RIGHT INNER OUTER FULL CROSS NATURAL STRAIGHT_JOIN ON USING GROUP ORDER BY HAVING LIMIT OFFSET FETCH " +
    "UNION INTERSECT EXCEPT MINUS SET VALUES RETURNING WINDOW FOR INTO AND OR NOT AS LATERAL WITH CASE WHEN THEN ELSE END IN IS " +
    "NULL LIKE ILIKE BETWEEN EXISTS DISTINCT ALL ASC DESC INSERT UPDATE DELETE REPLACE CREATE ALTER DROP TABLE INDEX VIEW " +
    "PARTITION OVER TRUE FALSE PRIMARY KEY FOREIGN REFERENCES DEFAULT CHECK UNIQUE CONSTRAINT ONLY USE FORCE IGNORE NULLS " +
    "COLUMN ADD RENAME TO DO CONFLICT DUPLICATE TRUNCATE IF"
  ).split(" "),
);

export function isReserved(word: string) {
  return RESERVED.has(word.toUpperCase());
}

type TableState = null | "expect" | "after" | "alias" | "afterAlias";
type WithState = null | "name" | "afterName" | "afterCols" | "as" | "afterCte";

interface Frame {
  kind: "query" | "paren" | "columns" | "cteColumns";
  role: "plain" | "derived" | "cte";
  clause: Clause;
  stmt: string;
  count: number;
  tableState: TableState;
  withState: WithState;
  refs: TableRef[];
  last: TableRef | null;
  joinTarget: TableRef | null;
  onAt: number;
  items: Token[][];
  itemsDone: boolean;
  stars: Star[];
  sealed: boolean;
  atCursor: boolean;
  afterAs: boolean;
  createIndex: boolean;
  start: number;
  cteName?: string;
  cteCols?: string[];
  names: string[];
  target?: TableRef;
  /** After a UNION / INTERSECT / EXCEPT. */
  setOp?: boolean;
  /** In `INSERT ... ON CONFLICT ... DO UPDATE SET` (Postgres, SQLite): `excluded` is in scope. */
  conflictUpdate?: boolean;
}

function frame(kind: Frame["kind"], clause: Clause, start: number, role: Frame["role"] = "plain"): Frame {
  return {
    kind, role, clause, stmt: "", count: 0, tableState: null, withState: null, refs: [], last: null, joinTarget: null, onAt: -1,
    items: [], itemsDone: false, stars: [], sealed: false, atCursor: false, afterAs: false, createIndex: false, start, names: [],
  };
}

const isName = (t: Token | undefined): t is Token => !!t && (t.type === "ident" || (t.type === "word" && !RESERVED.has(t.text.toUpperCase())));
const isPunct = (t: Token | undefined, p: string) => !!t && t.type === "punct" && t.text === p;
const upper = (t: Token | undefined) => (t && t.type === "word" ? t.text.toUpperCase() : "");

/** The statement the cursor belongs to: inside a statement, or in the blank / comments after it
 *  unless a `;` comes first (then it's the start of the next one). */
export function statementRegion(sql: string, offset: number, dialect: Dialect): { start: number; end: number } {
  const spans = splitStatements(sql);
  let prev: { start: number; end: number } | null = null;
  let next: { start: number; end: number } | null = null;
  for (const s of spans) {
    if (s.start <= offset && offset <= s.end) return s;
    if (s.end < offset) prev = s;
    else if (!next) next = s;
  }
  const gapStart = prev ? prev.end : 0;
  const gapEnd = next ? next.start : sql.length;
  const semis = tokenize(sql, dialect, gapStart, gapEnd).filter((t) => isPunct(t, ";"));
  const before = semis.filter((t) => t.end <= offset).pop();
  if (before) return { start: before.end, end: next ? next.end : sql.length };
  const after = semis.find((t) => t.start >= offset);
  return { start: prev ? prev.start : gapStart, end: after ? after.start : gapEnd };
}

export function analyze(sql: string, offset: number, dialect: Dialect): SqlContext {
  const region = statementRegion(sql, offset, dialect);
  const all = tokenize(sql, dialect, region.start, region.end);
  const ctx: SqlContext = {
    dialect, inString: false, inComment: false, expect: "none", clause: "start", prefix: "", quote: "", replaceStart: offset,
    replaceEnd: offset, qualifier: [], scope: [], outer: [], ctes: [], joinTarget: null, needsOn: false, afterOperand: false,
    star: null, stars: [], aliases: [], windowStart: false, outputOnly: false, statement: region,
  };

  for (const t of all) {
    if (t.start >= offset) break;
    if (t.type !== "comment" && t.type !== "string") continue;
    const line = t.type === "comment" && !t.text.startsWith("/*");
    if (offset < t.end || (offset === t.end && (t.open || line))) {
      ctx.inString = t.type === "string";
      ctx.inComment = t.type === "comment";
      return ctx;
    }
  }

  const tokens = all.filter((t) => t.type !== "comment");
  // The name being typed.
  let pi = tokens.findIndex((t) => t.start < offset && offset <= t.end);
  if (pi >= 0) {
    const t = tokens[pi];
    if (t.type === "number") return ctx;
    if (t.type === "word") {
      ctx.prefix = sql.slice(t.start, offset);
      ctx.replaceStart = t.start;
      // The whole word: picking `email` with the cursor in `em|ail` gives `email`, not `emailail`.
      ctx.replaceEnd = t.end;
    } else if (t.type === "ident") {
      ctx.quote = t.text[0];
      ctx.prefix = sql.slice(t.start + 1, Math.min(offset, t.open ? t.end : t.end - 1));
      ctx.replaceStart = t.start;
      ctx.replaceEnd = t.end;
    } else pi = -1;
  }
  const before = tokens.filter((t, i) => i !== pi && t.end <= ctx.replaceStart);
  const after = tokens.filter((t, i) => i !== pi && t.start >= ctx.replaceEnd);

  // `a.` / `a.b.` right before the name.
  let edge = ctx.replaceStart;
  while (before.length >= 2) {
    const dot = before[before.length - 1];
    const name = before[before.length - 2];
    if (!isPunct(dot, ".") || dot.end !== edge || (name.type !== "word" && name.type !== "ident") || name.end !== dot.start) break;
    ctx.qualifier.unshift(name.value);
    before.length -= 2;
    edge = name.start;
  }

  const list = [...before, ...after];
  const cursorIndex = before.length;
  const root = frame("query", "start", region.start);
  const stack: Frame[] = [root];
  const ctes: TableRef[] = [];
  let snapshot: Frame[] = [];

  const takeSnapshot = () => {
    snapshot = [...stack];
    for (const f of stack) f.atCursor = true;
    const f = stack[stack.length - 1];
    const prev = list[cursorIndex - 1];
    ctx.clause = f.clause;
    const prev2 = list[cursorIndex - 2];
    const cast = f.kind === "paren" && f.role === "plain" && upper(prev) === "AS"; // CAST(x AS |)
    const colons = prev?.text === ":" && prev2?.text === ":" && prev2.end === prev.start; // x::|
    if (cast || colons) ctx.expect = "type";
    else if (f.withState === "name" || f.withState === "as") ctx.expect = "name";
    else if (f.withState === "afterName" || f.withState === "afterCols") ctx.expect = "keyword";
    else if (f.tableState === "expect") ctx.expect = "table";
    else if (f.tableState === "alias") ctx.expect = "name";
    else if (f.tableState === "after" || f.tableState === "afterAlias") ctx.expect = "afterTable";
    else if (f.afterAs) ctx.expect = "name";
    else if (f.kind === "cteColumns") ctx.expect = "name";
    else {
      switch (f.clause) {
        case "start":
          ctx.expect = "statement";
          break;
        case "select": case "where": case "on": case "using": case "having": case "groupBy": case "orderBy": case "set":
        case "returning": case "insertColumns": case "values":
          ctx.expect = "column";
          break;
        case "group": case "order": case "limit": case "union": case "with": case "from": case "join": case "update":
        case "into": case "table":
          ctx.expect = "keyword";
          break;
        default:
          ctx.expect = "other";
      }
    }
    // LIMIT |, OFFSET |, LIMIT 5, |: a number comes first.
    if (f.clause === "limit" && (["LIMIT", "OFFSET", "FIRST", "NEXT"].includes(upper(prev)) || isPunct(prev, ","))) ctx.expect = "none";
    if (ctx.expect === "column" && prev && f.count > 0) {
      const u = upper(prev);
      ctx.afterOperand =
        prev.type === "ident" || prev.type === "number" || prev.type === "string" || isPunct(prev, ")") ||
        (prev.type === "op" && prev.text === "*" && f.clause === "select") ||
        (prev.type === "word" && (!RESERVED.has(u) || u === "NULL" || u === "TRUE" || u === "FALSE" || u === "END"));
    }
    if (f.clause === "on" && f.onAt === cursorIndex - 1 && f.joinTarget) ctx.joinTarget = f.joinTarget;
    if (f.clause === "join" && (f.tableState === "after" || f.tableState === "afterAlias") && f.joinTarget) {
      ctx.joinTarget = f.joinTarget;
      ctx.needsOn = true;
    }
  };

  const addItem = (f: Frame, t: Token) => {
    if (f.kind !== "query" || f.clause !== "select" || f.itemsDone) return;
    if (!f.items.length) f.items.push([]);
    f.items[f.items.length - 1].push(t);
  };

  // How many of the parentheses open at the cursor never close (`SELECT count(| FROM t`).
  let depth = 0;
  let minDepth = 0;
  for (const t of after) {
    if (isPunct(t, "(")) depth++;
    else if (isPunct(t, ")")) minDepth = Math.min(minDepth, --depth);
  }

  for (let i = 0; i < list.length; i++) {
    if (i === cursorIndex) {
      takeSnapshot();
      // An unclosed function call ends at the cursor: the rest (FROM ...) belongs to the query around it.
      const unclosed = Math.max(0, stack.length - 1 + minDepth);
      let n = 0;
      while (n < unclosed && stack[stack.length - 1 - n].kind === "paren" && stack[stack.length - 1 - n].role === "plain") n++;
      const close: Token = { type: "punct", text: ")", value: ")", start: offset, end: offset, open: false };
      list.splice(i, 0, ...Array<Token>(n).fill(close));
    }
    const t = list[i];
    const f = stack[stack.length - 1];
    const u = upper(t);
    const prev = list[i - 1];
    f.count++;

    if (isPunct(t, "(")) {
      addItem(f, t);
      let child: Frame;
      if (f.tableState === "expect") {
        child = frame("paren", "start", t.start, "derived");
      } else if ((f.tableState === "after" || f.tableState === "afterAlias") && (f.clause === "into" || f.clause === "table") && f.last) {
        child = frame("columns", "insertColumns", t.start);
        child.target = f.last;
      } else if (upper(prev) === "CONFLICT" && f.target) {
        // INSERT ... ON CONFLICT (|): the target table's columns
        child = frame("columns", "insertColumns", t.start);
        child.target = f.target;
      } else if (f.withState === "afterName") {
        child = frame("cteColumns", "other", t.start);
      } else if (f.withState === "as") {
        child = frame("paren", "start", t.start, "cte");
        child.cteName = f.cteName;
      } else {
        const tableClause = ["from", "join", "update", "into", "table"].includes(f.clause);
        child = frame("paren", tableClause ? "other" : f.clause, t.start);
      }
      stack.push(child);
      continue;
    }
    if (isPunct(t, ")")) {
      if (stack.length === 1) continue;
      const child = stack.pop()!;
      const parent = stack[stack.length - 1];
      if (child.role === "derived") {
        const ref: TableRef = { name: "", label: "", kind: "subquery", columns: child.kind === "query" ? outputColumns(child) : undefined, start: child.start };
        if (!parent.sealed) parent.refs.push(ref);
        parent.last = ref;
        parent.tableState = "after";
        if (parent.clause === "join") parent.joinTarget = null;
      } else if (child.role === "cte" && child.cteName) {
        ctes.push({ name: child.cteName, label: child.cteName, kind: "cte", columns: parent.cteCols ?? outputColumns(child), start: child.start });
        parent.withState = "afterCte";
        parent.cteCols = undefined;
      } else if (child.kind === "cteColumns") {
        parent.cteCols = child.names;
        parent.withState = "afterCols";
      }
      continue;
    }

    // WITH name [(cols)] AS (...), ...
    if (f.kind === "cteColumns") {
      if (isName(t)) f.names.push(t.value);
      continue;
    }
    if (f.withState === "name") {
      if (u === "RECURSIVE") continue;
      if (t.type === "word" || t.type === "ident") {
        f.cteName = t.value;
        f.withState = "afterName";
      }
      continue;
    }
    if (f.withState === "afterName" || f.withState === "afterCols") {
      if (u === "AS") f.withState = "as";
      continue;
    }
    if (f.withState === "as") {
      if (u === "NOT" || u === "MATERIALIZED") continue;
      f.withState = null;
    }
    if (f.withState === "afterCte") {
      if (isPunct(t, ",")) {
        f.withState = "name";
        continue;
      }
      f.withState = null;
    }

    if (t.type === "word" && RESERVED.has(u)) {
      if (f.clause === "select" && u !== "AS" && u !== "DISTINCT" && u !== "ALL" && u !== "SELECT" && u !== "FROM") addItem(f, t);
      else if (f.clause === "select" && u === "AS") addItem(f, t);
      f.afterAs = false;
      keyword(f, u, prev, list[i - 2], i);
      continue;
    }

    if (f.tableState === "expect" && (t.type === "word" || t.type === "ident")) {
      // [schema.]table
      const parts = [t];
      while ((i >= cursorIndex || i + 2 < cursorIndex) && isPunct(list[i + 1], ".") && (list[i + 2]?.type === "word" || list[i + 2]?.type === "ident")) {
        parts.push(list[i + 2]);
        i += 2;
      }
      const name = parts[parts.length - 1];
      const ref: TableRef = { name: name.value, label: name.text, kind: "table", start: t.start };
      if (parts.length > 1) ref.schema = parts[parts.length - 2].value;
      if (!f.sealed) f.refs.push(ref);
      f.last = ref;
      f.tableState = "after";
      if (f.clause === "join") f.joinTarget = ref;
      if (f.clause === "into") f.target = ref;
      continue;
    }
    if ((f.tableState === "after" || f.tableState === "alias") && (t.type === "word" || t.type === "ident")) {
      if (f.last) {
        f.last.alias = t.value;
        f.last.label = t.text;
        if (f.last.kind === "subquery") f.last.name = t.value;
      }
      f.tableState = "afterAlias";
      continue;
    }
    if (isPunct(t, ",") && f.tableState) {
      if (f.clause === "join") f.clause = "from";
      if (f.clause === "from" || f.clause === "update" || f.clause === "table") f.tableState = "expect";
      continue;
    }
    if (isPunct(t, ",") && (f.clause === "on" || f.clause === "using") && f.kind === "query") {
      // FROM a JOIN b ON ..., c
      f.clause = "from";
      f.tableState = "expect";
      continue;
    }

    if (f.kind === "query" && f.clause === "select" && !f.itemsDone) {
      if (isPunct(t, ",")) {
        f.items.push([]);
        f.afterAs = false;
        continue;
      }
      const item = f.items[f.items.length - 1] ?? [];
      if (t.type === "op" && t.text === "*" && !f.sealed) {
        if (!item.length) f.stars.push({ start: t.start, end: t.end });
        else if (item.length === 2 && isPunct(item[1], ".") && (item[0].type === "word" || item[0].type === "ident"))
          f.stars.push({ start: item[0].start, end: t.end, qualifier: item[0].value });
      }
      if (f.afterAs) f.afterAs = false;
      addItem(f, t);
      continue;
    }
    f.afterAs = false;
  }
  if (cursorIndex >= list.length) takeSnapshot();

  function keyword(f: Frame, u: string, prev: Token | undefined, prev2: Token | undefined, i: number) {
    const leaveTables = () => (f.tableState = null);
    switch (u) {
      case "SELECT":
        if (f.kind === "paren" && f.count === 1) f.kind = "query";
        if (f.stmt === "INSERT" || f.stmt === "REPLACE") f.refs = [];
        if (!f.stmt) f.stmt = "SELECT";
        f.clause = "select";
        f.afterAs = false;
        if (!f.itemsDone) f.items = [[]];
        leaveTables();
        break;
      case "FROM":
        if (f.kind !== "query") break; // EXTRACT(x FROM y), SUBSTRING(s FROM 1)
        if (upper(prev) === "DISTINCT" && upper(prev2) === "IS") break;
        f.clause = "from";
        f.tableState = "expect";
        break;
      case "JOIN": case "STRAIGHT_JOIN": {
        // NATURAL [LEFT | RIGHT | FULL] [OUTER] JOIN takes no ON / USING: the table goes on like in FROM.
        // Nor does CROSS JOIN on Postgres (MySQL and SQLite accept an ON after it).
        let j = i - 1;
        while (["LEFT", "RIGHT", "FULL", "INNER", "OUTER"].includes(upper(list[j]))) j--;
        const kind = upper(list[j]);
        f.clause = kind === "NATURAL" || (kind === "CROSS" && dialect === "postgres") ? "from" : "join";
        f.tableState = "expect";
        f.joinTarget = null;
        break;
      }
      case "ON":
        if (f.clause === "join") {
          f.clause = "on";
          f.onAt = i;
          leaveTables();
        } else if (f.createIndex) {
          f.clause = "table";
          f.tableState = "expect";
        } else {
          f.clause = "other";
          leaveTables();
        }
        break;
      case "USING":
        if (f.clause === "join") {
          f.clause = "using";
          leaveTables();
        } else if (f.stmt === "DELETE") {
          f.clause = "from";
          f.tableState = "expect";
        }
        break;
      case "WHERE": case "HAVING": case "RETURNING":
        f.clause = u === "WHERE" ? "where" : u === "HAVING" ? "having" : "returning";
        leaveTables();
        break;
      case "GROUP": case "PARTITION":
        f.clause = "group";
        leaveTables();
        break;
      case "ORDER":
        f.clause = "order";
        leaveTables();
        break;
      case "BY":
        if (f.clause === "group") f.clause = "groupBy";
        else if (f.clause === "order") f.clause = "orderBy";
        break;
      case "LIMIT": case "OFFSET": case "FETCH":
        f.clause = "limit";
        leaveTables();
        break;
      case "UNION": case "INTERSECT": case "EXCEPT": case "MINUS":
        if (f.items.some((it) => it.length)) f.itemsDone = true;
        f.setOp = true;
        if (f.atCursor) f.sealed = true;
        else {
          f.refs = [];
          f.stars = [];
        }
        f.clause = "union";
        leaveTables();
        break;
      case "UPDATE": {
        const p = upper(prev);
        if (p === "KEY" || p === "DO") {
          f.clause = "set";
          if (p === "DO") f.conflictUpdate = true;
          leaveTables();
        } else if (p === "FOR") {
          f.clause = "other";
        } else {
          if (!f.stmt) f.stmt = "UPDATE";
          f.clause = "update";
          f.tableState = "expect";
        }
        break;
      }
      case "SET":
        f.clause = f.clause === "update" || f.stmt === "UPDATE" || f.clause === "set" ? "set" : "other";
        leaveTables();
        break;
      case "INTO":
        f.clause = "into";
        f.tableState = "expect";
        break;
      case "INSERT": case "REPLACE": case "DELETE": case "CREATE": case "ALTER": case "DROP":
        if (u === "REPLACE" && f.count > 1 && f.stmt !== "") break; // REPLACE(...) the function
        if (!f.stmt) f.stmt = u;
        f.clause = "other";
        leaveTables();
        break;
      case "VALUES":
        f.clause = "values";
        leaveTables();
        break;
      case "TABLE": case "TRUNCATE":
        f.clause = "table";
        f.tableState = "expect";
        break;
      case "INDEX":
        if (f.stmt === "CREATE") f.createIndex = true;
        break;
      case "WITH":
        if (f.count === 1) {
          if (f.kind === "paren") f.kind = "query";
          f.clause = "with";
          f.withState = "name";
        }
        break;
      case "AS":
        if (f.tableState === "after") f.tableState = "alias";
        else if (f.clause === "select") f.afterAs = true;
        break;
      case "IF": case "NOT": case "EXISTS": case "ONLY": case "LATERAL": case "IGNORE":
        break; // DROP TABLE IF EXISTS x, FROM ONLY x, JOIN LATERAL (...), INSERT IGNORE INTO
      case "WINDOW":
        f.clause = "other";
        leaveTables();
        break;
      default:
        if (f.tableState === "after" || f.tableState === "afterAlias") {
          // LEFT / INNER / CROSS ... before JOIN, FOR UPDATE...
          if (!["LEFT", "RIGHT", "INNER", "OUTER", "FULL", "CROSS", "NATURAL"].includes(u)) leaveTables();
        }
    }
  }

  // Scope: the query the cursor is in, then its enclosing ones.
  let k = snapshot.length - 1;
  while (k > 0 && snapshot[k].kind === "paren") k--;
  const scopeFrame = snapshot[k] ?? root;
  if (scopeFrame.kind === "columns") {
    ctx.scope = scopeFrame.target ? [scopeFrame.target] : [];
  } else {
    ctx.scope = scopeFrame.refs.filter((r) => r.kind !== "subquery" || r.name);
    ctx.stars = scopeFrame.stars;
    // The query's own ORDER BY / GROUP BY (not a window's).
    if (k === snapshot.length - 1 && (ctx.clause === "orderBy" || ctx.clause === "groupBy")) ctx.aliases = selectAliases(scopeFrame);
    // SELECT ... UNION SELECT ... ORDER BY |: the output columns (named by the first SELECT).
    const output = k === snapshot.length - 1 && ctx.clause === "orderBy" && scopeFrame.setOp ? outputColumns(scopeFrame) : undefined;
    if (output) {
      ctx.aliases = output;
      ctx.outputOnly = true;
    }
    // ON CONFLICT ... DO UPDATE SET: the column to set is the target's; its value may use the
    // target row and the row that was proposed (`excluded`).
    const target = scopeFrame.target;
    if (scopeFrame.conflictUpdate && target) {
      const before = list[cursorIndex - 1];
      const naming = upper(before) === "SET" || (isPunct(before, ",") && k === snapshot.length - 1);
      ctx.scope = naming ? [target] : [target, { ...target, alias: "excluded", label: "excluded" }];
    }
  }
  for (let j = k - 1; j >= 0; j--) if (snapshot[j].kind === "query") ctx.outer.push(...snapshot[j].refs.filter((r) => r.name));
  ctx.ctes = ctes;
  for (const r of [...ctx.scope, ...ctx.outer]) {
    if (r.kind !== "table" || r.schema) continue;
    const cte = ctes.find((c) => c.name.toLowerCase() === r.name.toLowerCase());
    if (cte) {
      r.kind = "cte";
      r.columns = cte.columns;
    }
  }
  const prev = list[cursorIndex - 1];
  ctx.windowStart = !ctx.qualifier.length && isPunct(prev, "(") && upper(list[cursorIndex - 2]) === "OVER";
  if (!ctx.prefix && !ctx.qualifier.length && prev && prev.type === "op" && prev.text === "*")
    ctx.star = ctx.stars.find((s) => s.end === prev.end) ?? null;
  return ctx;
}

/** Output column names of a query's select list, or undefined when it can't be read (`*`). */
function outputColumns(f: Frame): string[] | undefined {
  const cols: string[] = [];
  for (const item of f.items) {
    if (!item.length) continue;
    const last = item[item.length - 1];
    if (last.type === "op" && last.text === "*") return undefined;
    const name = itemName(item);
    if (name !== undefined) cols.push(name);
  }
  return cols;
}

/** Aliases given in a query's select list (`expr AS a`, `expr a`), not the plain columns. */
function selectAliases(f: Frame): string[] {
  return f.items.filter((item) => item.length > 1 && !isPunct(item[item.length - 2], ".")).flatMap((item) => itemName(item) ?? []);
}

/** Name of a select-list item's output column: `col`, `t.col`, `expr AS a`, `expr a`. */
function itemName(item: Token[]): string | undefined {
  const last = item[item.length - 1];
  if (!isName(last)) return undefined;
  const before = item[item.length - 2];
  if (
    item.length === 1 ||
    isPunct(before, ".") ||
    upper(before) === "AS" ||
    before.type === "ident" || before.type === "number" || before.type === "string" || isPunct(before, ")") || isPunct(before, "(") ||
    (before.type === "word" && (!RESERVED.has(upper(before)) || upper(before) === "END"))
  )
    return last.value;
  return undefined;
}

/** Name as it must be written: quoted (backticks on MySQL / MariaDB, double quotes elsewhere) when it
 *  isn't a plain identifier, is a reserved word, or (Postgres) has upper case letters. `force`: quote anyway. */
export function quoteName(dialect: Dialect, name: string, force = false): string {
  const plain = /^[A-Za-z_][A-Za-z0-9_$]*$/.test(name) && !RESERVED.has(name.toUpperCase()) && !(dialect === "postgres" && name !== name.toLowerCase());
  if (plain && !force) return name;
  if (dialect === "mysql") return "`" + name.replace(/`/g, "``") + "`";
  return '"' + name.replace(/"/g, '""') + '"';
}
