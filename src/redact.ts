import type { DbKind } from "./api";
import { splitRedisLine } from "./redisCommands";
import { redactMongo } from "./mongo";

/** Passwords written in SQL (`CREATE USER ... IDENTIFIED BY 'pw'`, `ALTER ROLE ... PASSWORD 'pw'`,
 *  `SET PASSWORD = 'pw'`, `CREATE SERVER ... OPTIONS (PASSWORD 'pw')`...) replaced by `'***'`, so the
 *  query history never keeps them. Only statements that manage accounts, servers or replication are
 *  touched, and only the literal that follows a password keyword: everything else stays byte for byte.
 *  `kind` picks the quoting rules (backslash escapes and "..." strings on MySQL / MariaDB); unknown
 *  means MySQL's, like the statement splitter. */
export const REDACTED = "'***'";

interface Token {
  type: "ws" | "comment" | "str" | "ident" | "word" | "punct";
  start: number;
  end: number;
}

export function redactSecrets(sql: string, kind?: DbKind): string {
  if (kind === "redis") return redactRedis(sql);
  if (kind === "mongo") return redactMongo(sql);
  const tokens = tokenize(sql, kind);
  const edits: { start: number; end: number; text: string }[] = [];
  let stmt: Token[] = [];
  const flush = () => {
    redactStatement(sql, stmt, edits);
    stmt = [];
  };
  for (const t of tokens) {
    if (t.type === "punct" && sql[t.start] === ";") flush();
    else stmt.push(t);
  }
  flush();
  if (!edits.length) return sql;
  let out = "";
  let at = 0;
  for (const e of edits) {
    out += sql.slice(at, e.start) + e.text;
    at = e.end;
  }
  return out + sql.slice(at);
}

/** Statements that can carry a password, by their first words. */
function statementKind(words: string[]): "account" | "setPassword" | null {
  const [a, b, c, d] = words;
  if (a === "GRANT") return "account";
  if (a === "SET" && b === "PASSWORD") return "setPassword";
  if (a === "CHANGE" && (b === "MASTER" || b === "REPLICATION")) return "account";
  if (a === "START" && (b === "SLAVE" || b === "REPLICA" || b === "GROUP_REPLICATION")) return "account";
  if (a === "CREATE" || a === "ALTER") {
    const what = b === "OR" && c === "REPLACE" ? d : b;
    if (["USER", "ROLE", "GROUP", "SERVER", "SUBSCRIPTION"].includes(what)) return "account";
  }
  return null;
}

/** Keywords after which a string literal is a secret (possibly through `=`, `(` or `PASSWORD`):
 *  IDENTIFIED [WITH plugin] BY 'pw' / AS 'hash', IDENTIFIED VIA plugin USING 'hash', BY PASSWORD 'hash',
 *  PASSWORD 'pw' / PASSWORD('pw') / PASSWORD = 'pw', REPLACE 'old', MASTER_PASSWORD = 'pw'. */
const ARMING = new Set(["BY", "AS", "USING", "PASSWORD", "REPLACE"]);

