import { describe, expect, it } from "vitest";
import { definitionAt } from "./sqlDefinition";
import type { Dialect } from "./sqlContext";
import type { SchemaLookup } from "./sqlCompletion";

const SHOP: Record<string, Record<string, string[]>> = {
  public: { users: ["id", "email", "name"], orders: ["id", "user_id", "total"] },
  billing: { invoices: ["id", "amount"] },
};

const lookup: SchemaLookup = {
  namespace: "public",
  namespaces: Object.keys(SHOP),
  tables: (n) => (n && SHOP[n] ? Object.keys(SHOP[n]).map((name) => ({ name, kind: "table" as const })) : undefined),
  columns: (n, t) => (n && SHOP[n]?.[t] ? SHOP[n][t].map((name) => ({ name })) : undefined),
  relations: () => undefined,
};

/** The definition of the name marked with `|` (the cursor, inside or at the end of the name). */
function defAt(marked: string, dialect: Dialect = "postgres") {
  const offset = marked.indexOf("|");
  const sql = marked.replace("|", "");
  const d = definitionAt(sql, offset, dialect, lookup, []);
  if (d?.kind === "local") return { local: sql.slice(d.start, d.end), at: d.start };
  return d;
}

describe("definitionAt", () => {
  it("opens tables", () => {
    expect(defAt("SELECT * FROM us|ers")).toEqual({ kind: "table", ns: "public", table: "users" });
    expect(defAt("SELECT * FROM users u JOIN orders| o ON o.user_id = u.id")).toEqual({ kind: "table", ns: "public", table: "orders" });
    expect(defAt("SELECT * FROM billing.invoices|")).toEqual({ kind: "table", ns: "billing", table: "invoices" });
    // Found in another schema on Postgres.
    expect(defAt("SELECT * FROM invoices|")).toEqual({ kind: "table", ns: "billing", table: "invoices" });
    expect(defAt("UPDATE users| SET name = 'x'")).toEqual({ kind: "table", ns: "public", table: "users" });
    expect(defAt("SELECT * FROM nope|")).toBeNull();
  });

  it("opens the structure of a column's table", () => {
    expect(defAt("SELECT u.email| FROM users u")).toEqual({ kind: "column", ns: "public", table: "users", column: "email" });
    expect(defAt("SELECT tot|al FROM users u JOIN orders o ON o.user_id = u.id")).toEqual({ kind: "column", ns: "public", table: "orders", column: "total" });
    expect(defAt("SELECT * FROM users WHERE EMAIL| = 'x'")).toEqual({ kind: "column", ns: "public", table: "users", column: "email" });
  });

  it("jumps to aliases, CTEs and subqueries", () => {
    expect(defAt("SELECT u|.email FROM users u")).toEqual({ local: "u", at: 26 });
    expect(defAt("SELECT o|.total FROM users u JOIN orders o ON o.user_id = u.id")).toMatchObject({ local: "o" });
    expect(defAt("WITH recent AS (SELECT * FROM orders) SELECT * FROM recent|")).toEqual({ local: "recent", at: 5 });
    expect(defAt("WITH r AS (SELECT id FROM orders) SELECT r|.id FROM r")).toEqual({ local: "r", at: 5 });
    expect(defAt("WITH r AS (SELECT id FROM orders) SELECT r.id| FROM r")).toEqual({ local: "r", at: 5 });
    expect(defAt("SELECT s|.n FROM (SELECT 1 AS n) s")).toEqual({ local: "s", at: 32 });
  });

  it("finds nothing in strings, comments and keywords", () => {
    expect(defAt("SELECT 'users|' FROM users")).toBeNull();
    expect(defAt("SELECT 1 -- users|\nFROM users")).toBeNull();
    expect(defAt("SEL|ECT 1")).toBeNull();
  });

  it("follows each dialect's quoting", () => {
    expect(defAt("SELECT * FROM `users|`", "mysql")).toEqual({ kind: "table", ns: "public", table: "users" });
    expect(defAt('SELECT "email|" FROM "users"', "postgres")).toEqual({ kind: "column", ns: "public", table: "users", column: "email" });
  });
});
