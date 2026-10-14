import { useEffect, useMemo, useState } from "react";
import { KeyRound, LoaderCircle, Plus, RotateCcw, Save, Trash2, Undo2 } from "lucide-react";
import { api, errorMessage, type DbKind } from "../api";
import { canAlterColumn, draftFrom, generateDdl, TYPE_SUGGESTIONS, type ColumnDraft } from "../ddl";
import { schema } from "../schema";
import { toast } from "./Toasts";

interface Props {
  connId: string;
  kind: DbKind;
  namespace: string;
  table: string;
  /** Called after the structure changed, so the data view can reload. */
  onChanged: () => void;
}

let seq = 0;

export function StructureEditor({ connId, kind, namespace, table, onChanged }: Props) {
  const [drafts, setDrafts] = useState<ColumnDraft[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setError(null);
    try {
      schema.invalidate(connId, namespace, table);
      const cols = await schema.columns(connId, namespace, table);
      setDrafts(cols.map((c, i) => draftFrom(kind, c, i)));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  useEffect(() => {
    load();
  }, [connId, namespace, table]); // eslint-disable-line react-hooks/exhaustive-deps

  const statements = useMemo(() => (drafts ? generateDdl(kind, namespace, table, drafts) : []), [drafts, kind, namespace, table]);
  const alterable = canAlterColumn(kind);

  const update = (key: string, patch: Partial<ColumnDraft>) => setDrafts((ds) => ds!.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  const addColumn = () =>
    setDrafts((ds) => [...ds!, { key: `n${++seq}`, name: "", type: TYPE_SUGGESTIONS[kind][kind === "sqlite" ? 2 : 7], nullable: true, default: "", dropped: false }]);

  const removeOrDrop = (d: ColumnDraft) => {
    if (!d.orig) setDrafts((ds) => ds!.filter((x) => x.key !== d.key));
    else update(d.key, { dropped: !d.dropped });
  };

  const apply = async () => {
    if (!statements.length) return;
    const drops = drafts!.filter((d) => d.orig && d.dropped).map((d) => d.orig!.name);
    if (drops.length && !confirm(`Drop column${drops.length > 1 ? "s" : ""} ${drops.join(", ")}? Their data will be permanently deleted.`)) return;
    setSaving(true);
    try {
      await api.runDdl(connId, statements);
      toast.success(`Structure updated (${statements.length} statement${statements.length > 1 ? "s" : ""})`);
      await load();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  if (error) return <div className="error-banner"><pre>{error}</pre></div>;
  if (!drafts)
    return (
      <div className="results-empty">
        <LoaderCircle size={18} className="spin" /> Loading structure…
      </div>
    );

  return (
    <div className="structure">
      <div className="structure-scroll">
        <table className="struct-table">
          <thead>
            <tr>
              <th style={{ width: 28 }} />
              <th>Name</th>
              <th>Type</th>
              <th style={{ width: 80 }}>Not null</th>
              <th>Default <span className="hint">(SQL expression)</span></th>
              <th style={{ width: 150 }}>Extra</th>
              <th style={{ width: 40 }} />
            </tr>
          </thead>
          <tbody>
            {drafts.map((d) => {
              const o = d.orig;
              const lockedAttr = !!o && !alterable;
              const changed =
                !o || d.name !== o.name || d.type.trim() !== o.dataType || d.nullable !== o.nullable || d.default.trim() !== draftFrom(kind, o, 0).default.trim();
              return (
                <tr key={d.key} className={`${d.dropped ? "dropped" : ""} ${!o ? "added" : changed ? "changed" : ""}`}>
                  <td className="center">{o?.primaryKey && <KeyRound size={12} className="ic-key" />}</td>
                  <td>
                    <input value={d.name} placeholder="column_name" disabled={d.dropped} autoFocus={!o} onChange={(e) => update(d.key, { name: e.target.value })} />
                  </td>
                  <td>
                    <input
                      list={`types-${kind}`}
                      value={d.type}
                      disabled={d.dropped || lockedAttr}
                      title={lockedAttr ? "SQLite can't change a column's type in place" : undefined}
                      onChange={(e) => update(d.key, { type: e.target.value })}
                    />
                  </td>
                  <td className="center">
                    <input
                      type="checkbox"
                      checked={!d.nullable}
                      disabled={d.dropped || lockedAttr}
                      onChange={(e) => update(d.key, { nullable: !e.target.checked })}
                    />
                  </td>
                  <td>
                    <input
                      className="mono"
                      value={d.default}
                      placeholder="none"
                      disabled={d.dropped || lockedAttr}
                      onChange={(e) => update(d.key, { default: e.target.value })}
                    />
                  </td>
                  <td className="muted small mono">{o?.extra ?? ""}</td>
                  <td className="center">
                    <button className="icon-btn danger" title={!o ? "Remove" : d.dropped ? "Keep column" : "Drop column"} onClick={() => removeOrDrop(d)}>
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
        <button className="btn btn-ghost add-col" onClick={addColumn}>
          <Plus size={14} /> Add column
        </button>
        {!alterable && <p className="muted small note">SQLite can add, drop and rename columns; changing type, NOT NULL or DEFAULT of an existing column needs a table rebuild (not supported yet).</p>}
      </div>

      <div className="ddl-preview">
        <div className="ddl-head">
          <span className="small muted">{statements.length ? `SQL to run (${statements.length})` : "No changes"}</span>
          <div className="grow" />
          <button className="btn btn-ghost" onClick={load} disabled={saving || !statements.length}>
            <RotateCcw size={13} /> Reset
          </button>
          <button className="btn btn-primary" onClick={apply} disabled={saving || !statements.length}>
            {saving ? <LoaderCircle size={13} className="spin" /> : <Save size={13} />} Apply
          </button>
        </div>
        {statements.length > 0 && <pre className="ddl-sql">{statements.map((s) => s + ";").join("\n")}</pre>}
        {(kind === "mysql" || kind === "mariadb") && statements.length > 1 && (
          <p className="warn small note">MySQL commits each structure change immediately: if one fails, the ones before it stay applied.</p>
        )}
      </div>
    </div>
  );
}
