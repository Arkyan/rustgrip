import { quoteIdent, type ColumnInfo, type DbKind, type ForeignKey, type SchemaSnapshot, type SnapshotIndex, type SnapshotTable } from "./api";
import { columnDef, draftFrom, fkFromMeta, generateDdl, initialDefault, type ColumnDraft, type FkDraft } from "./ddl";
import { t, tn } from "./i18n";

/** Schema comparison: what differs between a source and a target schema of the same kind, and
 *  the script that brings the target to the source's structure. Pure functions: the snapshots
 *  come from the backend (`schema_snapshot`), nothing here talks to a database. */

export interface Side {
  namespace: string;
  snapshot: SchemaSnapshot;
}

/** Seen from the target: "added" = only in the source (will be created), "removed" = only in the
 *  target (will be dropped), "changed" = in both but different. */
export type Change = "added" | "removed" | "changed";

export type DiffObject = "column" | "primaryKey" | "index" | "foreignKey" | "check" | "definition";

export interface DiffItem {
  object: DiffObject;
  name: string;
  change: Change;
  /** The target's version (what it is now). */
  before?: string;
  /** The source's version (what it becomes). */
  after?: string;
  /** Loses data (dropped column, narrowed type). */
  destructive?: boolean;
}

export interface TableDiff {
  name: string;
  kind: "table" | "view";
  change: Change;
  items: DiffItem[];
}

export interface Statement {
  sql: string;
  /** Script section, run in this order. */
  phase: Phase;
  /** Loses data: marked `-- DESTRUCTIVE`, left out unless asked for. */
  destructive?: boolean;
  /** Not runnable: something the dialect can't do in place (SQLite table rebuild), written as a comment. */
  manual?: boolean;
}

export interface Comparison {
  diffs: TableDiff[];
  statements: Statement[];
}

/** Sections of the script, in run order. */
export const PHASES = [
  "Drop views that change or go away",
  "Drop foreign keys that change or go away",
  "Drop constraints and indexes that change or go away",
  "Drop tables",
  "Create tables",
  "Columns",
  "Add primary keys, constraints and indexes",
  "Add foreign keys",
  "Create views",
] as const;
export type Phase = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

const isMy = (k: DbKind) => k === "mysql" || k === "mariadb";
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

// ---- schema-name neutral text ------------------------------------------------------------------

