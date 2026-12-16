import { describe, expect, it } from "vitest";
import { LINE_H, autoEditorHeight, lineCount, runSummary } from "./consoleStatus";
import type { RunState } from "./App";
import type { StatementResult } from "./api";

const set = (rows: number, cols = 1, extra: Partial<StatementResult> = {}): StatementResult => ({
  columns: Array.from({ length: cols }, (_, i) => ({ name: `c${i}`, typeName: "int" })),
  rows: Array.from({ length: rows }, () => Array.from({ length: cols }, () => 1)),
  rowsAffected: 0,
  truncated: false,
  elapsedMs: 1,
  ...extra,
});

describe("console status", () => {
  it("says nothing before a run and while one runs", () => {
    expect(runSummary(undefined)).toBeNull();
    expect(runSummary({ running: true })).toBeNull();
  });

  it("counts the rows of the last result set and the changed rows", () => {
    const run: RunState = {
      running: false,
      result: { results: [set(3), set(0, 0, { rowsAffected: 2 }), set(0, 0, { rowsAffected: 5 })], error: null, elapsedMs: 12 },
    };
    expect(runSummary(run)).toEqual({ rows: 3, more: false, affected: 7, statements: 3, elapsedMs: 12, failed: false, cancelled: false });
  });

  it("flags more rows, failures and cancellations", () => {
    expect(runSummary({ running: false, result: { results: [set(500, 1, { cursor: 4 })], error: null, elapsedMs: 1 } })?.more).toBe(true);
    expect(runSummary({ running: false, result: { results: [], error: "boom", elapsedMs: 1 } })).toMatchObject({ failed: true, cancelled: false, rows: null });
    expect(runSummary({ running: false, cancelled: true, result: { results: [], error: "cancelled", elapsedMs: 1 } })).toMatchObject({ failed: false, cancelled: true });
  });

  it("reads the last entry of a Redis or MongoDB console", () => {
    const redis: RunState = { running: false, redis: { multi: false, entries: [{ id: 1, db: 0, command: "GET a", reply: null, refused: null, unconfirmed: null, error: "ERR", elapsedMs: 3 }] } };
    expect(runSummary(redis)).toMatchObject({ failed: true, elapsedMs: 3, rows: null });
    const mongo: RunState = {
      running: false,
      mongo: { entries: [{ id: 1, db: "shop", statement: "db.a.find()", reply: { type: "docs", docs: ["{}", "{}"], cursor: 9 }, refused: null, unconfirmed: null, error: null, elapsedMs: 4, more: ["{}"], open: true }] },
    };
    expect(runSummary(mongo)).toMatchObject({ rows: 3, more: true, elapsedMs: 4 });
  });

  it("fits the editor to its text, with at least six lines", () => {
    expect(autoEditorHeight(1)).toBe(autoEditorHeight(4));
    expect(autoEditorHeight(10) - autoEditorHeight(9)).toBe(LINE_H);
    expect(lineCount("a\nb\nc")).toBe(3);
    expect(lineCount("")).toBe(1);
  });
});
