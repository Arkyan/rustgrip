import { describe, expect, it } from "vitest";
import type { ForeignKey } from "./api";
import { analyze, quoteName, statementRegion, tokenize, type Dialect } from "./sqlContext";
import { buildCompletions, expandStar, joinConditions, type ColumnLike, type Need, type SchemaLookup } from "./sqlCompletion";

/** `|` marks the cursor. */
const at = (text: string, dialect: Dialect = "postgres") => {
  const offset = text.indexOf("|");
  const sql = text.slice(0, offset) + text.slice(offset + 1);
  return analyze(sql, offset, dialect);
};
const scope = (text: string, dialect: Dialect = "postgres") =>
  at(text, dialect).scope.map((r) => (r.schema ? `${r.schema}.` : "") + r.name + (r.alias ? ` ${r.alias}` : ""));

const fk = (table: string, columns: string[], refTable: string, refColumns: string[], name = `fk_${table}_${columns[0]}`): ForeignKey => ({
  name, namespace: "public", table, columns, refNamespace: "public", refTable, refColumns, onUpdate: "NO ACTION", onDelete: "NO ACTION",
});
const cols = (...names: string[]): ColumnLike[] => names.map((n, i) => ({ name: n, dataType: i === 0 ? "integer" : "text", primaryKey: i === 0 }));

const TABLES: Record<string, Record<string, ColumnLike[]>> = {
  public: {
    users: cols("id", "email", "name"),
    orders: cols("id", "user_id", "total"),
    logs: cols("id", "user_id", "action"),
    employees: cols("id", "manager_id", "name"),
    Order: cols("id", "Amount"),
  },
  sales: { invoices: cols("id", "number") },
};
const FKS = [fk("orders", ["user_id"], "users", ["id"]), fk("logs", ["user_id"], "users", [""]), fk("employees", ["manager_id"], "employees", ["id"])];

/** A schema cache with everything loaded, or only what `loaded` lists. */
function lookup(loaded?: Set<string>): SchemaLookup {
  const has = (k: string) => !loaded || loaded.has(k);
  return {
    namespace: "public",
    namespaces: ["public", "sales"],
    tables: (ns) => (has(`tables:${ns}`) && TABLES[ns!] ? Object.keys(TABLES[ns!]).map((name) => ({ name, kind: "table" as const })) : undefined),
    columns: (ns, table) => (has(`columns:${ns}.${table}`) ? TABLES[ns!]?.[table] : undefined),
    relations: (_ns, table) =>
      has(`relations:${table}`) ? { foreignKeys: FKS.filter((f) => f.table === table), referencedBy: FKS.filter((f) => f.refTable === table) } : undefined,
  };
}

const complete = (text: string, dialect: Dialect = "postgres", l = lookup()) => buildCompletions(at(text, dialect), l);
const labels = (text: string, dialect: Dialect = "postgres") =>
  complete(text, dialect)
    .items.sort((a, b) => a.sortText.localeCompare(b.sortText))
    .map((i) => i.label);

describe("tokenize", () => {
  it("knows strings, quoted identifiers, comments and dollar quotes", () => {
    const toks = tokenize(`SELECT 'a''b', "Order", $x$ ; $x$ -- c\n/* d */ x`, "postgres");
    expect(toks.map((t) => t.type)).toEqual(["word", "string", "punct", "ident", "punct", "string", "comment", "comment", "word"]);
    expect(toks[3].value).toBe("Order");
  });

  it("follows the dialect: double quotes are strings and # starts a comment on MySQL", () => {
    expect(tokenize(`"a" # b`, "mysql").map((t) => t.type)).toEqual(["string", "comment"]);
    expect(tokenize("`a``b`", "mysql")[0].value).toBe("a`b");
    expect(tokenize(`"a" # b`, "postgres").map((t) => t.type)).toEqual(["ident", "op", "word"]);
  });
});

describe("statementRegion", () => {
  const sql = "SELECT 1;\nSELECT * FROM users u\n\n;SELECT 3";
  it("is the statement under the cursor", () => {
    expect(sql.slice(...Object.values(statementRegion(sql, sql.indexOf("users"), "postgres")))).toBe("SELECT * FROM users u");
  });
  it("continues past the end of a statement until a semicolon", () => {
    const r = statementRegion(sql, sql.indexOf("\n\n") + 1, "postgres");
    expect(sql.slice(r.start, r.end).trim()).toBe("SELECT * FROM users u");
  });
  it("starts a new statement after a semicolon", () => {
    const r = statementRegion("SELECT 1; ", 10, "postgres");
    expect(r.start).toBe(9);
  });
});

