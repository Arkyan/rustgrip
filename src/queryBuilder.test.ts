import { describe, expect, it } from "vitest";
import type { ForeignKey } from "./api";
import {
  addTable,
  buildSql,
  conditionSql,
  emptyQuery,
  ident,
  literal,
  move,
  newColumn,
  newCondition,
  nextAlias,
  removeTable,
  splitList,
  toggleColumn,
  type QbCondition,
  type QbQuery,
} from "./queryBuilder";

const fk = (table: string, column: string, refTable: string, refColumn = "id"): ForeignKey => ({
  name: `fk_${table}_${column}`,
  namespace: "app",
  table,
  columns: [column],
  refNamespace: "app",
  refTable,
  refColumns: [refColumn],
  onDelete: "NO ACTION",
  onUpdate: "NO ACTION",
});

const FKS = [fk("orders", "customer_id", "customers"), fk("order_items", "order_id", "orders"), fk("order_items", "product_id", "products")];
const at = { x: 0, y: 0 };

/** customers c ← orders o ← order_items oi → products p, joined automatically. */
function shop(): QbQuery {
  let q = emptyQuery();
  for (const t of ["customers", "orders", "order_items", "products"]) q = addTable(q, t, FKS, at);
  return q;
}

const cond = (more: Partial<QbCondition>): QbCondition => ({ ...newCondition({ alias: "c", column: "name" }), ...more });

describe("identifiers and aliases", () => {
  it("quotes only when needed", () => {
    expect(ident("postgres", "users")).toBe("users");
    expect(ident("postgres", "Users")).toBe('"Users"');
    expect(ident("mysql", "Users")).toBe("Users");
    expect(ident("mysql", "order")).toBe("`order`");
    expect(ident("sqlite", "first name")).toBe('"first name"');
    expect(ident("sqlite", "1st")).toBe('"1st"');
  });

  it("derives short unique aliases", () => {
    expect(nextAlias("users", [])).toBe("u");
    expect(nextAlias("users", ["u"])).toBe("u2");
    expect(nextAlias("users", ["u", "u2"])).toBe("u3");
    expect(nextAlias("order_items", [])).toBe("oi");
    expect(nextAlias("Orders", ["O"])).toBe("o2");
    expect(nextAlias("2024_sales", [])).toBe("t2s");
    expect(nextAlias("on", [])).toBe("o");
    expect(nextAlias("or_x", [])).toBe("ox");
    expect(nextAlias("as", [])).not.toBe("as");
  });
});

describe("literals", () => {
  it("numbers stay numbers, the rest is quoted", () => {
    expect(literal("postgres", "42")).toBe("42");
    expect(literal("postgres", "-3.5")).toBe("-3.5");
    expect(literal("postgres", "007")).toBe("'007'");
    expect(literal("postgres", "O'Brien")).toBe("'O''Brien'");
    expect(literal("mysql", "a\\b")).toBe("'a\\\\b'");
    expect(literal("sqlite", "a\\b")).toBe("'a\\b'");
    expect(literal("postgres", "true")).toBe("TRUE");
    expect(literal("sqlite", "true")).toBe("'true'");
  });

  it("parameters pass through", () => {
    expect(literal("postgres", ":id")).toBe(":id");
    expect(literal("postgres", "?")).toBe("?");
    expect(literal("postgres", "$1")).toBe("$1");
  });

  it("splits lists, honouring quotes", () => {
    expect(splitList("1, 2,3")).toEqual(["1", "2", "3"]);
    expect(splitList("'a, b'; c\nd")).toEqual(["a, b", "c", "d"]);
    expect(splitList(" , ")).toEqual([]);
  });
});

