import { describe, expect, it, vi } from "vitest";

const KEY = "rustgrip.appearance";

/** appearance.ts reads storage when imported: give it a fresh fake each time. */
async function load(initial?: string) {
  const store = new Map<string, string>();
  if (initial !== undefined) store.set(KEY, initial);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  vi.resetModules();
  const mod = await import("./appearance");
  return { ...mod, saved: () => JSON.parse(store.get(KEY) ?? "null") };
}

describe("appearance", () => {
  it("starts from the defaults", async () => {
    const a = await load();
    expect(a.getAppearance()).toEqual(a.DEFAULTS);
  });

  it("keeps the valid saved values and drops the others", async () => {
    const a = await load(JSON.stringify({ accent: "blue", radius: "round", density: "compact", zoom: 3, monoFont: "x'; }", monoSize: 15 }));
    expect(a.getAppearance()).toEqual({ ...a.DEFAULTS, accent: "blue", density: "compact", monoSize: 15 });
  });

  it("survives unreadable storage", async () => {
    const a = await load("{not json");
    expect(a.getAppearance()).toEqual(a.DEFAULTS);
  });

  it("saves a change, tells the listeners, and resets", async () => {
    const a = await load();
    const seen = vi.fn();
    a.onAppearanceChange(seen);
    a.setAppearance({ accent: "green", monoSize: 16 });
    expect(a.saved()).toMatchObject({ accent: "green", monoSize: 16 });
    expect(seen).toHaveBeenCalledTimes(1);
    a.setAppearance({ accent: "green" });
    expect(seen).toHaveBeenCalledTimes(1);
    a.resetAppearance();
    expect(a.saved()).toEqual(a.DEFAULTS);
  });

  it("puts the chosen font first in the stack, once", async () => {
    const a = await load();
    expect(a.monoStack({ ...a.DEFAULTS, monoFont: "Consolas" })).toBe("'Consolas', 'JetBrains Mono', 'Cascadia Code', monospace");
    expect(a.editorFont(0.5, { ...a.DEFAULTS, monoSize: 15 }).fontSize).toBe(15.5);
  });

  it("each accent has a color for each theme", async () => {
    const a = await load();
    for (const x of a.ACCENTS) for (const theme of ["dark", "light"] as const) expect(a.accentColors({ ...a.DEFAULTS, accent: x.id }, theme).accent).toMatch(/^#[0-9a-f]{6}$/);
  });
});
