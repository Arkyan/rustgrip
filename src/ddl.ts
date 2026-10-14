import { quoteIdent, type ColumnInfo, type DbKind } from "./api";

/** One line of the structure editor. `orig` is absent for a new column.
 *  `default` is always a SQL expression ('text', 0, CURRENT_TIMESTAMP...), "" = none. */
export interface ColumnDraft {
  key: string;
  orig?: ColumnInfo;
  name: string;
  type: string;
  nullable: boolean;
  default: string;
  dropped: boolean;
}

const isMy = (k: DbKind) => k === "mysql" || k === "mariadb";

/** MySQL 8 reports string defaults unquoted (MariaDB quotes them); rebuild a SQL expression. */
function mysqlDefaultExpr(c: ColumnInfo): string {
  const d = c.default;
  if (d === null) return "";
  const extra = (c.extra ?? "").toLowerCase();
  if (/^(null|current_timestamp(\(\d*\))?|now\(\))$/i.test(d)) return d;
  if (/^-?\d+(\.\d+)?$/.test(d) || /^'.*'$/s.test(d) || /^b'[01]*'$/.test(d)) return d;
  if (extra.includes("default_generated")) return `(${d})`;
  return `'${d.replace(/'/g, "''")}'`;
}

export function initialDefault(kind: DbKind, c: ColumnInfo): string {
  return isMy(kind) ? mysqlDefaultExpr(c) : (c.default ?? "");
}

export function draftFrom(kind: DbKind, c: ColumnInfo, i: number): ColumnDraft {
  return { key: `c${i}`, orig: c, name: c.name, type: c.dataType, nullable: c.nullable, default: initialDefault(kind, c), dropped: false };
}

/** MySQL MODIFY restates the whole column: carry over AUTO_INCREMENT / ON UPDATE. */
function mysqlExtra(c?: ColumnInfo): string {
  const e = (c?.extra ?? "").toLowerCase();
  const parts: string[] = [];
  if (e.includes("auto_increment")) parts.push("AUTO_INCREMENT");
  const onUpdate = /on update (current_timestamp(\(\d*\))?)/.exec(e);
  if (onUpdate) parts.push(`ON UPDATE ${onUpdate[1].toUpperCase()}`);
  return parts.length ? " " + parts.join(" ") : "";
}

function columnDef(kind: DbKind, d: ColumnDraft): string {
  let s = `${quoteIdent(kind, d.name)} ${d.type.trim()}`;
  if (!d.nullable) s += " NOT NULL";
  else if (isMy(kind)) s += " NULL";
  if (d.default.trim()) s += ` DEFAULT ${d.default.trim()}`;
  if (isMy(kind)) s += mysqlExtra(d.orig);
  return s;
}

/** Can this dialect change type / NULL / DEFAULT of an existing column in place? */
export const canAlterColumn = (kind: DbKind) => kind !== "sqlite";

export function generateDdl(kind: DbKind, ns: string, table: string, drafts: ColumnDraft[]): string[] {
  const t = ns ? `${quoteIdent(kind, ns)}.${quoteIdent(kind, table)}` : quoteIdent(kind, table);
  const q = (n: string) => quoteIdent(kind, n);
  const out: string[] = [];

  for (const d of drafts) if (d.orig && d.dropped) out.push(`ALTER TABLE ${t} DROP COLUMN ${q(d.orig.name)}`);

  for (const d of drafts) {
    const o = d.orig;
    if (!o || d.dropped) continue;
    if (d.name !== o.name) out.push(`ALTER TABLE ${t} RENAME COLUMN ${q(o.name)} TO ${q(d.name)}`);
    if (!canAlterColumn(kind)) continue;
    const typeChanged = d.type.trim() !== o.dataType;
    const nullChanged = d.nullable !== o.nullable;
    const defChanged = d.default.trim() !== initialDefault(kind, o).trim();
    if (isMy(kind)) {
      if (typeChanged || nullChanged || defChanged) out.push(`ALTER TABLE ${t} MODIFY COLUMN ${columnDef(kind, d)}`);
    } else {
      const c = q(d.name);
      if (typeChanged) out.push(`ALTER TABLE ${t} ALTER COLUMN ${c} TYPE ${d.type.trim()} USING ${c}::${d.type.trim()}`);
      if (nullChanged) out.push(`ALTER TABLE ${t} ALTER COLUMN ${c} ${d.nullable ? "DROP" : "SET"} NOT NULL`);
      if (defChanged) out.push(d.default.trim() ? `ALTER TABLE ${t} ALTER COLUMN ${c} SET DEFAULT ${d.default.trim()}` : `ALTER TABLE ${t} ALTER COLUMN ${c} DROP DEFAULT`);
    }
  }

  for (const d of drafts) if (!d.orig && !d.dropped && d.name.trim()) out.push(`ALTER TABLE ${t} ADD COLUMN ${columnDef(kind, d)}`);

  return out;
}

export const TYPE_SUGGESTIONS: Record<DbKind, string[]> = {
  mysql: ["int", "bigint", "tinyint(1)", "smallint", "decimal(10,2)", "float", "double", "varchar(255)", "char(36)", "text", "mediumtext", "longtext", "json", "date", "datetime", "timestamp", "time", "blob", "longblob", "enum('a','b')"],
  mariadb: ["int", "bigint", "tinyint(1)", "smallint", "decimal(10,2)", "float", "double", "varchar(255)", "char(36)", "text", "mediumtext", "longtext", "json", "date", "datetime", "timestamp", "time", "blob", "longblob", "enum('a','b')"],
  postgres: ["integer", "bigint", "smallint", "serial", "bigserial", "numeric(10,2)", "real", "double precision", "boolean", "varchar(255)", "text", "uuid", "json", "jsonb", "date", "timestamp", "timestamptz", "time", "bytea", "text[]"],
  sqlite: ["INTEGER", "REAL", "TEXT", "BLOB", "NUMERIC", "BOOLEAN", "DATETIME", "DATE"],
};