describe("conditions", () => {
  const sql = (more: Partial<QbCondition>, kind: "postgres" | "mysql" = "postgres") => conditionSql(kind, cond(more));

  it("comparison operators", () => {
    expect(sql({ op: "=", value: "Ada" })).toBe("c.name = 'Ada'");
    expect(sql({ op: ">=", value: "10" })).toBe("c.name >= 10");
    expect(sql({ op: "<>", value: "x" })).toBe("c.name <> 'x'");
  });

  it("text operators match the user's % and _ literally", () => {
    expect(sql({ op: "starts", value: "Ad" })).toBe("c.name LIKE 'Ad%'");
    expect(sql({ op: "contains", value: "da" })).toBe("c.name LIKE '%da%'");
    expect(sql({ op: "ends", value: "a" })).toBe("c.name LIKE '%a'");
    expect(sql({ op: "not contains", value: "z" })).toBe("c.name NOT LIKE '%z%'");
    expect(sql({ op: "contains", value: "50%" })).toBe("c.name LIKE '%50\\%%' ESCAPE '\\'");
    expect(sql({ op: "contains", value: "a_b" }, "mysql")).toBe("c.name LIKE '%a\\\\_b%'");
  });

  it("between, lists and NULL", () => {
    expect(sql({ op: "between", value: "1", value2: "5" })).toBe("c.name BETWEEN 1 AND 5");
    expect(sql({ op: "in", value: "FR, DE, 'United Kingdom'" })).toBe("c.name IN ('FR', 'DE', 'United Kingdom')");
    expect(sql({ op: "not in", value: "1,2" })).toBe("c.name NOT IN (1, 2)");
    expect(sql({ op: "in", value: "" })).toBe("");
    expect(sql({ op: "null" })).toBe("c.name IS NULL");
    expect(sql({ op: "not null" })).toBe("c.name IS NOT NULL");
  });

  it("leaves out conditions that aren't filled in yet", () => {
    expect(sql({ op: "=", value: "  " })).toBe("");
    expect(sql({ op: "between", value: "1", value2: "" })).toBe("");
    expect(sql({ op: "sql", value: "" })).toBe("");
    expect(sql({ op: "null", value: "" })).toBe("c.name IS NULL");
    let q = addTable(emptyQuery(), "users", [], at);
    q = { ...q, conditions: [newCondition({ alias: "u", column: "id" })] };
    expect(buildSql("postgres", q).sql).toBe("SELECT *\nFROM users u");
  });

  it("free SQL, on a column or alone", () => {
    expect(sql({ op: "sql", value: "~* '^a'" })).toBe("c.name ~* '^a'");
    expect(sql({ ref: undefined, op: "sql", value: "1 = 1" })).toBe("1 = 1");
    expect(sql({ ref: undefined, expr: "lower(c.name)", op: "=", value: "ada" })).toBe("lower(c.name) = 'ada'");
  });

  it("aggregates", () => {
    expect(sql({ aggregate: "COUNT", ref: { alias: "o", column: "*" }, op: ">", value: "3" })).toBe("COUNT(*) > 3");
    expect(sql({ aggregate: "COUNT DISTINCT", op: ">", value: "1" })).toBe("COUNT(DISTINCT c.name) > 1");
  });
});

describe("addTable", () => {
  it("joins new tables through foreign keys, either direction", () => {
    const q = shop();
    expect(q.tables.map((t) => t.alias)).toEqual(["c", "o", "oi", "p"]);
    expect(q.joins.map((j) => `${j.left.alias}.${j.left.column}=${j.right.alias}.${j.right.column}`)).toEqual([
      "c.id=o.customer_id",
      "o.id=oi.order_id",
      "oi.product_id=p.id",
    ]);
  });

  it("adds the same table twice under another alias, joined once per pair", () => {
    const fks = [fk("employees", "manager_id", "employees"), fk("tasks", "owner_id", "employees"), fk("tasks", "reviewer_id", "employees")];
    let q = addTable(emptyQuery(), "employees", fks, at);
    q = addTable(q, "employees", fks, at);
    expect(q.tables.map((t) => t.alias)).toEqual(["e", "e2"]);
    // Self reference: e2.manager_id -> e.id.
    expect(q.joins).toHaveLength(1);
    q = addTable(q, "tasks", fks, at);
    // Only the first foreign key per table pair is used.
    expect(q.joins.filter((j) => j.right.alias === "t").map((j) => j.right.column)).toEqual(["owner_id", "owner_id"]);
  });

  it("removing a table drops its joins, columns and conditions", () => {
    let q = shop();
    q = toggleColumn(q, { alias: "p", column: "name" });
    q = toggleColumn(q, { alias: "c", column: "name" });
    q = { ...q, conditions: [newCondition({ alias: "p", column: "price" })] };
    q = removeTable(q, "p");
    expect(q.tables.map((t) => t.alias)).toEqual(["c", "o", "oi"]);
    expect(q.joins).toHaveLength(2);
    expect(q.columns.map((c) => c.ref?.alias)).toEqual(["c"]);
    expect(q.conditions).toEqual([]);
  });

  it("toggleColumn adds then removes", () => {
    let q = toggleColumn(shop(), { alias: "c", column: "name" });
    expect(q.columns).toHaveLength(1);
    q = toggleColumn(q, { alias: "c", column: "name" });
    expect(q.columns).toHaveLength(0);
  });
});

