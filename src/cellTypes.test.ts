import { afterEach, describe, expect, it, vi } from "vitest";
import { fromPickerValue, nowFor, pickerKind, toPickerValue } from "./cellTypes";
import { quoteIdent, sqlString } from "./api";

describe("pickerKind", () => {
  it("maps SQL types to pickers", () => {
    expect(pickerKind("DATE")).toBe("date");
    expect(pickerKind("datetime")).toBe("datetime");
    expect(pickerKind("timestamp with time zone")).toBe("datetime");
    expect(pickerKind("timestamptz")).toBe("datetime");
    expect(pickerKind("time")).toBe("time");
    expect(pickerKind("timetz")).toBe("time");
    expect(pickerKind("time(3)")).toBe("time");
    expect(pickerKind("varchar(10)")).toBeNull();
    expect(pickerKind("update_date_text")).toBeNull();
  });
});

describe("picker values", () => {
  it("DB text to picker", () => {
    expect(toPickerValue("date", "2024-01-02 10:00:00")).toBe("2024-01-02");
    expect(toPickerValue("datetime", "2024-01-02 10:11:12.123")).toBe("2024-01-02T10:11:12");
    expect(toPickerValue("datetime", "2024-01-02T10:11:12+00:00")).toBe("2024-01-02T10:11:12");
    expect(toPickerValue("time", "10:11:12.5")).toBe("10:11:12");
  });

  it("picker to DB text", () => {
    expect(fromPickerValue("datetime", "2024-01-02T10:11", "datetime")).toBe("2024-01-02 10:11:00");
    expect(fromPickerValue("datetime", "2024-01-02T10:11:12", "timestamptz")).toBe("2024-01-02 10:11:12+00:00");
    expect(fromPickerValue("time", "08:30", "time")).toBe("08:30:00");
    expect(fromPickerValue("date", "2024-01-02", "date")).toBe("2024-01-02");
    expect(fromPickerValue("date", "", "date")).toBe("");
  });
});

describe("nowFor", () => {
  afterEach(() => vi.useRealTimers());

  it("uses UTC for zoned types, local time otherwise", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-03-04T05:06:07Z"));
    expect(nowFor("datetime", "timestamptz")).toBe("2024-03-04T05:06:07");
    expect(nowFor("date", "timestamp with time zone")).toBe("2024-03-04");
    const local = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    expect(nowFor("time", "time")).toBe(`${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}`);
  });
});

describe("sqlString", () => {
  it("a value from the database can't end the string literal", () => {
    // On MySQL, \' is an escaped quote: without doubling the backslash this would close the string.
    expect(sqlString("mysql", "x\\' OR 1=1 -- ")).toBe("'x\\\\'' OR 1=1 -- '");
    expect(sqlString("mariadb", "a\\b")).toBe("'a\\\\b'");
    expect(sqlString("postgres", "x\\' OR 1=1")).toBe("'x\\'' OR 1=1'");
    expect(sqlString("sqlite", "it's")).toBe("'it''s'");
  });
});

describe("quoteIdent", () => {
  it("escapes per dialect", () => {
    expect(quoteIdent("mysql", "a`b")).toBe("`a``b`");
    expect(quoteIdent("mariadb", "t")).toBe("`t`");
    expect(quoteIdent("postgres", 'a"b')).toBe('"a""b"');
    expect(quoteIdent("sqlite", "t")).toBe('"t"');
  });
});

describe("brand icon colors", () => {
  it("lightens near-black brand colors until they read on the dark UI", async () => {
    const { readable } = await import("./components/KindIcon");
    // Docker's blue already reads; MariaDB's and SQLite's are near black.
    expect(readable("6172FF")).toBe("#6172ff");
    for (const hex of ["003545", "003B57"]) {
      const out = readable(hex);
      expect(out).not.toBe(`#${hex.toLowerCase()}`);
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(out.slice(i, i + 2), 16));
      // Keeps the hue: blue-green stays the strongest channel.
      expect(Math.max(r, g, b)).not.toBe(r);
    }
  });
});
