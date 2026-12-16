import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Link2, TriangleAlert, X } from "lucide-react";
import { errorMessage, type ColumnInfo, type DbKind, type TableInfo } from "../api";
import { defaultFkName, FK_ACTIONS, suggestFkColumn, type ColumnDraft, type FkDraft } from "../ddl";
import { t } from "../i18n";
import { schema } from "../schema";
import { toast } from "./Toasts";

interface Props {
  kind: DbKind;
  connId: string;
  namespace: string;
  table: string;
  /** Current (non-dropped) columns of the table being edited. */
  columns: ColumnDraft[];
  initialColumn?: string;
  onAdd: (fk: FkDraft, newColumn?: ColumnDraft) => void;
  onClose: () => void;
}

let seq = 0;

/** "int(11) unsigned" and "INT UNSIGNED" are the same type for a relation. */
const baseType = (type: string) => type.toLowerCase().replace(/\(\d+\)/, "").replace(/\s+/g, " ").trim();

/** Guided creation of a foreign key: pick (or create) the column, then the table and column it points to. */
export function RelationDialog({ kind, connId, namespace, table, columns, initialColumn, onAdd, onClose }: Props) {
  // On SQLite, a relation on an existing column rebuilds the table.
  const pickable = columns;
  const [mode, setMode] = useState<"existing" | "new">(
    pickable.length && (!initialColumn || pickable.some((c) => c.name === initialColumn)) ? "existing" : "new",
  );
  const [column, setColumn] = useState(
    (initialColumn && pickable.some((c) => c.name === initialColumn) ? initialColumn : undefined) ??
      pickable.find((c) => !c.orig?.primaryKey)?.name ??
      pickable[0]?.name ??
      "",
  );
  const [newName, setNewName] = useState("");
  const [newNameTouched, setNewNameTouched] = useState(false);
  const [newNullable, setNewNullable] = useState(true);
  const [tables, setTables] = useState<TableInfo[]>([]);
  const [refTable, setRefTable] = useState("");
  const [refCols, setRefCols] = useState<ColumnInfo[]>([]);
  const [refColumn, setRefColumn] = useState("");
  const [onDelete, setOnDelete] = useState("NO ACTION");
  const [onUpdate, setOnUpdate] = useState("NO ACTION");
  const [name, setName] = useState("");

  useEffect(() => {
    schema.tables(connId, namespace).then(
      (t) => setTables(t.filter((x) => x.kind === "table")),
      (e) => toast.error(errorMessage(e)),
    );
  }, [connId, namespace]);

  // Picking a table selects its primary key, like you'd expect.
  useEffect(() => {
    if (!refTable) return;
    schema.columns(connId, namespace, refTable).then(
      (cols) => {
        setRefCols(cols);
        setRefColumn((cols.find((c) => c.primaryKey) ?? cols[0])?.name ?? "");
      },
      (e) => toast.error(errorMessage(e)),
    );
  }, [connId, namespace, refTable]);

  const target = refCols.find((c) => c.name === refColumn);
  const localName = mode === "new" ? newName.trim() : column;

  useEffect(() => {
    if (mode === "new" && !newNameTouched && refTable) setNewName(suggestFkColumn(refTable, refColumn));
  }, [mode, refTable, refColumn, newNameTouched]);

  const warnings = useMemo(() => {
    const w: string[] = [];
    const local = columns.find((c) => c.name === column);
    if (mode === "existing" && local && target && baseType(local.type) !== baseType(target.dataType))
      w.push(t("Types differ ({local} vs {target}): the database may refuse the relation.", { local: local.type, target: target.dataType }));
    if (mode === "existing" && local && !local.nullable && (onDelete === "SET NULL" || onUpdate === "SET NULL"))
      w.push(t('SET NULL needs "{name}" to accept NULL.', { name: local.name }));
    if (mode === "new" && columns.some((c) => c.name === newName.trim())) w.push(t('A column named "{name}" already exists.', { name: newName.trim() }));
    if (target && !target.primaryKey) w.push(t("{column} isn't a primary key: it must at least have a UNIQUE index.", { column: `${refTable}.${refColumn}` }));
    return w;
  }, [mode, column, columns, target, refTable, refColumn, newName, onDelete, onUpdate]);

  const actions = FK_ACTIONS.filter((a) => !(a === "SET DEFAULT" && (kind === "mysql" || kind === "mariadb")));
  const ready = !!localName && !!refTable && !!refColumn && !(mode === "new" && columns.some((c) => c.name === newName.trim()));

  const submit = () => {
    if (!ready) return;
    const fk: FkDraft = {
      key: `nf${++seq}`,
      name: name.trim() || defaultFkName(table, [localName]),
      columns: [localName],
      refNamespace: namespace,
      refTable,
      refColumns: [refColumn],
      onDelete,
      onUpdate,
      dropped: false,
    };
    const newColumn: ColumnDraft | undefined =
      mode === "new"
        ? { key: `nc${seq}`, name: localName, type: target?.dataType ?? "integer", nullable: newNullable, default: "", dropped: false }
        : undefined;
    onAdd(fk, newColumn);
    onClose();
  };

  const [cascadeBefore, cascadeAfter] = t(
    "CASCADE deletes / updates the rows of {table} along with the referenced row; SET NULL empties the column; RESTRICT / NO ACTION refuse the change.",
  ).split("{table}");

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal relation-dialog" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="modal-head">
          <h2>
            <Link2 size={15} className="accent" /> {t("New relation")}
          </h2>
          <button className="icon-btn" onClick={onClose} title={t("Close")} aria-label={t("Close")}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="rel-flow">
            <div className="rel-side">
              <div className="rel-title">
                {table}
                <span className="hint"> {t("(this table)")}</span>
              </div>
              <div className="segmented small-seg">
                <button className={mode === "existing" ? "on" : ""} disabled={!pickable.length} onClick={() => setMode("existing")}>
                  {t("Existing column")}
                </button>
                <button className={mode === "new" ? "on" : ""} onClick={() => setMode("new")}>
                  {t("New column")}
                </button>
              </div>
              {mode === "existing" ? (
                <select className="select wide" value={column} onChange={(e) => setColumn(e.target.value)}>
                  {pickable.map((c) => (
                    <option key={c.key} value={c.name}>
                      {c.name} · {c.type}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <input
                    className="text-input"
                    value={newName}
                    placeholder="user_id"
                    onChange={(e) => {
                      setNewName(e.target.value);
                      setNewNameTouched(true);
                    }}
                  />
                  <label className="check small">
                    <input type="checkbox" checked={newNullable} onChange={(e) => setNewNullable(e.target.checked)} /> {t("Nullable")}
                    <span className="hint">{target ? t(" · type {type}", { type: target.dataType }) : ""}</span>
                  </label>
                </>
              )}
              {kind === "sqlite" && mode === "existing" && column && columns.find((c) => c.name === column)?.orig && (
                <p className="hint small">{t("SQLite: a relation on an existing column rebuilds the table.")}</p>
              )}
            </div>

            <ArrowRight size={20} className="rel-arrow" />

            <div className="rel-side">
              <div className="rel-title">{t("References")}</div>
              <select className="select wide" value={refTable} onChange={(e) => setRefTable(e.target.value)} autoFocus>
                <option value="">{t("— table —")}</option>
                {tables.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
              <select className="select wide" value={refColumn} onChange={(e) => setRefColumn(e.target.value)} disabled={!refTable}>
                {refCols.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.primaryKey ? "🔑 " : ""}
                    {c.name} · {c.dataType}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-grid">
            <label>
              {t("On delete")}
              <select className="select" value={onDelete} onChange={(e) => setOnDelete(e.target.value)}>
                {actions.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </label>
            <label>
              {t("On update")}
              <select className="select" value={onUpdate} onChange={(e) => setOnUpdate(e.target.value)}>
                {actions.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </label>
            {kind !== "sqlite" && (
              <label className="span2">
                {t("Constraint name")}
                <input value={name} placeholder={localName ? defaultFkName(table, [localName]) : "fk_..."} onChange={(e) => setName(e.target.value)} />
              </label>
            )}
          </div>
          <p className="hint small">
            {cascadeBefore}
            <b>{table}</b>
            {cascadeAfter}
          </p>

          {warnings.map((w) => (
            <div key={w} className="warn-line">
              <TriangleAlert size={13} /> {w}
            </div>
          ))}
        </div>
        <div className="modal-foot">
          <div className="grow" />
          <button className="btn btn-ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={!ready}>
            {t("Add relation")}
          </button>
        </div>
      </div>
    </div>
  );
}
