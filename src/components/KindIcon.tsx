import { useId } from "react";
import { siDocker, siMysql, siPostgresql, siSqlite, type SimpleIcon } from "simple-icons";
import type { DbKind } from "../api";
import { MARIADB_SYMBOL } from "../brands/mariadb";

interface Brand {
  title: string;
  paths: string[];
  viewBox: string;
  color: string;
  /** Keeps only this area of the drawing. */
  clip?: string;
}

/** A Simple Icons logo (CC0) in its brand hue, lightened if it's too dark for the UI. */
const simple = (icon: SimpleIcon, viewBox = "0 0 24 24", clip?: string): Brand => ({
  title: icon.title,
  paths: [icon.path],
  viewBox,
  color: readable(icon.hex),
  clip,
});

let brands: Record<DbKind, Brand> | null = null;
const BRANDS = () =>
  (brands ??= {
    sqlite: simple(siSqlite),
    // MySQL's mark is the dolphin over the "MySQL" wordmark: the words are unreadable at
    // icon size, so only the dolphin (top right) is shown, cut off above the letters.
    mysql: simple(siMysql, "13.8 3.4 10.4 10.4", "M13 3H25V14H21.3V12.75H13Z"),
    // MariaDB's own file, in its own white (its rules forbid other colors).
    mariadb: MARIADB_SYMBOL,
    postgres: simple(siPostgresql),
  });

/** The database's own logo. */
export function KindIcon({ kind, size = 18 }: { kind: DbKind; size?: number }) {
  return <BrandIcon brand={BRANDS()[kind]} size={size} />;
}

export function DockerIcon({ size = 14 }: { size?: number }) {
  return <BrandIcon brand={simple(siDocker)} size={size} />;
}

function BrandIcon({ brand, size }: { brand: Brand; size: number }) {
  const id = useId();
  return (
    <span className="kind-icon" title={brand.title} style={{ width: size, height: size }}>
      <svg viewBox={brand.viewBox} width={size} height={size} aria-hidden="true">
        {brand.clip && (
          <clipPath id={id}>
            <path d={brand.clip} />
          </clipPath>
        )}
        <g fill={brand.color} clipPath={brand.clip ? `url(#${id})` : undefined}>
          {brand.paths.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </g>
      </svg>
    </span>
  );
}

const cache = new Map<string, string>();

/** Mixes the color with white until its relative luminance passes `min` (exported for tests). */
export function readable(hex: string, min = 0.2): string {
  const key = `${hex}:${min}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  let out = rgb;
  for (let t = 0; t <= 1 && luminance(out) < min; t += 0.05) out = rgb.map((c) => Math.round(c + (255 - c) * t));
  const res = `#${out.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  cache.set(key, res);
  return res;
}

function luminance([r, g, b]: number[]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
