import { describe, expect, it } from "vitest";
import { parsePlan, rawText, walk, type Plan, type PlanFormat, type PlanNode } from "./plan";
// Captured from the real servers (Postgres 17, MySQL 8.4, MariaDB 11.4, SQLite 3.50): two tables,
// users (20 000 rows) and orders (100 000 rows, index on user_id).
import pgPlain from "./fixtures/explain/pg-plain.json?raw";
import pgAnalyze from "./fixtures/explain/pg-analyze.json?raw";
import pgNested from "./fixtures/explain/pg-analyze-nested.json?raw";
import pgDelete from "./fixtures/explain/pg-analyze-delete.json?raw";
import myPlain from "./fixtures/explain/mysql-plain.json?raw";
import mySubquery from "./fixtures/explain/mysql-subquery.json?raw";
import myV2 from "./fixtures/explain/mysql-plain-v2.json?raw";
import myAnalyze from "./fixtures/explain/mysql-analyze.txt?raw";
import myAnalyzeSubquery from "./fixtures/explain/mysql-analyze-subquery.txt?raw";
import mariaPlain from "./fixtures/explain/mariadb-plain.json?raw";
import mariaSubquery from "./fixtures/explain/mariadb-subquery.json?raw";
import mariaAnalyze from "./fixtures/explain/mariadb-analyze.json?raw";
import mariaAnalyzeSubquery from "./fixtures/explain/mariadb-analyze-subquery.json?raw";
import sqlite from "./fixtures/explain/sqlite.txt?raw";
import sqliteUnion from "./fixtures/explain/sqlite-union.txt?raw";

const parse = (format: PlanFormat, raw: string, analyzed = false): Plan => {
  const plan = parsePlan({ format, raw, analyzed });
  expect(plan, `${format} parses`).not.toBeNull();
  return plan!;
};

/** The tree as indented "op on relation using index" lines. */
const outline = (plan: Plan) => {
  const lines: string[] = [];
  const go = (n: PlanNode, depth: number) => {
    lines.push("  ".repeat(depth) + [n.label && `[${n.label}]`, n.op, n.relation && `on ${n.relation}`, n.index && `using ${n.index}`].filter(Boolean).join(" "));
    n.children.forEach((c) => go(c, depth + 1));
  };
  plan.roots.forEach((r) => go(r, 0));
  return lines;
};

const find = (plan: Plan, pred: (n: PlanNode) => boolean) => {
  const n = walk(plan.roots).find(pred);
  expect(n).toBeDefined();
  return n!;
};
const cond = (n: PlanNode, label: string) => n.props.find((p) => p.label === label)?.value;
const shareSum = (plan: Plan) => walk(plan.roots).reduce((s, n) => s + (n.share ?? 0), 0);

