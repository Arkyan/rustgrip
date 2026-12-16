/** SQL formatting preference (keyword case), kept apart from sqlFormat.ts so the command palette
 *  doesn't pull the formatter into the main bundle. Stored in localStorage (`rustgrip.*`), which
 *  uiState.ts saves to disk with the other preferences. */

/** "preserve" (default) changes whitespace only, so formatting never touches a word of the SQL.
 *  "upper" / "lower" also recase keywords and data types: on MySQL, table names are
 *  case-sensitive on Linux and some words are both keywords and identifiers. */
export type KeywordCase = "preserve" | "upper" | "lower";

export const KEYWORD_CASES: { id: KeywordCase; label: string }[] = [
  { id: "preserve", label: "Keywords as typed" },
  { id: "upper", label: "UPPERCASE keywords" },
  { id: "lower", label: "lowercase keywords" },
];

/** Spaces per level, like the console's tab size. */
export const FORMAT_INDENT = 2;

const KEY = "rustgrip.format.keywordCase";

export function getKeywordCase(): KeywordCase {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "upper" || v === "lower" || v === "preserve") return v;
  } catch {
    /* no storage */
  }
  return "preserve";
}

export function setKeywordCase(next: KeywordCase) {
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* no storage */
  }
}