describe("analyze", () => {
  it("gives nothing inside strings and comments", () => {
    expect(at("SELECT 'ab|c' FROM t").inString).toBe(true);
    expect(at("SELECT 'abc|").inString).toBe(true);
    expect(at("SELECT 1 -- note |").inComment).toBe(true);
    expect(at("SELECT /* x| */ 1").inComment).toBe(true);
    expect(at("SELECT /* x */| 1").inComment).toBe(false);
    expect(at(`SELECT "a" # x|`, "mysql").inComment).toBe(true);
    expect(at(`SELECT "a|"`, "mysql").inString).toBe(true);
    expect(at("SELECT $$ a| $$").inString).toBe(true);
    expect(complete("SELECT 'x|'").items).toEqual([]);
  });

  it("expects tables after FROM / JOIN / UPDATE / INTO / TABLE", () => {
    for (const sql of ["SELECT * FROM |", "SELECT * FROM users u JOIN |", "UPDATE |", "INSERT INTO |", "DELETE FROM |", "ALTER TABLE |",
      "DROP TABLE IF EXISTS |", "SELECT * FROM users, |", "TRUNCATE |", "CREATE INDEX i ON |", "SELECT * FROM us|"]) {
      expect(at(sql).expect, sql).toBe("table");
    }
    expect(at("SELECT * FROM us|").prefix).toBe("us");
  });

  it("knows the clause of expressions", () => {
    expect(at("SELECT | FROM users").clause).toBe("select");
    expect(at("SELECT * FROM users WHERE |").clause).toBe("where");
    expect(at("SELECT * FROM users u JOIN logs l ON |").clause).toBe("on");
    expect(at("SELECT * FROM users GROUP BY |").clause).toBe("groupBy");
    expect(at("SELECT * FROM users ORDER BY |").clause).toBe("orderBy");
    expect(at("SELECT count(*) FROM users GROUP BY id HAVING |").clause).toBe("having");
    expect(at("UPDATE users SET |").clause).toBe("set");
    expect(at("SELECT * FROM users |").expect).toBe("afterTable");
    expect(at("SELECT * FROM users GROUP |").expect).toBe("keyword");
    expect(at("|").expect).toBe("statement");
    expect(at("SELECT 1; |").expect).toBe("statement");
    expect(at("SELECT a AS |").expect).toBe("name");
    expect(at("SELECT * FROM users AS |").expect).toBe("name");
  });

  it("collects the tables in scope, with aliases, also after the cursor", () => {
    expect(scope("SELECT | FROM users u JOIN logs AS l ON l.user_id = u.id, sales.invoices")).toEqual(["users u", "logs l", "sales.invoices"]);
    expect(scope("SELECT * FROM users WHERE |")).toEqual(["users"]);
    expect(scope("UPDATE users u SET |")).toEqual(["users u"]);
    expect(scope("DELETE FROM logs WHERE |")).toEqual(["logs"]);
    expect(scope(`SELECT | FROM "Order" o`)).toEqual(["Order o"]);
    expect(scope("SELECT | FROM `Order` o", "mysql")).toEqual(["Order o"]);
    expect(scope("SELECT * FROM users LEFT JOIN logs ON |")).toEqual(["users", "logs"]);
  });

  it("scopes to the statement under the cursor", () => {
    expect(scope("SELECT * FROM logs;\nSELECT | FROM users;\nSELECT * FROM orders")).toEqual(["users"]);
  });

  it("scopes subqueries to their own tables, with the outer ones for correlation", () => {
    const ctx = at("SELECT * FROM users u WHERE EXISTS (SELECT 1 FROM logs l WHERE l.user_id = |)");
    expect(ctx.scope.map((r) => r.name)).toEqual(["logs"]);
    expect(ctx.outer.map((r) => r.name)).toEqual(["users"]);
    expect(scope("SELECT (SELECT max(id) FROM logs), | FROM users")).toEqual(["users"]);
  });

  it("reads subquery aliases and their columns", () => {
    const ctx = at("SELECT s.| FROM (SELECT id, name AS n, count(*) c FROM users GROUP BY id) s");
    expect(ctx.qualifier).toEqual(["s"]);
    expect(ctx.scope[0]).toMatchObject({ kind: "subquery", name: "s", columns: ["id", "n", "c"] });
  });

  it("reads CTEs and their columns", () => {
    const ctx = at("WITH recent(uid) AS (SELECT user_id FROM logs), top AS (SELECT u.id, u.email FROM users u) SELECT | FROM top JOIN recent r ON true");
    expect(ctx.ctes.map((c) => [c.name, c.columns])).toEqual([["recent", ["uid"]], ["top", ["id", "email"]]]);
    expect(ctx.scope.map((r) => [r.name, r.kind, r.columns])).toEqual([["top", "cte", ["id", "email"]], ["recent", "cte", ["uid"]]]);
  });

  it("keeps UNION branches apart", () => {
    expect(scope("SELECT id FROM users UNION SELECT | FROM logs")).toEqual(["logs"]);
    expect(scope("SELECT | FROM users UNION SELECT id FROM logs")).toEqual(["users"]);
  });

  it("finds qualifiers, quoted or not", () => {
    expect(at("SELECT u.| FROM users u").qualifier).toEqual(["u"]);
    expect(at("SELECT u.em| FROM users u")).toMatchObject({ qualifier: ["u"], prefix: "em" });
    expect(at("SELECT public.users.| FROM public.users").qualifier).toEqual(["public", "users"]);
    expect(at(`SELECT "Order".| FROM "Order"`).qualifier).toEqual(["Order"]);
    expect(at("SELECT * FROM sales.|")).toMatchObject({ qualifier: ["sales"], expect: "table" });
  });

  it("tracks a quoted name being typed", () => {
    const ctx = at(`SELECT * FROM "Ord|"`);
    expect(ctx).toMatchObject({ prefix: "Ord", quote: '"', expect: "table" });
    expect([ctx.replaceStart, ctx.replaceEnd]).toEqual([14, 19]);
  });

  it("replaces the whole word when the cursor is inside it", () => {
    const ctx = at("SELECT em|ail FROM users");
    expect(ctx).toMatchObject({ prefix: "em", expect: "column" });
    expect([ctx.replaceStart, ctx.replaceEnd]).toEqual([7, 12]);
  });

  it("knows the table just joined", () => {
    expect(at("SELECT * FROM users u JOIN logs l ON |").joinTarget?.name).toBe("logs");
    expect(at("SELECT * FROM users u JOIN logs l ON l.id = 1 AND |").joinTarget).toBeNull();
    expect(at("SELECT * FROM users u JOIN logs l |")).toMatchObject({ needsOn: true, expect: "afterTable" });
  });

  it("finds the stars of the select list", () => {
    const ctx = at("SELECT *| FROM users");
    expect(ctx.star).toEqual({ start: 7, end: 8 });
    expect(at("SELECT u.*, l.* FROM users u, logs l WHERE |").stars).toEqual([
      { start: 7, end: 10, qualifier: "u" },
      { start: 12, end: 15, qualifier: "l" },
    ]);
    expect(at("SELECT count(*)| FROM users").star).toBeNull();
    expect(at("SELECT a * b, | FROM users").stars).toEqual([]);
  });

  it("puts keywords first after a complete operand", () => {
    expect(at("SELECT * FROM users WHERE id |").afterOperand).toBe(true);
    expect(at("SELECT * FROM users WHERE id = |").afterOperand).toBe(false);
  });

  it("ignores FROM inside function calls", () => {
    expect(at("SELECT extract(year FROM |) FROM users").expect).toBe("column");
    expect(at("SELECT a IS DISTINCT FROM | FROM users").expect).toBe("column");
  });

  it("scopes INSERT ... SELECT to the SELECT's tables", () => {
    expect(scope("INSERT INTO logs (user_id) SELECT | FROM users")).toEqual(["users"]);
  });

  it("reads a WHERE filter as the WHERE clause of its table (data editor)", () => {
    const prelude = "SELECT * FROM users WHERE ";
    const ctx = at(`${prelude}id > 1 AND na|`);
    expect(ctx).toMatchObject({ clause: "where", prefix: "na", expect: "column" });
    expect(ctx.scope.map((r) => r.name)).toEqual(["users"]);
  });

  it("knows the column list of an INSERT", () => {
    const ctx = at("INSERT INTO users (id, |) VALUES (1, 'a')");
    expect(ctx.clause).toBe("insertColumns");
    expect(ctx.scope.map((r) => r.name)).toEqual(["users"]);
  });
});

