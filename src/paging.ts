import type { ResultPage, ScriptResult } from "./api";

/** Rows asked for per page when loading more of a console result. */
export const PAGE_SIZE = 10_000;
/** "Load all" asks before going past this many rows. */
export const CONFIRM_ROWS = 200_000;

/** Load more / load all for a console result that stopped at the row cap. */
export interface Paging {
  onLoadMore: (all: boolean) => void;
  /** Stops "Load all" after the page being read; the rest stays available. */
  onStop: () => void;
}

/** Index of the result that has more rows to fetch, or -1. */
export function pagedIndex(r: ScriptResult): number {
  return r.results.findIndex((x) => x.cursor != null);
}

/** Adds a page to the paged result; once complete, the statements that ran after it follow. */
export function appendPage(r: ScriptResult, page: ResultPage): ScriptResult {
  const at = pagedIndex(r);
  if (at < 0) return r;
  const set = r.results[at];
  const results = r.results.slice();
  results[at] = { ...set, rows: set.rows.concat(page.rows), cursor: page.more ? set.cursor : null };
  return { ...r, results: results.concat(page.rest), error: page.error ?? r.error };
}

/** The paged result can't give more rows (released, connection closed...). */
export function dropCursor(r: ScriptResult): ScriptResult {
  return { ...r, results: r.results.map((x) => (x.cursor != null ? { ...x, cursor: null, truncated: true } : x)) };
}

/** True when going from `before` to `after` loaded rows crosses the "Load all" confirmation size. */
export function crossesConfirm(before: number, after: number, limit = CONFIRM_ROWS): boolean {
  return before < limit && after >= limit;
}
