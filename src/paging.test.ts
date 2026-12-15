import { describe, expect, it } from "vitest";
import type { ScriptResult, StatementResult } from "./api";
import { appendPage, crossesConfirm, dropCursor, pagedIndex } from "./paging";

const set = (rows: number[], extra: Partial<StatementResult> = {}): StatementResult => ({
  columns: [{ name: "x", typeName: "INTEGER" }],
  rows: rows.map((x) => [x]),
  rowsAffected: 0,
  truncated: false,
  elapsedMs: 1,
  ...extra,
});

const script = (...results: StatementResult[]): ScriptResult => ({ results, error: null, elapsedMs: 1 });

describe("result paging", () => {
  it("finds the result with more rows", () => {
    expect(pagedIndex(script(set([1])))).toBe(-1);
    expect(pagedIndex(script(set([1]), set([2], { cursor: 7 })))).toBe(1);
  });

  it("appends pages in order and keeps the cursor while more remain", () => {
    const r = script(set([0]), set([1, 2], { cursor: 3 }));
    const p1 = appendPage(r, { rows: [[3], [4]], more: true, rest: [], error: null });
    expect(p1.results[1].rows).toEqual([[1], [2], [3], [4]]);
    expect(p1.results[1].cursor).toBe(3);
    expect(r.results[1].rows).toHaveLength(2); // not mutated
    const tail = set([9]);
    const p2 = appendPage(p1, { rows: [[5]], more: false, rest: [tail], error: null });
    expect(p2.results.map((x) => x.rows.length)).toEqual([1, 5, 1]);
    expect(p2.results[1].cursor).toBeNull();
    expect(p2.results[2]).toBe(tail);
    expect(pagedIndex(p2)).toBe(-1);
  });

  it("keeps a page's error and ignores pages without a paged result", () => {
    const r = script(set([1], { cursor: 1 }));
    expect(appendPage(r, { rows: [], more: false, rest: [], error: "boom" }).error).toBe("boom");
    const done = script(set([1]));
    expect(appendPage(done, { rows: [[2]], more: false, rest: [], error: null })).toBe(done);
  });

  it("drops a cursor that can't give more rows", () => {
    const r = dropCursor(script(set([1], { cursor: 1 })));
    expect(r.results[0].cursor).toBeNull();
    expect(r.results[0].truncated).toBe(true);
  });

  it("asks once when load all goes past the size", () => {
    expect(crossesConfirm(190_000, 200_000)).toBe(true);
    expect(crossesConfirm(10_000, 20_000)).toBe(false);
    expect(crossesConfirm(200_000, 210_000)).toBe(false);
    expect(crossesConfirm(5, 12, 10)).toBe(true);
  });
});