describe("Postgres plans", () => {
  it("reads EXPLAIN (FORMAT JSON) into a tree with costs", () => {
    const plan = parse("postgres-json", pgPlain);
    expect(outline(plan)).toEqual([
      "Sort",
      "  HashAggregate",
      "    Hash Join",
      "      Seq Scan on orders o",
      "      Hash",
      "        Seq Scan on users u",
    ]);
    expect(plan.analyzed).toBe(false);
    expect(plan.metric).toBe("cost");
    const join = find(plan, (n) => n.op === "Hash Join");
    expect(cond(join, "Hash Cond")).toBe("(o.user_id = u.id)");
    expect(join.cost).toBe(2441.91);
    const orders = find(plan, (n) => n.relation === "orders o");
    expect(orders).toMatchObject({ fullScan: true, bigScan: true, rows: 14480, selfCost: 1887 });
    expect(cond(orders, "Filter")).toBe("(status = 'open'::text)");
    // The scan of orders is where most of the cost goes.
    expect(orders.share).toBeGreaterThan(0.7);
    expect(shareSum(plan)).toBeCloseTo(1);
    expect(find(plan, (n) => n.op === "Sort").props).toContainEqual({ label: "Sort Key", value: "(count(*)) DESC" });
  });

  it("reads ANALYZE: actual rows, loops, own time and shares of the time", () => {
    const plan = parse("postgres-json", pgAnalyze, true);
    expect(plan).toMatchObject({ analyzed: true, metric: "time", planningMs: 2.937, executionMs: 12.898 });
    const orders = find(plan, (n) => n.relation === "orders o");
    expect(orders).toMatchObject({ actualRows: 14285, loops: 1, rows: 14480, scanned: 100000 });
    expect(orders.time).toBeCloseTo(7.494);
    expect(orders.misestimate).toBeUndefined();
    expect(cond(orders, "Rows Removed by Filter")).toBe("85715");
    expect(cond(orders, "Buffers")).toBe("shared hit=637");
    const agg = find(plan, (n) => n.op === "HashAggregate");
    // Its own time: its total minus the hash join's.
    expect(agg.selfTime).toBeCloseTo(12.737 - 11.524, 3);
    expect(shareSum(plan)).toBeCloseTo(1);
  });

  it("labels CTEs and InitPlans, multiplies times by loops and flags bad estimates", () => {
    const plan = parse("postgres-json", pgNested, true);
    expect(outline(plan)).toEqual([
      "Nested Loop",
      "  [CTE fr] Seq Scan on users",
      "  [InitPlan 2] Aggregate",
      "    Seq Scan on orders",
      "  Hash Semi Join",
      "    Index Only Scan on users u using users_pkey",
      "    Hash",
      "      CTE Scan on fr",
      "  Index Scan on orders o using orders_user_idx",
    ]);
    const cte = find(plan, (n) => n.label === "CTE fr");
    // 10 rows expected, 2 000 read.
    expect(cte.misestimate).toEqual({ factor: 200, under: true });
    const lookup = find(plan, (n) => n.op === "Index Scan");
    expect(lookup).toMatchObject({ loops: 29, actualRows: 1, rows: 2 });
    expect(lookup.time).toBeCloseTo(0.277 * 29);
    expect(lookup.fullScan).toBe(false);
    expect(lookup.misestimate).toBeUndefined();
    // The hottest node under ANALYZE is the index scan run 29 times.
    const hottest = walk(plan.roots).reduce((a, b) => ((b.share ?? 0) > (a.share ?? 0) ? b : a));
    expect(hottest).toBe(lookup);
  });

  it("reads the ModifyTable of a DELETE", () => {
    const plan = parse("postgres-json", pgDelete, true);
    expect(outline(plan)[0]).toBe("Delete on orders");
    expect(find(plan, (n) => n.op === "Hash Join").actualRows).toBe(10000);
  });
});

