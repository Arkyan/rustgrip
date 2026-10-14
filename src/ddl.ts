import { quoteIdent, type ColumnInfo, type DbKind, type ForeignKey, type IndexInfo } from "./api";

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

/** One foreign key of the structure editor. `orig` is absent for a new relation. */
export interface FkDraft {
  key: string;
  orig?: ForeignKey;
  name: string;
  columns: string[];
  refNamespace: string;
  refTable: string;
  refColumns: string[];
  onDelete: string;
  onUpdate: string;
  dropped: boolean;
}

export interface IndexDraft {
  key: string;
  orig?: IndexInfo;
  name: string;
  columns: string[];
  unique: boolean;
  dropped: boolean;
}

export const FK_ACTIONS = ["NO ACTION", "RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT"] as const;

/** Identifier length limit (MySQL 64, Postgres 63). */
const clip = (n: string) => n.slice(0, 63);

export const defaultFkName = (table: string, columns: string[]) => clip(`fk_${table}_${columns.join("_")}`);
export const defaultIndexName = (table: string, columns: string[], unique: boolean) =>
  clip(`${unique ? "uq" : "idx"}_${table}_${columns.join("_")}`);

/** users.id -> user_id: a natural name for a new column pointing at another table. */
export function suggestFkColumn(refTable: string, refColumn: string): string {
  const singular = refTable.endsWith("ies") ? refTable.slice(0, -3) + "y" : refTable.length > 3 && refTable.endsWith("s") && !refTable.endsWith("ss") ? refTable.slice(0, -1) : refTable;
  return `${singular}_${refColumn || "id"}`;
}

export const fkFromMeta = (fk: ForeignKey, i: number): FkDraft => ({
  key: `f${i}`,
  orig: fk,
  name: fk.name,
  columns: fk.columns,
  refNamespace: fk.refNamespace,
  refTable: fk.refTable,
  refColumns: fk.refColumns,
  onDelete: fk.onDelete,
  onUpdate: fk.onUpdate,
  dropped: false,
});

export const indexFromMeta = (ix: IndexInfo, i: number): IndexDraft => ({ key: `i${i}`, orig: ix, name: ix.name, columns: ix.columns, unique: ix.unique, dropped: false });

export interface DdlPlan {
  statements: string[];
  /** Changes the dialect can't do in place; Apply stays disabled while there are any. */
  problems: string[];
}

