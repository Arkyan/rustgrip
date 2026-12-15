import { afterEach, describe, expect, it, vi } from "vitest";

/** theme.ts reads storage and the OS setting when imported: fresh fakes for each test. */
async function load(saved: string | null, osLight: boolean) {
  const store = new Map<string, string>(saved ? [["rustgrip.theme", saved]] : []);
  const changeListeners: (() => void)[] = [];
  const media = { matches: osLight, addEventListener: (_: string, l: () => void) => changeListeners.push(l) };
  const html = { dataset: {} as Record<string, string> };
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  vi.stubGlobal("window", { matchMedia: () => media });
  vi.stubGlobal("document", { documentElement: html });
  vi.resetModules();
  const mod = await import("./theme");
  const osSwitch = (light: boolean) => {
    media.matches = light;
    changeListeners.forEach((l) => l());
  };
  return { ...mod, store, html, osSwitch };
}

describe("theme", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("follows the OS by default, live", async () => {
    const { getThemePref, getTheme, html, osSwitch, onThemeChange, monacoTheme } = await load(null, true);
    expect(getThemePref()).toBe("system");
    expect(getTheme()).toBe("light");
    expect(html.dataset.theme).toBe("light");
    expect(monacoTheme()).toBe("rustgrip-light");
    const seen = vi.fn();
    onThemeChange(seen);
    osSwitch(false);
    expect(html.dataset.theme).toBe("dark");
    expect(monacoTheme()).toBe("rustgrip-dark");
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("a chosen theme is persisted and ignores the OS", async () => {
    const { setThemePref, getTheme, html, store, osSwitch } = await load(null, false);
    setThemePref("light");
    expect(store.get("rustgrip.theme")).toBe("light");
    expect(html.dataset.theme).toBe("light");
    osSwitch(false);
    expect(getTheme()).toBe("light");
    setThemePref("system");
    expect(html.dataset.theme).toBe("dark");
  });

  it("loads the saved choice, and ignores junk", async () => {
    expect((await load("dark", true)).getTheme()).toBe("dark");
    expect((await load("purple", true)).getThemePref()).toBe("system");
  });
});