function redactStatement(sql: string, tokens: Token[], edits: { start: number; end: number; text: string }[]) {
  const significant = tokens.filter((t) => t.type !== "ws" && t.type !== "comment");
  const words = significant.slice(0, 4).map((t) => (t.type === "word" ? sql.slice(t.start, t.end).toUpperCase() : ""));
  const kind = statementKind(words);
  if (!kind) return;
  let armed = false;
  let identified = false;
  for (const t of significant) {
    const text = sql.slice(t.start, t.end);
    const upper = text.toUpperCase();
    if (t.type === "str") {
      if (armed) edits.push({ start: t.start, end: t.end, text: REDACTED });
      else if (kind === "account" && prev(significant, t, sql) === "CONNECTION") {
        // Postgres CREATE SUBSCRIPTION ... CONNECTION 'host=... password=pw'
        const masked = text.replace(/(password\s*=\s*)(''(?:[^']|'''')*''|[^\s']+)/gi, "$1***");
        if (masked !== text) edits.push({ start: t.start, end: t.end, text: masked });
      }
      armed = false;
    } else if (t.type === "word") {
      if (upper === "IDENTIFIED") identified = true;
      // AS / USING name a secret only after IDENTIFIED (GRANT ... AS 'admin'@'%' is a user).
      armed = (ARMING.has(upper) && (identified || (upper !== "AS" && upper !== "USING"))) || upper.endsWith("_PASSWORD");
    } else if (t.type === "punct" && (text === "(" || text === "=")) {
      armed = armed || (kind === "setPassword" && text === "=");
    } else armed = false;
  }
}

function prev(tokens: Token[], t: Token, sql: string) {
  const i = tokens.indexOf(t);
  const p = tokens[i - 1];
  return p?.type === "word" ? sql.slice(p.start, p.end).toUpperCase() : "";
}

function tokenize(sql: string, kind?: DbKind): Token[] {
  const mysql = kind === undefined || kind === "mysql" || kind === "mariadb";
  const tokens: Token[] = [];
  const n = sql.length;
  let i = 0;
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    const start = i;
    let type: Token["type"];
    if (/\s/.test(c)) {
      while (i < n && /\s/.test(sql[i])) i++;
      type = "ws";
    } else if ((c === "-" && next === "-") || (c === "#" && mysql)) {
      const nl = sql.indexOf("\n", i);
      i = nl < 0 ? n : nl;
      type = "comment";
    } else if (c === "/" && next === "*") {
      const close = sql.indexOf("*/", i + 2);
      i = close < 0 ? n : close + 2;
      type = "comment";
    } else if (c === "'") {
      i = quoted(sql, i, "'", mysql);
      type = "str";
    } else if (c === '"') {
      i = quoted(sql, i, '"', mysql);
      type = mysql ? "str" : "ident";
    } else if (c === "`") {
      i = quoted(sql, i, "`", false);
      type = "ident";
    } else if (c === "$" && !mysql && /^\$[A-Za-z_]*\$/.test(sql.slice(i, i + 64))) {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i, i + 64))![0];
      const close = sql.indexOf(tag, i + tag.length);
      i = close < 0 ? n : close + tag.length;
      type = "str";
    } else if (/[A-Za-z0-9_$]/.test(c)) {
      while (i < n && /[A-Za-z0-9_$]/.test(sql[i])) i++;
      const word = sql.slice(start, i);
      // E'...' (Postgres escapes), N'...', _utf8mb4'...': the prefix belongs to the literal.
      if (sql[i] === "'" && /^(e|n|_[a-z0-9]+)$/i.test(word)) {
        i = quoted(sql, i, "'", mysql || /^e$/i.test(word));
        type = "str";
      } else type = "word";
    } else {
      i++;
      type = "punct";
    }
    tokens.push({ type, start, end: i });
  }
  return tokens;
}

/** End of the quoted run starting at `i` (doubled quotes, and backslash escapes when `backslash`). */
function quoted(sql: string, i: number, q: string, backslash: boolean) {
  let j = i + 1;
  while (j < sql.length) {
    if (sql[j] === "\\" && backslash) j += 2;
    else if (sql[j] === q) {
      if (sql[j + 1] === q) j += 2;
      else return j + 1;
    } else j++;
  }
  return sql.length;
}

/** Redis console commands, line by line: the password of `AUTH`, `HELLO ... AUTH user pw`,
 *  `MIGRATE ... AUTH pw` / `AUTH2 user pw`, the values of `CONFIG SET requirepass` / `masterauth`
 *  (and the TLS key passphrases), and the `>password` / `<password` / `#hash` / `!hash` rules of
 *  `ACL SETUSER` become `***` (the rule's sign kept). Everything else stays as typed. */
export const REDIS_REDACTED = "***";
const CONFIG_SECRETS = new Set(["requirepass", "masterauth", "tls-key-file-pass", "tls-client-key-file-pass"]);

export function redactRedis(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const tokens = splitRedisLine(line);
      const word = (i: number) => tokens[i]?.value.toUpperCase() ?? "";
      const secret = new Map<number, string>();
      const hide = (i: number, keep = "") => i < tokens.length && secret.set(i, keep + REDIS_REDACTED);
      const cmd = word(0);
      if (cmd === "AUTH" && tokens.length > 1) hide(tokens.length - 1);
      else if (cmd === "HELLO") {
        for (let i = 2; i < tokens.length; i++) if (word(i) === "AUTH") hide(i + 2);
      } else if (cmd === "MIGRATE") {
        for (let i = 6; i < tokens.length; i++) {
          if (word(i) === "AUTH") hide(i + 1);
          else if (word(i) === "AUTH2") hide(i + 2);
          else if (word(i) === "KEYS") break;
        }
      } else if (cmd === "CONFIG" && word(1) === "SET") {
        for (let i = 2; i + 1 < tokens.length; i += 2) if (CONFIG_SECRETS.has(tokens[i].value.toLowerCase())) hide(i + 1);
      } else if (cmd === "ACL" && word(1) === "SETUSER") {
        for (let i = 3; i < tokens.length; i++) {
          const sign = tokens[i].value[0];
          if (sign === ">" || sign === "<" || sign === "#" || sign === "!") hide(i, sign);
        }
      }
      if (!secret.size) return line;
      let out = "";
      let at = 0;
      tokens.forEach((tk, i) => {
        const masked = secret.get(i);
        if (masked === undefined) return;
        out += line.slice(at, tk.start) + masked;
        at = tk.end;
      });
      return out + line.slice(at);
    })
    .join("\n");
}
