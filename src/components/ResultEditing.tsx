import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Lock, PencilLine } from "lucide-react";
import { api, errorMessage, type Cell, type DbKind, type StatementResult } from "../api";
import { buildChanges, pendingCount, savedSummary, toggleRows, withEdit, withEdits } from "../rowEdits";
import { applySaved, cellReadOnly, editability, keyColumns, NO_EDITS, qualifiedName, reasonText, resultEdits } from "../resultEdit";
import { ResultGrid } from "./ResultGrid";
import { PendingBar, useSaveShortcut } from "./PendingBar";
import { toast } from "./Toasts";
import { t } from "../i18n";
import { refreshTx, sessionDrained, txApi, txStore } from "../transactions";

/** What a console result needs to be edited in place. */
export interface ConsoleEditing {
  tabId: string;
  connId: string;
  /** The console's Manual transaction mode: edits go into its transaction. */
  manual?: boolean;
  /** The connection's database: the dialect of "Copy as SQL". */
  kind?: DbKind | null;
  /** Replaces result `index` of the console's run once changes are saved. */
  onPatch: (index: number, set: StatementResult) => void;
}

/** A console result, editable when it comes from one base table with its key (see resultEdit.ts). */
export function EditableResult({ result, index, statement, running, editing }: { result: StatementResult; index: number; statement: string | null; running: boolean; editing: ConsoleEditing }) {
  const ed = useMemo(() => editability(result, statement), [result, statement]);
  const source = "source" in ed && !running ? ed.source : null;
  const state = useSyncExternalStore(resultEdits.subscribe, () => resultEdits.get(editing.tabId, index));
  const { edits, deleted } = state;
  const [saving, setSaving] = useState(false);
  const pending = pendingCount(edits, deleted);
  const keys = useMemo(() => new Set(source ? keyColumns(source) : []), [source]);
  const set = (next: typeof state) => resultEdits.set(editing.tabId, index, next);

  // One toast per attempt on a read-only cell, not one per key press.
  const lastHint = useRef({ text: "", at: 0 });
  const hint = (text: string) => {
    const now = Date.now();
    if (text === lastHint.current.text && now - lastHint.current.at < 3000) return;
    lastHint.current = { text, at: now };
    toast.info(text);
  };

  const readOnly = (r: number, c: number) => (source ? cellReadOnly(result, source, deleted, r, c) : "reason" in ed ? reasonText(ed.reason) : null);
  const onEdit = (r: number, c: number, v: Cell) => set({ ...state, edits: withEdit(edits, r, c, v, result.rows[r]) });

  const submit = async () => {
    if (!source || !pending || saving) return;
    const changes = buildChanges({ rows: result.rows, columns: source.columns, key: source.key, edits, deleted });
    setSaving(true);
    try {
      // Every statement must hit exactly one row, or nothing is saved (backend). In a transaction
      // (Manual mode, or one opened by hand), the edits join it, uncommitted until Commit.
      const tx = txStore.get(editing.connId);
      if (editing.manual || tx.open) {
        sessionDrained(editing.connId);
        try {
          await txApi.applyConsoleChanges(editing.connId, source.namespace, source.table, changes, !!editing.manual);
        } finally {
          await refreshTx(editing.connId);
        }
        txStore.update(editing.connId, txStore.get(editing.connId), changes.updates.length + changes.deletes.length + changes.inserts.length);
      } else {
        await api.applyChanges(editing.connId, source.namespace, source.table, changes);
      }
      toast.success(savedSummary(changes));
      editing.onPatch(index, applySaved(result, edits, deleted));
      set(NO_EDITS);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  useSaveShortcut(submit);

  const badge = source ? (
    <span className="badge-edit" title={t("Changes are saved to {table}, each row identified by {key}", { table: qualifiedName(source), key: source.key.join(", ") })}>
      <PencilLine size={12} /> {t("Editable: {table}", { table: qualifiedName(source) })}
    </span>
  ) : (
    "reason" in ed && (
      <span className="badge-ro" title={reasonText(ed.reason)}>
        <Lock size={12} /> {t("Read-only")}
      </span>
    )
  );

  return (
    <ResultGrid
      result={result}
      running={running}
      editable={source ? (r, c) => cellReadOnly(result, source, deleted, r, c) === null : undefined}
      edits={edits}
      onEdit={source ? onEdit : undefined}
      onReadOnly={(r, c) => {
        const why = readOnly(r, c);
        if (why) hint(why);
      }}
      rowClass={(r) => (deleted.has(r) ? "row-del" : "")}
      onDeleteRows={source ? (rows) => set({ ...state, deleted: toggleRows(deleted, rows) }) : undefined}
      keyColumns={keys}
      columnNote={(c) => (source && source.columns[c] == null ? t("Read-only: {column} isn't a column of {table}", { column: result.columns[c].name, table: source.table }) : null)}
      exportable
      sqlTarget={{
        kind: editing.kind ?? null,
        table: (source ?? result.source)?.table ?? null,
        columns: (source ?? result.source)?.columns ?? null,
        key: source?.key ?? null,
      }}
      onPaste={source ? (cells) => set({ ...state, edits: withEdits(edits, cells, (r) => result.rows[r]) }) : undefined}
      actions={
        <>
          {badge}
          <PendingBar count={pending} saving={saving} onRevert={() => set(NO_EDITS)} onSubmit={submit} />
        </>
      }
    />
  );
}