/** Matches the schema name as a qualifier (`ns.`, `"ns".`, `` `ns`. ``) in SQL rendered by the server. */
function nsQualifier(kind: DbKind, ns: string): RegExp {
  const quoted = isMy(kind) ? "`" + esc(ns.replace(/`/g, "``")) + "`" : '"' + esc(ns.replace(/"/g, '""')) + '"';
  return new RegExp(`(?:${quoted}|(?<![\\w"$\`])${esc(ns)})\\.`, "g");
}

/** Text without the schema's own name, so both sides compare equal. */
export function stripNs(kind: DbKind, ns: string, s: string): string {
  return ns ? s.replace(nsQualifier(kind, ns), "") : s;
}

/** Text with the source schema's qualifiers pointing at the target schema instead. */
export function moveNs(kind: DbKind, from: string, to: string, s: string): string {
  if (!from || from === to) return s;
  const plain = !isMy(kind) && /^[a-z_][a-z0-9_$]*$/.test(to);
  return s.replace(nsQualifier(kind, from), (m) => (m.startsWith('"') || m.startsWith("`") || !plain ? quoteIdent(kind, to) : to) + ".");
}

// ---- normalized attributes -----------------------------------------------------------------------

export function normType(kind: DbKind, type: string): string {
  let s = squash(type.toLowerCase());
  // MySQL < 8.0.19 shows display widths (int(11)); tinyint(1) is how booleans are spelled.
  if (isMy(kind)) s = s.replace(/\b(smallint|mediumint|int|integer|bigint)\(\d+\)/g, "$1").replace(/\btinyint\((?!1\))\d+\)/g, "tinyint");
  return s;
}

const colDefault = (kind: DbKind, ns: string, c: ColumnInfo) => squash(stripNs(kind, ns, initialDefault(kind, c)));

function normExtra(kind: DbKind, c: ColumnInfo): string {
  if (kind === "sqlite") return "";
  const e = (c.extra ?? "").toLowerCase();
  if (isMy(kind)) return squash(e.replace(/default_generated/g, ""));
  return e;
}

export function describeColumn(kind: DbKind, ns: string, c: ColumnInfo): string {
  const d = colDefault(kind, ns, c);
  const extra = normExtra(kind, c);
  return `${c.dataType}${c.nullable ? "" : " NOT NULL"}${d ? ` DEFAULT ${d}` : ""}${extra ? ` ${extra.toUpperCase()}` : ""}`;
}

// ---- type narrowing ----------------------------------------------------------------------------------

const INT_RANK: Record<string, number> = {
  tinyint: 1, smallint: 2, int2: 2, mediumint: 3, int: 4, integer: 4, int4: 4, bigint: 5, int8: 5,
};
const INT_DIGITS = [0, 3, 5, 7, 10, 19];
const TEXT_RANK: Record<string, number> = { tinytext: 1, text: 2, mediumtext: 3, longtext: 4 };
const FLOAT_RANK: Record<string, number> = { real: 1, float4: 1, float: 1, "double precision": 2, double: 2, float8: 2 };
const VARCHAR = new Set(["varchar", "character varying", "char", "character", "nvarchar", "nchar", "bpchar", "varchar2"]);

function parseType(type: string) {
  const s = squash(type.toLowerCase());
  const m = /^([a-z][a-z0-9 _]*?)\s*(?:\(([\d,\s]+)\))?(\s+unsigned)?(\s+zerofill)?$/.exec(s);
  if (!m) return { base: s, args: [] as number[], unsigned: false };
  return { base: m[1].trim(), args: m[2] ? m[2].split(",").map((x) => Number(x.trim())) : [], unsigned: !!m[3] };
}

/** True when every value of `from` fits in `to` (bigger integer, longer text, wider decimal...).
 *  Anything not known to be a widening counts as narrowing: the change is marked destructive. */
export function isWidening(from: string, to: string): boolean {
  const a = parseType(from);
  const b = parseType(to);
  if (squash(from.toLowerCase()) === squash(to.toLowerCase())) return true;
  if (a.base in INT_RANK && b.base in INT_RANK) {
    const ra = INT_RANK[a.base];
    const rb = INT_RANK[b.base];
    if (a.unsigned === b.unsigned) return rb >= ra;
    return !a.unsigned ? false : rb > ra;
  }
  const textLen = (p: typeof a) => (VARCHAR.has(p.base) ? (p.args[0] ?? (p.base.startsWith("char") ? 1 : Infinity)) : p.base in TEXT_RANK ? Infinity : null);
  if (textLen(a) !== null && textLen(b) !== null) {
    if (b.base in TEXT_RANK && a.base in TEXT_RANK) return TEXT_RANK[b.base] >= TEXT_RANK[a.base];
    if (b.base in TEXT_RANK) return b.base !== "tinytext" || textLen(a)! <= 255;
    return textLen(b)! >= textLen(a)!;
  }
  if (a.base in FLOAT_RANK && b.base in FLOAT_RANK) return FLOAT_RANK[b.base] >= FLOAT_RANK[a.base];
  const isNum = (p: typeof a) => p.base === "numeric" || p.base === "decimal";
  if (isNum(b)) {
    if (!b.args.length) return isNum(a) || a.base in INT_RANK;
    const [p2, s2 = 0] = b.args;
    if (a.base in INT_RANK) return p2 - s2 >= INT_DIGITS[INT_RANK[a.base]];
    if (isNum(a) && a.args.length) {
      const [p, s = 0] = a.args;
      return s2 >= s && p2 - s2 >= p - s;
    }
    return false;
  }
  if (a.base in INT_RANK && b.base in FLOAT_RANK) return FLOAT_RANK[b.base] === 2 && INT_RANK[a.base] <= 4;
  if (a.base === "timestamp" && (b.base === "timestamptz" || b.base === "timestamp with time zone")) return true;
  return false;
}

// ---- matching ---------------------------------------------------------------------------------------------

const pkOf = (tb: SnapshotTable) => tb.indexes.find((ix) => ix.primary)?.columns ?? tb.columns.filter((c) => c.primaryKey).map((c) => c.name);

/** CREATE INDEX text after `ON <table>` (USING ..., columns, WHERE ...). */
const PG_INDEX = /^CREATE (UNIQUE )?INDEX (?:"(?:[^"]|"")+"|\S+) ON (?:ONLY )?(?:(?:"(?:[^"]|"")+"|[^\s."]+)\.)?(?:"(?:[^"]|"")+"|[^\s."]+) ([\s\S]*)$/;

function indexSig(kind: DbKind, ns: string, ix: SnapshotIndex): string {
  if (kind === "postgres" && ix.definition) {
    const m = PG_INDEX.exec(ix.definition);
    if (m) return `${m[1] ? "U" : "-"}|${squash(stripNs(kind, ns, m[2]))}`;
  }
  const where = kind === "sqlite" && ix.definition ? /\bWHERE\b([\s\S]*)$/i.exec(ix.definition)?.[1] : undefined;
  return `${ix.unique ? "U" : "-"}|${ix.columns.join(",")}${where ? `|${squash(where)}` : ""}`;
}

function describeIndex(ix: SnapshotIndex): string {
  return `${ix.unique ? "UNIQUE " : ""}(${ix.columns.join(", ")})`;
}

function fkSig(side: Side, tables: Map<string, SnapshotTable>, fk: ForeignKey): string {
  // SQLite leaves the referenced columns empty when they're the primary key.
  const refCols = fk.refColumns.every((c) => !c) ? (tables.get(fk.refTable) ? pkOf(tables.get(fk.refTable)!) : fk.refColumns) : fk.refColumns;
  const refNs = fk.refNamespace === side.namespace ? "" : fk.refNamespace;
  return `${fk.columns.join(",")}>${refNs}.${fk.refTable}(${refCols.join(",")})`;
}

const fkActions = (fk: ForeignKey) => `${fk.onDelete}/${fk.onUpdate}`;

function describeFk(fk: ForeignKey, ns: string): string {
  const ref = `${fk.refNamespace && fk.refNamespace !== ns ? `${fk.refNamespace}.` : ""}${fk.refTable}(${fk.refColumns.map((c) => c || "pk").join(", ")})`;
  let s = `(${fk.columns.join(", ")}) → ${ref}`;
  if (fk.onDelete !== "NO ACTION") s += ` ON DELETE ${fk.onDelete}`;
  if (fk.onUpdate !== "NO ACTION") s += ` ON UPDATE ${fk.onUpdate}`;
  return s;
}

const checkSig = (kind: DbKind, ns: string, def: string) => squash(stripNs(kind, ns, def));

function viewSig(kind: DbKind, ns: string, def: string | null): string {
  return squash(stripNs(kind, ns, def ?? "")).replace(/;$/, "").trim();
}

// ---- SQL pieces -------------------------------------------------------------------------------------------

function sqlFor(kind: DbKind, tgtNs: string) {
  const q = (n: string) => quoteIdent(kind, n);
  const tbl = (name: string) => (tgtNs ? `${q(tgtNs)}.${q(name)}` : q(name));
  return { q, tbl, list: (cols: string[]) => cols.map(q).join(", ") };
}

/** Column definition for CREATE TABLE / ADD COLUMN, from the source column. Defaults that name the
 *  source schema (Postgres sequences) are moved to the target's; a nextval() default becomes serial. */
export function columnSql(kind: DbKind, srcNs: string, tgtNs: string, c: ColumnInfo): string {
  const draft = { ...draftFrom(kind, c, 0), default: moveNs(kind, srcNs, tgtNs, initialDefault(kind, c)) };
  if (kind !== "postgres") return columnDef(kind, draft);
  const extra = (c.extra ?? "").toLowerCase();
  const q = quoteIdent(kind, c.name);
  if (extra === "generated") return `${q} ${c.dataType} GENERATED ALWAYS AS (${draft.default}) STORED`;
  if (extra.startsWith("identity")) return `${q} ${c.dataType} GENERATED ${extra === "identity always" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY${c.nullable ? "" : " NOT NULL"}`;
  const serial = { integer: "serial", bigint: "bigserial", smallint: "smallserial" }[c.dataType];
  if (serial && /^nextval\('[^']+'::regclass\)$/.test(c.default ?? "")) return `${q} ${serial}${c.nullable ? "" : " NOT NULL"}`;
  return columnDef(kind, draft);
}

/** `CREATE TABLE` for a table only in the source: columns and primary key (the rest is added later in the script).
 *  SQLite gets its stored definition (foreign keys and checks can only be declared there). */
function createTable(kind: DbKind, src: Side, tgtNs: string, tb: SnapshotTable): string {
  const { tbl, list } = sqlFor(kind, tgtNs);
  if (kind === "sqlite" && tb.definition) {
    if (!tgtNs || tgtNs === "main") return tb.definition;
    return tb.definition.replace(/^(\s*CREATE\s+(?:TEMP\w*\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?)(?:"(?:[^"]|"")+"|`[^`]+`|\[[^\]]+\]|\S+?)(\s*\()/i, `$1${tbl(tb.name)}$2`);
  }
  const defs = tb.columns.map((c) => `  ${columnSql(kind, src.namespace, tgtNs, c)}`);
  const pk = pkOf(tb);
  if (pk.length) defs.push(`  PRIMARY KEY (${list(pk)})`);
  return `CREATE TABLE ${tbl(tb.name)} (\n${defs.join(",\n")}\n)`;
}

function createIndex(kind: DbKind, src: Side, tgtNs: string, table: string, ix: SnapshotIndex): Statement {
  const { q, tbl, list } = sqlFor(kind, tgtNs);
  const expr = ix.columns.some((c) => c === "(expression)");
  if (kind === "postgres") {
    if (ix.constraint && ix.unique && !expr) return { phase: 6, sql: `ALTER TABLE ${tbl(table)} ADD CONSTRAINT ${q(ix.name)} UNIQUE (${list(ix.columns)})` };
    const m = ix.definition ? PG_INDEX.exec(ix.definition) : null;
    if (m) return { phase: 6, sql: `CREATE ${m[1] ?? ""}INDEX ${q(ix.name)} ON ${tbl(table)} ${moveNs(kind, src.namespace, tgtNs, m[2])}` };
  }
  if (kind === "sqlite" && ix.definition && (!tgtNs || tgtNs === "main")) return { phase: 6, sql: ix.definition };
  if (expr) return { phase: 6, manual: true, sql: t("Index {name} on {table} uses expressions: create it by hand.", { name: ix.name, table }) };
  const name = kind === "sqlite" && ix.name.startsWith("sqlite_autoindex") ? `uq_${table}_${ix.columns.join("_")}`.slice(0, 63) : ix.name;
  const on = kind === "sqlite" ? `${tgtNs ? `${q(tgtNs)}.` : ""}${q(name)} ON ${q(table)}` : `${q(name)} ON ${tbl(table)}`;
  return { phase: 6, sql: `CREATE ${ix.unique ? "UNIQUE " : ""}INDEX ${on} (${list(ix.columns)})` };
}

function dropIndex(kind: DbKind, tgtNs: string, table: string, ix: SnapshotIndex): Statement {
  const { q, tbl } = sqlFor(kind, tgtNs);
  if (kind === "sqlite" && ix.constraint) return { phase: 2, manual: true, sql: rebuildNote(table, t("drop the UNIQUE constraint ({columns})", { columns: ix.columns.join(", ") })) };
  if (kind === "postgres" && ix.constraint) return { phase: 2, sql: `ALTER TABLE ${tbl(table)} DROP CONSTRAINT ${q(ix.name)}` };
  if (isMy(kind)) return { phase: 2, sql: `DROP INDEX ${q(ix.name)} ON ${tbl(table)}` };
  return { phase: 2, sql: `DROP INDEX ${tgtNs ? `${q(tgtNs)}.` : ""}${q(ix.name)}` };
}

/** A foreign key as the structure editor's draft, pointing at the target schema. */
function fkDraft(src: Side, tgtNs: string, fk: ForeignKey): FkDraft {
  return { ...fkFromMeta(fk, 0), orig: undefined, refNamespace: fk.refNamespace === src.namespace ? tgtNs : fk.refNamespace };
}

const rebuildNote = (table: string, what: string) => t("needs a table rebuild: {table}: {what}", { table, what });

// ---- comparison -------------------------------------------------------------------------------------------

export function compareSchemas(kind: DbKind, source: Side, target: Side): Comparison {
  const tgtNs = target.namespace;
  const { q, tbl, list } = sqlFor(kind, tgtNs);
  const sqlite = kind === "sqlite";
  const srcTables = new Map(source.snapshot.tables.map((x) => [x.name, x]));
  const tgtTables = new Map(target.snapshot.tables.map((x) => [x.name, x]));
  const diffs: TableDiff[] = [];
  const out: Statement[] = [];
  const push = (phase: Phase, sql: string, more: Partial<Statement> = {}) => out.push({ phase, sql, ...more });
  /** Runs the structure editor's generator for one table and keeps its statements. */
  const editor = (phase: Phase, table: string, drafts: ColumnDraft[], fks: FkDraft[] = [], more: Partial<Statement> = {}) =>
    generateDdl(kind, tgtNs, table, drafts, fks).statements.forEach((sql) => push(phase, sql, more));

  const names = [...new Set([...srcTables.keys(), ...tgtTables.keys()])].sort();
  /** Columns whose type changes ("table.column"), and tables whose primary key changes: the foreign keys
   *  using them are dropped first and added back afterwards (MySQL refuses otherwise). */
  const retyped = new Set<string>();
  const pkChanged = new Set<string>();
  const createdViews: SnapshotTable[] = [];

  for (const name of names) {
    const sAny = srcTables.get(name);
    const gAny = tgtTables.get(name);

    // ---- views
    const sView = sAny?.kind === "view" ? sAny : undefined;
    const gView = gAny?.kind === "view" ? gAny : undefined;
    if (sView && gView) {
      const before = viewSig(kind, tgtNs, gView.definition);
      const after = viewSig(kind, source.namespace, sView.definition);
      if (before !== after) {
        diffs.push({ name, kind: "view", change: "changed", items: [{ object: "definition", name, change: "changed", before, after }] });
        push(0, `DROP VIEW ${tbl(name)}`);
        createdViews.push(sView);
      }
    } else if (gView) {
      diffs.push({ name, kind: "view", change: "removed", items: [] });
      push(0, `DROP VIEW ${tbl(name)}`, { destructive: true });
    } else if (sView) {
      diffs.push({ name, kind: "view", change: "added", items: [] });
      createdViews.push(sView);
    }

    // ---- whole tables
    const s = sAny?.kind === "table" ? sAny : undefined;
    const g = gAny?.kind === "table" ? gAny : undefined;
    if (s && !g) {
      diffs.push({ name, kind: "table", change: "added", items: s.columns.map((c) => ({ object: "column", name: c.name, change: "added", after: describeColumn(kind, source.namespace, c) })) });
      push(4, createTable(kind, source, tgtNs, s));
      for (const ix of s.indexes) if (!ix.primary && !(sqlite && ix.constraint)) out.push(createIndex(kind, source, tgtNs, name, ix));
      for (const c of s.checks) push(6, `ALTER TABLE ${tbl(name)} ADD CONSTRAINT ${q(c.name)} ${moveNs(kind, source.namespace, tgtNs, c.definition)}`);
      if (!sqlite) for (const fk of s.foreignKeys) editor(7, name, [], [fkDraft(source, tgtNs, fk)]);
      continue;
    }
    if (g && !s) {
      diffs.push({ name, kind: "table", change: "removed", items: [] });
      push(3, `DROP TABLE ${tbl(name)}`, { destructive: true });
      continue;
    }
    if (!s || !g) continue;

    // ---- one table in both
    const items: DiffItem[] = [];
    const rebuild: string[] = [];
    const srcCols = new Map(s.columns.map((c) => [c.name, c]));
    const tgtCols = new Map(g.columns.map((c) => [c.name, c]));
    const srcFks = new Map(s.foreignKeys.map((fk) => [fkSig(source, srcTables, fk), fk]));
    const tgtFks = new Map(g.foreignKeys.map((fk) => [fkSig(target, tgtTables, fk), fk]));
    const newFks: ForeignKey[] = [];

    // Foreign keys.
    for (const [sig, fk] of tgtFks) {
      const other = srcFks.get(sig);
      if (other && fkActions(other) === fkActions(fk)) continue;
      if (other) items.push({ object: "foreignKey", name: other.name, change: "changed", before: describeFk(fk, tgtNs), after: describeFk(other, source.namespace) });
      else items.push({ object: "foreignKey", name: fk.name, change: "removed", before: describeFk(fk, tgtNs) });
      if (sqlite) rebuild.push(t("drop the relation {fk}", { fk: describeFk(fk, tgtNs) }));
      else editor(1, name, [], [{ ...fkFromMeta(fk, 0), dropped: true }]);
      if (other) newFks.push(other);
    }
    for (const [sig, fk] of srcFks) {
      if (tgtFks.has(sig)) continue;
      items.push({ object: "foreignKey", name: fk.name, change: "added", after: describeFk(fk, source.namespace) });
      newFks.push(fk);
    }

    // Columns.
    const added: ColumnInfo[] = [];
    for (const c of s.columns) {
      const o = tgtCols.get(c.name);
      if (!o) {
        added.push(c);
        items.push({ object: "column", name: c.name, change: "added", after: describeColumn(kind, source.namespace, c) });
        continue;
      }
      const typeChanged = normType(kind, c.dataType) !== normType(kind, o.dataType);
      const nullChanged = c.nullable !== o.nullable;
      const defChanged = colDefault(kind, source.namespace, c) !== colDefault(kind, tgtNs, o);
      const extraChanged = normExtra(kind, c) !== normExtra(kind, o);
      if (!typeChanged && !nullChanged && !defChanged && !extraChanged) continue;
      const destructive = typeChanged && !isWidening(o.dataType, c.dataType);
      items.push({
        object: "column", name: c.name, change: "changed", destructive,
        before: describeColumn(kind, tgtNs, o), after: describeColumn(kind, source.namespace, c),
      });
      if (typeChanged) retyped.add(`${name}.${c.name}`);
      const more = destructive ? { destructive } : {};
      if (sqlite) rebuild.push(t("change column {column} ({before} → {after})", { column: c.name, before: describeColumn(kind, tgtNs, o), after: describeColumn(kind, source.namespace, c) }));
      else if (isMy(kind)) push(5, `ALTER TABLE ${tbl(name)} MODIFY COLUMN ${columnSql(kind, source.namespace, tgtNs, c)}`, more);
      else {
        const se = normExtra(kind, c);
        const te = normExtra(kind, o);
        if (extraChanged && (se === "generated" || te === "generated")) {
          push(5, t("Column {table}.{column} changes to or from a generated column: recreate it by hand.", { table: name, column: c.name }), { manual: true });
          continue;
        }
        if (extraChanged && te.startsWith("identity")) push(5, `ALTER TABLE ${tbl(name)} ALTER COLUMN ${q(c.name)} DROP IDENTITY`);
        editor(5, name, [{
          key: c.name, orig: o, name: c.name,
          type: typeChanged ? c.dataType : o.dataType,
          nullable: c.nullable,
          default: defChanged ? moveNs(kind, source.namespace, tgtNs, initialDefault(kind, c)) : initialDefault(kind, o),
          dropped: false,
        }], [], more);
        if (extraChanged && se.startsWith("identity"))
          push(5, `ALTER TABLE ${tbl(name)} ALTER COLUMN ${q(c.name)} ADD GENERATED ${se === "identity always" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY`);
      }
    }
    for (const c of added) {
      if (sqlite) {
        const d = initialDefault(kind, c).trim();
        const why = c.primaryKey ? t("add the primary key column {column}", { column: c.name })
          : !c.nullable && !d ? t("add the NOT NULL column {column} without a default", { column: c.name })
          : /^\(|current_(time|date|timestamp)/i.test(d) ? t("add the column {column} with a non-constant default", { column: c.name })
          : null;
        if (why) {
          rebuild.push(why);
          continue;
        }
        // SQLite declares a foreign key on the column being added, inline.
        const inline = newFks.filter((fk) => fk.columns.length === 1 && fk.columns[0] === c.name);
        for (const fk of inline) newFks.splice(newFks.indexOf(fk), 1);
        editor(5, name, [{ ...draftFrom(kind, c, 0), key: c.name, orig: undefined }], inline.map((fk) => fkDraft(source, tgtNs, fk)));
      } else push(5, `ALTER TABLE ${tbl(name)} ADD COLUMN ${columnSql(kind, source.namespace, tgtNs, c)}`);
    }
    for (const o of g.columns) {
      if (srcCols.has(o.name)) continue;
      items.push({ object: "column", name: o.name, change: "removed", destructive: true, before: describeColumn(kind, tgtNs, o) });
      editor(5, name, [{ ...draftFrom(kind, o, 0), dropped: true }], [], { destructive: true });
    }

    // Primary key.
    const sPk = pkOf(s);
    const gPk = pkOf(g);
    if (sPk.join(",") !== gPk.join(",")) {
      pkChanged.add(name);
      items.push({
        object: "primaryKey", name: "PRIMARY KEY", change: !gPk.length ? "added" : !sPk.length ? "removed" : "changed",
        before: gPk.length ? `(${gPk.join(", ")})` : undefined, after: sPk.length ? `(${sPk.join(", ")})` : undefined,
      });
      if (sqlite) rebuild.push(t("change the primary key"));
      else {
        const gIx = g.indexes.find((ix) => ix.primary);
        if (gPk.length) push(2, isMy(kind) ? `ALTER TABLE ${tbl(name)} DROP PRIMARY KEY` : `ALTER TABLE ${tbl(name)} DROP CONSTRAINT ${q(gIx?.name ?? `${name}_pkey`)}`);
        if (sPk.length) push(6, `ALTER TABLE ${tbl(name)} ADD PRIMARY KEY (${list(sPk)})`);
      }
    }

    // Indexes and UNIQUE constraints (matched by what they index, not by name).
    const sIx = new Map(s.indexes.filter((ix) => !ix.primary).map((ix) => [indexSig(kind, source.namespace, ix), ix]));
    const gIx = new Map(g.indexes.filter((ix) => !ix.primary).map((ix) => [indexSig(kind, tgtNs, ix), ix]));
    for (const [sig, ix] of gIx) {
      if (sIx.has(sig)) continue;
      items.push({ object: "index", name: ix.name, change: "removed", before: describeIndex(ix) });
      const st = dropIndex(kind, tgtNs, name, ix);
      if (st.manual) rebuild.push(t("drop the UNIQUE constraint ({columns})", { columns: ix.columns.join(", ") }));
      else out.push(st);
    }
    for (const [sig, ix] of sIx) {
      if (gIx.has(sig)) continue;
      items.push({ object: "index", name: ix.name, change: "added", after: describeIndex(ix) });
      out.push(createIndex(kind, source, tgtNs, name, ix));
    }

    // Checks (matched by their expression).
    const sChk = new Map(s.checks.map((c) => [checkSig(kind, source.namespace, c.definition), c]));
    const gChk = new Map(g.checks.map((c) => [checkSig(kind, tgtNs, c.definition), c]));
    for (const [sig, c] of gChk) {
      if (sChk.has(sig)) continue;
      items.push({ object: "check", name: c.name, change: "removed", before: c.definition });
      push(2, `ALTER TABLE ${tbl(name)} ${kind === "mysql" ? "DROP CHECK" : "DROP CONSTRAINT"} ${q(c.name)}`);
    }
    for (const [sig, c] of sChk) {
      if (gChk.has(sig)) continue;
      items.push({ object: "check", name: c.name, change: "added", after: c.definition });
      push(6, `ALTER TABLE ${tbl(name)} ADD CONSTRAINT ${q(c.name)} ${moveNs(kind, source.namespace, tgtNs, c.definition)}`);
    }

    // New and changed foreign keys, last.
    for (const fk of newFks) {
      if (sqlite) rebuild.push(t("add the relation {fk}", { fk: describeFk(fk, source.namespace) }));
      else editor(7, name, [], [fkDraft(source, tgtNs, fk)]);
    }

    if (rebuild.length) push(5, rebuildNote(name, rebuild.join("; ")), { manual: true });
    if (items.length) diffs.push({ name, kind: "table", change: "changed", items });
  }

  // Unchanged foreign keys on a column whose type changes (either end), or pointing at a primary key
  // that changes: dropped first, added back last.
  if (!sqlite) {
    for (const name of names) {
      const s = srcTables.get(name);
      const g = tgtTables.get(name);
      if (!s || !g || s.kind !== "table" || g.kind !== "table") continue;
      const srcFks = new Map(s.foreignKeys.map((fk) => [fkSig(source, srcTables, fk), fk]));
      for (const fk of g.foreignKeys) {
        const other = srcFks.get(fkSig(target, tgtTables, fk));
        if (!other || fkActions(other) !== fkActions(fk) || fk.refNamespace !== tgtNs) continue;
        const touched = fk.columns.some((c) => retyped.has(`${name}.${c}`)) || fk.refColumns.some((c) => retyped.has(`${fk.refTable}.${c}`)) || pkChanged.has(fk.refTable);
        if (!touched) continue;
        editor(1, name, [], [{ ...fkFromMeta(fk, 0), dropped: true }]);
        editor(7, name, [], [fkDraft(source, tgtNs, other)]);
      }
    }
  }

  // Views last, a view after the views it reads from.
  const pending = [...createdViews];
  const mentions = (v: SnapshotTable, other: SnapshotTable) => new RegExp(`(?<![\\w$])${esc(other.name)}(?![\\w$])`, "i").test(v.definition ?? "");
  while (pending.length) {
    const i = Math.max(0, pending.findIndex((v) => !pending.some((o) => o !== v && mentions(v, o))));
    const v = pending.splice(i, 1)[0];
    push(8, createView(kind, source.namespace, tgtNs, v));
  }

  out.sort((a, b) => a.phase - b.phase);
  return { diffs, statements: out };
}

function createView(kind: DbKind, srcNs: string, tgtNs: string, v: SnapshotTable): string {
  const { tbl } = sqlFor(kind, tgtNs);
  const def = moveNs(kind, srcNs, tgtNs, (v.definition ?? "").trim()).replace(/;\s*$/, "");
  if (kind === "sqlite") {
    if (!tgtNs || tgtNs === "main") return def;
    return def.replace(/^(\s*CREATE\s+(?:TEMP\w*\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?)(?:"(?:[^"]|"")+"|`[^`]+`|\[[^\]]+\]|\S+)/i, `$1${tbl(v.name)}`);
  }
  return `CREATE VIEW ${tbl(v.name)} AS\n${def.replace(/^\n+/, "")}`;
}

// ---- script -------------------------------------------------------------------------------------------------

export interface ScriptOptions {
  includeDestructive: boolean;
  /** First comment lines (what is compared with what). */
  header?: string[];
}

const comment = (s: string) =>
  s
    .split("\n")
    .map((l) => `-- ${l}`)
    .join("\n");

/** The migration script: sections in run order, destructive statements marked (or left out). */
export function renderScript(cmp: Comparison, opts: ScriptOptions): string {
  const parts: string[] = (opts.header ?? []).map(comment);
  const skipped = cmp.statements.filter((s) => s.destructive && !opts.includeDestructive).length;
  if (!cmp.statements.length) parts.push(comment(t("No differences: nothing to run.")));
  if (skipped)
    parts.push(
      comment(
        tn(
          skipped,
          '{n} destructive statement left out (tick "Include destructive changes" to add it).',
          '{n} destructive statements left out (tick "Include destructive changes" to add them).',
        ),
      ),
    );
  let phase = -1;
  for (const s of cmp.statements) {
    if (s.destructive && !opts.includeDestructive) continue;
    if (s.phase !== phase) {
      phase = s.phase;
      parts.push(`\n-- ${t(PHASES[phase])}`);
    }
    if (s.manual) parts.push(comment(s.sql));
    else parts.push(`${s.destructive ? "-- DESTRUCTIVE\n" : ""}${s.sql};`);
  }
  return parts.join("\n").replace(/^\n+/, "") + "\n";
}

/** Counts for the summary line. */
export function countChanges(cmp: Comparison) {
  return {
    tables: cmp.diffs.length,
    statements: cmp.statements.filter((s) => !s.manual).length,
    destructive: cmp.statements.filter((s) => s.destructive).length,
    manual: cmp.statements.filter((s) => s.manual).length,
  };
}
