import { describe, expect, it } from "vitest";
import { inspect, sameName } from "./sqlInspect";
import type { Dialect } from "./sqlContext";
import type { Need, SchemaLookup } from "./sqlCompletion";

const SHOP: Record<string, Record<string, string[]>> = {
  main: {
    users: ["id", "email", "name", "created_at"],
    orders: ["id", "user_id", "total", "status"],
    Accounts: ["Id", "Label"],
  },
  billing: {
    invoices: ["id", "order_id", "amount"],
  },
};

/** A schema cache: `loaded` lists what it holds (all by default). */
function lookupOf(ns: string, opts: { tables?: boolean; columns?: boolean; namespaces?: string[] } = {}): SchemaLookup {
  const { tables = true, columns = true } = opts;
  return {
    namespace: ns,
    namespaces: opts.namespaces ?? Object.keys(SHOP),
    tables: (n) => (tables && n && SHOP[n] ? Object.keys(SHOP[n]).map((name) => ({ name, kind: "table" as const })) : undefined),
    columns: (n, table) => (columns && n && SHOP[n]?.[table] ? SHOP[n][table].map((name) => ({ name })) : undefined),
    relations: () => undefined,
  };
}

function problems(sql: string, dialect: Dialect = "sqlite", lookup = lookupOf("main")) {
  const missing: Need[] = [];
  return inspect(sql, dialect, lookup, missing).map((p) => `${p.kind}:${p.name}${p.table ? `@${p.table}` : ""}`);
}

