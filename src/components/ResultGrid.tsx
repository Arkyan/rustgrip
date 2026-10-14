import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ClipboardCopy, LoaderCircle, Search } from "lucide-react";
import type { Cell, StatementResult } from "../api";
import { fmtMs } from "./ResultsPanel";
import { toast } from "./Toasts";

const ROW_H = 26;
const NUM_W = 56;

type Sort = { col: number; dir: 1 | -1 } | null;

export function ResultGrid({ result, running }: { result: StatementResult; running: boolean }) {
  const { columns, rows } = result;
  const [sort, setSort] = useState<Sort>(null);
  const [filter, setFilter] = useState("");
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  const [widths, setWidths] = useState<number[]>(() => initialWidths(result));
  const scroller = useRef<HTMLDivElement>(null);

  const view = useMemo(() => {
    let idx = rows.map((_, i) => i);
    const f = filter.trim().toLowerCase();
    if (f) idx = idx.filter((i) => rows[i].some((v) => v !== null && String(v).toLowerCase().includes(f)));
    if (sort) idx.sort((a, b) => compare(rows[a][sort.col], rows[b][sort.col]) * sort.dir);
    return idx;
  }, [rows, sort, filter]);

  const virt = useVirtualizer({
    count: view.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_H,
    overscan: 20,
  });

  const total = NUM_W + widths.reduce((a, b) => a + b, 0);

  const toggleSort = (c: number) =>
    setSort((s) => (s?.col !== c ? { col: c, dir: 1 } : s.dir === 1 ? { col: c, dir: -1 } : null));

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

  const onKey = (e: React.KeyboardEvent) => {
    if (!sel) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "c") {
      e.preventDefault();
      copy(fmtCopy(rows[view[sel.r]][sel.c]), "cell");
      return;
    }
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const m = moves[e.key];
    if (m) {
      e.preventDefault();
      const r = clamp(sel.r + m[0], 0, view.length - 1);
      const c = clamp(sel.c + m[1], 0, columns.length - 1);
      setSel({ r, c });
      virt.scrollToIndex(r);
    }
  };

  const asDelimited = (sep: string) => {
    const esc = (v: Cell) => {
      const s = v === null ? "" : String(v);
      return sep === "," && /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s.replace(/[\t\n]/g, " ");
    };
    return [columns.map((c) => esc(c.name)).join(sep), ...view.map((i) => rows[i].map(esc).join(sep))].join("\n");
  };

  return (
    <div className="grid-wrap">
      <div className="grid-toolbar">
        <div className="search small-search">
          <Search size={13} />
          <input placeholder="Filter rows" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <button className="btn btn-ghost" onClick={() => copy(asDelimited("\t"), `${view.length} rows (TSV)`)}>
          <ClipboardCopy size={13} /> TSV
        </button>
        <button className="btn btn-ghost" onClick={() => copy(asDelimited(","), `${view.length} rows (CSV)`)}>
          <ClipboardCopy size={13} /> CSV
        </button>
        <div className="grow" />
        {running && <LoaderCircle size={13} className="spin muted" />}
        <span className="muted small">
          {view.length !== rows.length && `${view.length} of `}
          {rows.length.toLocaleString()} row{rows.length === 1 ? "" : "s"}
          {result.truncated && <span className="warn"> (truncated)</span>} · {fmtMs(result.elapsedMs)}
        </span>
      </div>
      <div className="grid" ref={scroller} tabIndex={0} onKeyDown={onKey}>
        <div style={{ width: total, minWidth: "100%" }}>
          <div className="grid-head" style={{ width: total }}>
            <div className="gh num" style={{ width: NUM_W }} />
            {columns.map((c, i) => (
              <div key={i} className="gh" style={{ width: widths[i] }} onClick={() => toggleSort(i)} title={`${c.name} · ${c.typeName}`}>
                <span className="gh-name">{c.name}</span>
                <span className="gh-type">{c.typeName.toLowerCase()}</span>
                {sort?.col === i && (sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                <span className="gh-resize" onPointerDown={(e) => startResize(e, i)} onClick={(e) => e.stopPropagation()} />
              </div>
            ))}
          </div>
          <div style={{ height: virt.getTotalSize(), position: "relative" }}>
            {virt.getVirtualItems().map((vr) => {
              const row = rows[view[vr.index]];
              return (
                <div key={vr.key} className={`gr ${vr.index % 2 ? "odd" : ""}`} style={{ transform: `translateY(${vr.start}px)`, width: total }}>
                  <div className="gc num" style={{ width: NUM_W }}>
                    {view[vr.index] + 1}
                  </div>
                  {row.map((v, ci) => (
                    <div
                      key={ci}
                      className={`gc ${cellClass(v)} ${sel?.r === vr.index && sel.c === ci ? "sel" : ""}`}
                      style={{ width: widths[ci] }}
                      onMouseDown={() => setSel({ r: vr.index, c: ci })}
                      onDoubleClick={() => copy(fmtCopy(v), "cell")}
                    >
                      {v === null ? "NULL" : String(v)}
                    </div>
                  ))}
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
