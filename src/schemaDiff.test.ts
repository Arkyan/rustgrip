import { describe, expect, it } from "vitest";
import type { ColumnInfo, ForeignKey, SchemaSnapshot, SnapshotIndex, SnapshotTable } from "./api";
import { compareSchemas, isWidening, moveNs, renderScript, stripNs, type Comparison } from "./schemaDiff";
import pgA from "./fixtures/schemaCompare/pg-a.json";
import pgB from "./fixtures/schemaCompare/pg-b.json";
import mysqlA from "./fixtures/schemaCompare/mysql-a.json";
import mysqlB from "./fixtures/schemaCompare/mysql-b.json";
import mariadbA from "./fixtures/schemaCompare/mariadb-a.json";
import mariadbB from "./fixtures/schemaCompare/mariadb-b.json";

const col = (name: string, dataType: string, more: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  dataType,
  nullable: true,
  primaryKey: false,
  default: null,
  extra: null,
  ...more,
});
const pk = (name: string, columns: string[]): SnapshotIndex => ({ name, columns, unique: true, primary: true, constraint: true, definition: null });
const ix = (name: string, columns: string[], unique = false, more: Partial<SnapshotIndex> = {}): SnapshotIndex => ({
  name,
  columns,
  unique,
  primary: false,
  constraint: false,
  definition: null,
  ...more,
});
const fk = (ns: string, table: string, columns: string[], refTable: string, refColumns: string[], more: Partial<ForeignKey> = {}): ForeignKey => ({
  name: `fk_${table}_${columns.join("_")}`,
  namespace: ns,
  table,
  columns,
  refNamespace: ns,
  refTable,
  refColumns,
  onUpdate: "NO ACTION",
  onDelete: "NO ACTION",
  ...more,
});
const table = (name: string, columns: ColumnInfo[], more: Partial<SnapshotTable> = {}): SnapshotTable => ({
  name,
  kind: "table",
  columns,
  foreignKeys: [],
  indexes: [],
  checks: [],
  definition: null,
  ...more,
});
const snap = (...tables: SnapshotTable[]): SchemaSnapshot => ({ tables });
const sqlOf = (c: Comparison, includeDestructive = false) => c.statements.filter((s) => !s.manual && (includeDestructive || !s.destructive)).map((s) => s.sql);

describe("schema names", () => {
  it("strips and moves the schema's qualifiers only", () => {
    expect(stripNs("postgres", "app", `nextval('app.t_id_seq'::regclass) + "app".f(x) + myapp.g()`)).toBe(`nextval('t_id_seq'::regclass) + f(x) + myapp.g()`);
    expect(stripNs("mysql", "app", "select `app`.`t`.`id` from `app`.`t`")).toBe("select `t`.`id` from `t`");
    expect(moveNs("postgres", "app", "app_dev", `FROM app."order" JOIN "app".x`)).toBe(`FROM app_dev."order" JOIN "app_dev".x`);
    expect(moveNs("postgres", "app", "Dev Schema", "FROM app.t")).toBe('FROM "Dev Schema".t');
  });
});

describe("type widening", () => {
  it("knows what keeps every value", () => {
    for (const [from, to] of [
      ["int", "bigint"],
      ["smallint", "integer"],
      ["character varying(100)", "character varying(200)"],
      ["varchar(20)", "text"],
      ["text", "longtext"],
      ["numeric(10,2)", "numeric(12,2)"],
      ["integer", "numeric(12,0)"],
      ["real", "double precision"],
      ["int unsigned", "bigint"],
    ])
      expect(isWidening(from, to), `${from} → ${to}`).toBe(true);
    for (const [from, to] of [
      ["bigint", "int"],
      ["text", "varchar(50)"],
      ["varchar(200)", "varchar(100)"],
      ["numeric(12,2)", "numeric(12,4)"],
      ["int", "int unsigned"],
      ["int unsigned", "int"],
      ["text", "integer"],
      ["longtext", "text"],
    ])
      expect(isWidening(from, to), `${from} → ${to}`).toBe(false);
  });
});