describe("inspect: tables", () => {
  it("flags unknown tables", () => {
    expect(problems("SELECT * FROM userz")).toEqual(["table:userz"]);
    expect(problems("SELECT * FROM users u JOIN ordrs o ON o.user_id = u.id")).toEqual(["table:ordrs"]);
    expect(problems("INSERT INTO nope (a) VALUES (1)")).toEqual(["table:nope"]);
    expect(problems("UPDATE nope SET a = 1 WHERE b = 2")).toEqual(["table:nope"]);
    expect(problems("DELETE FROM nope WHERE a = 1")).toEqual(["table:nope"]);
  });

  it("knows tables, with each dialect's case rules", () => {
    expect(problems("SELECT * FROM USERS")).toEqual([]);
    expect(problems("SELECT * FROM `USERS`", "mysql")).toEqual([]);
    expect(problems("SELECT * FROM users", "postgres")).toEqual([]);
    // Postgres folds unquoted names: Accounts is "accounts", which doesn't exist.
    expect(problems("SELECT * FROM Accounts", "postgres")).toEqual(["table:Accounts"]);
    expect(problems('SELECT * FROM "Accounts"', "postgres")).toEqual([]);
    expect(problems('SELECT * FROM "users"', "postgres")).toEqual([]);
    expect(problems('SELECT * FROM "USERS"', "postgres")).toEqual(["table:USERS"]);
  });

  it("knows qualified tables, and leaves unknown schemas alone", () => {
    expect(problems("SELECT * FROM billing.invoices", "postgres")).toEqual([]);
    expect(problems("SELECT * FROM billing.invoice", "postgres")).toEqual(["table:invoice"]);
    expect(problems("SELECT * FROM pg_catalog.pg_class", "postgres")).toEqual([]);
    expect(problems("SELECT * FROM information_schema.tables", "mysql")).toEqual([]);
    expect(problems("SELECT * FROM aux.t", "sqlite")).toEqual([]);
    expect(problems("SELECT * FROM db.schema.t", "postgres")).toEqual([]);
  });

  it("looks along every schema on Postgres, without qualifier", () => {
    expect(problems("SELECT * FROM invoices", "postgres")).toEqual([]);
    expect(problems("SELECT * FROM pg_class", "postgres")).toEqual([]);
    // MySQL: the console's database only.
    expect(problems("SELECT * FROM invoices", "mysql")).toEqual(["table:invoices"]);
  });

  it("says nothing while the tables aren't loaded", () => {
    expect(problems("SELECT * FROM userz", "sqlite", lookupOf("main", { tables: false }))).toEqual([]);
    const missing: Need[] = [];
    inspect("SELECT * FROM userz", "sqlite", lookupOf("main", { tables: false }), missing);
    expect(missing).toContainEqual({ what: "tables", ns: "main" });
    // A console without a schema.
    expect(problems("SELECT * FROM userz", "mysql", { ...lookupOf("main"), namespace: null })).toEqual([]);
  });

  it("doesn't flag CTEs, subqueries, table functions or created tables", () => {
    expect(problems("WITH recent AS (SELECT * FROM orders) SELECT * FROM recent")).toEqual([]);
    expect(problems("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 3) SELECT x FROM n")).toEqual([]);
    expect(problems("SELECT * FROM (SELECT id FROM users) sub")).toEqual([]);
    expect(problems("SELECT * FROM generate_series(1, 3) g", "postgres")).toEqual([]);
    expect(problems("SELECT * FROM json_each('[1]')")).toEqual([]);
    expect(problems("SELECT * FROM pragma_table_info('users')")).toEqual([]);
    expect(problems("SELECT * FROM sqlite_master")).toEqual([]);
    expect(problems("SELECT 1 FROM dual", "mysql")).toEqual([]);
    expect(problems("CREATE TEMP TABLE scratch (a int); INSERT INTO scratch VALUES (1); SELECT a FROM scratch")).toEqual([]);
    expect(problems("SELECT * FROM later; CREATE TABLE later (x int)")).toEqual([]);
    expect(problems("SELECT * INTO backup FROM users; SELECT * FROM backup", "postgres")).toEqual([]);
  });

  it("skips DDL, and what follows USE / SET search_path", () => {
    expect(problems("CREATE TABLE fresh (id int)")).toEqual([]);
    expect(problems("DROP TABLE IF EXISTS gone")).toEqual([]);
    expect(problems("ALTER TABLE users ADD COLUMN x int")).toEqual([]);
    expect(problems("USE other; SELECT * FROM t", "mysql")).toEqual([]);
    expect(problems("SET search_path TO other; SELECT * FROM t", "postgres")).toEqual([]);
    expect(problems("SELECT * FROM t1; USE other; SELECT * FROM t2", "mysql")).toEqual(["table:t1"]);
  });

  it("ignores strings, comments and parameters", () => {
    expect(problems("SELECT 'FROM userz' FROM users -- FROM nope\n/* JOIN nada */")).toEqual([]);
    expect(problems("SELECT * FROM users WHERE id = :id AND name = ?", "sqlite")).toEqual([]);
  });
});

