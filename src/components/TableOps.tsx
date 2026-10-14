import { useEffect, useMemo, useState } from "react";
import { KeyRound, LoaderCircle, Plus, Grid2x2Plus, Trash2, TriangleAlert, X } from "lucide-react";
import { api, errorMessage, quoteIdent, type DbKind } from "../api";
import { createTableDdl, defaultNewColumns, TYPE_SUGGESTIONS, type NewColumn } from "../ddl";
import { schema } from "../schema";
import { confirmDialog, promptDialog } from "./Dialogs";
import { toast } from "./Toasts";

export interface TableRef {
  connId: string;
  kind: DbKind;
  namespace: string;
  table: string;
}

const qualified = (r: TableRef, table = r.table) => `${quoteIdent(r.kind, r.namespace)}.${quoteIdent(r.kind, table)}`;

async function run(connId: string, statements: string[], ok: string) {
  try {
    await api.runDdl(connId, statements);
    toast.success(ok);
    return true;
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  }
}

/** Returns true when the table was dropped (so callers can close its tabs). */
export async function dropTable(r: TableRef): Promise<boolean> {
  const ok = await confirmDialog({
    title: `Drop table ${r.table}?`,
    message: (
      <>
        The table <b className="mono">{r.table}</b> and all its rows will be <b>permanently deleted</b>. Tables referencing it may block the drop.
      </>
    ),
    confirmLabel: "Drop table",
    danger: true,
    requireText: r.table,
  });
  if (!ok || !(await run(r.connId, [`DROP TABLE ${qualified(r)}`], `Dropped ${r.table}`))) return false;
  schema.invalidateTables(r.connId, r.namespace);
  return true;
}

export async function truncateTable(r: TableRef) {
  const ok = await confirmDialog({
    title: `Empty ${r.table}?`,
    message: (
      <>
        Every row of <b className="mono">{r.table}</b> will be deleted; the structure stays.
      </>
    ),
    confirmLabel: "Delete all rows",
    danger: true,
    requireText: r.table,
  });
  if (!ok) return;
  // SQLite has no TRUNCATE.
  const sql = r.kind === "sqlite" ? `DELETE FROM ${qualified(r)}` : `TRUNCATE TABLE ${qualified(r)}`;
  if (await run(r.connId, [sql], `${r.table} emptied`)) schema.invalidate(r.connId, r.namespace, r.table);
}

/** Returns the new name, or null if cancelled / failed. */
export async function renameTable(r: TableRef): Promise<string | null> {
  const name = await promptDialog({ title: `Rename ${r.table}`, label: "New name", initial: r.table, confirmLabel: "Rename" });
  if (!name || name === r.table) return null;
  // MySQL resolves an unqualified new name against the connection's default database.
  const target = r.kind === "mysql" || r.kind === "mariadb" ? qualified(r, name) : quoteIdent(r.kind, name);
  if (!(await run(r.connId, [`ALTER TABLE ${qualified(r)} RENAME TO ${target}`], `Renamed to ${name}`))) return null;
  schema.invalidateTables(r.connId, r.namespace);
  return name;
}

// ---- "New table" dialog ----

let openCreate: ((t: Omit<TableRef, "table">, onCreated?: (table: string) => void) => void) | null = null;
export const newTable = (t: Omit<TableRef, "table">, onCreated?: (table: string) => void) => openCreate?.(t, onCreated);

export function CreateTableHost() {
  const [req, setReq] = useState<{ t: Omit<TableRef, "table">; onCreated?: (table: string) => void } | null>(null);
  useEffect(() => {
    openCreate = (t, onCreated) => setReq({ t, onCreated });
    return () => {
      openCreate = null;
    };
  }, []);
  return req ? <CreateTableDialog target={req.t} onCreated={req.onCreated} onClose={() => setReq(null)} /> : null;
}

let seq = 10;

