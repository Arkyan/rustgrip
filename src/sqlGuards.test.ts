import { describe, expect, it } from "vitest";
import { findDangers } from "./sqlGuards";
import type { Dialect } from "./sqlContext";

const kinds = (sql: string, d: Dialect = "postgres") => findDangers(sql, d).map((x) => x.kind);

describe("findDangers", () => {
  it("flags DELETE and UPDATE without WHERE", () => {
    expect(kinds("DELETE FROM users")).toEqual(["delete"]);
    expect(kinds("update users set name = 'x'")).toEqual(["update"]);
    expect(kinds("DELETE FROM users WHERE id = 1")).toEqual([]);
    expect(kinds("UPDATE users SET name = 'x' WHERE id = 1")).toEqual([]);
  });

  it("flags TRUNCATE and DROP", () => {
    expect(kinds("TRUNCATE TABLE logs")).toEqual(["truncate"]);
    expect(kinds("drop table if exists logs")).toEqual(["drop"]);
    expect(kinds("DROP DATABASE shop", "mysql")).toEqual(["drop"]);
  });

  it("isn't fooled by comments and strings", () => {
    expect(kinds("DELETE FROM users -- WHERE id = 1")).toEqual(["delete"]);
    expect(kinds("DELETE FROM users /* WHERE id = 1 */")).toEqual(["delete"]);
    expect(kinds("UPDATE t SET note = 'WHERE id = 1'")).toEqual(["update"]);
    expect(kinds('UPDATE t SET "where" = 1')).toEqual(["update"]);
    expect(kinds("UPDATE t SET note = \"x WHERE y\"", "mysql")).toEqual(["update"]);
    expect(kinds("# DELETE FROM users\nSELECT 1", "mysql")).toEqual([]);
    expect(kinds("-- DROP TABLE x\nSELECT 'DELETE FROM t'")).toEqual([]);
  });

  it("wants the statement's own WHERE, not a subquery's", () => {
    expect(kinds("UPDATE t SET x = (SELECT max(y) FROM u WHERE u.id = 1)")).toEqual(["update"]);
    expect(kinds("DELETE FROM t USING u WHERE t.id = u.id")).toEqual([]);
    expect(kinds("DELETE FROM t WHERE id IN (SELECT id FROM u)")).toEqual([]);
    expect(kinds("UPDATE t JOIN u ON (u.id = t.id) SET t.x = 1", "mysql")).toEqual(["update"]);
  });

  it("looks past CTEs", () => {
    expect(kinds("WITH x AS (SELECT 1 WHERE true) DELETE FROM t")).toEqual(["delete"]);
    expect(kinds("WITH x AS (SELECT id FROM u) DELETE FROM t WHERE id IN (SELECT id FROM x)")).toEqual([]);
    expect(kinds("WITH RECURSIVE x(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM x WHERE n < 3) UPDATE t SET a = 1")).toEqual(["update"]);
    // A data-modifying CTE (Postgres).
    expect(kinds("WITH gone AS (DELETE FROM t RETURNING *) SELECT count(*) FROM gone")).toEqual(["delete"]);
    expect(kinds("WITH gone AS MATERIALIZED (DELETE FROM t WHERE a = 1 RETURNING *) SELECT * FROM gone")).toEqual([]);
    expect(kinds("WITH a AS (SELECT 1), b AS (UPDATE t SET x = 1 RETURNING x) SELECT * FROM b")).toEqual(["update"]);
  });

  it("leaves other statements alone", () => {
    expect(kinds("SELECT * FROM t")).toEqual([]);
    expect(kinds("INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET x = 1")).toEqual([]);
    expect(kinds("INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE x = 1", "mysql")).toEqual([]);
    expect(kinds("CREATE TABLE t (id int REFERENCES u ON DELETE CASCADE ON UPDATE CASCADE)")).toEqual([]);
    expect(kinds("SELECT * FROM t FOR UPDATE")).toEqual([]);
    expect(kinds("CREATE TRIGGER tr AFTER DELETE ON t BEGIN SELECT 1; END", "sqlite")).toEqual([]);
    expect(kinds("GRANT UPDATE, DELETE ON t TO bob")).toEqual([]);
    expect(kinds("ALTER TABLE t DROP COLUMN x")).toEqual([]);
  });

  it("checks EXPLAIN ANALYZE, which runs the statement", () => {
    expect(kinds("EXPLAIN ANALYZE DELETE FROM t")).toEqual(["delete"]);
    expect(kinds("EXPLAIN (ANALYZE, BUFFERS) UPDATE t SET x = 1")).toEqual(["update"]);
    expect(kinds("EXPLAIN DELETE FROM t")).toEqual([]);
    expect(kinds("ANALYZE DELETE FROM t", "mysql")).toEqual(["delete"]);
  });

  it("reports each statement of a script", () => {
    const sql = "DELETE FROM a;\nSELECT 1;\nUPDATE b SET x = 1 WHERE id = 2;\nTRUNCATE c";
    const found = findDangers(sql, "mysql");
    expect(found.map((d) => d.kind)).toEqual(["delete", "truncate"]);
    expect(sql.slice(found[1].start, found[1].end)).toBe("TRUNCATE c");
  });
});
