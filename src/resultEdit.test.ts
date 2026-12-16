import { afterEach, describe, expect, it } from "vitest";
import type { Cell, ResultSource, StatementResult } from "./api";
import { applySaved, cellReadOnly, editability, reasonText, resultEdits, statementShape, statementsOf } from "./resultEdit";
import { buildChanges, editKey, pendingCount, savedSummary, toggleRows, withEdit } from "./rowEdits";
import { setLang } from "./i18n";

const source: ResultSource = { namespace: "public", table: "users", columns: ["name", "id", null, "avatar"], key: ["id"] };
const set = (extra: Partial<StatementResult> = {}): StatementResult => ({
  columns: [
    { name: "who", typeName: "TEXT" },
    { name: "id", typeName: "INT4" },
    { name: "twice", typeName: "NUMERIC" },
    { name: "avatar", typeName: "BYTEA" },
  ],
  rows: [
    ["ada", 1, "2", null],
    ["linus", 2, "4", null],
    ["ghost", null, "0", null],
  ],
  rowsAffected: 0,
  truncated: false,
  elapsedMs: 1,
  source,
  ...extra,
});

describe("statement shape", () => {
  const reason = (sql: string) => {
    const s = statementShape(sql);
    return "reason" in s ? s.reason : null;
  };
  const from = (sql: string) => {
    const s = statementShape(sql);
    return "from" in s ? s.from : null;
  };

  it("accepts a plain SELECT from one table and names it", () => {
    expect(from("SELECT * FROM users")).toEqual({ namespace: null, table: "users", quoted: false });
    expect(from('select id, "Label" from public."Item" i where x in (1, 2) order by a, b limit 10')).toEqual({ namespace: "public", table: "Item", quoted: true });
    expect(from("SELECT `a` FROM `shop`.`order` AS o LIMIT 5, 10")).toEqual({ namespace: "shop", table: "order", quoted: true });
    expect(from("SELECT a FROM [main].[t] WHERE b = 'x, y JOIN z' -- , joined\n")).toEqual({ namespace: "main", table: "t", quoted: true });
    expect(from("SELECT a FROM t WHERE EXISTS (SELECT 1 FROM u JOIN v ON v.id = u.id)")).toMatchObject({ table: "t" });
    expect(from("SELECT * FROM ONLY t FOR UPDATE")).toMatchObject({ table: "t" });
  });

  it("rejects joins, unions, grouping, subqueries and non-SELECT statements", () => {
    expect(reason("SELECT a.* FROM a JOIN b ON b.id = a.b_id")).toBe("joined");
    expect(reason("SELECT a.* FROM a, b WHERE b.id = a.b_id")).toBe("joined");
    expect(reason("SELECT id FROM a UNION SELECT id FROM b")).toBe("combined");
    expect(reason("SELECT id FROM a EXCEPT SELECT id FROM b")).toBe("combined");
    expect(reason("SELECT DISTINCT id, name FROM a")).toBe("grouped");
    expect(reason("SELECT id, name FROM a GROUP BY id, name")).toBe("grouped");
    expect(reason("SELECT id, count(*) FROM a")).toBe("grouped");
    expect(reason("SELECT id FROM (SELECT id FROM a) s")).toBe("subquery");
    expect(reason("WITH x AS (SELECT 1) SELECT * FROM a")).toBe("notSelect");
    expect(reason("UPDATE a SET x = 1")).toBe("notSelect");
    expect(reason("SELECT 1 + 1")).toBe("computed");
  });
});