export function generateDdl(
  kind: DbKind,
  ns: string,
  table: string,
  drafts: ColumnDraft[],
  fks: FkDraft[] = [],
  indexes: IndexDraft[] = [],
): DdlPlan {
  const qualify = (n: string, tb: string) => (n ? `${quoteIdent(kind, n)}.${quoteIdent(kind, tb)}` : quoteIdent(kind, tb));
  const t = qualify(ns, table);
  const q = (n: string) => quoteIdent(kind, n);
  const list = (cols: string[]) => cols.map(q).join(", ");
  const out: string[] = [];
  const problems: string[] = [];
  const sqlite = kind === "sqlite";

  const refClause = (f: FkDraft) => {
    const cols = f.refColumns.filter(Boolean);
    let s = `REFERENCES ${qualify(sqlite ? "" : f.refNamespace, f.refTable)}${cols.length ? ` (${list(cols)})` : ""}`;
    if (f.onDelete && f.onDelete !== "NO ACTION") s += ` ON DELETE ${f.onDelete}`;
    if (f.onUpdate && f.onUpdate !== "NO ACTION") s += ` ON UPDATE ${f.onUpdate}`;
    return s;
  };

  // 1. Drop relations and indexes first: they may depend on columns dropped below.
  for (const f of fks) {
    if (!f.orig || !f.dropped) continue;
    if (sqlite) problems.push(`SQLite can't drop the relation ${f.orig.columns.join(", ")} → ${f.orig.refTable} without rebuilding the table.`);
    else out.push(isMy(kind) ? `ALTER TABLE ${t} DROP FOREIGN KEY ${q(f.orig.name)}` : `ALTER TABLE ${t} DROP CONSTRAINT ${q(f.orig.name)}`);
  }
  for (const ix of indexes) {
    if (!ix.orig || !ix.dropped) continue;
    if (ix.orig.primary) problems.push(`The primary key index can't be dropped from here.`);
    else if (ix.orig.name.startsWith("sqlite_autoindex")) problems.push(`${ix.orig.name} belongs to a UNIQUE constraint; SQLite can't drop it without rebuilding the table.`);
    else if (isMy(kind)) out.push(`DROP INDEX ${q(ix.orig.name)} ON ${t}`);
    else out.push(`DROP INDEX ${qualify(ns, ix.orig.name)}`);
  }

  // 2. Columns.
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

  // SQLite can only declare a foreign key inline, on a column being added.
  const newCols = new Set(drafts.filter((d) => !d.orig && !d.dropped).map((d) => d.name));
  const inline = new Map<string, FkDraft>();
  for (const f of fks) {
    if (f.orig || f.dropped) continue;
    if (sqlite) {
      if (f.columns.length === 1 && newCols.has(f.columns[0])) inline.set(f.columns[0], f);
      else problems.push(`SQLite can't add a relation to the existing column ${f.columns.join(", ")}: create it on a new column instead.`);
    }
    if (isMy(kind) && (f.onDelete === "SET DEFAULT" || f.onUpdate === "SET DEFAULT")) problems.push(`MySQL / MariaDB (InnoDB) don't support SET DEFAULT on relations.`);
    const setNullOn = drafts.find((d) => f.columns.includes(d.name) && !d.nullable);
    if (setNullOn && (f.onDelete === "SET NULL" || f.onUpdate === "SET NULL")) problems.push(`ON ... SET NULL needs "${setNullOn.name}" to accept NULL (uncheck Not null).`);
  }

  for (const d of drafts) {
    if (d.orig || d.dropped || !d.name.trim()) continue;
    const fk = inline.get(d.name);
    out.push(`ALTER TABLE ${t} ADD COLUMN ${columnDef(kind, d)}${fk ? " " + refClause(fk) : ""}`);
  }

  // 3. New indexes, then new relations (they may use the new columns).
  for (const ix of indexes) {
    if (ix.orig || ix.dropped || !ix.columns.length) continue;
    const name = ix.name.trim() || defaultIndexName(table, ix.columns, ix.unique);
    const on = sqlite ? `${qualify(ns, name)} ON ${q(table)}` : `${q(name)} ON ${t}`;
    out.push(`CREATE ${ix.unique ? "UNIQUE " : ""}INDEX ${on} (${list(ix.columns)})`);
  }
  if (!sqlite) {
    for (const f of fks) {
      if (f.orig || f.dropped) continue;
      const name = f.name.trim() || defaultFkName(table, f.columns);
      out.push(`ALTER TABLE ${t} ADD CONSTRAINT ${q(name)} FOREIGN KEY (${list(f.columns)}) ${refClause(f)}`);
    }
  }

  return { statements: out, problems };
}

export const TYPE_SUGGESTIONS: Record<DbKind, string[]> = {
  mysql: ["int", "bigint", "tinyint(1)", "smallint", "decimal(10,2)", "float", "double", "varchar(255)", "char(36)", "text", "mediumtext", "longtext", "json", "date", "datetime", "timestamp", "time", "blob", "longblob", "enum('a','b')"],
  mariadb: ["int", "bigint", "tinyint(1)", "smallint", "decimal(10,2)", "float", "double", "varchar(255)", "char(36)", "text", "mediumtext", "longtext", "json", "date", "datetime", "timestamp", "time", "blob", "longblob", "enum('a','b')"],
  postgres: ["integer", "bigint", "smallint", "serial", "bigserial", "numeric(10,2)", "real", "double precision", "boolean", "varchar(255)", "text", "uuid", "json", "jsonb", "date", "timestamp", "timestamptz", "time", "bytea", "text[]"],
  sqlite: ["INTEGER", "REAL", "TEXT", "BLOB", "NUMERIC", "BOOLEAN", "DATETIME", "DATE"],
};
