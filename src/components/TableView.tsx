import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, CircleAlert, Lock, Minus, Plus, RefreshCw, RotateCcw, Save, LoaderCircle } from "lucide-react";
import { api, errorMessage, type Cell, type ColumnInfo, type DbKind, type KeyValue, type TableChanges, type TablePage } from "../api";
import { schema } from "../schema";
import { ResultGrid, editKey, type Edits, type FocusRequest, type Sort } from "./ResultGrid";
import { fmtMs } from "./ResultsPanel";
import { toast } from "./Toasts";
import { WhereInput } from "./WhereInput";
import { StructureEditor } from "./StructureEditor";

const PAGE = 500;

export type TableMode = "data" | "structure";

interface Props {
  connId: string;
  kind: DbKind | null;
  mode: TableMode;
  onModeChange: (m: TableMode) => void;
  namespace: string;
  table: string;
  connected: boolean;
  onEnsureConnected: () => Promise<unknown>;
}

const toText = (v: Cell): string | null => (v === null ? null : String(v));
const isBinaryType = (t: string) => /blob|binary|bytea|geometry|point/i.test(t);

export function TableView({ connId, kind, mode, onModeChange, namespace, table, connected, onEnsureConnected }: Props) {
  const [page, setPage] = useState<TablePage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<Sort>(null);
  const [filterDraft, setFilterDraft] = useState("");
  const [filter, setFilter] = useState("");
  const [cols, setCols] = useState<ColumnInfo[] | null>(null);
  // Pending changes. Rows >= `base` are new rows appended after the loaded page.
  const [edits, setEdits] = useState<Edits>(new Map());
  const [newRows, setNewRows] = useState(0);
  const [deleted, setDeleted] = useState<Set<number>>(new Set());
  const [selection, setSelection] = useState<number[]>([]);
  const [focus, setFocus] = useState<FocusRequest | null>(null);
  const [saving, setSaving] = useState(false);

  const loaded = page?.result;
  const base = loaded?.rows.length ?? 0;
  const columnNames = useMemo(() => loaded?.columns.map((c) => c.name) ?? [], [loaded]);

  // Loaded page + one empty row per pending insert.
  const result = useMemo(
    () => loaded && (newRows ? { ...loaded, rows: [...loaded.rows, ...Array.from({ length: newRows }, () => loaded.columns.map(() => null))] } : loaded),
    [loaded, newRows],
  );

  const pendingCount = [...edits.keys()].filter((k) => Number(k.split(":")[0]) < base).length + deleted.size + newRows;
  const pendingRef = useRef(pendingCount);
  pendingRef.current = pendingCount;

  const resetChanges = () => {
    setEdits(new Map());
    setNewRows(0);
    setDeleted(new Set());
  };

  const load = useCallback(async () => {
    if (!connected) {
      await onEnsureConnected();
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [p, c] = await Promise.all([
        api.fetchTable(connId, {
          namespace,
          table,
          filter: filter || null,
          orderBy: sort && page ? { column: page.result.columns[sort.col].name, desc: sort.dir === -1 } : null,
          limit: PAGE,
          offset,
        }),
        schema.columns(connId, namespace, table),
      ]);
      setPage(p);
      setCols(c);
      resetChanges();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
    // `page` is only read for the sort column name, which doesn't change between pages.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connId, namespace, table, filter, sort, offset, connected]);

  useEffect(() => {
    load();
  }, [load]);

  /** Runs `fn` unless there are unsaved changes the user doesn't want to drop. */
  const guard = (fn: () => void) => {
    if (pendingRef.current && !confirm(`Discard ${pendingRef.current} unsaved change(s)?`)) return;
    fn();
  };

  const pkNames = useMemo(() => cols?.filter((c) => c.primaryKey).map((c) => c.name) ?? [], [cols]);
  const keyColumns = useMemo(() => new Set(pkNames.map((n) => columnNames.indexOf(n)).filter((i) => i >= 0)), [pkNames, columnNames]);
  // Updating or deleting existing rows needs a primary key; inserting doesn't.
  const noKey = !!cols && (pkNames.length === 0 || keyColumns.size !== pkNames.length);

  const binary = (c: number) => !!loaded && isBinaryType(loaded.columns[c].typeName);
  const editable = (r: number, c: number) => !binary(c) && (r >= base || (!noKey && !deleted.has(r)));

  const onEdit = (r: number, c: number, v: Cell) => {
    setEdits((prev) => {
      const next = new Map(prev);
      // New rows keep every explicit value (even NULL); existing rows drop no-op edits.
      if (r < base && toText(loaded!.rows[r][c]) === toText(v)) next.delete(editKey(r, c));
      else next.set(editKey(r, c), v);
      return next;
    });
  };

  const addRow = () => {
    if (!loaded) return;
    const row = base + newRows;
    setNewRows((n) => n + 1);
    // Start in the first column that isn't the (usually auto-generated) primary key.
    const col = Math.max(0, loaded.columns.findIndex((_, i) => !keyColumns.has(i) && !binary(i)));
    setFocus({ row, col, edit: true, seq: Date.now() });
  };

  const deleteRows = (rows: number[]) => {
    const existing = rows.filter((r) => r < base);
    const fresh = rows.filter((r) => r >= base);
    if (existing.length && noKey) {
      toast.error("This table has no primary key: rows can't be deleted safely from here.");
      return;
    }
    if (existing.length) {
      setDeleted((prev) => {
        const next = new Set(prev);
        // Pressing Delete again on rows already marked restores them.
        const restore = existing.every((r) => next.has(r));
        for (const r of existing) {
          if (restore) next.delete(r);
          else next.add(r);
        }
        return next;
      });
    }
    if (fresh.length) {
      // Drop the new rows and shift the edits of the new rows after them.
      const gone = new Set(fresh);
      setEdits((prev) => {
        const next: Edits = new Map();
        for (const [k, v] of prev) {
          const [r, c] = k.split(":").map(Number);
          if (r < base) next.set(k, v);
          else if (!gone.has(r)) next.set(editKey(r - fresh.filter((x) => x < r).length, c), v);
        }
        return next;
      });
      setNewRows((n) => n - fresh.length);
    }
  };

  const submit = async () => {
    if (!loaded || !pendingRef.current || saving) return;
    const keyOf = (r: number): KeyValue[] => pkNames.map((name) => ({ column: name, value: toText(loaded.rows[r][columnNames.indexOf(name)]) }));
    const changes: TableChanges = { updates: [], deletes: [...deleted].sort((a, b) => a - b).map(keyOf), inserts: Array.from({ length: newRows }, () => []) };
    for (const [k, v] of edits) {
      const [r, c] = k.split(":").map(Number);
      const cell = { column: loaded.columns[c].name, value: toText(v) };
      if (r >= base) changes.inserts[r - base].push(cell);
      else if (!deleted.has(r)) changes.updates.push({ key: keyOf(r), ...cell });
    }
    setSaving(true);
    try {
      await api.applyChanges(connId, namespace, table, changes);
      const parts = [
        changes.updates.length && `${changes.updates.length} updated`,
        changes.inserts.length && `${changes.inserts.length} inserted`,
        changes.deletes.length && `${changes.deletes.length} deleted`,
      ].filter(Boolean);
      toast.success(`Saved: ${parts.join(", ")}`);
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        submitRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const total = page?.total ?? null;
  const shown = base;

  return (
    <div className="table-view">
      <div className="toolbar">
        <div className="segmented">
          <button className={mode === "data" ? "on" : ""} onClick={() => onModeChange("data")}>
            Data
          </button>
          <button className={mode === "structure" ? "on" : ""} onClick={() => guard(() => onModeChange("structure"))}>
            Structure
          </button>
        </div>
        {mode === "data" && (
          <>
        <button className="icon-btn" title="Reload" onClick={() => guard(load)} disabled={loading}>
          <RefreshCw size={14} className={loading ? "spin" : ""} />
        </button>
        <div className="where">
          <span className="where-kw">WHERE</span>
          <WhereInput
            connId={connId}
            kind={kind}
            namespace={namespace}
            table={table}
            value={filterDraft}
            onChange={setFilterDraft}
            onSubmit={(v) =>
              guard(() => {
                setOffset(0);
                setFilter(v);
              })
            }
          />
        </div>
        <div className="pager">
          <button className="icon-btn" disabled={offset === 0 || loading} onClick={() => guard(() => setOffset(Math.max(0, offset - PAGE)))}>
            <ChevronLeft size={15} />
          </button>
          <span className="small">
            {shown ? `${(offset + 1).toLocaleString()}–${(offset + shown).toLocaleString()}` : "0"}
            <span className="muted"> of {total === null ? "?" : total.toLocaleString()}</span>
          </span>
          <button
            className="icon-btn"
            disabled={loading || (total !== null ? offset + PAGE >= total : shown < PAGE)}
            onClick={() => guard(() => setOffset(offset + PAGE))}
          >
            <ChevronRight size={15} />
          </button>
        </div>
        <div className="sep" />
        <button className="btn btn-ghost" onClick={addRow} disabled={!loaded} title="Add row (Alt+Insert)">
          <Plus size={14} /> Row
        </button>
        <button
          className="btn btn-ghost"
          onClick={() => deleteRows(selection)}
          disabled={!selection.length}
          title="Delete selected rows (Delete). Shift/Ctrl+click to select several."
        >
          <Minus size={14} /> Delete{selection.length > 1 ? ` (${selection.length})` : ""}
        </button>
        <div className="grow" />
        {noKey && (
          <span className="badge-ro" title="No primary key: existing rows can't be identified safely, so only inserts are allowed">
            <Lock size={12} /> no primary key: insert only
          </span>
        )}
        {pendingCount > 0 && (
          <>
            <span className="pending">{pendingCount} pending</span>
            <button className="btn btn-ghost" onClick={resetChanges} disabled={saving}>
              <RotateCcw size={13} /> Revert
            </button>
            <button className="btn btn-primary" onClick={submit} disabled={saving} title="Ctrl+S">
              {saving ? <LoaderCircle size={13} className="spin" /> : <Save size={13} />} Submit
            </button>
          </>
        )}
          </>
        )}
      </div>

      {mode === "structure" && kind && (
        <StructureEditor
          connId={connId}
          kind={kind}
          namespace={namespace}
          table={table}
          onChanged={() => {
            setSort(null);
            load();
          }}
        />
      )}

      {mode === "data" && error && (
        <div className="error-banner">
          <CircleAlert size={15} />
          <pre>{error}</pre>
        </div>
      )}

      {mode !== "data" ? null : result ? (
        <ResultGrid
          key={`${connId}/${namespace}/${table}`}
          result={result}
          running={loading}
          editable={editable}
          edits={edits}
          onEdit={onEdit}
          isDefault={(r, c) => r >= base && !edits.has(editKey(r, c))}
          rowClass={(r) => (r >= base ? "row-new" : deleted.has(r) ? "row-del" : "")}
          onSelectionChange={setSelection}
          onDeleteRows={deleteRows}
          onAddRow={addRow}
          focus={focus}
          sort={sort}
          onSort={(s) =>
            guard(() => {
              setOffset(0);
              setSort(s);
            })
          }
          rowOffset={offset}
          keyColumns={keyColumns}
          status={
            <span className="muted small">
              {fmtMs(loaded!.elapsedMs)} · type to edit · Alt+Ins add · Del delete · Ctrl+Alt+N NULL
            </span>
          }
        />
      ) : (
        !error && (
          <div className="results-empty">
            <LoaderCircle size={18} className="spin" /> Loading {table}…
          </div>
        )
      )}
    </div>
  );
}