describe("buildSql", () => {
  it("needs a table", () => {
    expect(buildSql("postgres", emptyQuery())).toEqual({ sql: "", warnings: ["Add a table to start."] });
  });

  it("selects everything from a lone table", () => {
    const q = addTable(emptyQuery(), "users", [], at);
    expect(buildSql("postgres", q).sql).toBe("SELECT *\nFROM users u");
  });

  it("a full query: joins, conditions, grouping, sort, limit", () => {
    let q = shop();
    const name = { ...newColumn({ alias: "c", column: "name" }), as: "customer" };
    const total = { ...newColumn({ alias: "oi", column: "price" }), aggregate: "SUM" as const, as: "total", sort: "DESC" as const };
    const count = { ...newColumn({ alias: "o", column: "*" }), aggregate: "COUNT" as const, as: "orders" };
    q = {
      ...q,
      columns: [name, total, count],
      conditions: [
        { ...newCondition({ alias: "o", column: "status" }), op: "in", value: "paid, shipped" },
        { ...newCondition({ alias: "p", column: "name" }), op: "contains", value: "book" },
        { ...newCondition({ alias: "oi", column: "price" }), aggregate: "SUM", op: ">", value: "100" },
      ],
      limit: 10,
    };
    expect(buildSql("postgres", q)).toEqual({
      sql: [
        "SELECT c.name AS customer,",
        "       SUM(oi.price) AS total,",
        "       COUNT(*) AS orders",
        "FROM customers c",
        "INNER JOIN orders o ON c.id = o.customer_id",
        "INNER JOIN order_items oi ON o.id = oi.order_id",
        "INNER JOIN products p ON oi.product_id = p.id",
        "WHERE o.status IN ('paid', 'shipped')",
        "  AND p.name LIKE '%book%'",
        "GROUP BY c.name",
        "HAVING SUM(oi.price) > 100",
        "ORDER BY total DESC",
        "LIMIT 10",
      ].join("\n"),
      warnings: [],
    });
  });

  it("writes outer joins from the side already in FROM", () => {
    let q = shop();
    // customers LEFT JOIN orders: keep customers without orders.
    q = { ...q, tables: q.tables.slice(0, 2), joins: [{ ...q.joins[0], type: "LEFT" }] };
    expect(buildSql("postgres", q).sql).toContain("LEFT JOIN orders o ON c.id = o.customer_id");
    // Same join, but orders placed first: it reads as a RIGHT JOIN of customers.
    q = { ...q, tables: [q.tables[1], q.tables[0]] };
    expect(buildSql("postgres", q).sql).toBe("SELECT *\nFROM orders o\nRIGHT JOIN customers c ON c.id = o.customer_id");
  });

  it("merges several joins between the same tables into one ON", () => {
    let q = shop();
    q = { ...q, tables: q.tables.slice(0, 2), joins: [q.joins[0], { ...q.joins[0], id: "j2", left: { alias: "c", column: "region" }, right: { alias: "o", column: "region" } }] };
    expect(buildSql("sqlite", q).sql).toContain("INNER JOIN orders o ON c.id = o.customer_id AND c.region = o.region");
  });

  it("a join closing a cycle becomes an extra ON condition", () => {
    let q = shop();
    q = { ...q, joins: [...q.joins, { id: "cyc", left: { alias: "c", column: "favorite_product_id" }, right: { alias: "p", column: "id" }, type: "INNER" }] };
    const sql = buildSql("postgres", q).sql;
    // BFS from customers reaches products directly; order_items then closes the cycle in its ON.
    expect(sql.split("\n").slice(1)).toEqual([
      "FROM customers c",
      "INNER JOIN orders o ON c.id = o.customer_id",
      "INNER JOIN products p ON c.favorite_product_id = p.id",
      "INNER JOIN order_items oi ON o.id = oi.order_id AND oi.product_id = p.id",
    ]);
    expect(sql).not.toContain("WHERE");
  });

  it("warns about tables without a join", () => {
    let q = addTable(emptyQuery(), "users", [], at);
    q = addTable(q, "logs", [], at);
    const out = buildSql("postgres", q);
    expect(out.sql).toBe("SELECT *\nFROM users u\nCROSS JOIN logs l");
    expect(out.warnings[0]).toMatch(/CROSS JOIN/);
  });

  it("OR groups are parenthesized", () => {
    let q = addTable(emptyQuery(), "users", [], at);
    const c = (column: string, value: string, link: "AND" | "OR" = "AND") => ({ ...newCondition({ alias: "u", column }), op: "=" as const, value, link });
    q = { ...q, conditions: [c("a", "1"), c("b", "2"), c("c", "3", "OR")] };
    expect(buildSql("postgres", q).sql).toBe("SELECT *\nFROM users u\nWHERE (u.a = 1 AND u.b = 2)\n  OR u.c = 3");
  });

  it("DISTINCT, hidden sort columns, expressions and quoting", () => {
    let q = addTable(emptyQuery(), "Order Lines", [], at);
    q = {
      ...q,
      distinct: true,
      columns: [
        { ...newColumn({ alias: "ol", column: "Product" }) },
        { ...newColumn({ alias: "ol", column: "created" }), show: false, sort: "ASC" },
        { ...newColumn(undefined, "upper(ol.code)"), as: "code" },
        { ...newColumn(undefined, "   ") },
      ],
    };
    expect(buildSql("postgres", q).sql).toBe('SELECT DISTINCT ol."Product",\n       upper(ol.code) AS code\nFROM "Order Lines" ol\nORDER BY ol.created ASC');
  });

  it("ignores joins to tables no longer on the canvas", () => {
    let q = shop();
    q = { ...q, tables: q.tables.slice(0, 1) };
    expect(buildSql("postgres", q).sql).toBe("SELECT *\nFROM customers c");
  });

  it("warns when grouping all columns, and about FULL JOIN on MySQL", () => {
    let q = shop();
    q = { ...q, columns: [newColumn({ alias: "c", column: "*" }), { ...newColumn({ alias: "o", column: "id" }), aggregate: "COUNT" }] };
    expect(buildSql("postgres", q).warnings.join()).toMatch(/can't be grouped/);
    q = { ...q, joins: [{ ...q.joins[0], type: "FULL" }, ...q.joins.slice(1)] };
    expect(buildSql("mysql", q).warnings.join()).toMatch(/FULL JOIN/);
  });

  it("uses backticks only where MySQL needs them", () => {
    let q = addTable(emptyQuery(), "order", [], at);
    q = { ...q, columns: [{ ...newColumn({ alias: "o", column: "select" }), as: "pick" }] };
    expect(buildSql("mysql", q).sql).toBe("SELECT o.`select` AS pick\nFROM `order` o");
  });
});

describe("move", () => {
  it("reorders and ignores moves out of bounds", () => {
    expect(move([1, 2, 3], 0, 2)).toEqual([2, 3, 1]);
    expect(move([1, 2, 3], 2, 1)).toEqual([1, 3, 2]);
    expect(move([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
  });
});
