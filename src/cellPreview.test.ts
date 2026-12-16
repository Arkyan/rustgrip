import { describe, expect, it } from "vitest";
import { jsonTokens, preview } from "./cellPreview";

describe("cell preview", () => {
  it("indents JSON objects and arrays", () => {
    const p = preview('{"theme":"dark","tags":[1,2]}')!;
    expect(p.json).toBe(true);
    expect(p.text).toBe('{\n  "theme": "dark",\n  "tags": [\n    1,\n    2\n  ]\n}');
    expect(p.lines).toBe(7);
    expect(p.length).toBe(29);
  });

  it("keeps text, numbers and broken JSON as they are", () => {
    expect(preview("hello\nworld")).toEqual({ text: "hello\nworld", json: false, length: 11, lines: 2 });
    expect(preview(42)).toMatchObject({ text: "42", json: false });
    expect(preview("{not json")).toMatchObject({ text: "{not json", json: false });
    expect(preview(null)).toBeNull();
  });

  it("colours JSON tokens and keeps every character", () => {
    const text = '{\n  "a": "x:y",\n  "n": -1.5e3,\n  "ok": true,\n  "z": null\n}';
    const tokens = jsonTokens(text);
    expect(tokens.map((t) => t.text).join("")).toBe(text);
    const of = (kind: string) => tokens.filter((t) => t.kind === kind).map((t) => t.text);
    expect(of("key")).toEqual(['"a"', '"n"', '"ok"', '"z"']);
    expect(of("str")).toEqual(['"x:y"']);
    expect(of("num")).toEqual(["-1.5e3"]);
    expect(of("lit")).toEqual(["true", "null"]);
  });

  it("handles escaped quotes in strings", () => {
    const tokens = jsonTokens('{"q": "say \\"hi\\""}');
    expect(tokens.filter((t) => t.kind === "str").map((t) => t.text)).toEqual(['"say \\"hi\\""']);
  });
});