function CreateTableDialog({ target, onCreated, onClose }: { target: Omit<TableRef, "table">; onCreated?: (t: string) => void; onClose: () => void }) {
  const { kind } = target;
  const [name, setName] = useState("");
  const [cols, setCols] = useState<NewColumn[]>(() => defaultNewColumns(kind));
  const [busy, setBusy] = useState(false);
  const plan = useMemo(() => createTableDdl(kind, target.namespace, name, cols), [kind, target.namespace, name, cols]);

  const set = (key: string, patch: Partial<NewColumn>) =>
    setCols((cs) =>
      cs.map((c) => {
        if (c.key !== key) return patch.autoIncrement ? { ...c, autoIncrement: false } : c;
        const next = { ...c, ...patch };
        // Auto-increment implies primary key, and a primary key can't be NULL.
        if (patch.autoIncrement) next.primaryKey = true;
        if (next.primaryKey) next.nullable = false;
        return next;
      }),
    );

  const create = async () => {
    if (plan.problems.length || !plan.statements.length) return;
    setBusy(true);
    const ok = await run(target.connId, plan.statements, `Created ${name.trim()}`);
    setBusy(false);
    if (!ok) return;
    schema.invalidateTables(target.connId, target.namespace);
    onClose();
    onCreated?.(name.trim());
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal create-table" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="modal-head">
          <h2>
            <Grid2x2Plus size={15} className="accent" /> New table <span className="hint">in {target.namespace}</span>
          </h2>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <input className="text-input wide-input big-input" autoFocus placeholder="table_name" value={name} onChange={(e) => setName(e.target.value)} />
          <table className="struct-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th style={{ width: 44 }} title="Primary key">
                  PK
                </th>
                <th style={{ width: 52 }} title="Auto-increment">
                  Auto
                </th>
                <th style={{ width: 70 }}>Not null</th>
                <th>Default</th>
                <th style={{ width: 36 }} />
              </tr>
            </thead>
            <tbody>
              {cols.map((c) => (
                <tr key={c.key}>
                  <td>
                    <input value={c.name} placeholder="column" onChange={(e) => set(c.key, { name: e.target.value })} />
                  </td>
                  <td>
                    <input list={`new-types-${kind}`} value={c.type} onChange={(e) => set(c.key, { type: e.target.value })} />
                  </td>
                  <td className="center">
                    <input type="checkbox" checked={c.primaryKey} onChange={(e) => set(c.key, { primaryKey: e.target.checked, autoIncrement: e.target.checked && c.autoIncrement })} />
                  </td>
                  <td className="center">
                    <input type="checkbox" checked={c.autoIncrement} onChange={(e) => set(c.key, { autoIncrement: e.target.checked })} />
                  </td>
                  <td className="center">
                    <input type="checkbox" checked={!c.nullable} disabled={c.primaryKey} onChange={(e) => set(c.key, { nullable: !e.target.checked })} />
                  </td>
                  <td>
                    <input className="mono" value={c.default} placeholder="none" disabled={c.autoIncrement} onChange={(e) => set(c.key, { default: e.target.value })} />
                  </td>
                  <td className="center">
                    <button className="icon-btn danger" onClick={() => setCols((cs) => cs.filter((x) => x.key !== c.key))}>
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <datalist id={`new-types-${kind}`}>
            {TYPE_SUGGESTIONS[kind].map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
          <div>
            <button
              className="btn btn-ghost"
              onClick={() =>
                setCols((cs) => [...cs, { key: `c${++seq}`, name: "", type: TYPE_SUGGESTIONS[kind][kind === "sqlite" ? 2 : 7], primaryKey: false, autoIncrement: false, nullable: true, default: "" }])
              }
            >
              <Plus size={14} /> Add column
            </button>
            <span className="hint small"> Relations and indexes can be added afterwards in the Structure tab.</span>
          </div>
          {plan.problems.map((p) => (
            <div key={p} className="warn-line">
              <TriangleAlert size={13} /> {p}
            </div>
          ))}
          {plan.statements.length > 0 && <pre className="ddl-sql">{plan.statements.join(";\n")};</pre>}
        </div>
        <div className="modal-foot">
          <span className="hint small">
            <KeyRound size={11} className="ic-key" /> PK = primary key
          </span>
          <div className="grow" />
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={create} disabled={busy || !!plan.problems.length}>
            {busy && <LoaderCircle size={13} className="spin" />} Create table
          </button>
        </div>
      </div>
    </div>
  );
}