describe("inspect: columns", () => {
  it("flags unknown columns of known tables", () => {
    expect(problems("SELECT nme FROM users")).toEqual(["column:nme@users"]);
    expect(problems("SELECT u.nme FROM users u")).toEqual(["column:nme@users"]);
    expect(problems("SELECT * FROM users WHERE emial = 'x'")).toEqual(["column:emial@users"]);
    expect(problems("SELECT u.id, o.totl FROM users u JOIN orders o ON o.user_id = u.id")).toEqual(["column:totl@orders"]);
    expect(problems("SELECT oops FROM users u JOIN orders o ON o.user_id = u.id")).toEqual(["column:oops"]);
    expect(problems("UPDATE users SET nam = 'x' WHERE id = 1")).toEqual(["column:nam@users"]);
    expect(problems("INSERT INTO users (id, emale) VALUES (1, 'a')")).toEqual(["column:emale@users"]);
    expect(problems("SELECT users.nope FROM users")).toEqual(["column:nope@users"]);
  });

  it("knows columns, with each dialect's case rules", () => {
    expect(problems("SELECT ID, Email FROM users")).toEqual([]);
    expect(problems("SELECT ID, Email FROM users", "postgres")).toEqual([]);
    expect(problems('SELECT "Id", "Label" FROM "Accounts"', "postgres")).toEqual([]);
    expect(problems('SELECT Label FROM "Accounts"', "postgres")).toEqual(["column:Label@Accounts"]);
    expect(problems('SELECT "id" FROM "Accounts"', "postgres")).toEqual(["column:id@Accounts"]);
  });

  it("knows columns of CTEs and subqueries when it can read them", () => {
    expect(problems("WITH r AS (SELECT id, total AS amount FROM orders) SELECT amount FROM r")).toEqual([]);
    expect(problems("WITH r AS (SELECT id FROM orders) SELECT r.nope FROM r")).toEqual(["column:nope@r"]);
    expect(problems("SELECT s.n FROM (SELECT count(*) AS n FROM users) s")).toEqual([]);
    // Not readable (*): nothing said.
    expect(problems("WITH r AS (SELECT * FROM orders) SELECT whatever FROM r")).toEqual([]);
  });

  it("accepts aliases, functions, keywords and correlated columns", () => {
    expect(problems("SELECT count(*) AS n FROM users GROUP BY name ORDER BY n")).toEqual([]);
    expect(problems("SELECT total * 2 doubled FROM orders ORDER BY doubled")).toEqual([]);
    expect(problems("SELECT * FROM users u WHERE EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id AND total > 1)")).toEqual([]);
    expect(problems("SELECT id FROM users WHERE id IN (SELECT user_id FROM orders WHERE status = 'paid')")).toEqual([]);
    expect(problems("SELECT CURRENT_TIMESTAMP, rowid, upper(name) FROM users")).toEqual([]);
    expect(problems("SELECT EXTRACT(YEAR FROM created_at), created_at + INTERVAL '1 day' FROM users", "postgres")).toEqual([]);
    expect(problems("SELECT created_at + INTERVAL 1 DAY FROM users", "mysql")).toEqual([]);
    expect(problems("SELECT CAST(id AS CHAR), CONVERT(name USING utf8mb4) FROM users", "mysql")).toEqual([]);
    expect(problems("SELECT id::text, DATE '2024-01-01', ARRAY[1, 2] FROM users", "postgres")).toEqual([]);
    expect(problems("SELECT name FROM users ORDER BY name NULLS FIRST", "postgres")).toEqual([]);
    expect(problems("SELECT id, ctid, xmin FROM users", "postgres")).toEqual([]);
    expect(problems("SELECT @v := id FROM users", "mysql")).toEqual([]);
    expect(problems("INSERT INTO orders (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET total = excluded.total", "postgres")).toEqual([]);
  });

  it("stays quiet when a table in scope is unknown or unloaded", () => {
    expect(problems("SELECT whatever FROM users JOIN somewhere_else ON 1 = 1")).toEqual(["table:somewhere_else"]);
    expect(problems("SELECT whatever FROM users", "sqlite", lookupOf("main", { columns: false }))).toEqual([]);
    expect(problems("SELECT x FROM generate_series(1, 3) x", "postgres")).toEqual([]);
    expect(problems("SELECT whatever FROM aux.t", "sqlite")).toEqual([]);
    expect(problems("SELECT a FROM scratch; CREATE TEMP TABLE scratch (a int)")).toEqual([]);
    // No FROM: nothing to check against.
    expect(problems("SELECT whatever")).toEqual([]);
  });

  it("reports offsets in the script", () => {
    const sql = "SELECT 1;\nSELECT nme FROM users";
    const [p] = inspect(sql, "sqlite", lookupOf("main"), []);
    expect(sql.slice(p.start, p.end)).toBe("nme");
  });
});

describe("sameName", () => {
  it("follows the dialect", () => {
    expect(sameName("postgres", "Users", false, "users")).toBe(true);
    expect(sameName("postgres", "Users", true, "users")).toBe(false);
    expect(sameName("mysql", "USERS", true, "users")).toBe(true);
    expect(sameName("sqlite", "Users", false, "users")).toBe(true);
  });
});
