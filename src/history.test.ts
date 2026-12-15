import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryEntry } from "./history";

/** history.ts reads storage when imported: give it a fresh fake each time. */
async function load(initial?: HistoryEntry[]) {
  const store = new Map<string, string>();
  if (initial) store.set("rustgrip.history.v1", JSON.stringify(initial));
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  vi.resetModules();
  const mod = await import("./history");
  return { ...mod, saved: () => JSON.parse(store.get("rustgrip.history.v1") ?? "[]") as HistoryEntry[] };
}

const run = (sql: string, more: Partial<HistoryEntry> = {}) => ({
  connId: "a",
  connName: "A",
  namespace: null,
  sql,
  at: Date.now(),
  ms: 3,
  rows: 1,
  error: null,
  cancelled: false,
  ...more,
});

describe("history", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("records newest first and persists", async () => {
    const { history, saved } = await load();
    history.add(run("SELECT 1"));
    history.add(run("SELECT 2"));
    expect(history.all().map((e) => e.sql)).toEqual(["SELECT 2", "SELECT 1"]);
    expect(saved()).toHaveLength(2);
  });

  it("re-running the same SQL bumps it instead of duplicating", async () => {
    const { history } = await load();
    history.add(run("SELECT  *\nFROM t"));
    history.add(run("SELECT 2"));
    history.add(run("  SELECT * FROM t  "));
    expect(history.all().map((e) => [e.sql, e.runs])).toEqual([
      ["SELECT * FROM t", 2],
      ["SELECT 2", 1],
    ]);
    // Same SQL on another connection is another entry.
    history.add(run("SELECT 2", { connId: "b" }));
    expect(history.all()).toHaveLength(3);
  });

  it("ignores blank queries", async () => {
    const { history } = await load();
    history.add(run("   "));
    expect(history.all()).toEqual([]);
  });

  it("removes, clears per connection, and notifies", async () => {
    const { history } = await load();
    const seen = vi.fn();
    const off = history.subscribe(seen);
    history.add(run("SELECT 1"));
    history.add(run("SELECT 2", { connId: "b" }));
    history.add(run("SELECT 3"));
    history.remove(history.all()[0].id);
    expect(history.all().map((e) => e.sql)).toEqual(["SELECT 2", "SELECT 1"]);
    history.clear("a");
    expect(history.all().map((e) => e.sql)).toEqual(["SELECT 2"]);
    off();
    history.clear();
    expect(history.all()).toEqual([]);
    expect(seen).toHaveBeenCalledTimes(5);
  });

  it("loads what was saved, and survives corrupt storage", async () => {
    const { history } = await load([{ ...run("SELECT 9"), id: "x", runs: 4 }]);
    expect(history.all()[0].runs).toBe(4);
    vi.stubGlobal("localStorage", { getItem: () => "{nope", setItem: () => {} });
    vi.resetModules();
    expect((await import("./history")).history.all()).toEqual([]);
  });

  it("stores passwords redacted, and only those", async () => {
    const { history, saved } = await load();
    history.add(run("CREATE USER bob IDENTIFIED BY 'hunter2';\nSELECT password FROM users WHERE password = 'abc'"), "mysql");
    history.add(run("ALTER ROLE app PASSWORD 'pg\\'"), "postgres");
    const stored = JSON.stringify(saved());
    expect(stored).not.toContain("hunter2");
    expect(stored).not.toContain("pg\\\\");
    expect(history.all().map((e) => e.sql)).toEqual([
      "ALTER ROLE app PASSWORD '***'",
      "CREATE USER bob IDENTIFIED BY '***';\nSELECT password FROM users WHERE password = 'abc'",
    ]);
  });

  it("scrubs passwords from entries saved by older versions", async () => {
    const { history, saved } = await load([
      { ...run("SET PASSWORD = 'old'"), id: "x", runs: 1 },
      { ...run("SELECT 'old'"), id: "y", runs: 1 },
    ]);
    expect(history.all().map((e) => e.sql)).toEqual(["SET PASSWORD = '***'", "SELECT 'old'"]);
    expect(saved().map((e) => e.sql)).toEqual(["SET PASSWORD = '***'", "SELECT 'old'"]);
  });

  it("caps the list", async () => {
    const { history } = await load();
    for (let i = 0; i < 2005; i++) history.add(run(`SELECT ${i}`));
    expect(history.all()).toHaveLength(2000);
    expect(history.all()[0].sql).toBe("SELECT 2004");
  }, 20_000); // 2005 adds, each saved: slow when the machine is busy
});

describe("commands", () => {
  it("dispatches to listeners until they unsubscribe", async () => {
    const { commands } = await load();
    const l = vi.fn();
    const off = commands.on("palette:open", l);
    commands.emit("palette:open");
    commands.emit("history:open");
    off();
    commands.emit("palette:open");
    expect(l).toHaveBeenCalledTimes(1);
  });
});
