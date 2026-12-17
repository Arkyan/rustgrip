/** Appearance preferences: accent color, corner radii, interface size, density, and the
 *  monospace font of the editors and the grid. Stored in localStorage (`rustgrip.appearance`,
 *  which uiState.ts saves to disk with the other preferences) and applied:
 *  - the accent as CSS variables on <html> (one pair of colors per theme, so it follows it);
 *  - radii and density as `data-radius` / `data-density` on <html>, read by styles.css;
 *  - the monospace font as `--mono` / `--grid-fs`, and live in every Monaco editor (monaco.ts);
 *  - the interface size as the WebView's zoom, which Monaco and the canvas measures handle. */
import { useSyncExternalStore } from "react";
import { getTheme, onThemeChange, type Theme } from "./theme";

export type Accent = "orange" | "blue" | "green" | "purple" | "red" | "teal" | "pink" | "graphite";
export type Radius = "sharp" | "default" | "rounded";
export type Density = "compact" | "normal" | "comfortable";

export interface Appearance {
  accent: Accent;
  radius: Radius;
  density: Density;
  /** Interface size, as a zoom factor. */
  zoom: number;
  monoFont: string;
  /** Base size of the monospace text, in px: the SQL editor is half a point bigger, the grid half a point smaller. */
  monoSize: number;
}

interface AccentColors {
  accent: string;
  accent2: string;
  onAccent: string;
}

/** Each accent in the dark and the light theme; the light one keeps 4.5:1 on white. */
export const ACCENTS: { id: Accent; label: string; dark: AccentColors; light: AccentColors }[] = [
  { id: "orange", label: "Orange", dark: { accent: "#f97316", accent2: "#fb923c", onAccent: "#1a0d03" }, light: { accent: "#c2410c", accent2: "#9a3412", onAccent: "#ffffff" } },
  { id: "blue", label: "Blue", dark: { accent: "#4f8cf7", accent2: "#7aa7fa", onAccent: "#04122b" }, light: { accent: "#1d5fd6", accent2: "#174bab", onAccent: "#ffffff" } },
  { id: "green", label: "Green", dark: { accent: "#3fb950", accent2: "#56d364", onAccent: "#04170a" }, light: { accent: "#137333", accent2: "#0d5a27", onAccent: "#ffffff" } },
  { id: "purple", label: "Purple", dark: { accent: "#a371f7", accent2: "#bc8cff", onAccent: "#170730" }, light: { accent: "#7c3aed", accent2: "#6025c0", onAccent: "#ffffff" } },
  { id: "red", label: "Red", dark: { accent: "#f05252", accent2: "#f87171", onAccent: "#2a0505" }, light: { accent: "#c81e1e", accent2: "#a01818", onAccent: "#ffffff" } },
  { id: "teal", label: "Teal", dark: { accent: "#22b8a8", accent2: "#3fd0c0", onAccent: "#02201d" }, light: { accent: "#0f766e", accent2: "#0b5a54", onAccent: "#ffffff" } },
  { id: "pink", label: "Pink", dark: { accent: "#ec4899", accent2: "#f472b6", onAccent: "#2a0518" }, light: { accent: "#be185d", accent2: "#9d174d", onAccent: "#ffffff" } },
  { id: "graphite", label: "Graphite", dark: { accent: "#a0a7b4", accent2: "#c0c6d0", onAccent: "#111317" }, light: { accent: "#4b5260", accent2: "#363b45", onAccent: "#ffffff" } },
];

export const RADII: { id: Radius; label: string }[] = [
  { id: "sharp", label: "Sharp" },
  { id: "default", label: "Slight" },
  { id: "rounded", label: "Rounded" },
];

export const DENSITIES: { id: Density; label: string }[] = [
  { id: "compact", label: "Compact" },
  { id: "normal", label: "Normal" },
  { id: "comfortable", label: "Comfortable" },
];

export const ZOOMS = [0.8, 0.9, 1, 1.1, 1.25, 1.5];
export const MONO_SIZES = [11, 12, 13, 14, 15, 16, 18];
/** Offered when installed (see installedMonoFonts); the stack falls back to the next ones. */
export const MONO_FONTS = ["JetBrains Mono", "Cascadia Code", "Cascadia Mono", "Consolas", "Fira Code", "Source Code Pro", "Hack", "Menlo", "SF Mono", "DejaVu Sans Mono", "Courier New"];

export const DEFAULTS: Appearance = { accent: "orange", radius: "default", density: "normal", zoom: 1, monoFont: "JetBrains Mono", monoSize: 13 };

