import { describe, expect, it } from "vitest";
import { bindScript, findParams, scriptParams, splitScript } from "./sqlParams";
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

describe("splitScript", () => {
  const texts = (sql: string, dialect: Dialect) => splitScript(sql, dialect).map((s) => sql.slice(s.start, s.end));

  it("keeps a trigger body in its statement", () => {
    const trigger = "CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE u SET n = n + 1; UPDATE v SET n = CASE WHEN n > 0 THEN 1 ELSE 0 END; END";
    expect(texts(`${trigger}; SELECT * FROM t WHERE id = :id`, "sqlite")).toEqual([trigger, "SELECT * FROM t WHERE id = :id"]);
    const sql = `${trigger}; SELECT * FROM t WHERE id = :id`;
    const { statements, keys } = scriptParams(sql, "sqlite");
    expect(keys).toEqual([":id"]);
    expect(bindScript(sql, statements, { ":id": "1" })[0]).toEqual({ parts: [trigger], slots: [], values: [] });
  });

  it("keeps MySQL routine bodies, nested blocks and their CASE / IF / LOOP together", () => {
    const proc = [
      "CREATE DEFINER=`root`@`%` PROCEDURE p(IN x INT)",
      "lbl: BEGIN",
      "  DECLARE n INT DEFAULT 0;",
      "  IF x > 0 THEN SET n = 1; ELSE SET n = 2; END IF;",
      "  CASE x WHEN 1 THEN SET n = 3; ELSE BEGIN SET n = 4; END; END CASE;",
      "  w: WHILE n < 10 DO SET n = n + 1; END WHILE w;",
      "  SELECT CASE WHEN n > 5 THEN 'a' ELSE 'b' END;",
      "END lbl",
    ].join("\n");
    expect(texts(`${proc};\nSELECT ?; SELECT 'a;b' # c;\n`, "mysql")).toEqual([proc, "SELECT ?", "SELECT 'a;b' # c;"]);
  });

  it("keeps a Postgres BEGIN ATOMIC body", () => {
    const fn = "CREATE FUNCTION f(a int) RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; SELECT CASE WHEN a > 0 THEN a END; END";
    expect(texts(`${fn}; SELECT $1`, "postgres")).toEqual([fn, "SELECT $1"]);
  });

  it("reads a statement opening with BEGIN as a transaction", () => {
    expect(texts("BEGIN; UPDATE t SET a = :a; END; COMMIT", "sqlite")).toEqual(["BEGIN", "UPDATE t SET a = :a", "END", "COMMIT"]);
    expect(texts("BEGIN TRANSACTION; SELECT 1; COMMIT", "postgres")).toEqual(["BEGIN TRANSACTION", "SELECT 1", "COMMIT"]);
    expect(texts("SELECT t.begin FROM t; SELECT 2", "postgres")).toEqual(["SELECT t.begin FROM t", "SELECT 2"]);
  });

  it("reads strings and comments as the dialect does", () => {
    // # is an operator on Postgres, a comment on MySQL.
    expect(texts("SELECT doc #> '{a}' FROM t WHERE id = $1; SELECT 2", "postgres")).toEqual(["SELECT doc #> '{a}' FROM t WHERE id = $1", "SELECT 2"]);
    expect(texts("SELECT 1 # ;\n; SELECT 2", "mysql")).toEqual(["SELECT 1 # ;", "SELECT 2"]);
    // A backslash escapes only on MySQL (and in Postgres E'' strings).
    expect(texts("SELECT 'a\\'; SELECT :x", "sqlite")).toEqual(["SELECT 'a\\'", "SELECT :x"]);
    expect(texts("SELECT 'a\\'; SELECT :x", "postgres")).toEqual(["SELECT 'a\\'", "SELECT :x"]);
    expect(texts("SELECT E'a\\'; b'; SELECT 2", "postgres")).toEqual(["SELECT E'a\\'; b'", "SELECT 2"]);
    expect(texts("SELECT 'a\\'; b'; SELECT 2", "mysql")).toEqual(["SELECT 'a\\'; b'", "SELECT 2"]);
    expect(texts("SELECT $q$ ; $q$; SELECT 2", "postgres")).toEqual(["SELECT $q$ ; $q$", "SELECT 2"]);
    expect(texts("-- only a comment;\n; /* x; */ ;SELECT 1;", "sqlite")).toEqual(["SELECT 1"]);
  });

  it("keeps the statements of a rule in parentheses together", () => {
    const rule = "CREATE RULE r AS ON INSERT TO t DO ALSO (INSERT INTO a VALUES (1); INSERT INTO b VALUES (2))";
    expect(texts(`${rule}; SELECT 1`, "postgres")).toEqual([rule, "SELECT 1"]);
  });
});
