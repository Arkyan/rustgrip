import type { Cell } from "./api";

/** The value panel of the result grid: a cell's value laid out to be read (JSON indented and
 *  coloured, long text wrapped). Pure helpers, kept apart from the component for the tests. */

export interface Preview {
  /** The text shown (JSON indented). */
  text: string;
  json: boolean;
  /** Characters of the original value. */
  length: number;
  /** Lines of the shown text. */
  lines: number;
}

/** Past this size the text is shown as is: indenting it would cost more than it helps. */
const MAX_PRETTY = 2_000_000;

export function preview(v: Cell): Preview | null {
  if (v === null) return null;
  const s = String(v);
  let text = s;
  let json = false;
  const head = s.trimStart()[0];
  if ((head === "{" || head === "[") && s.length <= MAX_PRETTY) {
    try {
      text = JSON.stringify(JSON.parse(s), null, 2);
      json = true;
    } catch {
      /* not JSON: plain text */
    }
  }
  let lines = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lines++;
  return { text, json, length: s.length, lines };
}

export type TokenKind = "key" | "str" | "num" | "lit" | "punct";
export interface Token {
  text: string;
  kind: TokenKind | null;
}

/** Splits indented JSON into coloured tokens (keys, strings, numbers, true / false / null). */
export function jsonTokens(text: string): Token[] {
  const out: Token[] = [];
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],])/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), kind: null });
    if (m[1] !== undefined) {
      out.push({ text: m[1], kind: m[2] ? "key" : "str" });
      if (m[2]) out.push({ text: m[2], kind: "punct" });
    } else if (m[3] !== undefined) out.push({ text: m[3], kind: "num" });
    else if (m[4] !== undefined) out.push({ text: m[4], kind: "lit" });
    else out.push({ text: m[5], kind: "punct" });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ text: text.slice(last), kind: null });
  return out;
}
