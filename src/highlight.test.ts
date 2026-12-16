import { describe, expect, it } from "vitest";
import { highlightParts } from "./highlight";

describe("tree filter highlight", () => {
  it("marks the first match, ignoring case", () => {
    expect(highlightParts("Order_Items", "item")).toEqual([
      { text: "Order_", match: false },
      { text: "Item", match: true },
      { text: "s", match: false },
    ]);
    expect(highlightParts("users", "USERS")).toEqual([{ text: "users", match: true }]);
  });

  it("leaves names without a match (or without a filter) whole", () => {
    expect(highlightParts("users", "")).toEqual([{ text: "users", match: false }]);
    expect(highlightParts("users", "  ")).toEqual([{ text: "users", match: false }]);
    expect(highlightParts("users", "zz")).toEqual([{ text: "users", match: false }]);
  });
});