describe("quoteName", () => {
  it("quotes per dialect when needed", () => {
    expect(quoteName("postgres", "users")).toBe("users");
    expect(quoteName("postgres", "Order")).toBe('"Order"');
    expect(quoteName("postgres", "order")).toBe('"order"');
    expect(quoteName("mysql", "Users")).toBe("Users");
    expect(quoteName("mysql", "order")).toBe("`order`");
    expect(quoteName("sqlite", "my col")).toBe('"my col"');
    expect(quoteName("mysql", "a`b")).toBe("`a``b`");
    expect(quoteName("sqlite", "x", true)).toBe('"x"');
  });
});

describe("buildCompletions", () => {
  it("offers tables and schemas after FROM, no columns or keywords", () => {
    const items = complete("SELECT * FROM |").items;
    expect(items.map((i) => i.label)).toEqual(["users", "orders", "logs", "employees", "Order", "sales"]);
    expect(items.find((i) => i.label === "Order")?.insertText).toBe('"Order"');
    expect(items.find((i) => i.label === "sales")?.kind).toBe("schema");
    expect(complete("SELECT * FROM `|`", "mysql").items.find((i) => i.label === "Order")?.insertText).toBe("`Order`");
  });

  it("offers the tables of a schema after `schema.`", () => {
    expect(labels("SELECT * FROM sales.|")).toEqual(["invoices"]);
  });

  it("offers columns of the tables in scope, then functions, then keywords", () => {
    const l = labels("SELECT | FROM users");
    expect(l.slice(0, 4)).toEqual(["id", "email", "name", "users"]);
    expect(l).toContain("STRING_AGG");
    expect(l).not.toContain("GROUP_CONCAT");
    expect(l.indexOf("COALESCE")).toBeLessThan(l.indexOf("DISTINCT"));
    expect(l).not.toContain("orders");
    expect(labels("SELECT | FROM users", "mysql")).toContain("GROUP_CONCAT");
  });

  it("qualifies ambiguous columns", () => {
    const items = complete("SELECT | FROM users u JOIN logs l ON l.user_id = u.id").items.filter((i) => i.kind === "column");
    expect(items.map((i) => i.insertText)).toEqual(["u.id", "email", "name", "l.id", "user_id", "action"]);
  });

  it("offers columns after alias., table. and schema.table.", () => {
    expect(labels("SELECT l.| FROM users u JOIN logs l ON true")).toEqual(["id", "user_id", "action"]);
    expect(labels("SELECT users.| FROM users")).toEqual(["id", "email", "name"]);
    expect(labels("SELECT orders.|")).toEqual(["id", "user_id", "total"]);
    expect(labels("SELECT sales.invoices.| FROM sales.invoices")).toEqual(["id", "number"]);
    expect(labels("SELECT i.| FROM sales.invoices i")).toEqual(["id", "number"]);
    expect(labels(`SELECT "Order".| FROM "Order"`)).toEqual(["id", "Amount"]);
    expect(complete(`SELECT o.| FROM "Order" o`).items.map((i) => i.insertText)).toEqual(["id", '"Amount"']);
    expect(complete("SELECT o.| FROM `Order` o", "mysql").items.map((i) => i.insertText)).toEqual(["id", "Amount"]);
    expect(labels("SELECT s.| FROM (SELECT id, email AS mail FROM users) s")).toEqual(["id", "mail"]);
    expect(labels("WITH t AS (SELECT id AS x FROM users) SELECT t.| FROM t")).toEqual(["x"]);
  });

  it("offers correlated outer columns by alias", () => {
    expect(labels("SELECT * FROM users u WHERE EXISTS (SELECT 1 FROM logs l WHERE l.user_id = u.|)")).toEqual(["id", "email", "name"]);
  });

  it("suggests join conditions from foreign keys first", () => {
    expect(labels("SELECT * FROM users u JOIN orders o ON |")[0]).toBe("o.user_id = u.id");
    // SQLite: empty referenced columns mean the primary key.
    expect(labels("SELECT * FROM logs l JOIN users u ON |")[0]).toBe("l.user_id = u.id");
    expect(labels("SELECT * FROM users JOIN logs |")[0]).toBe("ON logs.user_id = users.id");
    expect(labels("SELECT * FROM employees e JOIN employees m ON |").slice(0, 2)).toEqual(["m.manager_id = e.id", "e.manager_id = m.id"]);
  });

  it("expands SELECT *", () => {
    const ctx = at("SELECT *| FROM users u JOIN logs l ON true");
    const star = complete("SELECT *| FROM users").items[0];
    expect(star).toMatchObject({ kind: "star", insertText: "id, email, name", from: 7 });
    expect(expandStar(ctx, ctx.star!, lookup())).toBe("u.id, u.email, u.name, l.id, l.user_id, l.action");
    const q = at("SELECT l.*, | FROM users u JOIN logs l ON true");
    expect(expandStar(q, q.stars[0], lookup())).toBe("l.id, l.user_id, l.action");
    expect(expandStar(at(`SELECT *| FROM "Order"`), at(`SELECT *| FROM "Order"`).star!, lookup())).toBe('id, "Amount"');
  });

  it("ranks the keywords valid at that point first", () => {
    expect(labels("SELECT * FROM users |").slice(0, 3)).toEqual(["WHERE", "JOIN", "LEFT JOIN"]);
    expect(labels("SELECT * FROM users WHERE id |").slice(0, 3)).toEqual(["AND", "OR", "NOT"]);
    expect(labels("SELECT * FROM users GROUP |")[0]).toBe("BY");
    expect(labels("|")[0]).toBe("SELECT");
    expect(labels("SELECT * FROM users ORDER BY id |").slice(0, 2)).toEqual(["ASC", "DESC"]);
    // The other keywords of a query stay available, after.
    expect(labels("SELECT * FROM users |")).toContain("HAVING");
  });

  it("offers no statement-starting keyword inside a query", () => {
    for (const dialect of ["sqlite", "mysql", "postgres"] as const) {
      for (const text of ["SELECT * FROM users WHERE s|", "SELECT * FROM users |", "SELECT * FROM users GROUP |", "SELECT |"]) {
        const got = labels(text, dialect);
        for (const k of ["SET", "SHOW TABLES", "SHOW", "DESCRIBE", "ROLLBACK", "INSERT INTO", "CREATE TABLE", "PRAGMA", "USE"]) expect(got, `${dialect}: ${text}`).not.toContain(k);
      }
    }
    // Still there where a statement starts, per dialect.
    expect(labels("|", "mysql")).toContain("SHOW TABLES");
    expect(labels("|", "sqlite")).not.toContain("SHOW TABLES");
    expect(labels("|", "sqlite")).toContain("PRAGMA");
    // UPDATE ... SET stays offered after the table.
    expect(labels("UPDATE users |")[0]).toBe("SET");
  });

  it("offers only the target's columns in an INSERT column list", () => {
    expect(labels("INSERT INTO orders (|)")).toEqual(["id", "user_id", "total"]);
  });

  it("offers nothing for new names", () => {
    expect(complete("SELECT id AS |").items).toEqual([]);
  });

  it("reports what isn't cached, once loaded it completes", () => {
    const loaded = new Set<string>();
    const run = () => complete("SELECT u.| FROM users u", "postgres", lookup(loaded));
    let res = run();
    expect(res.missing).toEqual<Need[]>([{ what: "tables", ns: "public" }]);
    loaded.add("tables:public");
    res = run();
    expect(res.missing).toEqual<Need[]>([{ what: "columns", ns: "public", table: "users" }]);
    loaded.add("columns:public.users");
    res = run();
    expect(res.missing).toEqual([]);
    expect(res.items.map((i) => i.label)).toEqual(["id", "email", "name"]);
  });

  it("never asks for the columns of a table that doesn't exist", () => {
    const res = complete("SELECT | FROM nope n");
    expect(res.missing).toEqual([]);
  });

  it("join conditions need the relations of the joined table", () => {
    const loaded = new Set(["tables:public", "columns:public.users"]);
    const ctx = at("SELECT * FROM users u JOIN logs l ON |");
    const missing: Need[] = [];
    expect(joinConditions(ctx, lookup(loaded), missing)).toEqual([]);
    expect(missing).toContainEqual({ what: "relations", ns: "public", table: "logs" });
  });
});

