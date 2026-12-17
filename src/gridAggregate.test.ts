import { describe, expect, it } from "vitest";
import type { Cell } from "./api";
import { aggregate, Aggregator, fmtFloat } from "./gridAggregate";

const of = (type: string, ...values: Cell[]) => values.map((v) => [v, type] as [Cell, string]);

describe("aggregates of the selection", () => {
  it("counts cells and NULLs, and sums numbers", () => {
    expect(aggregate(of("INTEGER", 1, 2, null, 3, 4))).toEqual({ cells: 5, nulls: 1, numbers: 4, sum: "10", avg: "2.5", min: "1", max: "4" });
  });

  it("has no numeric aggregates without numbers", () => {
    expect(aggregate(of("TEXT", "a", "12", null))).toEqual({ cells: 3, nulls: 1, numbers: 0, sum: null, avg: null, min: null, max: null });
  });

  it("only counts the numbers of a mixed selection", () => {
    const a = aggregate([...of("TEXT", "x"), ...of("REAL", 1.5, 2.5)]);
    expect(a).toMatchObject({ cells: 3, numbers: 2, sum: "4", avg: "2", min: "1.5", max: "2.5" });
  });

  it("sums integers exactly past 2^53", () => {
    const big = "9007199254740993";
    const a = aggregate(of("BIGINT", big, 1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER));
    expect(a.sum).toBe((BigInt(big) + 1n + 2n * BigInt(Number.MAX_SAFE_INTEGER)).toString());
    expect(a.max).toBe(big);
    expect(a.min).toBe("1");
    // Two values equal as JS numbers: the exact one wins.
    expect(aggregate(of("BIGINT", "9007199254740993", "9007199254740992")).max).toBe("9007199254740993");
  });

  it("shows decimal sums without the floating point noise", () => {
    expect(aggregate(of("DECIMAL(10,2)", "0.10", "0.20")).sum).toBe("0.3");
    expect(fmtFloat(0.1 + 0.2)).toBe("0.3");
    const many = new Aggregator();
    for (let i = 0; i < 100_000; i++) many.add("19.99", "NUMERIC");
    expect(many.result().sum).toBe("1999000");
    expect(many.result().avg).toBe("19.99");
  });

  it("keeps a decimal min / max as written", () => {
    expect(aggregate(of("NUMERIC", "12.50", "3.10"))).toMatchObject({ min: "3.10", max: "12.50" });
  });

  it("handles a big selection quickly", () => {
    const a = new Aggregator();
    const t0 = performance.now();
    for (let i = 0; i < 1_000_000; i++) a.add(i % 10 ? i : null, "INTEGER");
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(a.result()).toMatchObject({ cells: 1_000_000, nulls: 100_000, numbers: 900_000 });
  });
});
