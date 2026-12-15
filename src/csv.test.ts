import { describe, expect, it } from "vitest";
import { csvField, resultCsv, spreadsheetSafe } from "./csv";

describe("csv", () => {
  it("quotes fields only when needed", () => {
    expect(csvField(null)).toBe("");
    expect(csvField("plain")).toBe("plain");
    expect(csvField('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvField(-3.5)).toBe("-3.5");
  });

  it("prefixes text a spreadsheet would run as a formula", () => {
    for (const f of ["=1+1", "+1", "-1+2", "@SUM(A1)", "\tx", "\rx"]) expect(spreadsheetSafe(f)).toBe(`'${f}`);
    expect(spreadsheetSafe("a=b")).toBe("a=b");
    expect(spreadsheetSafe("")).toBe("");
    expect(spreadsheetSafe(null)).toBe(null);
  });

  it("leaves numbers alone, even negative or sent as strings by a numeric column", () => {
    expect(spreadsheetSafe(-5)).toBe(-5);
    expect(spreadsheetSafe(true)).toBe(true);
    expect(spreadsheetSafe("-12.50", "NUMERIC")).toBe("-12.50");
    expect(spreadsheetSafe("-9007199254740993", "BIGINT")).toBe("-9007199254740993");
    expect(spreadsheetSafe("-5", "TEXT")).toBe("'-5");
  });

  it("writes a whole result, safe only when asked", () => {
    const result = {
      columns: [
        { name: "id", typeName: "INTEGER" },
        { name: "=label", typeName: "VARCHAR" },
        { name: "total", typeName: "DECIMAL" },
      ],
      rows: [
        [-1, "=HYPERLINK(\"http://x\")", "-2.00"],
        [2, "fine", null],
      ],
    };
    expect(resultCsv(result)).toBe('id,=label,total\r\n-1,"=HYPERLINK(""http://x"")",-2.00\r\n2,fine,\r\n');
    expect(resultCsv(result, true)).toBe('id,\'=label,total\r\n-1,"\'=HYPERLINK(""http://x"")",-2.00\r\n2,fine,\r\n');
  });
});