describe("result editability", () => {
  afterEach(() => setLang("en", false));

  it("needs the backend's source and a matching statement", () => {
    expect(editability(set(), "SELECT name AS who, id, score * 2, avatar FROM users")).toEqual({ source });
    expect(editability(set(), "select * from PUBLIC.USERS")).toEqual({ source });
    expect(editability(set(), 'SELECT * FROM "Users"')).toEqual({ reason: "otherTable" });
    expect(editability(set(), "SELECT * FROM top_users")).toEqual({ reason: "otherTable" });
    expect(editability(set(), "SELECT * FROM other.users")).toEqual({ reason: "otherTable" });
    expect(editability(set(), null)).toEqual({ reason: "noStatement" });
    expect(editability(set({ source: null }), "SELECT * FROM users")).toEqual({ reason: "unknown" });
    expect(editability(set({ source: null, readOnly: "keyMissing" }), "SELECT * FROM users")).toEqual({ reason: "keyMissing" });
    expect(editability(set(), "SELECT u.* FROM users u JOIN t ON t.id = u.id")).toEqual({ reason: "joined" });
  });

  it("matches results to statements only when they line up", () => {
    expect(statementsOf("SELECT 1; SELECT * FROM t;", 2)).toEqual(["SELECT 1", "SELECT * FROM t"]);
    expect(statementsOf("SELECT 1; SELECT * FROM t", 1)).toEqual(["SELECT 1", "SELECT * FROM t"]);
    expect(statementsOf("CALL p()", 3)).toBeNull();
    expect(statementsOf(undefined, 1)).toBeNull();
  });

  it("says why, in both languages", () => {
    expect(reasonText("severalTables")).toBe("Read-only: the result joins several tables");
    setLang("fr", false);
    expect(reasonText("keyMissing")).toBe("Lecture seule : le résultat ne contient pas les colonnes de la clé primaire de la table");
  });

  it("only edits table columns of rows with a key", () => {
    const s = set();
    expect(cellReadOnly(s, source, new Set(), 0, 0)).toBeNull();
    expect(cellReadOnly(s, source, new Set(), 0, 2)).toBe("Read-only: twice isn't a column of users");
    expect(cellReadOnly(s, source, new Set(), 0, 3)).toBe("Read-only: binary values can't be edited here");
    expect(cellReadOnly(s, source, new Set(), 2, 0)).toBe("Read-only: this row's key is NULL");
    expect(cellReadOnly(s, source, new Set([1]), 1, 0)).toMatch(/marked for deletion/);
  });
});

describe("pending edits", () => {
  it("drops no-op edits and toggles deletions", () => {
    const row = ["ada", 1];
    let e = withEdit(new Map(), 0, 0, "bob", row);
    expect(e.get(editKey(0, 0))).toBe("bob");
    e = withEdit(e, 0, 0, "ada", row);
    expect(e.size).toBe(0);
    // New rows (no original) keep even NULL.
    expect(withEdit(new Map(), 5, 0, null).get(editKey(5, 0))).toBeNull();
    const d = toggleRows(new Set([1]), [1, 2]);
    expect([...d]).toEqual([1, 2]);
    expect([...toggleRows(d, [1, 2])]).toEqual([]);
    expect(pendingCount(new Map([[editKey(0, 0), "x"], [editKey(9, 0), "y"]]), new Set([3]), 5, 1)).toBe(3);
  });

  it("keys updates and deletes on the values as read, key columns last", () => {
    const s = set();
    const edits = new Map<string, Cell>([
      [editKey(0, 1), 10],
      [editKey(0, 0), "Ada"],
      [editKey(1, 0), "skipped: row deleted"],
      [editKey(0, 2), "computed: ignored"],
    ]);
    const changes = buildChanges({ rows: s.rows, columns: source.columns, key: source.key, edits, deleted: new Set([1]) });
    expect(changes).toEqual({
      updates: [
        { key: [{ column: "id", value: "1" }], column: "name", value: "Ada" },
        { key: [{ column: "id", value: "1" }], column: "id", value: "10" },
      ],
      deletes: [[{ column: "id", value: "2" }]],
      inserts: [],
    });
    expect(savedSummary(changes)).toBe("Saved: 1 row updated, 1 row deleted");
  });

  it("puts saved values into the result, across pages, and drops deleted rows", () => {
    const s = set({ cursor: 4 });
    const saved = applySaved(s, new Map<string, Cell>([[editKey(0, 1), "7"], [editKey(0, 0), null]]), new Set([1]));
    expect(saved.rows).toEqual([
      [null, 7, "2", null],
      ["ghost", null, "0", null],
    ]);
    expect(saved.cursor).toBe(4);
    expect(s.rows[0][0]).toBe("ada");
  });

  it("are kept per console and counted for the re-run confirmation", () => {
    resultEdits.set("tab", 0, { edits: new Map([[editKey(0, 0), "x"]]), deleted: new Set() });
    resultEdits.set("tab", 1, { edits: new Map(), deleted: new Set([2, 3]) });
    expect(resultEdits.pending("tab")).toBe(3);
    expect(resultEdits.get("tab", 1).deleted.size).toBe(2);
    resultEdits.set("tab", 1, { edits: new Map(), deleted: new Set() });
    expect(resultEdits.pending("tab")).toBe(1);
    resultEdits.clear("tab");
    expect(resultEdits.pending("tab")).toBe(0);
    expect(resultEdits.get("tab", 0).edits.size).toBe(0);
  });
});
