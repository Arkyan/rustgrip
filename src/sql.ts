/** Statement boundaries in a script, aware of quotes, comments and
 *  Postgres dollar-quoting. Offsets index into the original text. */
export interface Span {
  start: number;
  end: number;
}

export function splitStatements(sql: string): Span[] {
  const spans: Span[] = [];
  let start = 0;
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      i = lineEnd(sql, i);
    } else if (c === "#") {
      i = lineEnd(sql, i);
    } else if (c === "/" && next === "*") {
      const close = sql.indexOf("*/", i + 2);
      i = close < 0 ? n : close + 2;
    } else if (c === "'" || c === '"' || c === "`") {
      i = skipQuoted(sql, i, c);
    } else if (c === "$") {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i, i + 64));
      if (tag) {
        const close = sql.indexOf(tag[0], i + tag[0].length);
        i = close < 0 ? n : close + tag[0].length;
      } else i++;
    } else if (c === ";") {
      push(spans, sql, start, i);
      start = i + 1;
      i++;
    } else i++;
  }
  push(spans, sql, start, n);
  return spans;
}

function lineEnd(sql: string, i: number) {
  const nl = sql.indexOf("\n", i);
  return nl < 0 ? sql.length : nl + 1;
}

function skipQuoted(sql: string, i: number, q: string) {
  let j = i + 1;
  while (j < sql.length) {
    if (sql[j] === "\\" && q !== "`") j += 2;
    else if (sql[j] === q) {
      if (sql[j + 1] === q) j += 2;
      else return j + 1;
    } else j++;
  }
  return sql.length;
}

function push(spans: Span[], sql: string, start: number, end: number) {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(sql[s])) s++;
  while (e > s && /\s/.test(sql[e - 1])) e--;
  if (e > s && !isOnlyComments(sql.slice(s, e))) spans.push({ start: s, end: e });
}

function isOnlyComments(s: string) {
  return s.replace(/--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\//g, "").trim() === "";
}

/** Statement under (or just before) the cursor, DataGrip-style. */
export function statementAt(sql: string, offset: number): Span | null {
  const spans = splitStatements(sql);
  let best: Span | null = null;
  for (const s of spans) {
    if (offset >= s.start && offset <= s.end + 1) return s;
    if (s.end <= offset) best = s;
  }
  return best ?? spans[0] ?? null;
}