describe("MySQL plans", () => {
  it("reads EXPLAIN FORMAT=JSON (tables of nested loops, own costs)", () => {
    const plan = parse("mysql-json", myPlain);
    expect(outline(plan)).toEqual([
      "Query block #1",
      "  Order",
      "    Group",
      "      Nested loop",
      "        Full table scan on u",
      "        Index lookup on o using orders_user_idx",
    ]);
    expect(plan.roots[0].cost).toBe(5732.56);
    const u = find(plan, (n) => n.relation === "u");
    expect(u).toMatchObject({ fullScan: true, bigScan: true, rows: 19347, selfCost: 1744 + 214.95 });
    expect(cond(u, "Condition")).toBe("(`rustgrip_explain`.`u`.`email` like 'u1%')");
    const o = find(plan, (n) => n.relation === "o");
    expect(o.props).toContainEqual({ label: "Ref", value: "rustgrip_explain.u.id" });
    expect(o.fullScan).toBe(false);
    // false flags are left out.
    expect(find(plan, (n) => n.op === "Group").props).toEqual([{ label: "Using temporary table", value: "true" }]);
    expect(shareSum(plan)).toBeCloseTo(1);
  });

  it("puts attached subqueries under their table", () => {
    const plan = parse("mysql-json", mySubquery);
    expect(outline(plan)).toEqual([
      "Query block #1",
      "  Nested loop",
      "    Index range scan on users using users_country",
      "    Unique index lookup on u using PRIMARY",
      "    Index lookup on o using orders_user_idx",
      "      [Subquery (in a condition)] Query block #3",
      "        Full table scan on orders",
    ]);
    expect(find(plan, (n) => n.relation === "orders").share).toBeGreaterThan(0.9);
  });

  it("reads the version 2 JSON format (iterator tree)", () => {
    const plan = parse("mysql-json", myV2);
    expect(outline(plan)).toEqual([
      "Sort",
      "  Table scan on <temporary>",
      "    Aggregate using temporary table",
      "      Nested loop inner join",
      "        Filter",
      "          Table scan on users u",
      "        Filter",
      "          Index lookup on orders o using orders_user_idx",
    ]);
    const filters = walk(plan.roots).filter((n) => n.op === "Filter");
    expect(filters[0].props).toEqual([{ label: "Condition", value: "(u.email like 'u1%')", cond: true }]);
    expect(find(plan, (n) => n.relation === "users u")).toMatchObject({ fullScan: true, rows: 19347 });
    expect(find(plan, (n) => n.relation === "<temporary>").fullScan).toBe(false);
  });

  it("reads EXPLAIN ANALYZE (tree text): actual time, rows and loops", () => {
    const plan = parse("mysql-tree", myAnalyze, true);
    expect(outline(plan)).toEqual([
      "Sort",
      "  Table scan on <temporary>",
      "    Aggregate using temporary table",
      "      Nested loop inner join",
      "        Filter",
      "          Table scan on u",
      "        Filter",
      "          Index lookup on o using orders_user_idx",
    ]);
    expect(plan.metric).toBe("time");
    expect(find(plan, (n) => n.op === "Sort").props).toEqual([{ label: "Details", value: "`count(*)` DESC", cond: true }]);
    const lookup = find(plan, (n) => n.op === "Index lookup");
    expect(lookup).toMatchObject({ cost: 1.25, rows: 5.02, actualRows: 5, loops: 11111 });
    expect(lookup.time).toBeCloseTo(0.00639 * 11111);
    expect(cond(lookup, "Condition")).toBe("user_id=u.id");
    // 11 111 lookups take most of the time.
    expect(lookup.share).toBeGreaterThan(0.75);
    const filter = find(plan, (n) => n.op === "Filter" && n.children[0]?.relation === "u");
    // 2 149 expected, 11 111 read: 5x, under the threshold.
    expect(filter.misestimate).toBeUndefined();
    expect(find(plan, (n) => n.relation === "u")).toMatchObject({ fullScan: true, bigScan: true, scanned: 20000 });
  });

  it("reads subqueries of EXPLAIN ANALYZE", () => {
    const plan = parse("mysql-tree", myAnalyzeSubquery, true);
    expect(outline(plan)).toEqual([
      "Nested loop inner join",
      "  Nested loop inner join",
      "    Filter",
      "      Covering index range scan on users using users_country",
      "    Single-row covering index lookup on u using PRIMARY",
      "  Filter",
      "    Index lookup on o using orders_user_idx",
      "    [Subquery #3 (subquery in condition; run only once)] Aggregate",
      "      Filter",
      "        Table scan on orders",
    ]);
    expect(cond(find(plan, (n) => n.op.startsWith("Covering")), "Condition")).toBe("country = 'FR' AND id < 300");
  });

  it("reads plain FORMAT=TREE (estimates only) and never-executed nodes", () => {
    const plan = parse("mysql-tree", "-> Filter: (t.a > 1)  (cost=10.2 rows=33)\n    -> Table scan on t  (cost=10.2 rows=100)");
    expect(plan.analyzed).toBe(false);
    expect(plan.metric).toBe("cost");
    expect(plan.roots[0].children[0]).toMatchObject({ op: "Table scan", relation: "t", rows: 100, fullScan: true, bigScan: true });
    const analyzed = parse(
      "mysql-tree",
      "-> Nested loop inner join  (cost=2 rows=1) (actual time=0.1..0.1 rows=0 loops=1)\n" +
        "    -> Table scan on t  (cost=1 rows=1) (actual time=0.05..0.05 rows=0 loops=1)\n" +
        "    -> Index lookup on x using k (a=t.a)  (cost=1 rows=1) (never executed)",
      true,
    );
    expect(analyzed.roots[0].children[1]).toMatchObject({ neverExecuted: true, loops: 0, index: "k" });
    expect(analyzed.roots[0].children[1].misestimate).toBeUndefined();
  });
});

