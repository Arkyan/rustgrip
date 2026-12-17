import { describe, expect, it } from "vitest";
import { isPasteKey, needsConfirm, parseClipboard, parseDelimited, planPaste, type PasteOptions } from "./gridPaste";
import { editKey, withEdits } from "./rowEdits";

describe("parsing the clipboard", () => {
  it("reads TSV as Excel writes it: quoted fields with tabs, line breaks and quotes", () => {
    expect(parseClipboard('a\tb\r\n"multi\r\nline"\t"say ""hi"""\r\n')).toEqual([
      ["a", "b"],
      ["multi\r\nline", 'say "hi"'],
    ]);
  });

  it("keeps empty fields and quotes in the middle of a field", () => {
    expect(parseClipboard('1\t\t3\nsay "hi"\tx\t')).toEqual([
      ["1", "", "3"],
      ['say "hi"', "x", ""],
    ]);
  });

  it("reads CSV when every line has the same number of fields", () => {
    expect(parseClipboard('id,name\n1,"Doe, John"\n2,x')).toEqual([
      ["id", "name"],
      ["1", "Doe, John"],
      ["2", "x"],
    ]);
  });

  it("reads one value per line otherwise", () => {
    expect(parseClipboard("Paris, France")).toEqual([["Paris, France"]]);
    expect(parseClipboard("a\nb, c\n")).toEqual([["a"], ["b, c"]]);
    expect(parseClipboard("")).toEqual([]);
  });

  it("keeps quotes that don't quote a whole field", () => {
    expect(parseClipboard('"hello" world')).toEqual([['"hello" world']]);
    expect(parseClipboard('"hello"')).toEqual([['"hello"']]);
    // An opening quote never closed: plain text, the lines stay rows.
    expect(parseClipboard('"abc\nline2\nline3')).toEqual([['"abc'], ["line2"], ["line3"]]);
    expect(parseClipboard('"a" b\tc\n"x\ty')).toEqual([
      ['"a" b', "c"],
      ['"x', "y"],
    ]);
    // TSV: a quoted field that didn't need its quotes is the value as is.
    expect(parseClipboard('"id"\tx')).toEqual([['"id"', "x"]]);
    // One column copied from Excel or the grid: a value with a line break, or quotes, is quoted.
    expect(parseClipboard('"line1\r\nline2"\r\n"""q"""\r\n')).toEqual([["line1\r\nline2"], ['"q"']]);
    // CSV: any field quoted whole is unquoted (some writers quote them all).
    expect(parseClipboard('"a","b"\n"1",2')).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("handles a lone carriage return and a trailing separator", () => {
    expect(parseDelimited("a;b\rc;", ";")).toEqual([
      ["a", "b"],
      ["c", ""],
    ]);
  });
});

describe("the paste key", () => {
  const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }>) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods });
  const grid = { closest: () => null };

  it("is Ctrl+V or Cmd+V on the grid", () => {
    expect(isPasteKey(key("v", { ctrlKey: true }), grid)).toBe(true);
    expect(isPasteKey(key("V", { metaKey: true }), grid)).toBe(true);
    expect(isPasteKey(key("v", { ctrlKey: true }), null)).toBe(true);
    expect(isPasteKey(key("v", {}), grid)).toBe(false);
    expect(isPasteKey(key("v", { ctrlKey: true, altKey: true }), grid)).toBe(false);
    expect(isPasteKey(key("c", { ctrlKey: true }), grid)).toBe(false);
  });

  it("is left to a field inside the grid", () => {
    const input = { closest: (s: string) => (s.includes("input") ? {} : null) };
    expect(isPasteKey(key("v", { ctrlKey: true }), input)).toBe(false);
  });
});

describe("planning a paste", () => {
  const base: PasteOptions = {
    start: { r: 1, c: 1 },
    view: [0, 1, 2],
    columns: ["id", "name", "score"],
    rowCount: 3,
    addRows: true,
    editable: () => true,
  };

  it("fills from the selected cell and adds rows past the last one", () => {
    const plan = planPaste(
      [
        ["a", "1"],
        ["b", ""],
        ["c", ""],
      ],
      base,
    );
    expect(plan.cells).toEqual([
      { row: 1, col: 1, value: "a" },
      { row: 1, col: 2, value: "1" },
      { row: 2, col: 1, value: "b" },
      { row: 2, col: 2, value: null },
      // A new row: the empty field keeps the column's DEFAULT.
      { row: 3, col: 1, value: "c" },
    ]);
    expect(plan.newRows).toBe(1);
    expect(needsConfirm(plan, base.start, 3)).toBe(false);
  });

  it("follows the view's order (sorted grid)", () => {
    const plan = planPaste([["x"], ["y"]], { ...base, view: [2, 0, 1], start: { r: 0, c: 1 } });
    expect(plan.cells.map((c) => c.row)).toEqual([2, 0]);
  });

  it("skips values past the last column, read-only cells and, without new rows, extra rows", () => {
    const plan = planPaste(
      [
        ["a", "1", "extra"],
        ["b", "2", "extra"],
        ["c", "3", "extra"],
      ],
      { ...base, addRows: false, editable: (_r, c) => c !== 2 },
    );
    expect(plan.cells).toEqual([
      { row: 1, col: 1, value: "a" },
      { row: 2, col: 1, value: "b" },
    ]);
    expect(plan).toMatchObject({ outside: 2, readOnly: 2, dropped: 1, newRows: 0 });
    expect(needsConfirm(plan, base.start, 3)).toBe(true);
  });

  it("skips a header line naming the columns", () => {
    const plan = planPaste(
      [
        ["ID", "Name", "score"],
        ["9", "z", "1"],
      ],
      { ...base, start: { r: 0, c: 0 } },
    );
    expect(plan.header).toBe(true);
    expect(plan.cells).toHaveLength(3);
  });

  it("asks when whole rows don't have the table's column count", () => {
    const plan = planPaste(
      [
        ["1", "a"],
        ["2", "b"],
      ],
      { ...base, start: { r: 0, c: 0 } },
    );
    expect(needsConfirm(plan, { c: 0 }, 3)).toBe(true);
  });

  it("fills a multi-cell selection with one value", () => {
    const plan = planPaste([["0"]], { ...base, selection: { rows: [0, 2], cols: [1, 2] } });
    expect(plan.cells).toHaveLength(4);
    expect(plan.cells.every((c) => c.value === "0")).toBe(true);
  });
});

describe("pasted values as pending edits", () => {
  it("records them in one go, dropping values equal to the row as read", () => {
    const rows = [
      [1, "ada"],
      [2, "bob"],
    ];
    const before = new Map([[editKey(1, 1), "kept"]]);
    const next = withEdits(
      before,
      [
        { row: 0, col: 1, value: "ada" },
        { row: 1, col: 0, value: "20" },
        { row: 2, col: 1, value: null },
      ],
      (r) => rows[r],
    );
    expect([...next]).toEqual([
      [editKey(1, 1), "kept"],
      [editKey(1, 0), "20"],
      [editKey(2, 1), null],
    ]);
    expect(before.size).toBe(1);
  });
});
