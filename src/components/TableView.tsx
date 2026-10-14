import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, CircleAlert, Lock, RefreshCw, RotateCcw, Save, LoaderCircle } from "lucide-react";
import { api, errorMessage, type Cell, type CellEdit, type ColumnInfo, type TablePage } from "../api";
import { schema } from "../schema";
import { ResultGrid, editKey, type Edits, type Sort } from "./ResultGrid";
import { fmtMs } from "./ResultsPanel";
import { toast } from "./Toasts";

const PAGE = 500;

interface Props {
  connId: string;
  namespace: string;
  table: string;
  connected: boolean;
  onEnsureConnected: () => Promise<unknown>;
}

const toText = (v: Cell): string | null => (v === null ? null : String(v));
const isBinaryType = (t: string) => /blob|binary|bytea|geometry|point/i.test(t);

export function TableView({ connId, namespace, table, connected, onEnsureConnected }: Props) {
  const [page, setPage] = useState<TablePage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<Sort>(null);
  const [filterDraft, setFilterDraft] = useState("");
  const [filter, setFilter] = useState("");
  const [cols, setCols] = useState<ColumnInfo[] | null>(null);
  const [edits, setEdits] = useState<Edits>(new Map());
  const [saving, setSaving] = useState(false);
  const editsRef = useRef(edits);
  editsRef.current = edits;

  const result = page?.result;
  const columnNames = result?.columns.map((c) => c.name) ?? [];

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
      setEdits(new Map());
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

  /** Runs `fn` unless there are unsaved edits the user doesn't want to drop. */
  const guard = (fn: () => void) => {
    if (editsRef.current.size && !confirm(`Discard ${editsRef.current.size} unsaved change(s)?`)) return;
    fn();
  };

  const pkNames = useMemo(() => cols?.filter((c) => c.primaryKey).map((c) => c.name) ?? [], [cols]);
  const keyColumns = useMemo(() => new Set(pkNames.map((n) => columnNames.indexOf(n)).filter((i) => i >= 0)), [pkNames, columnNames.join("\u0000")]); // eslint-disable-line react-hooks/exhaustive-deps
  const readOnly = !!cols && (pkNames.length === 0 || keyColumns.size !== pkNames.length);

  const editable = (c: number) => !readOnly && !!result && !isBinaryType(result.columns[c].typeName);

  const onEdit = (r: number, c: number, v: Cell) => {
    setEdits((prev) => {
      const next = new Map(prev);
      const original = result!.rows[r][c];
      if (toText(original) === toText(v)) next.delete(editKey(r, c));
      else next.set(editKey(r, c), v);
      return next;
    });
  };

  const submit = useCallback(async () => {
    if (!result || !editsRef.current.size || saving) return;
    const list: CellEdit[] = [...editsRef.current].map(([k, v]) => {
      const [r, c] = k.split(":").map(Number);
      return {
        key: pkNames.map((name) => ({ column: name, value: toText(result.rows[r][columnNames.indexOf(name)]) })),
        column: result.columns[c].name,
        value: toText(v),
      };
    });
    setSaving(true);
    try {
      const n = await api.updateCells(connId, namespace, table, list);
      toast.success(`Saved ${n} change${n === 1 ? "" : "s"}`);
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }, [result, saving, pkNames, columnNames, connId, namespace, table, load]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        submit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [submit]);

  const total = page?.total ?? null;
  const shown = result?.rows.length ?? 0;

  return (
    <div className="table-view">
      <div className="toolbar">
        <button className="icon-btn" title="Reload" onClick={() => guard(load)} disabled={loading}>
          <RefreshCw size={14} className={loading ? "spin" : ""} />
        </button>
        <div className="where">
          <span className="where-kw">WHERE</span>
          <input
            placeholder="id > 10 AND name LIKE 'a%'"
            value={filterDraft}
            onChange={(e) => setFilterDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter")
                guard(() => {
                  setOffset(0);
                  setFilter(filterDraft.trim());
                });
            }}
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
        <div className="grow" />
        {readOnly && (
          <span className="badge-ro" title="No primary key: rows can't be identified safely, so editing is disabled">
            <Lock size={12} /> read-only (no primary key)
          </span>
        )}
        {edits.size > 0 && (
          <>
            <span className="pending">{edits.size} pending</span>
            <button className="btn btn-ghost" onClick={() => setEdits(new Map())} disabled={saving}>
              <RotateCcw size={13} /> Revert
            </button>
            <button className="btn btn-primary" onClick={submit} disabled={saving} title="Ctrl+S">
              {saving ? <LoaderCircle size={13} className="spin" /> : <Save size={13} />} Submit
            </button>
          </>
        )}
      </div>

      {error && (
        <div className="error-banner">
          <CircleAlert size={15} />
          <pre>{error}</pre>
        </div>
      )}

      {result ? (
        <ResultGrid
          key={`${connId}/${namespace}/${table}`}
          result={result}
          running={loading}
          editable={editable}
          edits={edits}
          onEdit={onEdit}
          sort={sort}
          onSort={(s) => guard(() => {
            setOffset(0);
            setSort(s);
          })}
          rowOffset={offset}
          keyColumns={keyColumns}
          status={<span className="muted small">{fmtMs(result.elapsedMs)}{!readOnly && " · double-click or type to edit · Ctrl+Alt+N = NULL"}</span>}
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
