import { describe, expect, it } from "vitest";
import type { ColumnInfo, ForeignKey, IndexInfo } from "./api";
import { createTableDdl, defaultNewColumns, draftFrom, generateDdl, initialDefault, suggestFkColumn, type ColumnDraft, type FkDraft, type IndexDraft } from "./ddl";

const col = (name: string, dataType: string, more: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  dataType,
  nullable: true,
  primaryKey: false,
  default: null,
  extra: null,
  ...more,
});

const fk = (more: Partial<FkDraft> = {}): FkDraft => ({
  key: "f",
  name: "",
  columns: ["user_id"],
  refNamespace: "app",
  refTable: "users",
  refColumns: ["id"],
  onDelete: "CASCADE",
  onUpdate: "NO ACTION",
  dropped: false,
  ...more,
});

const newCol = (name: string, type: string, more: Partial<ColumnDraft> = {}): ColumnDraft => ({ key: name, name, type, nullable: true, default: "", dropped: false, ...more });

describe("generateDdl", () => {
  const base = [col("id", "int", { primaryKey: true, nullable: false, extra: "auto_increment" }), col("name", "varchar(255)"), col("qty", "int", { default: "0" })];

  it("does nothing when nothing changed", () => {
    for (const kind of ["mysql", "postgres", "sqlite"] as const) {
      expect(generateDdl(kind, "app", "t", base.map((c, i) => draftFrom(kind, c, i)))).toEqual({ statements: [], problems: [] });
    }
  });

  it("MySQL restates the whole column, keeping AUTO_INCREMENT", () => {
    const d = base.map((c, i) => draftFrom("mysql", c, i));
    d[0] = { ...d[0], type: "bigint" };
    d[1] = { ...d[1], nullable: false, default: "'x'" };
    expect(generateDdl("mysql", "app", "t", d).statements).toEqual([
      "ALTER TABLE `app`.`t` MODIFY COLUMN `id` bigint NOT NULL AUTO_INCREMENT",
      "ALTER TABLE `app`.`t` MODIFY COLUMN `name` varchar(255) NOT NULL DEFAULT 'x'",
    ]);
  });

  it("Postgres alters type, null and default separately", () => {
    const d = base.map((c, i) => draftFrom("postgres", c, i));
    d[2] = { ...d[2], type: "bigint", nullable: false, default: "" };
    expect(generateDdl("postgres", "app", "t", d).statements).toEqual([
      'ALTER TABLE "app"."t" ALTER COLUMN "qty" TYPE bigint USING "qty"::bigint',
      'ALTER TABLE "app"."t" ALTER COLUMN "qty" SET NOT NULL',
      'ALTER TABLE "app"."t" ALTER COLUMN "qty" DROP DEFAULT',
    ]);
  });

  it("renames, drops and adds columns in a safe order", () => {
    const d = base.map((c, i) => draftFrom("postgres", c, i));
    d[1] = { ...d[1], name: "title" };
    d[2] = { ...d[2], dropped: true };
    d.push(newCol("note", "text", { nullable: false, default: "''" }));
    expect(generateDdl("postgres", "app", "t", d).statements).toEqual([
      'ALTER TABLE "app"."t" DROP COLUMN "qty"',
      'ALTER TABLE "app"."t" RENAME COLUMN "name" TO "title"',
      `ALTER TABLE "app"."t" ADD COLUMN "note" text NOT NULL DEFAULT ''`,
    ]);
  });

  it("SQLite ignores in-place type changes (needs a rebuild)", () => {
    const d = base.map((c, i) => draftFrom("sqlite", c, i));
    d[1] = { ...d[1], type: "TEXT", nullable: false };
    expect(generateDdl("sqlite", "main", "t", d).statements).toEqual([]);
  });

  it("adds relations and indexes after the columns they use", () => {
    const d = [...base.map((c, i) => draftFrom("mysql", c, i)), newCol("user_id", "bigint")];
    const ix: IndexDraft = { key: "i", name: "", columns: ["user_id", "name"], unique: true, dropped: false };
    expect(generateDdl("mysql", "app", "t", d, [fk()], [ix]).statements).toEqual([
      "ALTER TABLE `app`.`t` ADD COLUMN `user_id` bigint NULL",
      "CREATE UNIQUE INDEX `uq_t_user_id_name` ON `app`.`t` (`user_id`, `name`)",
      "ALTER TABLE `app`.`t` ADD CONSTRAINT `fk_t_user_id` FOREIGN KEY (`user_id`) REFERENCES `app`.`users` (`id`) ON DELETE CASCADE",
    ]);
  });

  it("drops relations and indexes before columns", () => {
    const orig: ForeignKey = { name: "fk_x", namespace: "app", table: "t", columns: ["qty"], refNamespace: "app", refTable: "users", refColumns: ["id"], onDelete: "NO ACTION", onUpdate: "NO ACTION" };
    const ixOrig: IndexInfo = { name: "idx_qty", columns: ["qty"], unique: false, primary: false };
    const d = base.map((c, i) => draftFrom("postgres", c, i));
    d[2] = { ...d[2], dropped: true };
    const out = generateDdl("postgres", "app", "t", d, [fk({ orig, dropped: true })], [{ key: "i", orig: ixOrig, name: "idx_qty", columns: ["qty"], unique: false, dropped: true }]);
    expect(out.statements).toEqual(['ALTER TABLE "app"."t" DROP CONSTRAINT "fk_x"', 'DROP INDEX "app"."idx_qty"', 'ALTER TABLE "app"."t" DROP COLUMN "qty"']);
    const my = generateDdl("mysql", "app", "t", d.map((x) => ({ ...x })), [fk({ orig, dropped: true })]);
    expect(my.statements[0]).toBe("ALTER TABLE `app`.`t` DROP FOREIGN KEY `fk_x`");
  });

  it("SQLite declares a relation inline on a new column only", () => {
    const d = [...base.map((c, i) => draftFrom("sqlite", c, i)), newCol("user_id", "INTEGER")];
    expect(generateDdl("sqlite", "main", "t", d, [fk({ refNamespace: "main" })]).statements).toEqual([
      'ALTER TABLE "main"."t" ADD COLUMN "user_id" INTEGER REFERENCES "users" ("id") ON DELETE CASCADE',
    ]);
    const onExisting = generateDdl("sqlite", "main", "t", base.map((c, i) => draftFrom("sqlite", c, i)), [fk({ columns: ["qty"] })]);
    expect(onExisting.problems).toHaveLength(1);
  });

  it("reports impossible relations", () => {
    const d = [...base.map((c, i) => draftFrom("mysql", c, i)), newCol("user_id", "bigint", { nullable: false })];
    const { problems } = generateDdl("mysql", "app", "t", d, [fk({ onDelete: "SET NULL", onUpdate: "SET DEFAULT" })]);
    expect(problems.join("\n")).toMatch(/SET DEFAULT/);
    expect(problems.join("\n")).toMatch(/accept NULL/);
  });

  it("refuses to drop a primary key index", () => {
    const pk: IndexInfo = { name: "PRIMARY", columns: ["id"], unique: true, primary: true };
    const out = generateDdl("mysql", "app", "t", [], [], [{ key: "i", orig: pk, name: "PRIMARY", columns: ["id"], unique: true, dropped: true }]);
    expect(out.statements).toEqual([]);
    expect(out.problems).toHaveLength(1);
  });
});

