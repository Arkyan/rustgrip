import { describe, expect, it } from "vitest";
import { MAX_COL_W, MIN_COL_W, SAMPLE_ROWS, columnValues, contentWidth, estimate, fitWidth, headerWidth, initialWidths, scaleWidths } from "./gridWidths";

describe("grid column widths", () => {
  it("leaves room for the name and the whole type of a short column", () => {
    // "score" (real) with values like 4.8: the header, not the values, sets the width.
    const w = fitWidth({ name: "score", typeName: "REAL" }, [4.8, null, 14.4]);
    expect(w).toBe(headerWidth("score", "REAL", 0));
    expect(w).toBeGreaterThanOrEqual(estimate("score", "head") + estimate("real", "type") + 30);
  });

  it("fits the widest value of the sampled rows", () => {
    const values = ["a", "alice.martin@example.com", "bob"];
    expect(fitWidth({ name: "e", typeName: "" }, values)).toBe(contentWidth(values));
    expect(contentWidth(["x".repeat(10)])).toBeGreaterThan(contentWidth(["x".repeat(5)]));
  });

  it("counts NULL and the JSON icon", () => {
    expect(contentWidth([null])).toBe(contentWidth(["NULL"]));
    expect(contentWidth(['{"a":1}'])).toBeGreaterThan(contentWidth(['"a":1}x']));
  });

  it("stays within the minimum and the maximum", () => {
    expect(fitWidth({ name: "i", typeName: "" }, [1])).toBe(MIN_COL_W);
    expect(fitWidth({ name: "doc", typeName: "text" }, ["x".repeat(5000)])).toBe(MAX_COL_W);
  });

  it("gives the header's icons their room", () => {
    expect(headerWidth("id", "integer", 2)).toBeGreaterThan(headerWidth("id", "integer", 0));
  });

  it("caps the type's share of the header", () => {
    const long = headerWidth("at", "timestamp with time zone without anything else at all", 0);
    expect(long).toBeLessThan(estimate("at", "head") + 200);
  });

  it("samples the first rows only, in the order given", () => {
    const rows = Array.from({ length: SAMPLE_ROWS + 10 }, (_, i) => [i < SAMPLE_ROWS ? "a short value" : "a much longer value than the others"]);
    expect(initialWidths([{ name: "v", typeName: "" }], rows)).toEqual([contentWidth(["a short value"])]);
    expect([...columnValues(rows, 0, 2, [SAMPLE_ROWS + 1, 0])]).toEqual(["a much longer value than the others", "a short value"]);
  });

  it("uses the given measure", () => {
    const wide = () => 1000;
    expect(fitWidth({ name: "a", typeName: "" }, ["b"], wide)).toBe(MAX_COL_W);
  });
});

describe("scaleWidths", () => {
  it("keeps each column's proportion, widths set by hand included", () => {
    expect(scaleWidths([100, 600], 1.2)).toEqual([120, 720]);
    expect(scaleWidths([100, 600], 1)).toEqual([100, 600]);
  });
  it("never goes below the minimum width", () => {
    expect(scaleWidths([MIN_COL_W, 200], 0.8)).toEqual([MIN_COL_W, 160]);
  });
});