describe("compareSchemas", () => {
  const mysqlSource = snap(
    table("users", [col("id", "int", { nullable: false, primaryKey: true, extra: "auto_increment" }), col("email", "varchar(200)", { nullable: false }), col("bio", "text")], {
      indexes: [pk("PRIMARY", ["id"]), ix("uq_users_email", ["email"], true)],
    }),
    table("orders", [col("id", "bigint", { nullable: false, primaryKey: true }), col("user_id", "bigint", { nullable: false }), col("qty", "int", { default: "1" })], {
      indexes: [pk("PRIMARY", ["id"])],
      foreignKeys: [fk("app", "orders", ["user_id"], "users", ["id"], { onDelete: "CASCADE" })],
      checks: [{ name: "qty_positive", definition: "CHECK (`qty` > 0)" }],
    }),
    table("tags", [col("id", "int", { nullable: false, primaryKey: true }), col("label", "varchar(40)")], { indexes: [pk("PRIMARY", ["id"])] }),
  );
  const mysqlTarget = snap(
    table("users", [col("id", "int(11)", { nullable: false, primaryKey: true, extra: "auto_increment" }), col("email", "varchar(100)"), col("legacy", "int")], {
      indexes: [pk("PRIMARY", ["id"]), ix("idx_legacy", ["legacy"])],
    }),
    table("orders", [col("id", "bigint", { nullable: false, primaryKey: true }), col("user_id", "int", { nullable: false }), col("qty", "bigint", { default: "1" })], {
      indexes: [pk("PRIMARY", ["id"])],
      foreignKeys: [fk("staging", "orders", ["user_id"], "users", ["id"], { onDelete: "CASCADE" })],
    }),
    table("old", [col("id", "int", { nullable: false, primaryKey: true })], { indexes: [pk("PRIMARY", ["id"])] }),
  );
  const mysql = compareSchemas("mysql", { namespace: "app", snapshot: mysqlSource }, { namespace: "staging", snapshot: mysqlTarget });

  it("finds missing, extra and changed tables, columns, indexes, keys and checks", () => {
    expect(mysql.diffs.map((d) => `${d.change} ${d.name}`)).toEqual(["removed old", "changed orders", "added tags", "changed users"]);
    const users = mysql.diffs.find((d) => d.name === "users")!;
    // int(11) is int: no change on id.
    expect(users.items.map((i) => `${i.change} ${i.object} ${i.name}${i.destructive ? " !" : ""}`)).toEqual([
      "changed column email",
      "added column bio",
      "removed column legacy !",
      "removed index idx_legacy",
      "added index uq_users_email",
    ]);
    expect(users.items[0]).toMatchObject({ before: "varchar(100)", after: "varchar(200) NOT NULL" });
    const orders = mysql.diffs.find((d) => d.name === "orders")!;
    expect(orders.items.map((i) => `${i.change} ${i.object} ${i.name}${i.destructive ? " !" : ""}`)).toEqual([
      "changed column user_id",
      "changed column qty !",
      "added check qty_positive",
    ]);
  });

  it("orders the script safely and leaves destructive statements out by default", () => {
    expect(sqlOf(mysql)).toEqual([
      // The unchanged relation on a column whose type changes is dropped first...
      "ALTER TABLE `staging`.`orders` DROP FOREIGN KEY `fk_orders_user_id`",
      "DROP INDEX `idx_legacy` ON `staging`.`users`",
      "CREATE TABLE `staging`.`tags` (\n  `id` int NOT NULL,\n  `label` varchar(40) NULL,\n  PRIMARY KEY (`id`)\n)",
      "ALTER TABLE `staging`.`orders` MODIFY COLUMN `user_id` bigint NOT NULL",
      "ALTER TABLE `staging`.`users` MODIFY COLUMN `email` varchar(200) NOT NULL",
      "ALTER TABLE `staging`.`users` ADD COLUMN `bio` text NULL",
      "ALTER TABLE `staging`.`orders` ADD CONSTRAINT `qty_positive` CHECK (`qty` > 0)",
      "CREATE UNIQUE INDEX `uq_users_email` ON `staging`.`users` (`email`)",
      // ... and added back last.
      "ALTER TABLE `staging`.`orders` ADD CONSTRAINT `fk_orders_user_id` FOREIGN KEY (`user_id`) REFERENCES `staging`.`users` (`id`) ON DELETE CASCADE",
    ]);
    const destructive = mysql.statements.filter((s) => s.destructive).map((s) => s.sql);
    expect(destructive).toEqual([
      "DROP TABLE `staging`.`old`",
      "ALTER TABLE `staging`.`orders` MODIFY COLUMN `qty` int NULL DEFAULT 1",
      "ALTER TABLE `staging`.`users` DROP COLUMN `legacy`",
    ]);
  });

  it("marks destructive statements in the script only when asked to include them", () => {
    const without = renderScript(mysql, { includeDestructive: false, header: ["app → staging"] });
    expect(without).not.toMatch(/DESTRUCTIVE|DROP TABLE|DROP COLUMN/);
    expect(without).toMatch(/^-- app → staging\n-- 3 destructive statements left out/);
    const withAll = renderScript(mysql, { includeDestructive: true });
    expect(withAll).toContain("-- DESTRUCTIVE\nDROP TABLE `staging`.`old`;");
    expect(withAll).toContain("-- DESTRUCTIVE\nALTER TABLE `staging`.`users` DROP COLUMN `legacy`;");
    // Sections in run order: drops before creations, foreign keys last.
    const at = (s: string) => withAll.indexOf(s);
    expect(at("DROP FOREIGN KEY")).toBeLessThan(at("DROP TABLE"));
    expect(at("DROP TABLE")).toBeLessThan(at("CREATE TABLE"));
    expect(at("CREATE TABLE")).toBeLessThan(at("MODIFY COLUMN"));
    expect(at("MODIFY COLUMN")).toBeLessThan(at("CREATE UNIQUE INDEX"));
    expect(at("CREATE UNIQUE INDEX")).toBeLessThan(at("ADD CONSTRAINT `fk_orders_user_id`"));
  });

  it("finds nothing between identical schemas", () => {
    const same = compareSchemas("mysql", { namespace: "app", snapshot: mysqlSource }, { namespace: "app", snapshot: mysqlSource });
    expect(same).toEqual({ diffs: [], statements: [] });
    expect(renderScript(same, { includeDestructive: false })).toBe("-- No differences: nothing to run.\n");
  });

  it("MariaDB drops checks with DROP CONSTRAINT, MySQL with DROP CHECK", () => {
    const withCheck = snap(table("t", [col("a", "int")], { checks: [{ name: "a_pos", definition: "CHECK (`a` > 0)" }] }));
    const without = snap(table("t", [col("a", "int")]));
    expect(sqlOf(compareSchemas("mysql", { namespace: "x", snapshot: without }, { namespace: "y", snapshot: withCheck }))).toEqual(["ALTER TABLE `y`.`t` DROP CHECK `a_pos`"]);
    expect(sqlOf(compareSchemas("mariadb", { namespace: "x", snapshot: without }, { namespace: "y", snapshot: withCheck }))).toEqual([
      "ALTER TABLE `y`.`t` DROP CONSTRAINT `a_pos`",
    ]);
  });

  it("changes a primary key, dropping the relations that point at it first", () => {
    const src = snap(
      table("a", [col("id", "int", { nullable: false }), col("k", "int", { nullable: false })], { indexes: [pk("a_pkey", ["id", "k"])] }),
      table("b", [col("a_id", "int")], { foreignKeys: [fk("s", "b", ["a_id"], "a", ["id"])] }),
    );
    const tgt = snap(
      table("a", [col("id", "int", { nullable: false }), col("k", "int", { nullable: false })], { indexes: [pk("a_pkey", ["id"])] }),
      table("b", [col("a_id", "int")], { foreignKeys: [fk("t", "b", ["a_id"], "a", ["id"])] }),
    );
    expect(sqlOf(compareSchemas("postgres", { namespace: "s", snapshot: src }, { namespace: "t", snapshot: tgt }))).toEqual([
      'ALTER TABLE "t"."b" DROP CONSTRAINT "fk_b_a_id"',
      'ALTER TABLE "t"."a" DROP CONSTRAINT "a_pkey"',
      'ALTER TABLE "t"."a" ADD PRIMARY KEY ("id", "k")',
      'ALTER TABLE "t"."b" ADD CONSTRAINT "fk_b_a_id" FOREIGN KEY ("a_id") REFERENCES "t"."a" ("id")',
    ]);
  });
});

