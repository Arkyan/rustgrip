import type { DbKind } from "../api";

const STYLE: Record<DbKind, { label: string; color: string }> = {
  sqlite: { label: "SL", color: "#44A8E0" },
  mysql: { label: "My", color: "#F29111" },
  mariadb: { label: "Ma", color: "#C49A6C" },
  postgres: { label: "Pg", color: "#6C9BD2" },
};

export function KindIcon({ kind, size = 18 }: { kind: DbKind; size?: number }) {
  const s = STYLE[kind];
  return (
    <span className="kind-icon" style={{ width: size, height: size, color: s.color, borderColor: s.color + "55", fontSize: size * 0.5 }}>
      {s.label}
    </span>
  );
}
