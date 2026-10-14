import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ClipboardCopy, KeyRound, LoaderCircle, Search } from "lucide-react";
import type { Cell, StatementResult } from "../api";
import { fmtMs } from "./ResultsPanel";
import { toast } from "./Toasts";

const ROW_H = 26;
const NUM_W = 56;

export type Sort = { col: number; dir: 1 | -1 } | null;

/** Pending edits, keyed by `${rowIndex}:${colIndex}` (indices into result.rows). */
export type Edits = Map<string, Cell>;
export const editKey = (r: number, c: number) => `${r}:${c}`;

interface Props {
  result: StatementResult;
  running: boolean;
  /** Editing is enabled when both are given. */
  editable?: (col: number) => boolean;
  edits?: Edits;
  onEdit?: (row: number, col: number, value: Cell) => void;
  /** Server-side sort (table editor). Without it, sorting is done locally. */
  sort?: Sort;
  onSort?: (s: Sort) => void;
  rowOffset?: number;
  keyColumns?: Set<number>;
  /** Replaces the default row count / timing on the right of the toolbar. */
  status?: React.ReactNode;
  toolbarExtra?: React.ReactNode;
}

export function ResultGrid(p: Props) {
  const { result, edits } = p;
  const { columns, rows } = result;
  const [localSort, setLocalSort] = useState<Sort>(null);
  const sort = p.onSort ? (p.sort ?? null) : localSort;
  const [filter, setFilter] = useState("");
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  const [editing, setEditing] = useState<{ r: number; c: number; draft: string } | null>(null);
  const [widths, setWidths] = useState<number[]>(() => initialWidths(result));
  const scroller = useRef<HTMLDivElement>(null);
  const canEdit = (c: number) => !!p.onEdit && !!p.editable?.(c);

  useEffect(() => setWidths(initialWidths(result)), [result.columns]); // eslint-disable-line react-hooks/exhaustive-deps

  const value = (r: number, c: number): Cell => {
    const k = editKey(r, c);
    return edits?.has(k) ? edits.get(k)! : rows[r][c];
  };

  // Indices into `rows`, after local filter / local sort.
  const view = useMemo(() => {
    let idx = rows.map((_, i) => i);
    const f = filter.trim().toLowerCase();
    if (f) idx = idx.filter((i) => rows[i].some((v) => v !== null && String(v).toLowerCase().includes(f)));
    if (sort && !p.onSort) idx.sort((a, b) => compare(rows[a][sort.col], rows[b][sort.col]) * sort.dir);
    return idx;
  }, [rows, sort, filter, p.onSort]);

  const virt = useVirtualizer({
    count: view.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_H,
    overscan: 20,
  });

  const total = NUM_W + widths.reduce((a, b) => a + b, 0);

  const toggleSort = (c: number) => {
    const next: Sort = sort?.col !== c ? { col: c, dir: 1 } : sort.dir === 1 ? { col: c, dir: -1 } : null;
    if (p.onSort) p.onSort(next);
    else setLocalSort(next);
  };

  const startResize = (e: React.PointerEvent, c: number) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const w0 = widths[c];
    const move = (ev: PointerEvent) => setWidths((w) => w.map((v, i) => (i === c ? Math.max(48, w0 + ev.clientX - x0) : v)));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied ${what}`);
    } catch {
      toast.error("Clipboard unavailable");
    }
  };

  const select = (r: number, c: number) => {
    setSel({ r, c });
    virt.scrollToIndex(r);
  };

  const beginEdit = (r: number, c: number, initial?: string) => {
    if (!canEdit(c)) return;
    const v = value(view[r], c);
    setEditing({ r, c, draft: initial ?? (v === null ? "" : String(v)) });
  };

  const commit = (move?: [number, number]) => {
    if (!editing) return;
    const row = view[editing.r];
    const before = value(row, editing.c);
    const draft = editing.draft;
    // An untouched empty input over a NULL keeps NULL.
    if (!(before === null && draft === "") && String(before) !== draft) p.onEdit!(row, editing.c, draft);
    setEditing(null);
    if (move) select(clamp(editing.r + move[0], 0, view.length - 1), clamp(editing.c + move[1], 0, columns.length - 1));
    scroller.current?.focus();
  };

  const cancel = () => {
    setEditing(null);
    scroller.current?.focus();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!sel || editing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "c") {
      e.preventDefault();
      copy(fmtCopy(value(view[sel.r], sel.c)), "cell");
      return;
    }
    // Ctrl+Alt+N (DataGrip) sets NULL.
    if (mod && e.altKey && e.key.toLowerCase() === "n" && canEdit(sel.c)) {
      e.preventDefault();
      p.onEdit!(view[sel.r], sel.c, null);
      return;
    }
    if ((e.key === "Enter" || e.key === "F2") && canEdit(sel.c)) {
      e.preventDefault();
      beginEdit(sel.r, sel.c);
      return;
    }
    // Typing a character starts editing with it, like a spreadsheet.
    if (e.key.length === 1 && !mod && !e.altKey && canEdit(sel.c)) {
      e.preventDefault();
      beginEdit(sel.r, sel.c, e.key);
      return;
    }
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Tab: [0, e.shiftKey ? -1 : 1] };
    const m = moves[e.key];
    if (m) {
      e.preventDefault();
      select(clamp(sel.r + m[0], 0, view.length - 1), clamp(sel.c + m[1], 0, columns.length - 1));
    }
  };

  const asDelimited = (sep: string) => {
    const esc = (v: Cell) => {
      const s = v === null ? "" : String(v);
      return sep === "," && /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s.replace(/[\t\n]/g, " ");
    };
    return [columns.map((c) => esc(c.name)).join(sep), ...view.map((i) => rows[i].map((_, c) => esc(value(i, c))).join(sep))].join("\n");
  };

  return (
    <div className="grid-wrap">
      <div className="grid-toolbar">
        <div className="search small-search">
          <Search size={13} />
          <input placeholder="Search in page" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <button className="btn btn-ghost" onClick={() => copy(asDelimited("\t"), `${view.length} rows (TSV)`)}>
          <ClipboardCopy size={13} /> TSV
        </button>
        <button className="btn btn-ghost" onClick={() => copy(asDelimited(","), `${view.length} rows (CSV)`)}>
          <ClipboardCopy size={13} /> CSV
        </button>
        {p.toolbarExtra}
        <div className="grow" />
        {p.running && <LoaderCircle size={13} className="spin muted" />}
        {p.status ?? (
          <span className="muted small">
            {view.length !== rows.length && `${view.length} of `}
            {rows.length.toLocaleString()} row{rows.length === 1 ? "" : "s"}
            {result.truncated && <span className="warn"> (truncated)</span>} · {fmtMs(result.elapsedMs)}
          </span>
        )}
      </div>
      <div className="grid" ref={scroller} tabIndex={0} onKeyDown={onKey}>
        <div style={{ width: total, minWidth: "100%" }}>
          <div className="grid-head" style={{ width: total }}>
            <div className="gh num" style={{ width: NUM_W }} />
            {columns.map((c, i) => (
              <div key={i} className="gh" style={{ width: widths[i] }} onClick={() => toggleSort(i)} title={`${c.name} · ${c.typeName}`}>
                {p.keyColumns?.has(i) && <KeyRound size={11} className="ic-key" />}
                <span className="gh-name">{c.name}</span>
                <span className="gh-type">{c.typeName.toLowerCase()}</span>
                {sort?.col === i && (sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                <span className="gh-resize" onPointerDown={(e) => startResize(e, i)} onClick={(e) => e.stopPropagation()} />
              </div>
            ))}
          </div>
          <div style={{ height: virt.getTotalSize(), position: "relative" }}>
            {virt.getVirtualItems().map((vr) => {
              const ri = view[vr.index];
              return (
                <div key={vr.key} className={`gr ${vr.index % 2 ? "odd" : ""}`} style={{ transform: `translateY(${vr.start}px)`, width: total }}>
                  <div className="gc num" style={{ width: NUM_W }}>
                    {(p.rowOffset ?? 0) + ri + 1}
                  </div>
                  {columns.map((_, ci) => {
                    if (editing && editing.r === vr.index && editing.c === ci) {
                      return (
                        <div key={ci} className="gc editing" style={{ width: widths[ci] }}>
                          <input
                            autoFocus
                            value={editing.draft}
                            onChange={(e) => setEditing({ ...editing, draft: e.target.value })}
                            onBlur={() => commit()}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === "Enter") {
                                e.preventDefault();
                                commit([1, 0]);
                              } else if (e.key === "Tab") {
                                e.preventDefault();
                                commit([0, e.shiftKey ? -1 : 1]);
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                cancel();
                              }
                            }}
                          />
                        </div>
                      );
                    }
                    const v = value(ri, ci);
                    const edited = edits?.has(editKey(ri, ci));
                    return (
                      <div
                        key={ci}
                        className={`gc ${cellClass(v)} ${edited ? "edited" : ""} ${sel?.r === vr.index && sel.c === ci ? "sel" : ""}`}
                        style={{ width: widths[ci] }}
                        onMouseDown={() => setSel({ r: vr.index, c: ci })}
                        onDoubleClick={() => (canEdit(ci) ? beginEdit(vr.index, ci) : copy(fmtCopy(v), "cell"))}
                      >
                        {v === null ? "NULL" : String(v)}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function initialWidths({ columns, rows }: StatementResult): number[] {
  const sample = rows.slice(0, 60);
  return columns.map((c, i) => {
    let chars = Math.max(c.name.length + 2, c.typeName.length * 0.75 + 3);
    for (const r of sample) {
      const v = r[i];
      if (v !== null) chars = Math.max(chars, Math.min(String(v).length, 60));
    }
    return Math.round(Math.min(380, Math.max(70, chars * 7.6 + 22)));
  });
}

function cellClass(v: Cell) {
  if (v === null) return "null";
  if (typeof v === "number") return "n";
  if (typeof v === "boolean") return "b";
  return "";
}

function compare(a: Cell, b: Cell) {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

const fmtCopy = (v: Cell) => (v === null ? "NULL" : String(v));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
