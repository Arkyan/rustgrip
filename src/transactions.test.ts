import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const { NO_TX, defaultTxMode, nextTx, ranStatements, setDefaultTxMode, setTxAsker, settleTransactions, txLabel, txStore } = await import("./transactions");

const open = { open: true, aborted: false };
const aborted = { open: true, aborted: true };
const closed = { open: false, aborted: false };

describe("console transactions", () => {
  afterEach(() => {
    txStore.clear("a");
    txStore.clear("b");
    invoke.mockReset();
    setTxAsker(null);
  });

  it("counts the statements run while a transaction is open", () => {
    let s = nextTx(NO_TX, open, 1);
    expect(s).toEqual({ open: true, aborted: false, statements: 1 });
    s = nextTx(s, open, 3);
    expect(s.statements).toBe(4);
    // Unknown (a paused result): kept, still counting.
    s = nextTx(s, null, 1);
    expect(s).toEqual({ open: true, aborted: false, statements: 5 });
    expect(nextTx(s, aborted, 1)).toEqual({ open: true, aborted: true, statements: 6 });
    expect(nextTx(s, closed, 2)).toBe(NO_TX);
    // Not open: nothing to count, the same object (no re-render).
    expect(nextTx(NO_TX, closed, 2)).toBe(NO_TX);
    expect(nextTx(NO_TX, undefined, 2)).toBe(NO_TX);
  });

  it("counts a run's statements with the one that failed", () => {
    expect(ranStatements({ results: [1, 2], error: null })).toBe(2);
    expect(ranStatements({ results: [1], error: "boom" })).toBe(2);
  });

  it("keeps the state per connection and tells subscribers", () => {
    const seen = vi.fn();
    const off = txStore.subscribe(seen);
    txStore.update("a", open, 2);
    expect(txStore.get("a").statements).toBe(2);
    expect(txStore.get("b")).toBe(NO_TX);
    expect(txStore.get(null)).toBe(NO_TX);
    expect(txStore.open()).toEqual(["a"]);
    txStore.update("a", null, 0);
    expect(seen).toHaveBeenCalledTimes(1);
    txStore.clear("a");
    expect(txStore.get("a")).toBe(NO_TX);
    expect(seen).toHaveBeenCalledTimes(2);
    off();
  });

  it("says what is open", () => {
    expect(txLabel({ ...open, statements: 0 })).toBe("Transaction open");
    expect(txLabel({ ...open, statements: 3 })).toBe("Transaction open · 3 statements");
    expect(txLabel({ ...aborted, statements: 3 })).toBe("Transaction failed: roll back");
  });

  it("asks before ending an open transaction, and commits or rolls back as told", async () => {
    txStore.update("a", open, 1);
    // Nothing open on "b": not asked about.
    const asked: string[] = [];
    setTxAsker(async (name) => {
      asked.push(name);
      return "commit";
    });
    invoke.mockResolvedValue(closed);
    expect(await settleTransactions(["a", "b", "a"], (id) => `conn ${id}`, "close")).toBe(true);
    expect(asked).toEqual(["conn a"]);
    expect(invoke).toHaveBeenCalledWith("end_transaction", { id: "a", commit: true });
    expect(txStore.get("a")).toBe(NO_TX);
  });

  it("stops when the question is cancelled or the commit fails", async () => {
    txStore.update("a", open, 1);
    setTxAsker(async () => null);
    expect(await settleTransactions(["a"], (id) => id, "quit")).toBe(false);
    expect(invoke).not.toHaveBeenCalled();

    setTxAsker(async () => "rollback");
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "end_transaction") throw "Not connected";
      return open;
    });
    expect(await settleTransactions(["a"], (id) => id, "disconnect")).toBe(false);
    expect(txStore.get("a").open).toBe(true);
  });

  it("remembers the mode of new consoles", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    expect(defaultTxMode()).toBe("auto");
    setDefaultTxMode("manual");
    expect(defaultTxMode()).toBe("manual");
    setDefaultTxMode("auto");
    expect(defaultTxMode()).toBe("auto");
    vi.unstubAllGlobals();
  });
});