describe("MariaDB plans", () => {
  it("reads EXPLAIN FORMAT=JSON", () => {
    const plan = parse("mariadb-json", mariaPlain);
    expect(outline(plan)).toEqual([
      "Query block #1",
      "  Sort",
      "    Temporary table",
      "      Nested loop",
      "        Full table scan on o",
      "        Unique index lookup on u using PRIMARY",
    ]);
    expect(find(plan, (n) => n.op === "Sort").props).toEqual([{ label: "Sort key", value: "count(0) desc" }]);
    expect(find(plan, (n) => n.relation === "o")).toMatchObject({ fullScan: true, bigScan: true, rows: 100035, cost: 16.5627422 });
  });

  it("reads subqueries", () => {
    const plan = parse("mariadb-json", mariaSubquery);
    expect(outline(plan).slice(-2)).toEqual(["  [Subquery] Query block #3", "    Full table scan on orders"]);
  });

  it("reads ANALYZE FORMAT=JSON: r_rows, r_loops and table times", () => {
    const plan = parse("mariadb-json", mariaAnalyze, true);
    expect(plan).toMatchObject({ metric: "time", planningMs: 0.125549965, executionMs: 28.27571361 });
    const u = find(plan, (n) => n.relation === "u");
    expect(u).toMatchObject({ rows: 1, actualRows: 1, loops: 14285 });
    expect(u.selfTime).toBeCloseTo(8.97540503 + 2.882009045);
    expect(u.props).toContainEqual({ label: "Actual filtered %", value: "55.54777739" });
    const sort = find(plan, (n) => n.op === "Sort");
    expect(sort.selfTime).toBeCloseTo(0.01548694);
    expect(shareSum(plan)).toBeCloseTo(1);
  });

  it("reads ANALYZE of subqueries", () => {
    const plan = parse("mariadb-json", mariaAnalyzeSubquery, true);
    const orders = find(plan, (n) => n.relation === "orders");
    expect(orders).toMatchObject({ actualRows: 100000, loops: 1, bigScan: true });
    expect(orders.share).toBeGreaterThan(0.9);
  });
});

describe("SQLite plans", () => {
  it("builds the tree from EXPLAIN QUERY PLAN's id / parent rows", () => {
    const plan = parse("sqlite", sqlite);
    expect(outline(plan)).toEqual([
      "SEARCH on u using INTEGER PRIMARY KEY",
      "LIST SUBQUERY 2",
      "  MATERIALIZE fr",
      "    SCAN on users",
      "  SCAN on fr",
      "  CREATE BLOOM FILTER",
      "SEARCH on o using orders_user_idx",
      "SCALAR SUBQUERY 3",
      "  SCAN on orders",
      "USE TEMP B-TREE FOR GROUP BY",
      "USE TEMP B-TREE FOR ORDER BY",
    ]);
    expect(plan.metric).toBeNull();
    expect(find(plan, (n) => n.relation === "users").fullScan).toBe(true);
    expect(find(plan, (n) => n.relation === "o")).toMatchObject({ fullScan: false, props: [{ label: "Condition", value: "user_id=?", cond: true }] });
  });

  it("reads compound queries, covering indexes and older wording", () => {
    expect(outline(parse("sqlite", sqliteUnion))).toEqual([
      "COMPOUND QUERY",
      "  LEFT-MOST SUBQUERY",
      "    SEARCH on orders using orders_user_idx",
      "  UNION ALL",
      "    SEARCH on orders using INTEGER PRIMARY KEY",
    ]);
    const plan = parse("sqlite", "id\tparent\tnotused\tdetail\n2\t0\t0\tSCAN TABLE t AS x USING COVERING INDEX t_a\n3\t0\t0\tSCAN CONSTANT ROW");
    expect(plan.roots[0]).toMatchObject({ op: "SCAN", relation: "t x", index: "t_a", fullScan: false });
    expect(plan.roots[1].fullScan).toBe(false);
  });
});

describe("output that isn't a plan", () => {
  it("falls back to the raw view instead of failing", () => {
    expect(parsePlan({ format: "postgres-json", raw: "not json", analyzed: false })).toBeNull();
    expect(parsePlan({ format: "mysql-json", raw: "[]", analyzed: false })).toBeNull();
    expect(parsePlan({ format: "mysql-tree", raw: "<not executable by iterator executor>", analyzed: true })).toBeNull();
    expect(parsePlan({ format: "mariadb-json", raw: '{"query_block": {"select_id": 1, "table": {"message": "No tables used"}}}', analyzed: false })?.roots[0].children[0].props).toEqual([
      { label: "Message", value: "No tables used" },
    ]);
    expect(parsePlan({ format: "sqlite", raw: "", analyzed: false })).toBeNull();
  });

  it("indents JSON for the raw view, leaves text alone", () => {
    expect(rawText({ raw: '{"a":[1]}' })).toBe('{\n  "a": [\n    1\n  ]\n}');
    expect(rawText({ raw: "-> Table scan on t" })).toBe("-> Table scan on t");
    expect(rawText({ raw: "{broken" })).toBe("{broken");
  });
});