describe("Postgres (snapshots of a real server)", () => {
  const cmp = compareSchemas(
    "postgres",
    { namespace: "rustgrip_cmp_a", snapshot: pgA as SchemaSnapshot },
    { namespace: "rustgrip_cmp_b", snapshot: pgB as SchemaSnapshot },
  );

  it("compares tables, views, columns, keys, indexes and checks", () => {
    expect(cmp.diffs.map((d) => `${d.change} ${d.kind} ${d.name}`)).toEqual([
      "added table audit",
      "changed view big_orders",
      "changed table customer",
      "added view huge_orders",
      "removed table old_stuff",
      "changed table order",
      "changed table product",
      "removed view stale",
    ]);
    const order = cmp.diffs.find((d) => d.name === "order")!;
    expect(order.items.find((i) => i.name === "note")).toMatchObject({ before: "text", after: "character varying(50)", destructive: true });
    expect(order.items.find((i) => i.name === "order_customer_id_fkey")).toMatchObject({ change: "changed", after: "(customer_id) → customer(id) ON DELETE CASCADE" });
    // Sequence defaults name their schema: not a difference.
    expect(order.items.find((i) => i.name === "id")).toBeUndefined();
  });

  it("writes the script that brings B to A (run on a real server by pg_live_tests.rs)", async () => {
    const script = renderScript(cmp, { includeDestructive: true, header: ["rustgrip_cmp_a → rustgrip_cmp_b"] });
    expect(script).toContain('CREATE INDEX "product_sku_lower" ON "rustgrip_cmp_b"."product" USING btree (lower(sku));');
    expect(script).toContain('ALTER TABLE "rustgrip_cmp_b"."customer" ADD CONSTRAINT "customer_email_key" UNIQUE ("email");');
    expect(script).toContain('"id" bigserial NOT NULL');
    // A view is created after the view it reads from.
    expect(script.indexOf('CREATE VIEW "rustgrip_cmp_b"."big_orders"')).toBeLessThan(script.indexOf('CREATE VIEW "rustgrip_cmp_b"."huge_orders"'));
    await expect(script).toMatchFileSnapshot("./fixtures/schemaCompare/pg-migration.sql");
  });
});

