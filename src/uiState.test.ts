import { describe, expect, it } from "vitest";
import { startState } from "./uiState";

const history = (...entries: { id: string; at: number; sql?: string }[]) => JSON.stringify(entries.map((e) => ({ sql: "SELECT 1", ...e })));
const favorites = (...items: { id: string; name: string }[]) => JSON.stringify({ version: 1, items: items.map((f) => ({ sql: "", connId: null, createdAt: 0, updatedAt: 0, ...f })) });
const consoles = (active: string, ...ids: string[]) => JSON.stringify({ tabs: ids.map((id) => ({ id, sql: id })), active });

describe("startState", () => {
  it("starts the file from the storage when there's no file yet", () => {
    const local = { "rustgrip.theme": "light", "rustgrip.lang": "fr" };
    expect(startState(null, local, false)).toEqual(local);
    expect(startState(null, local, true)).toEqual(local);
  });

  it("takes the file as it is once the storage has been merged", () => {
    const file = { "rustgrip.theme": "dark", "rustgrip.history.v1": history({ id: "a", at: 1 }) };
    const local = { "rustgrip.theme": "light", "rustgrip.history.v1": history({ id: "b", at: 2 }), "rustgrip.split": "0.5" };
    // A favorite deleted in another build doesn't come back from this storage.
    expect(startState(file, local, true)).toEqual(file);
  });

  it("keeps the storage's changes that didn't reach the file", () => {
    const file = { "rustgrip.theme": "dark" };
    const local = { "rustgrip.theme": "light", "rustgrip.split": "0.5" };
    expect(startState(file, local, true, true)).toEqual(local);
  });

  it("merges a storage that meets the file for the first time", () => {
    const file = {
      "rustgrip.theme": "dark",
      "rustgrip.history.v1": history({ id: "a", at: 10 }, { id: "c", at: 5 }),
      "rustgrip.favorites": favorites({ id: "f1", name: "Top users" }),
      "rustgrip.consoles.v1": consoles("t1", "t1", "t2"),
    };
    const local = {
      "rustgrip.theme": "light",
      "rustgrip.split": "0.42",
      "rustgrip.history.v1": history({ id: "b", at: 7 }, { id: "c", at: 9, sql: "SELECT 2" }),
      "rustgrip.favorites": favorites({ id: "f2", name: "top users " }, { id: "f1", name: "Top users" }, { id: "f3", name: "Orders" }),
      "rustgrip.consoles.v1": consoles("t3", "t2", "t3"),
    };
    const out = startState(file, local, false);
    expect(out["rustgrip.theme"]).toBe("dark");
    expect(out["rustgrip.split"]).toBe("0.42");
    // Each query once, the latest run kept, newest first.
    expect(JSON.parse(out["rustgrip.history.v1"]).map((e: { id: string; sql: string }) => `${e.id}:${e.sql}`)).toEqual(["a:SELECT 1", "c:SELECT 2", "b:SELECT 1"]);
    // Same favorite once; a different one with a taken name is renamed.
    expect(JSON.parse(out["rustgrip.favorites"]).items.map((f: { id: string; name: string }) => `${f.id}:${f.name}`)).toEqual(["f1:Top users", "f2:top users (2)", "f3:Orders"]);
    const merged = JSON.parse(out["rustgrip.consoles.v1"]);
    expect(merged.tabs.map((t: { id: string }) => t.id)).toEqual(["t1", "t2", "t3"]);
    expect(merged.active).toBe("t1");
  });

  it("keeps the file's value when a merge can't read one side", () => {
    const file = { "rustgrip.history.v1": history({ id: "a", at: 1 }) };
    expect(startState(file, { "rustgrip.history.v1": "{broken" }, false)).toEqual(file);
  });
});
