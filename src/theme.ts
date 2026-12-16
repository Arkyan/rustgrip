/** Color theme. The preference is System (follows the OS, live), Dark or Light; the resolved
 *  theme is set as `data-theme` on <html>, which switches the CSS variables (styles.css), and
 *  picks the Monaco theme (monaco.ts). */
export type ThemePref = "system" | "dark" | "light";
export type Theme = "dark" | "light";

export const THEMES: { id: ThemePref; label: string }[] = [
  { id: "system", label: "System" },
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
];

const KEY = "rustgrip.theme";
const listeners = new Set<() => void>();
const media = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;

function initial(): ThemePref {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "system" || saved === "dark" || saved === "light") return saved;
  } catch {
    /* no storage */
  }
  return "system";
}

let pref: ThemePref = initial();

export const getThemePref = () => pref;

export const getTheme = (): Theme => (pref === "system" ? (media?.matches ? "light" : "dark") : pref);

export const monacoTheme = () => (getTheme() === "light" ? "rustgrip-light" : "rustgrip-dark");

function apply() {
  if (typeof document !== "undefined") document.documentElement.dataset.theme = getTheme();
  listeners.forEach((l) => l());
}

export function setThemePref(next: ThemePref) {
  if (next === pref) return;
  pref = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* keeps the choice for this session */
  }
  apply();
}

/** Called when the resolved theme may have changed (preference or OS switch). */
export function onThemeChange(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

media?.addEventListener("change", () => {
  if (pref === "system") apply();
});
apply();
