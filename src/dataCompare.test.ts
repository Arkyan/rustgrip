import { describe, expect, it } from "vitest";
import type { SnapshotTable } from "./api";
import { commonColumns, defaultKey, dependencyOrder, jobsOf, matchName, pairTables, volatileColumns } from "./dataCompare";
import { setLang, translateBackend } from "./i18n";

const col = (name: string, o: { pk?: boolean; nullable?: boolean } = {}) => ({
  name,
  dataType: "int",
  nullable: o.nullable ?? !o.pk,
  primaryKey: !!o.pk,
  default: null,
  extra: null,
});

const table = (name: string, columns: ReturnType<typeof col>[], extra: Partial<SnapshotTable> = {}): SnapshotTable => ({
  name,
  kind: "table",
  columns,
  foreignKeys: [],
  indexes: [],
  checks: [],
  definition: null,
  ...extra,
});

const idx = (name: string, columns: string[], o: { unique?: boolean; primary?: boolean } = {}) => ({
  name,
  columns,
  unique: !!o.unique,
  primary: !!o.primary,
  constraint: false,
  definition: null,
});

const fk = (from: string, to: string) => ({
  name: `${from}_${to}`,
  namespace: "s",
  table: from,
  columns: ["x"],
  refNamespace: "s",
  refTable: to,
  refColumns: ["id"],
  onUpdate: "NO ACTION",
  onDelete: "NO ACTION",
});

describe("data compare", () => {
  it("proposes the primary key, else the shortest unique NOT NULL key", () => {
    expect(defaultKey(table("t", [col("a", { pk: true }), col("b", { pk: true })], { indexes: [idx("pk", ["b", "a"], { primary: true, unique: true })] }))).toEqual(["b", "a"]);
    expect(defaultKey(table("t", [col("id", { pk: true }), col("x")]))).toEqual(["id"]);
    const noPk = [col("email", { nullable: false }), col("org", { nullable: false }), col("nick")];
    expect(
      defaultKey(
        table("t", noPk, {
          indexes: [idx("u2", ["org", "email"], { unique: true }), idx("u1", ["email"], { unique: true }), idx("nick", ["nick"], { unique: true })],
        }),
      ),
    ).toEqual(["email"]);
    expect(defaultKey(table("t", noPk, { indexes: [idx("nick", ["nick"], { unique: true }), idx("i", ["email"])] }))).toBeNull();
  });

  it("matches names exactly, else regardless of case when unambiguous", () => {
    expect(matchName("Users", ["users", "orders"])).toBe("users");
    expect(matchName("users", ["Users", "users"])).toBe("users");
    expect(matchName("a", ["A", "a "])).toBe("A");
    expect(matchName("x", ["X1", "y"])).toBeNull();
    expect(matchName("t", ["T", "t2", "T"])).toBeNull();
    expect(commonColumns(table("a", [col("id"), col("Name"), col("gone")]), table("b", [col("ID"), col("name"), col("new")]))).toEqual(["id", "Name"]);
  });

  it("pairs tables by name, referenced tables first", () => {
    const src = [
      table("order_items", [col("id", { pk: true })], { foreignKeys: [fk("order_items", "orders")] }),
      table("orders", [col("id", { pk: true })], { foreignKeys: [fk("orders", "users")] }),
      table("users", [col("id", { pk: true })]),
      table("logs", [col("at")]),
      table("old", [col("id", { pk: true })]),
      { ...table("v", [col("id")]), kind: "view" as const },
    ];
    const tgt = [table("Users", [col("id", { pk: true })]), table("orders", [col("id", { pk: true })]), table("order_items", [col("id", { pk: true })]), table("logs", [col("at")]), table("new", [])];
    const p = pairTables(src, tgt);
    expect(p.pairs.map((x) => `${x.source}>${x.target}`)).toEqual(["logs>logs", "users>Users", "orders>orders", "order_items>order_items"]);
    expect(p.pairs.find((x) => x.source === "logs")!.key).toBeNull();
    expect(p.onlySource).toEqual(["old"]);
    expect(p.onlyTarget).toEqual(["new"]);
  });

  it("orders tables by their foreign keys, cycles and self references included", () => {
    expect(dependencyOrder(["c", "b", "a"], [fk("c", "b"), fk("b", "a"), fk("a", "a")])).toEqual(["a", "b", "c"]);
    expect(dependencyOrder(["x", "y", "z"], [fk("x", "y"), fk("y", "x"), fk("z", "x")])).toEqual(["x", "y", "z"]);
  });

  it("lists the comparisons to release, not the one running", () => {
    const pairs = [{ job: 4 }, {}, { job: 7 }, { job: 9 }];
    expect(jobsOf(pairs)).toEqual([4, 7, 9]);
    expect(jobsOf(pairs, 7)).toEqual([4, 9]);
    expect(jobsOf([])).toEqual([]);
  });

  it("proposes to ignore last-change columns", () => {
    expect(volatileColumns(["id", "updated_at", "UpdatedAt", "modified", "created_at"])).toEqual(["updated_at", "UpdatedAt", "modified"]);
  });

  it("translates its backend errors", () => {
    setLang("fr", false);
    try {
      expect(translateBackend("The key isn't unique in the target table app.users: two rows have the same key. Pick other key columns.")).toBe(
        "La clé n'est pas unique dans la table cible app.users : deux lignes ont la même clé. Choisissez d'autres colonnes de clé.",
      );
      expect(translateBackend("A statement on users changed 0 rows instead of 1 (the target changed since the comparison?). Nothing was changed: compare again.")).toBe(
        "Une instruction sur users a modifié 0 lignes au lieu d'une (la cible a changé depuis la comparaison ?). Rien n'a été modifié : comparez à nouveau.",
      );
      expect(translateBackend("Comparison cancelled")).toBe("Comparaison annulée");
      expect(
        translateBackend(
          "The rows of the target table orders didn't come in key order, so they can't be compared. Its key column id is compared by value with the other table's, of another type: its values here must all be written the same way (dates as YYYY-MM-DD HH:MM:SS).",
        ),
      ).toBe(
        "Les lignes de la table cible orders ne sont pas venues dans l'ordre de la clé : elles ne peuvent pas être comparées. Sa colonne de clé id est comparée par valeur à celle de l'autre table, d'un autre type : ses valeurs doivent toutes y être écrites de la même façon (les dates en AAAA-MM-JJ HH:MM:SS).",
      );
      expect(translateBackend("Updating a sequence failed: permission denied for sequence t_id_seq. Nothing was changed.")).toBe(
        "La mise à jour d'une séquence a échoué : permission denied for sequence t_id_seq. Rien n'a été modifié.",
      );
    } finally {
      setLang("en", false);
    }
  });
});
