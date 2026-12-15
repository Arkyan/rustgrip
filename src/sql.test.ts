import { describe, expect, it } from "vitest";
import { splitStatements, statementAt } from "./sql";

const texts = (sql: string) => splitStatements(sql).map((s) => sql.slice(s.start, s.end));

describe("splitStatements", () => {
  it("splits on semicolons and trims", () => {
    expect(texts("SELECT 1;  SELECT 2 ;\n\nSELECT 3")).toEqual(["SELECT 1", "SELECT 2", "SELECT 3"]);
  });

  it("ignores semicolons in strings, identifiers and comments", () => {
    const sql = `SELECT 'a;b', "c;d", \`e;f\` -- x;y
FROM t /* ; */ WHERE n = 'it''s;'; SELECT 2`;
    expect(texts(sql)).toEqual([sql.slice(0, sql.indexOf("; SELECT 2")), "SELECT 2"]);
  });

  it("handles backslash escapes and MySQL # comments", () => {
    expect(texts("SELECT 'a\\';b'; # c;d\nSELECT 2")).toEqual(["SELECT 'a\\';b'", "# c;d\nSELECT 2"]);
  });

  it("keeps Postgres dollar-quoted bodies whole", () => {
    const fn = "CREATE FUNCTION f() RETURNS int AS $body$ BEGIN RETURN 1; END; $body$ LANGUAGE plpgsql";
    expect(texts(`${fn}; SELECT $$a;b$$`)).toEqual([fn, "SELECT $$a;b$$"]);
  });

  it("drops empty and comment-only statements", () => {
    expect(texts(";;  -- nothing\n; /* still nothing */ ; SELECT 1;")).toEqual(["SELECT 1"]);
  });

  it("survives unterminated strings and comments", () => {
    expect(texts("SELECT 'oops; SELECT 2")).toEqual(["SELECT 'oops; SELECT 2"]);
    expect(texts("SELECT 1 /* open")).toEqual(["SELECT 1 /* open"]);
  });

  it("offsets point into the original text", () => {
    const sql = "  SELECT 1;\n  SELECT 2";
    const [a, b] = splitStatements(sql);
    expect(a).toEqual({ start: 2, end: 10 });
    expect(sql.slice(b.start, b.end)).toBe("SELECT 2");
  });
});

describe("statementAt", () => {
  const sql = "SELECT 1;\n\nSELECT 2;\nSELECT 3";
  const at = (offset: number) => {
    const s = statementAt(sql, offset);
    return s && sql.slice(s.start, s.end);
  };

  it("finds the statement under the cursor", () => {
    expect(at(3)).toBe("SELECT 1");
    expect(at(sql.indexOf("SELECT 2") + 2)).toBe("SELECT 2");
    expect(at(sql.length)).toBe("SELECT 3");
  });

  it("right after a semicolon still means the statement before it", () => {
    expect(at(sql.indexOf(";") + 1)).toBe("SELECT 1");
  });

  it("on a blank line, falls back to the statement above", () => {
    expect(at(sql.indexOf("\n\n") + 1)).toBe("SELECT 1");
  });

  it("returns null for an empty script", () => {
    expect(statementAt("  ", 1)).toBeNull();
  });
});
