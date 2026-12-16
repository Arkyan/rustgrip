import { beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "rustgrip.favorites";

/** favorites.ts reads storage when imported: give it a fresh fake each time. */
async function load(initial?: string) {
  const store = new Map<string, string>();
  if (initial !== undefined) store.set(KEY, initial);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  vi.resetModules();
  const mod = await import("./favorites");
  return { ...mod, store, saved: () => JSON.parse(store.get(KEY) ?? "null") };
}

const fav = (name: string, more: object = {}) => ({ id: name, name, sql: `SELECT '${name}'`, connId: "a", createdAt: 1, updatedAt: 1, ...more });

describe("favorites", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("adds favorites sorted by name, trimmed, and persists them with a version", async () => {
    const { favorites, saved } = await load();
    const seen = vi.fn();
    favorites.subscribe(seen);
    favorites.save({ name: " Users ", sql: "  SELECT * FROM users ", connId: "a" });
    favorites.save({ name: "active orders", sql: "SELECT 2", connId: null });
    expect(favorites.all().map((f) => [f.name, f.sql, f.connId])).toEqual([
      ["active orders", "SELECT 2", null],
      ["Users", "SELECT * FROM users", "a"],
    ]);
    const f = favorites.all()[1];
    expect(f.id).toBeTruthy();
    expect(f.createdAt).toBe(f.updatedAt);
    expect(saved()).toEqual({ version: 1, items: favorites.all() });
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("ignores a blank name or SQL", async () => {
    const { favorites } = await load();
    expect(favorites.save({ name: "  ", sql: "SELECT 1", connId: null })).toBeNull();
    expect(favorites.save({ name: "x", sql: " \n ", connId: null })).toBeNull();
    expect(favorites.all()).toEqual([]);
  });

  it("saving under an existing name (any case) replaces it, keeping its id and creation date", async () => {
    const { favorites } = await load(JSON.stringify({ version: 1, items: [fav("Report")] }));
    expect(favorites.find("  report")?.id).toBe("Report");
    const f = favorites.save({ name: "REPORT", sql: "SELECT 42", connId: "b" })!;
    expect(favorites.all()).toHaveLength(1);
    expect(f).toMatchObject({ id: "Report", name: "REPORT", sql: "SELECT 42", connId: "b", createdAt: 1 });
    expect(f.updatedAt).toBeGreaterThan(1);
  });

  it("renames, refusing a name taken by another favorite", async () => {
    const { favorites } = await load(JSON.stringify({ version: 1, items: [fav("a"), fav("b")] }));
    expect(favorites.rename("a", "B")).toBe(false);
    expect(favorites.rename("a", " ")).toBe(false);
    expect(favorites.rename("missing", "c")).toBe(false);
    // Changing only the case of its own name is fine.
    expect(favorites.rename("a", "A")).toBe(true);
    expect(favorites.rename("b", "0 first")).toBe(true);
    expect(favorites.all().map((f) => f.name)).toEqual(["0 first", "A"]);
  });

  it("updates the SQL and optionally the connection", async () => {
    const { favorites } = await load(JSON.stringify({ version: 1, items: [fav("a")] }));
    favorites.update("a", " SELECT 9 ");
    expect(favorites.all()[0]).toMatchObject({ sql: "SELECT 9", connId: "a" });
    favorites.update("a", "SELECT 10", null);
    expect(favorites.all()[0]).toMatchObject({ sql: "SELECT 10", connId: null });
    favorites.update("a", "  ");
    expect(favorites.all()[0].sql).toBe("SELECT 10");
  });

  it("deletes", async () => {
    const { favorites, saved } = await load(JSON.stringify({ version: 1, items: [fav("a"), fav("b")] }));
    favorites.remove("a");
    expect(favorites.all().map((f) => f.id)).toEqual(["b"]);
    expect(saved().items.map((f: { id: string }) => f.id)).toEqual(["b"]);
  });

  it("loads what was saved across restarts", async () => {
    const first = await load();
    first.favorites.save({ name: "kept", sql: "SELECT 1", connId: "a" });
    const again = await load(first.store.get(KEY));
    expect(again.favorites.all()).toEqual(first.favorites.all());
  });

  it("survives corrupted storage, and keeps it aside instead of overwriting it", async () => {
    for (const bad of ["{nope", "[]", "42", JSON.stringify({ version: 99, items: [fav("future")] }), JSON.stringify({ version: 1, items: "x" })]) {
      const { favorites, store } = await load(bad);
      expect(favorites.all()).toEqual([]);
      expect(store.get(`${KEY}.unreadable`)).toBe(bad);
      favorites.save({ name: "new", sql: "SELECT 1", connId: null });
      expect(store.get(`${KEY}.unreadable`)).toBe(bad);
    }
  });

  it("drops malformed and duplicate entries but keeps the good ones", async () => {
    const items = [fav("ok"), { id: "x" }, null, fav("no name", { name: " " }), fav("bad conn", { connId: 3 }), fav("OK", { id: "dup" }), fav("fine")];
    const { favorites } = await load(JSON.stringify({ version: 1, items }));
    expect(favorites.all().map((f) => f.id)).toEqual(["fine", "ok"]);
  });

  it("keeps working when storage is unavailable", async () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    vi.resetModules();
    const { favorites } = await import("./favorites");
    favorites.save({ name: "a", sql: "SELECT 1", connId: null });
    expect(favorites.all()).toHaveLength(1);
  });
});