for (const [kind, a, b] of [
  ["mysql", mysqlA, mysqlB],
  ["mariadb", mariadbA, mariadbB],
] as const) {
  describe(`${kind} (snapshots of a real server)`, () => {
    const cmp = compareSchemas(
      kind,
      { namespace: "rustgrip_cmp_a", snapshot: a as SchemaSnapshot },
      { namespace: "rustgrip_cmp_b", snapshot: b as SchemaSnapshot },
    );

    it("compares tables, views, columns, keys, indexes and checks", () => {
      expect(cmp.diffs.map((d) => `${d.change} ${d.kind} ${d.name}`)).toEqual([
        "added table audit",
        "changed view big_orders",
        "changed table customer",
        "added view huge_orders",
        "removed table old_stuff",
        "changed table orders",
        "changed table product",
        "removed view stale",
      ]);
    });

    it("writes the script that brings B to A (run on a real server by my_live_tests.rs)", async () => {
      const script = renderScript(cmp, { includeDestructive: true, header: ["rustgrip_cmp_a → rustgrip_cmp_b"] });
      // A view is created after the view it reads from.
      expect(script.indexOf("VIEW `rustgrip_cmp_b`.`big_orders`")).toBeLessThan(script.indexOf("VIEW `rustgrip_cmp_b`.`huge_orders`"));
      await expect(script).toMatchFileSnapshot(`./fixtures/schemaCompare/${kind}-migration.sql`);
    });
  });
}

describe("SQLite", () => {
  const usersSql = 'CREATE TABLE "users" (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT)';
  const src = snap(
    table("users", [col("id", "INTEGER", { primaryKey: true }), col("email", "TEXT", { nullable: false }), col("name", "TEXT"), col("team_id", "INTEGER")], {
      indexes: [pk("PRIMARY", ["id"]), ix("sqlite_autoindex_users_1", ["email"], true, { constraint: true }), ix("idx_users_name", ["name"], false, { definition: 'CREATE INDEX idx_users_name ON users (name)' })],
      foreignKeys: [fk("main", "users", ["team_id"], "teams", [""])],
      definition: usersSql,
    }),
    table("teams", [col("id", "INTEGER", { primaryKey: true }), col("label", "TEXT")], {
      indexes: [pk("PRIMARY", ["id"])],
      definition: 'CREATE TABLE teams (id INTEGER PRIMARY KEY, label TEXT)',
    }),
    { ...table("v", [col("id", "INTEGER")]), kind: "view", definition: "CREATE VIEW v AS SELECT id FROM users" },
  );
  const tgt = snap(
    table("users", [col("id", "INTEGER", { primaryKey: true }), col("email", "VARCHAR(100)", { nullable: false }), col("name", "TEXT"), col("old", "TEXT")], {
      indexes: [pk("PRIMARY", ["id"])],
      definition: 'CREATE TABLE "users" (id INTEGER PRIMARY KEY, email VARCHAR(100) NOT NULL, name TEXT, old TEXT)',
    }),
  );
  const cmp = compareSchemas("sqlite", { namespace: "main", snapshot: src }, { namespace: "main", snapshot: tgt });

  it("creates tables from their stored SQL, adds what ALTER can and lists the rest as table rebuilds", () => {
    expect(sqlOf(cmp, true)).toEqual([
      "CREATE TABLE teams (id INTEGER PRIMARY KEY, label TEXT)",
      'ALTER TABLE "main"."users" ADD COLUMN "team_id" INTEGER REFERENCES "teams"',
      'ALTER TABLE "main"."users" DROP COLUMN "old"',
      'CREATE UNIQUE INDEX "main"."uq_users_email" ON "users" ("email")',
      "CREATE INDEX idx_users_name ON users (name)",
      "CREATE VIEW v AS SELECT id FROM users",
    ]);
    const notes = cmp.statements.filter((s) => s.manual).map((s) => s.sql);
    expect(notes).toEqual(["needs a table rebuild: users: change column email (VARCHAR(100) NOT NULL → TEXT NOT NULL)"]);
    expect(renderScript(cmp, { includeDestructive: false })).toContain("-- needs a table rebuild: users: change column email");
  });

  it("puts a new table in another attached schema", () => {
    const other = compareSchemas("sqlite", { namespace: "main", snapshot: src }, { namespace: "aux", snapshot: snap() });
    expect(sqlOf(other)).toContain('CREATE TABLE "aux"."users" (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT)');
  });
});