describe("initialDefault", () => {
  it("re-quotes MySQL 8 string defaults", () => {
    expect(initialDefault("mysql", col("a", "varchar(5)", { default: "abc" }))).toBe("'abc'");
    expect(initialDefault("mysql", col("a", "varchar(5)", { default: "it's" }))).toBe("'it''s'");
    expect(initialDefault("mysql", col("a", "int", { default: "42" }))).toBe("42");
    expect(initialDefault("mysql", col("a", "timestamp", { default: "CURRENT_TIMESTAMP" }))).toBe("CURRENT_TIMESTAMP");
    expect(initialDefault("mariadb", col("a", "varchar(5)", { default: "'abc'" }))).toBe("'abc'");
    expect(initialDefault("mysql", col("a", "json", { default: "json_array()", extra: "DEFAULT_GENERATED" }))).toBe("(json_array())");
    expect(initialDefault("mysql", col("a", "int"))).toBe("");
  });

  it("keeps other dialects' defaults as they are", () => {
    expect(initialDefault("postgres", col("a", "text", { default: "'x'::text" }))).toBe("'x'::text");
  });
});

describe("createTableDdl", () => {
  it("uses each dialect's auto-increment", () => {
    expect(createTableDdl("sqlite", "main", "t", defaultNewColumns("sqlite")).statements[0]).toBe(
      'CREATE TABLE "main"."t" (\n  "id" INTEGER PRIMARY KEY AUTOINCREMENT,\n  "name" TEXT NOT NULL,\n  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP\n)',
    );
    expect(createTableDdl("postgres", "public", "t", defaultNewColumns("postgres")).statements[0]).toContain(
      '"id" bigint GENERATED BY DEFAULT AS IDENTITY NOT NULL',
    );
    const my = createTableDdl("mysql", "app", "t", defaultNewColumns("mysql")).statements[0];
    expect(my).toContain("`id` bigint unsigned NOT NULL AUTO_INCREMENT");
    expect(my).toContain("PRIMARY KEY (`id`)");
    expect(my.endsWith("ENGINE=InnoDB DEFAULT CHARSET=utf8mb4")).toBe(true);
  });

  it("validates the definition", () => {
    const cols = defaultNewColumns("postgres");
    expect(createTableDdl("postgres", "", "", cols).problems).toContain("Give the table a name.");
    expect(createTableDdl("postgres", "", "t", [...cols, { ...cols[1], key: "x" }]).problems).toContain('Column "name" appears twice.');
    expect(createTableDdl("postgres", "", "t", [{ ...cols[0], primaryKey: false }]).problems.join()).toMatch(/must be the primary key/);
    expect(createTableDdl("sqlite", "", "t", [cols[0], { ...cols[1], primaryKey: true }]).problems.join()).toMatch(/composite/);
    expect(createTableDdl("postgres", "", "t", []).statements).toEqual([]);
  });
});

describe("suggestFkColumn", () => {
  it("singularizes the referenced table", () => {
    expect(suggestFkColumn("users", "id")).toBe("user_id");
    expect(suggestFkColumn("categories", "id")).toBe("category_id");
    expect(suggestFkColumn("address", "code")).toBe("address_code");
    expect(suggestFkColumn("bus", "")).toBe("bus_id");
  });
});