describe("completion in context", () => {
  const DIALECTS = ["mysql", "postgres", "sqlite"] as const;
  const columns = (text: string, dialect: Dialect = "postgres") =>
    complete(text, dialect).items.filter((i) => i.kind === "column").map((i) => i.label);

  it("subquery in WHERE ... IN: the subquery's columns, the outer table for correlation", () => {
    for (const d of DIALECTS) {
      const ctx = at("SELECT * FROM users WHERE id IN (SELECT | FROM orders)", d);
      expect(ctx.scope.map((r) => r.name)).toEqual(["orders"]);
      expect(ctx.outer.map((r) => r.name)).toEqual(["users"]);
      expect(columns("SELECT * FROM users WHERE id IN (SELECT | FROM orders)", d)).toEqual(["id", "user_id", "total"]);
    }
  });

  it("correlated EXISTS: the outer alias is offered inside", () => {
    expect(labels("SELECT * FROM users u WHERE EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.|)")).toEqual(["id", "email", "name"]);
    expect(labels("SELECT * FROM users u WHERE EXISTS (SELECT 1 FROM orders o WHERE o.user_id = |)")).toEqual(
      expect.arrayContaining(["o", "u"]),
    );
  });

  it("derived table alias in WHERE", () => {
    expect(labels("SELECT * FROM (SELECT id, email FROM users) AS t WHERE t.|")).toEqual(["id", "email"]);
  });

  it("scalar subquery in the select list", () => {
    expect(columns("SELECT (SELECT | FROM orders o WHERE o.user_id = u.id) FROM users u")).toEqual(["id", "user_id", "total"]);
    expect(labels("SELECT (SELECT max(total) FROM orders o WHERE o.user_id = u.|) FROM users u")).toEqual(["id", "email", "name"]);
  });

  it("an unclosed function call doesn't swallow the rest of the statement", () => {
    for (const d of DIALECTS) {
      expect(labels("SELECT COALESCE(u.| FROM users u", d)).toEqual(["id", "email", "name"]);
      expect(columns("SELECT count(| FROM users", d)).toEqual(["id", "email", "name"]);
    }
    // An unclosed subquery keeps its own FROM.
    expect(scope("SELECT * FROM users WHERE id IN (SELECT | FROM orders")).toEqual(["orders"]);
  });

  it("INSERT ... SELECT: the SELECT's tables", () => {
    expect(columns("INSERT INTO logs (user_id) SELECT | FROM users")).toEqual(["id", "email", "name"]);
  });

  it("ON CONFLICT (...): the target table's columns only", () => {
    expect(labels("INSERT INTO users (id, email) VALUES (1, 'a') ON CONFLICT (|)")).toEqual(["id", "email", "name"]);
    expect(labels("INSERT INTO users SELECT * FROM orders ON CONFLICT (|)")).toEqual(["id", "email", "name"]);
    expect(columns("INSERT INTO users (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET |")).toEqual(["id", "email", "name"]);
  });

  it("ON DUPLICATE KEY UPDATE: the target table's columns", () => {
    expect(columns("INSERT INTO users (id, email) VALUES (1, 'a') ON DUPLICATE KEY UPDATE |", "mysql")).toEqual(["id", "email", "name"]);
  });

  it("UPDATE ... SET / WHERE, with JOIN (MySQL) and FROM (Postgres)", () => {
    for (const d of DIALECTS) expect(columns("UPDATE users SET email = | WHERE id = 1", d)).toEqual(["id", "email", "name"]);
    expect(scope("UPDATE users u JOIN orders o ON o.user_id = u.id SET |", "mysql")).toEqual(["users u", "orders o"]);
    expect(scope("UPDATE users u SET email = 'x' FROM orders o WHERE |")).toEqual(["users u", "orders o"]);
  });

  it("DELETE ... WHERE, and DELETE t FROM t JOIN (MySQL)", () => {
    for (const d of DIALECTS) expect(columns("DELETE FROM users WHERE |", d)).toEqual(["id", "email", "name"]);
    expect(scope("DELETE u FROM users u JOIN orders o ON o.user_id = u.id WHERE |", "mysql")).toEqual(["users u", "orders o"]);
  });

  it("CTEs: columns by name, several CTEs, recursive, column list", () => {
    expect(labels("WITH x AS (SELECT id, name FROM users) SELECT x.| FROM x")).toEqual(["id", "name"]);
    expect(columns("WITH x AS (SELECT id, name FROM users), y AS (SELECT total FROM orders) SELECT | FROM x, y")).toEqual(["id", "name", "total"]);
    expect(
      labels("WITH RECURSIVE t AS (SELECT id, manager_id FROM employees UNION ALL SELECT e.id, e.manager_id FROM employees e JOIN t ON t.id = e.manager_id) SELECT t.| FROM t"),
    ).toEqual(["id", "manager_id"]);
    expect(labels("WITH x(a, b) AS (SELECT id, name FROM users) SELECT x.| FROM x")).toEqual(["a", "b"]);
  });

  it("CASE WHEN and window functions: columns", () => {
    expect(columns("SELECT CASE WHEN | THEN 1 END FROM users")).toEqual(["id", "email", "name"]);
    expect(columns("SELECT row_number() OVER (PARTITION BY | ORDER BY id) FROM users")).toEqual(["id", "email", "name"]);
    expect(columns("SELECT row_number() OVER (PARTITION BY email ORDER BY |) FROM users")).toEqual(["id", "email", "name"]);
  });

  it("CAST(x AS |) and x::|: types, no columns", () => {
    for (const d of DIALECTS) {
      for (const text of ["SELECT CAST(id AS |) FROM users", "SELECT * FROM users WHERE CAST(id AS |) = 1"]) {
        const ctx = at(text, d);
        expect(ctx.expect, `${d}: ${text}`).toBe("type");
        const items = complete(text, d).items;
        expect(items.some((i) => i.kind === "column"), `${d}: ${text}`).toBe(false);
        expect(items.length, `${d}: ${text}`).toBeGreaterThan(0);
      }
    }
    expect(labels("SELECT CAST(id AS |) FROM users", "postgres")).toContain("INTEGER");
    expect(labels("SELECT CAST(id AS |) FROM users", "mysql")).toContain("SIGNED");
    expect(labels("SELECT CAST(id AS |) FROM users", "sqlite")).toContain("TEXT");
    expect(at("SELECT * FROM users WHERE id::|").expect).toBe("type");
    // A column alias stays a new name.
    expect(at("SELECT id AS |, name FROM users").expect).toBe("name");
  });

  it("GROUP BY and HAVING: columns", () => {
    for (const d of DIALECTS) {
      expect(columns("SELECT * FROM users GROUP BY |", d)).toEqual(["id", "email", "name"]);
      expect(columns("SELECT email FROM users GROUP BY email HAVING count(*) > 1 AND |", d)).toEqual(["id", "email", "name"]);
    }
  });

  it("ORDER BY / GROUP BY offer the select-list aliases", () => {
    for (const d of DIALECTS) {
      const l = labels("SELECT email AS mail, count(*) n, upper(name) AS big, id FROM users ORDER BY |", d);
      expect(l.slice(0, 3), d).toEqual(["mail", "n", "big"]);
      expect(l).toContain("email");
      expect(labels("SELECT email AS mail FROM users GROUP BY |", d)[0]).toBe("mail");
    }
    expect(complete(`SELECT upper(name) AS "Big" FROM users ORDER BY |`).items[0]).toMatchObject({ label: "Big", insertText: '"Big"' });
    // Not in WHERE, nor in a window's ORDER BY.
    expect(labels("SELECT email AS mail FROM users WHERE |")).not.toContain("mail");
    expect(labels("SELECT email AS mail, row_number() OVER (ORDER BY |) FROM users")).not.toContain("mail");
  });

  it("LIMIT / OFFSET: nothing until the number is typed", () => {
    for (const d of DIALECTS) {
      expect(complete("SELECT * FROM users LIMIT |", d).items, d).toEqual([]);
      expect(complete("SELECT * FROM users LIMIT 10 OFFSET |", d).items, d).toEqual([]);
      expect(labels("SELECT * FROM users LIMIT 10 |", d)[0], d).toBe("OFFSET");
    }
    expect(complete("SELECT * FROM users LIMIT 5, |", "mysql").items).toEqual([]);
  });

  it("UNION SELECT: the second branch's tables", () => {
    expect(columns("SELECT id FROM users UNION SELECT | FROM orders")).toEqual(["id", "user_id", "total"]);
  });

  it("JOIN ... USING (|): the columns common to both sides, unqualified", () => {
    for (const d of DIALECTS) {
      expect(labels("SELECT * FROM users u JOIN orders o USING (|)", d), d).toEqual(["id"]);
      expect(labels("SELECT * FROM logs JOIN orders USING (id, |)", d), d).toEqual(["id", "user_id"]);
    }
    expect(labels("SELECT * FROM users u JOIN orders o USING (id) JOIN logs l USING (|)")).toEqual(["id", "user_id"]);
  });

  it("NATURAL JOIN takes no ON", () => {
    for (const text of ["SELECT * FROM users NATURAL JOIN orders |", "SELECT * FROM users NATURAL LEFT JOIN orders |"]) {
      const ctx = at(text, "mysql");
      expect(ctx.needsOn).toBe(false);
      const l = labels(text, "mysql");
      expect(l[0]).toBe("WHERE");
      // ON only among the other keywords, at the lowest rank.
      expect(complete(text, "mysql").items.find((i) => i.label === "ON")?.sortText).toBe("5");
    }
    expect(scope("SELECT * FROM users NATURAL JOIN orders WHERE |")).toEqual(["users", "orders"]);
  });

  it("ORDER BY of a UNION: the output columns only", () => {
    for (const d of DIALECTS) {
      const l = labels("SELECT id, email AS mail FROM users UNION SELECT id, total FROM orders ORDER BY |", d);
      expect(l.slice(0, 2), d).toEqual(["id", "mail"]);
      expect(l, d).not.toContain("email");
      expect(l, d).not.toContain("total");
      expect(l, d).not.toContain("count");
      expect(l, d).toContain("DESC");
    }
    // A UNION ALL of three, INTERSECT, EXCEPT.
    expect(labels("SELECT id FROM users UNION ALL SELECT id FROM orders UNION ALL SELECT id FROM logs ORDER BY |")[0]).toBe("id");
    expect(labels("SELECT name FROM users EXCEPT SELECT total FROM orders ORDER BY |")).not.toContain("total");
    // `*`: the output columns can't be read, so the columns in scope stay.
    expect(labels("SELECT * FROM users UNION SELECT * FROM users ORDER BY |")).toContain("email");
    // Without a set operation nothing changes, and a branch's own ORDER BY (in parentheses) still sees its table.
    expect(labels("SELECT id FROM users ORDER BY |")).toContain("email");
    expect(labels("(SELECT id FROM users ORDER BY |) UNION SELECT id FROM orders")).toContain("email");
  });

  it("a select-list alias named like a column is offered once", () => {
    const l = labels("SELECT lower(email) AS email FROM users ORDER BY |");
    expect(l.filter((x) => x === "email")).toHaveLength(1);
    expect(complete("SELECT lower(email) AS email FROM users ORDER BY |").items.find((i) => i.label === "email")?.kind).toBe("alias");
  });

  it("CROSS JOIN takes no ON on Postgres only", () => {
    const text = "SELECT * FROM users CROSS JOIN orders |";
    expect(at(text).needsOn).toBe(false);
    expect(labels(text)[0]).toBe("WHERE");
    for (const d of ["mysql", "sqlite"] as const) expect(at(text, d).needsOn, d).toBe(true);
    expect(scope("SELECT * FROM users CROSS JOIN orders WHERE |")).toEqual(["users", "orders"]);
  });

  it("ON CONFLICT ... DO UPDATE SET: the target row and excluded", () => {
    for (const d of ["postgres", "sqlite"] as const) {
      for (const text of [
        "INSERT INTO users (id, email) VALUES (1, 'a') ON CONFLICT (id) DO UPDATE SET email = |",
        "INSERT INTO users SELECT * FROM orders ON CONFLICT (id) DO UPDATE SET email = |",
      ]) {
        expect(scope(text, d), `${d}: ${text}`).toEqual(["users", "users excluded"]);
        expect(labels(text, d)).toEqual(expect.arrayContaining(["users.email", "excluded.email"]));
      }
      expect(labels("INSERT INTO users (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET email = excluded.|", d), d).toEqual(["id", "email", "name"]);
    }
    // The column being set: the target's only.
    expect(scope("INSERT INTO users SELECT * FROM orders ON CONFLICT (id) DO UPDATE SET |")).toEqual(["users"]);
    expect(scope("INSERT INTO users (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET email = 'a', |")).toEqual(["users"]);
    // MySQL's ON DUPLICATE KEY UPDATE has no excluded row.
    expect(scope("INSERT INTO users (id, email) VALUES (1, 'a') ON DUPLICATE KEY UPDATE email = |", "mysql")).not.toContain("users excluded");
  });

  it("OVER (|): PARTITION BY and ORDER BY first", () => {
    for (const d of DIALECTS) {
      expect(labels("SELECT row_number() OVER (|) FROM users", d).slice(0, 2), d).toEqual(["PARTITION BY", "ORDER BY"]);
      expect(labels("SELECT row_number() OVER (PA|) FROM users", d)[0], d).toBe("PARTITION BY");
    }
    expect(labels("SELECT row_number() OVER (PARTITION BY |) FROM users")).not.toContain("PARTITION BY");
    expect(labels("SELECT count(|) FROM users")).not.toContain("PARTITION BY");
  });

  it("LEFT JOIN LATERAL (Postgres): outer tables inside, the subquery's columns outside", () => {
    expect(labels("SELECT * FROM users u LEFT JOIN LATERAL (SELECT total FROM orders o WHERE o.user_id = u.|) x ON true")).toEqual(["id", "email", "name"]);
    expect(labels("SELECT x.| FROM users u LEFT JOIN LATERAL (SELECT total FROM orders o) x ON true")).toEqual(["total"]);
  });

  it("quoted identifiers and schema-qualified tables", () => {
    expect(columns(`SELECT | FROM "Order" o`)).toEqual(["id", "Amount"]);
    expect(columns("SELECT | FROM `Order` o", "mysql")).toEqual(["id", "Amount"]);
    expect(columns("SELECT | FROM [Order] o", "sqlite")).toEqual(["id", "Amount"]);
    expect(labels("SELECT u.| FROM public.users u")).toEqual(["id", "email", "name"]);
    expect(columns("SELECT | FROM public.users u")).toEqual(["id", "email", "name"]);
  });

  it("several statements: only the one under the cursor", () => {
    for (const d of DIALECTS) expect(columns("SELECT * FROM users;\nSELECT | FROM orders;\nSELECT * FROM logs", d)).toEqual(["id", "user_id", "total"]);
  });

  it("comments and strings between tokens are skipped", () => {
    expect(scope("SELECT * FROM users /* c */ u WHERE |")).toEqual(["users u"]);
    expect(labels("SELECT * FROM users -- c\n u WHERE u.|")).toEqual(["id", "email", "name"]);
    expect(at("SELECT * FROM users WHERE email = 'a, b) FROM x' AND |")).toMatchObject({ clause: "where", expect: "column" });
  });

  it("cursor in the middle of a word: the prefix is what's before the cursor", () => {
    const ctx = at("SELECT em|ail FROM users");
    expect(ctx).toMatchObject({ prefix: "em", expect: "column", clause: "select" });
    expect(ctx.scope.map((r) => r.name)).toEqual(["users"]);
    expect(at("SELECT * FROM us|ers")).toMatchObject({ prefix: "us", expect: "table" });
  });
});
