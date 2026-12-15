import { useId } from "react";
import { siDocker, siMariadb, siMysql, siPostgresql, siSqlite, type SimpleIcon } from "simple-icons";
import type { DbKind } from "../api";

interface Brand {
  icon: SimpleIcon;
  /** Part of the 24×24 drawing to show (default: all of it). */
  viewBox?: string;
  /** Keeps only this area of the drawing. */
  clip?: string;
}

const BRANDS: Record<DbKind, Brand> = {
  sqlite: { icon: siSqlite },
  // MySQL's mark is the dolphin over the "MySQL" wordmark: the words are unreadable at
  // icon size, so only the dolphin (top right) is shown, cut off above the letters.
  mysql: { icon: siMysql, viewBox: "13.8 3.4 10.4 10.4", clip: "M13 3H25V14H21.3V12.75H13Z" },
  mariadb: { icon: siMariadb },
  postgres: { icon: siPostgresql },
};

/** The database's own logo (Simple Icons, CC0). */
export function KindIcon({ kind, size = 18 }: { kind: DbKind; size?: number }) {
  return <BrandIcon brand={BRANDS[kind]} size={size} />;
}

export function DockerIcon({ size = 14 }: { size?: number }) {
  return <BrandIcon brand={{ icon: siDocker }} size={size} />;
}

/** A brand glyph in its brand hue. Some brand colors are near black (MariaDB, SQLite):
 *  they are lightened until they read on the dark UI. */
function BrandIcon({ brand, size }: { brand: Brand; size: number }) {
  const id = useId();
  const color = readable(brand.icon.hex);
  return (
    <span className="kind-icon" title={brand.icon.title} style={{ width: size, height: size }}>
      <svg viewBox={brand.viewBox ?? "0 0 24 24"} width={size} height={size} aria-hidden="true">
        {brand.clip && (
          <clipPath id={id}>
            <path d={brand.clip} />
          </clipPath>
        )}
        <path d={brand.icon.path} fill={color} clipPath={brand.clip ? `url(#${id})` : undefined} />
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
