import { describe, expect, it } from "vitest";
import { bindScript, findParams, scriptParams } from "./sqlParams";
import type { Dialect } from "./sqlContext";

const keys = (sql: string, d: Dialect) => findParams(sql, d).map((p) => p.key);

describe("findParams", () => {
  it("finds named parameters in every dialect", () => {
    for (const d of ["mysql", "postgres", "sqlite"] as Dialect[]) {
      expect(keys("SELECT * FROM t WHERE id = :id AND name=:name_2", d)).toEqual([":id", ":name_2"]);
      expect(keys("SELECT :a, :a", d)).toEqual([":a", ":a"]);
      expect(keys("SELECT * FROM t WHERE x IN (:a,:b)", d)).toEqual([":a", ":b"]);
    }
  });

  it("gives offsets covering the placeholder", () => {
    const sql = "SELECT * FROM t WHERE id = :id";
    const [p] = findParams(sql, "postgres");
    expect(sql.slice(p.start, p.end)).toBe(":id");
    const [q] = findParams("SELECT $12", "postgres");
    expect(q).toMatchObject({ key: "$12", kind: "numbered", start: 7, end: 10 });
  });

  it("skips strings, comments and quoted names", () => {
    expect(keys("SELECT ':x', \"a:b\", `c:d` -- :y\n/* :z ? */ FROM t", "mysql")).toEqual([]);
    expect(keys("SELECT ':x', \"col:x\" -- :y\n/* :z $1 */ FROM t", "postgres")).toEqual([]);
    expect(keys("SELECT ':x', [col:x], \"a?b\" FROM t -- ?", "sqlite")).toEqual([]);
    // MySQL: backslash escapes and double-quoted strings; `#` comments.
    expect(keys("SELECT 'it\\'s :x', \"also :y ?\" # :z ?\nFROM t", "mysql")).toEqual([]);
    // Postgres: E'' strings, dollar-quoted bodies.
    expect(keys("SELECT E'it\\'s :x', $$ :y $1 $$, $fn$ :z $fn$", "postgres")).toEqual([]);
  });

  it("ignores Postgres casts, := and array slices", () => {
    expect(keys("SELECT x::int, '1'::text, y :: date FROM t", "postgres")).toEqual([]);
    expect(keys("SELECT f(a := 1), arr[1:n], arr[lo:hi] FROM t", "postgres")).toEqual([]);
    // A parameter still counts next to a cast.
    expect(keys("SELECT :v::int, $1::text", "postgres")).toEqual([":v", "$1"]);
  });

  it("never takes ? on Postgres (jsonb operators)", () => {
    expect(keys("SELECT * FROM t WHERE doc ? 'k' AND doc ?| array['a'] AND doc ?& array['b']", "postgres")).toEqual([]);
    expect(keys("SELECT * FROM t WHERE id = $1 AND x = $2 OR y = $1", "postgres")).toEqual(["$1", "$2", "$1"]);
  });

  it("numbers ? across the text", () => {
    expect(keys("SELECT * FROM t WHERE a = ? AND b = ?", "mysql")).toEqual(["?1", "?2"]);
    expect(keys("INSERT INTO t VALUES (?, ?, ?)", "sqlite")).toEqual(["?1", "?2", "?3"]);
    expect(findParams("SELECT ?", "mysql", 4).map((p) => p.key)).toEqual(["?4"]);
  });

  it("reads SQLite ?NNN and @name", () => {
    expect(keys("SELECT ?2, ?1, @who", "sqlite")).toEqual(["?2", "?1", "@who"]);
    // @name isn't a parameter elsewhere: MySQL user variables, Postgres operators.
    expect(keys("SET @n = 1; SELECT @n, @@version", "mysql")).toEqual([]);
    expect(keys("SELECT * FROM t WHERE tags @> '{a}' AND v @@ q", "postgres")).toEqual([]);
  });

  it("ignores MySQL := and labels, and $ inside names", () => {
    expect(keys("SELECT @x := 1", "mysql")).toEqual([]);
    expect(keys("lbl:LOOP LEAVE lbl; END LOOP", "mysql")).toEqual([]);
    expect(keys("SELECT a$1, price$ FROM t", "postgres")).toEqual([]);
    // Time literals are strings.
    expect(keys("SELECT * FROM t WHERE at > '12:30:00'", "mysql")).toEqual([]);
  });
});

describe("scriptParams and bindScript", () => {
  it("lists each parameter once, ? numbered across statements", () => {
    const sql = "SELECT * FROM a WHERE id = :id;\nUPDATE b SET x = ? WHERE id = :id;\nSELECT ?";
    const { statements, keys } = scriptParams(sql, "mysql");
    expect(keys).toEqual([":id", "?1", "?2"]);
    expect(statements).toHaveLength(3);
    expect(statements[2].refs.map((r) => r.key)).toEqual(["?2"]);
  });

  it("splits each statement around its placeholders", () => {
    const sql = "SELECT :a, :b, :a FROM t; SELECT 1";
    const { statements } = scriptParams(sql, "postgres");
    const bound = bindScript(sql, statements, { ":a": "x", ":b": null });
    expect(bound).toEqual([
      { parts: ["SELECT ", ", ", ", ", " FROM t"], slots: [1, 2, 1], values: ["x", null] },
      { parts: ["SELECT 1"], slots: [], values: [] },
    ]);
  });

  it("leaves the parameters of PREPARE and routine bodies alone", () => {
    expect(scriptParams("PREPARE p(int) AS SELECT $1; EXECUTE p(1)", "postgres").keys).toEqual([]);
    expect(scriptParams("CREATE FUNCTION f(int) RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT $1; END", "postgres").keys).toEqual([]);
    expect(scriptParams("CREATE OR REPLACE PROCEDURE p(a int) LANGUAGE sql AS $$ SELECT $1 $$; SELECT :x", "postgres").keys).toEqual([":x"]);
  });

  it("binds a missing value as NULL", () => {
    const sql = "SELECT ?";
    const { statements } = scriptParams(sql, "sqlite");
    expect(bindScript(sql, statements, {})).toEqual([{ parts: ["SELECT ", ""], slots: [1], values: [null] }]);
  });
});
