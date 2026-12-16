import type { RunState } from "./App";

/** What the console's status bar says about the last run: rows shown, rows changed, time. */
export interface RunSummary {
  /** Rows of the last result with columns (documents for MongoDB). */
  rows: number | null;
  /** More rows can be fetched (the row cap stopped the result). */
  more: boolean;
  /** Rows changed by the statements without a result set. */
  affected: number | null;
  /** Statements that ran (SQL) or entries of the last run (Redis, MongoDB). */
  statements: number;
  elapsedMs: number;
  failed: boolean;
  cancelled: boolean;
}

export function runSummary(run: RunState | undefined): RunSummary | null {
  if (!run || run.running) return null;
  if (run.explain) return { rows: null, more: false, affected: null, statements: 1, elapsedMs: run.explain.elapsedMs, failed: false, cancelled: false };
  if (run.result) {
    const sets = run.result.results;
    const withRows = [...sets].reverse().find((s) => s.columns.length > 0);
    const changes = sets.filter((s) => s.columns.length === 0);
    return {
      rows: withRows ? withRows.rows.length : null,
      more: !!withRows && (withRows.cursor != null || withRows.truncated),
      affected: changes.length ? changes.reduce((n, s) => n + s.rowsAffected, 0) : null,
      statements: sets.length,
      elapsedMs: run.result.elapsedMs,
      failed: !!run.result.error && !run.cancelled,
      cancelled: !!run.result.error && !!run.cancelled,
    };
  }
  const redis = run.redis?.entries.at(-1);
  if (redis) {
    return { rows: null, more: false, affected: null, statements: 1, elapsedMs: redis.elapsedMs, failed: !!redis.error, cancelled: false };
  }
  const mongo = run.mongo?.entries.at(-1);
  if (mongo) {
    const docs = mongo.reply?.type === "docs" ? mongo.reply.docs.length + (mongo.more?.length ?? 0) : null;
    return { rows: docs, more: !!mongo.open, affected: null, statements: 1, elapsedMs: mongo.elapsedMs, failed: !!mongo.error, cancelled: false };
  }
  return null;
}

/** Editor height when the split was never dragged: its lines plus two empty ones, at least
 *  six lines (the pane's CSS caps it at about half the console). */
export const LINE_H = 21;
const EDITOR_PAD = 10 + 8;
export function autoEditorHeight(lines: number): number {
  return Math.max(6, lines + 2) * LINE_H + EDITOR_PAD;
}

export const lineCount = (text: string) => {
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
};