/** Height of a result grid row; styles.css has the same values for each density. */
const GRID_ROW: Record<Density, number> = { compact: 22, normal: 26, comfortable: 30 };

const KEY = "rustgrip.appearance";
const listeners = new Set<() => void>();

function sanitize(raw: unknown): Appearance {
  const v = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof Appearance, unknown>>;
  const pick = <T>(x: unknown, ok: readonly T[], d: T): T => (ok.includes(x as T) ? (x as T) : d);
  return {
    accent: pick(v.accent, ACCENTS.map((a) => a.id), DEFAULTS.accent),
    radius: pick(v.radius, RADII.map((r) => r.id), DEFAULTS.radius),
    density: pick(v.density, DENSITIES.map((d) => d.id), DEFAULTS.density),
    zoom: pick(v.zoom, ZOOMS, DEFAULTS.zoom),
    monoFont: typeof v.monoFont === "string" && v.monoFont.trim() && !/["';{}]/.test(v.monoFont) ? v.monoFont.trim() : DEFAULTS.monoFont,
    monoSize: pick(v.monoSize, MONO_SIZES, DEFAULTS.monoSize),
  };
}

function load(): Appearance {
  try {
    const raw = localStorage.getItem(KEY);
    return sanitize(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULTS };
  }
}

let current: Appearance = load();

export const getAppearance = () => current;

export function useAppearance(): Appearance {
  return useSyncExternalStore(onAppearanceChange, getAppearance);
}

export function onAppearanceChange(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function setAppearance(patch: Partial<Appearance>) {
  const next = sanitize({ ...current, ...patch });
  if ((Object.keys(next) as (keyof Appearance)[]).every((k) => next[k] === current[k])) return;
  current = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* keeps the choice for this session */
  }
  apply();
}

export const resetAppearance = () => setAppearance(DEFAULTS);

export function accentColors(a: Appearance = current, theme: Theme = getTheme()): AccentColors {
  const def = ACCENTS.find((x) => x.id === a.accent) ?? ACCENTS[0];
  return def[theme];
}

/** The monospace stack: the chosen font first, then the usual ones as fallbacks. */
export function monoStack(a: Appearance = current): string {
  const fonts = [a.monoFont, "JetBrains Mono", "Cascadia Code", "Consolas"].filter((f, i, all) => all.indexOf(f) === i);
  return `${fonts.map((f) => `'${f}'`).join(", ")}, monospace`;
}

/** Monaco font options; `offset` is the editor's size relative to the base size. */
export function editorFont(offset = 0, a: Appearance = current) {
  return { fontFamily: monoStack(a), fontSize: a.monoSize + offset };
}

export const gridFontSize = (a: Appearance = current) => a.monoSize - 0.5;
export const gridRowHeight = (a: Appearance = current) => GRID_ROW[a.density];

/** The fonts of MONO_FONTS this system has (a font missing renders in the fallback, same width). */
export function installedMonoFonts(): string[] {
  try {
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return MONO_FONTS;
    const sample = "mmmmmmmmmmlli10OO@#";
    const width = (font: string) => {
      ctx.font = `32px ${font}`;
      return ctx.measureText(sample).width;
    };
    const bases = ["monospace", "serif", "sans-serif"].map((b) => [b, width(b)] as const);
    return MONO_FONTS.filter((f) => bases.some(([b, w]) => width(`'${f}', ${b}`) !== w));
  } catch {
    return MONO_FONTS;
  }
}

let appliedZoom = 1;

function apply() {
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    const c = accentColors();
    root.style.setProperty("--accent", c.accent);
    root.style.setProperty("--accent-2", c.accent2);
    root.style.setProperty("--on-accent", c.onAccent);
    root.style.setProperty("--mono", monoStack());
    root.style.setProperty("--grid-fs", `${gridFontSize()}px`);
    root.dataset.radius = current.radius;
    root.dataset.density = current.density;
    if (current.zoom !== appliedZoom) {
      appliedZoom = current.zoom;
      setZoom(current.zoom);
    }
  }
  listeners.forEach((l) => l());
}

function setZoom(factor: number) {
  import("@tauri-apps/api/webview")
    .then(({ getCurrentWebview }) => getCurrentWebview().setZoom(factor))
    .catch(() => {
      /* no zoom: the interface keeps its size */
    });
}

// The accent depends on the theme.
onThemeChange(apply);
if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) apply();
