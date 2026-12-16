import { useEffect, useMemo, useState } from "react";
import { ArrowRight, KeyRound, Link2, ListTree, LoaderCircle, Plus, RotateCcw, Save, Trash2, TriangleAlert, Undo2 } from "lucide-react";
import { api, errorMessage, type DbKind, type ForeignKey } from "../api";
import {
  defaultIndexName,
  draftFrom,
  fkFromMeta,
  generateDdl,
  indexFromMeta,
  TYPE_SUGGESTIONS,
  type ColumnDraft,
  type FkDraft,
  type IndexDraft,
} from "../ddl";
import { t, tn } from "../i18n";
import { applyDdl, shownStatements, useRebuildPreview } from "../rebuild";
import { schema } from "../schema";
import { RelationDialog } from "./RelationDialog";
import { editorNav } from "../editorNav";
import "./sqlEditorTools.css";
import { toast } from "./Toasts";

interface Props {
  connId: string;
  kind: DbKind;
  namespace: string;
  table: string;
  /** Called after the structure changed, so the data view can reload. */
  onChanged: () => void;
  onOpenTable: (namespace: string, table: string, view: "data" | "structure") => void;
}

let seq = 0;

export function StructureEditor({ connId, kind, namespace, table, onChanged, onOpenTable }: Props) {
  const [drafts, setDrafts] = useState<ColumnDraft[] | null>(null);
  const [fks, setFks] = useState<FkDraft[]>([]);
  const [indexes, setIndexes] = useState<IndexDraft[]>([]);
  const [referencedBy, setReferencedBy] = useState<ForeignKey[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [relation, setRelation] = useState<{ column?: string } | null>(null);
  const [indexForm, setIndexForm] = useState<{ columns: string[]; unique: boolean; name: string } | null>(null);
  // Go to definition from the editor: the column it was asked for, briefly highlighted.
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => {
    const take = () => {
      const column = editorNav.takeFocus(connId, namespace, table);
      if (column) setTarget(column);
    };
    if (drafts) take();
    return editorNav.onFocus(() => drafts && take());
  }, [connId, namespace, table, drafts !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!target) return;
    document.querySelector(".struct-table tr.def-target")?.scrollIntoView({ block: "center" });
    const timer = setTimeout(() => setTarget(null), 2500);
    return () => clearTimeout(timer);
  }, [target]);

  const load = async () => {
    setError(null);
    try {
      schema.invalidate(connId, namespace, table);
      const [cols, meta] = await Promise.all([schema.columns(connId, namespace, table), api.tableMeta(connId, namespace, table)]);
      setDrafts(cols.map((c, i) => draftFrom(kind, c, i)));
      setFks(meta.foreignKeys.map(fkFromMeta));
      setIndexes(meta.indexes.map(indexFromMeta));
      setReferencedBy(meta.referencedBy);
      setIndexForm(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  useEffect(() => {
    load();
  }, [connId, namespace, table]); // eslint-disable-line react-hooks/exhaustive-deps

  const plan = useMemo(
    () => (drafts ? generateDdl(kind, namespace, table, drafts, fks, indexes) : { statements: [], problems: [] }),
    [drafts, fks, indexes, kind, namespace, table],
  );
  const rebuild = useRebuildPreview(connId, namespace, table, plan.rebuild);
  const statements = shownStatements(plan, rebuild);
  const problems = rebuild?.error ? [...plan.problems, rebuild.error] : plan.problems;
  const liveColumns = drafts?.filter((d) => !d.dropped) ?? [];

  const update = (key: string, patch: Partial<ColumnDraft>) => setDrafts((ds) => ds!.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  const addColumn = () =>
    setDrafts((ds) => [...ds!, { key: `n${++seq}`, name: "", type: TYPE_SUGGESTIONS[kind][kind === "sqlite" ? 2 : 7], nullable: true, default: "", dropped: false }]);

  const removeOrDrop = (d: ColumnDraft) => {
    if (!d.orig) {
      setDrafts((ds) => ds!.filter((x) => x.key !== d.key));
      // A relation created along with this new column goes away with it.
      setFks((fs) => fs.filter((f) => f.orig || !f.columns.includes(d.name)));
    } else update(d.key, { dropped: !d.dropped });
  };

  const toggle = <T extends { key: string; orig?: unknown; dropped: boolean }>(set: React.Dispatch<React.SetStateAction<T[]>>, item: T) =>
    set((xs) => (item.orig ? xs.map((x) => (x.key === item.key ? { ...x, dropped: !x.dropped } : x)) : xs.filter((x) => x.key !== item.key)));

  const fkOf = (column: string) => fks.find((f) => !f.dropped && f.columns.length === 1 && f.columns[0] === column);

  const apply = async () => {
    if (!statements.length || problems.length) return;
    const drops = drafts!.filter((d) => d.orig && d.dropped).map((d) => d.orig!.name);
    if (
      drops.length &&
      !confirm(tn(drops.length, "Drop column {names}? Their data will be permanently deleted.", "Drop columns {names}? Their data will be permanently deleted.", { names: drops.join(", ") }))
    )
      return;
    setSaving(true);
    try {
      const n = await applyDdl(connId, namespace, table, plan);
      toast.success(tn(n, "Structure updated ({n} statement)", "Structure updated ({n} statements)"));
      await load();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  if (error)
    return (
      <div className="error-banner">
        <pre>{error}</pre>
      </div>
    );
  if (!drafts)
    return (
      <div className="results-empty">
        <LoaderCircle size={18} className="spin" /> {t("Loading structure…")}
      </div>
    );

  return (
    <div className="structure">
      <div className="structure-scroll">
        {/* ---------------- columns ---------------- */}
        <div className="section-head">
          <h3>{t("Columns")}</h3>
          <span className="count">{liveColumns.length}</span>
          <div className="grow" />
          <button className="btn btn-ghost" onClick={addColumn}>
            <Plus size={14} /> {t("Add column")}
          </button>
        </div>
        <table className="struct-table">
          <thead>
            <tr>
              <th style={{ width: 28 }} />
              <th>{t("Name")}</th>
              <th>{t("Type")}</th>
              <th style={{ width: 70 }}>{t("Not null")}</th>
              <th>
                {t("Default")} <span className="hint">{t("(SQL expression)")}</span>
              </th>
              <th style={{ width: 200 }}>{t("Relation")}</th>
              <th style={{ width: 40 }} />
            </tr>
          </thead>
          <tbody>
            {drafts.map((d) => {
              const o = d.orig;
              const changed =
                !o || d.name !== o.name || d.type.trim() !== o.dataType || d.nullable !== o.nullable || d.default.trim() !== draftFrom(kind, o, 0).default.trim();
              const fk = fkOf(d.name);
              return (
                <tr key={d.key} className={`${d.dropped ? "dropped" : ""} ${!o ? "added" : changed ? "changed" : ""} ${o && target === o.name ? "def-target" : ""}`}>
                  <td className="center">{o?.primaryKey && <KeyRound size={12} className="ic-key" />}</td>
                  <td>
                    <input value={d.name} placeholder={t("column_name")} disabled={d.dropped} autoFocus={!o && !d.name} onChange={(e) => update(d.key, { name: e.target.value })} />
                  </td>
                  <td>
                    <input
                      list={`types-${kind}`}
                      value={d.type}
                      disabled={d.dropped}
                      onChange={(e) => update(d.key, { type: e.target.value })}
                    />
                  </td>
                  <td className="center">
                    <input type="checkbox" checked={!d.nullable} disabled={d.dropped} onChange={(e) => update(d.key, { nullable: !e.target.checked })} />
                  </td>
                  <td>
                    <input className="mono" value={d.default} placeholder={t("none")} disabled={d.dropped} onChange={(e) => update(d.key, { default: e.target.value })} />
                  </td>
                  <td>
                    {fk ? (
                      <button className="fk-chip" title={t("{name} · on delete {action}", { name: fk.name, action: fk.onDelete })} onClick={() => onOpenTable(fk.refNamespace, fk.refTable, "structure")}>
                        <ArrowRight size={11} /> {fk.refTable}.{fk.refColumns[0] || "pk"}
                      </button>
                    ) : (
                      !d.dropped &&
                      d.name && (
                        <button className="link-btn" onClick={() => setRelation({ column: d.name })} title={t("Add a relation from this column")}>
                          <Link2 size={12} /> {t("link")}
                        </button>
                      )
                    )}
                  </td>
                  <td className="center">
                    <button className="icon-btn danger" title={!o ? t("Remove") : d.dropped ? t("Keep column") : t("Drop column")} aria-label={!o ? t("Remove") : d.dropped ? t("Keep column") : t("Drop column")} onClick={() => removeOrDrop(d)}>
                      {d.dropped ? <Undo2 size={14} /> : <Trash2 size={14} />}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <datalist id={`types-${kind}`}>
          {TYPE_SUGGESTIONS[kind].map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>

        {/* ---------------- relations ---------------- */}
        <div className="section-head">
          <h3>{t("Relations")}</h3>
          <span className="count">{fks.filter((f) => !f.dropped).length}</span>
          <div className="grow" />
          <button className="btn btn-ghost" onClick={() => setRelation({})}>
            <Link2 size={14} /> {t("Add relation")}
          </button>
        </div>
        {fks.length === 0 && <p className="muted small note">{t("No foreign keys. Use “Add relation” or the link button on a column.")}</p>}
        <div className="rel-list">
          {fks.map((f) => (
            <div key={f.key} className={`rel-row ${f.dropped ? "dropped" : ""} ${!f.orig ? "added" : ""}`}>
              <span className="mono">{f.columns.join(", ")}</span>
              <ArrowRight size={13} className="muted" />
              <button className="link-plain mono" onClick={() => onOpenTable(f.refNamespace, f.refTable, "structure")}>
                {f.refNamespace !== namespace && `${f.refNamespace}.`}
                {f.refTable}({f.refColumns.map((c) => c || "pk").join(", ")})
              </button>
              {f.onDelete !== "NO ACTION" && <span className="badge">ON DELETE {f.onDelete}</span>}
              {f.onUpdate !== "NO ACTION" && <span className="badge">ON UPDATE {f.onUpdate}</span>}
              <span className="muted small rel-name">{kind !== "sqlite" && f.name}</span>
              <button className="icon-btn danger" title={!f.orig ? t("Remove") : f.dropped ? t("Keep") : t("Drop relation")} aria-label={!f.orig ? t("Remove") : f.dropped ? t("Keep") : t("Drop relation")} onClick={() => toggle(setFks, f)}>
                {f.dropped ? <Undo2 size={14} /> : <Trash2 size={14} />}
              </button>
            </div>
          ))}
        </div>

        {/* ---------------- referenced by ---------------- */}
        {referencedBy.length > 0 && (
          <>
            <div className="section-head">
              <h3>{t("Referenced by")}</h3>
              <span className="count">{referencedBy.length}</span>
            </div>
            <div className="rel-list">
              {referencedBy.map((f, i) => (
                <div key={i} className="rel-row">
                  <button className="link-plain mono" onClick={() => onOpenTable(f.namespace, f.table, "structure")}>
                    {f.namespace !== namespace && `${f.namespace}.`}
                    {f.table}({f.columns.join(", ")})
                  </button>
                  <ArrowRight size={13} className="muted" />
                  <span className="mono">{f.refColumns.map((c) => c || "pk").join(", ")}</span>
                  {f.onDelete !== "NO ACTION" && <span className="badge">ON DELETE {f.onDelete}</span>}
                  <span className="grow" />
                  <button className="btn btn-ghost" onClick={() => onOpenTable(f.namespace, f.table, "data")}>
                    {t("Open data")}
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        {/* ---------------- indexes ---------------- */}
        <div className="section-head">
          <h3>{t("Indexes")}</h3>
          <span className="count">{indexes.filter((x) => !x.dropped).length}</span>
          <div className="grow" />
          <button className="btn btn-ghost" onClick={() => setIndexForm({ columns: [], unique: false, name: "" })}>
            <ListTree size={14} /> {t("Add index")}
          </button>
        </div>
        <div className="rel-list">
          {indexes.map((ix) => (
            <div key={ix.key} className={`rel-row ${ix.dropped ? "dropped" : ""} ${!ix.orig ? "added" : ""}`}>
              {ix.orig?.primary ? <KeyRound size={12} className="ic-key" /> : <ListTree size={12} className="muted" />}
              <span className="mono">{ix.name || defaultIndexName(table, ix.columns, ix.unique)}</span>
              <span className="muted mono">({ix.columns.join(", ")})</span>
              {ix.orig?.primary ? <span className="badge">PRIMARY</span> : ix.unique && <span className="badge">UNIQUE</span>}
              <span className="grow" />
              {!ix.orig?.primary && (
                <button className="icon-btn danger" title={!ix.orig ? t("Remove") : ix.dropped ? t("Keep") : t("Drop index")} aria-label={!ix.orig ? t("Remove") : ix.dropped ? t("Keep") : t("Drop index")} onClick={() => toggle(setIndexes, ix)}>
                  {ix.dropped ? <Undo2 size={14} /> : <Trash2 size={14} />}
                </button>
              )}
            </div>
          ))}
        </div>
        {indexForm && (
          <div className="index-form">
            <span className="small muted">{t("Columns (in order):")}</span>
            <div className="chips">
              {liveColumns
                .filter((c) => c.name)
                .map((c) => {
                  const pos = indexForm.columns.indexOf(c.name);
                  return (
                    <button
                      key={c.key}
                      className={`chip ${pos >= 0 ? "on" : ""}`}
                      onClick={() =>
                        setIndexForm({
                          ...indexForm,
                          columns: pos >= 0 ? indexForm.columns.filter((x) => x !== c.name) : [...indexForm.columns, c.name],
                        })
                      }
                    >
                      {pos >= 0 && <span className="chip-n">{pos + 1}</span>}
                      {c.name}
                    </button>
                  );
                })}
            </div>
            <div className="index-form-row">
              <label className="check small">
                <input type="checkbox" checked={indexForm.unique} onChange={(e) => setIndexForm({ ...indexForm, unique: e.target.checked })} /> {t("Unique")}
              </label>
              <input
                className="text-input"
                value={indexForm.name}
                placeholder={indexForm.columns.length ? defaultIndexName(table, indexForm.columns, indexForm.unique) : t("index name")}
                onChange={(e) => setIndexForm({ ...indexForm, name: e.target.value })}
              />
              <div className="grow" />
              <button className="btn btn-ghost" onClick={() => setIndexForm(null)}>
                {t("Cancel")}
              </button>
              <button
                className="btn"
                disabled={!indexForm.columns.length}
                onClick={() => {
                  setIndexes((xs) => [
                    ...xs,
                    {
                      key: `ni${++seq}`,
                      name: indexForm.name.trim() || defaultIndexName(table, indexForm.columns, indexForm.unique),
                      columns: indexForm.columns,
                      unique: indexForm.unique,
                      dropped: false,
                    },
                  ]);
                  setIndexForm(null);
                }}
              >
                <Plus size={13} /> {t("Add")}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ---------------- SQL preview ---------------- */}
      <div className="ddl-preview">
        <div className="ddl-head">
          <span className="small muted">{statements.length ? t("SQL to run ({n})", { n: statements.length }) : t("No changes")}</span>
          <div className="grow" />
          <button className="btn btn-ghost" onClick={load} disabled={saving || (!statements.length && !problems.length && !plan.rebuild)}>
            <RotateCcw size={13} /> {t("Reset")}
          </button>
          <button className="btn btn-primary" onClick={apply} disabled={saving || !statements.length || problems.length > 0 || !!rebuild?.loading}>
            {saving ? <LoaderCircle size={13} className="spin" /> : <Save size={13} />} {t("Apply")}
          </button>
        </div>
        {problems.map((p) => (
          <div key={p} className="warn-line">
            <TriangleAlert size={13} /> {p}
          </div>
        ))}
        {rebuild?.plan?.warnings.map((w) => (
          <div key={w} className="warn-line">
            <TriangleAlert size={13} /> {w}
          </div>
        ))}
        {plan.rebuild && (
          <p className="muted small note rebuild-note">
            {rebuild?.loading && <LoaderCircle size={12} className="spin" />}
            {t("SQLite can't make these changes in place: the table is rebuilt in one transaction (new table, data copied, indexes and triggers recreated).")}
          </p>
        )}
        {statements.length > 0 && <pre className="ddl-sql">{statements.map((s) => s + ";").join("\n")}</pre>}
        {(kind === "mysql" || kind === "mariadb") && statements.length > 1 && (
          <p className="warn small note">{t("MySQL commits each structure change immediately: if one fails, the ones before it stay applied.")}</p>
        )}
      </div>

      {relation && (
        <RelationDialog
          kind={kind}
          connId={connId}
          namespace={namespace}
          table={table}
          columns={liveColumns.filter((c) => c.name)}
          initialColumn={relation.column}
          onAdd={(fk, newColumn) => {
            if (newColumn) setDrafts((ds) => [...ds!, newColumn]);
            setFks((fs) => [...fs, fk]);
          }}
          onClose={() => setRelation(null)}
        />
      )}
    </div>
  );
}
