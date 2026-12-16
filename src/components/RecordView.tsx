import type { ReactNode, RefObject } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Braces, ChevronLeft, ChevronRight, KeyRound } from "lucide-react";
import type { Cell } from "../api";
import { cellText } from "../gridWidths";
import { t } from "../i18n";

/** The result grid's other layouts: one row as a form (record view), or the rows as columns
 *  (transposed). Both show what the grid holds; editing goes through the grid's own editor. */

interface Common {
  columns: { name: string; typeName: string }[];
  value: (row: number, col: number) => Cell;
  isDefault?: (row: number, col: number) => boolean;
  edited: (row: number, col: number) => boolean;
  keyColumns?: Set<number>;
}

export function cellLabel(v: Cell, isDef: boolean) {
  return isDef ? "DEFAULT" : v === null ? "NULL" : String(v);
}

export function valueClass(v: Cell, isDef: boolean) {
  if (isDef) return "def";
  if (v === null) return "null";
  if (typeof v === "number") return "n";
  if (typeof v === "boolean") return "b";
  return "";
}

interface RecordProps extends Common {
  /** Data row shown, its position in the view and the view's size. */
  row: number;
  at: number;
  count: number;
  /** Row number shown (page offset included), or "+" for a new row. */
  label: string;
  rowClass: string;
  selCol: number | null;
  /** The field being edited: its input. */
  editor: (col: number) => ReactNode | null;
  onSelect: (col: number) => void;
  onOpen: (col: number) => void;
  onMove: (delta: number) => void;
}

/** One row as a form: name, type and value of each column. */
export function RecordView(p: RecordProps) {
  return (
    <div className={`record-view ${p.rowClass}`}>
      <div className="record-nav">
        <button className="btn btn-ghost btn-icon" disabled={p.at <= 0} onClick={() => p.onMove(-1)} title={`${t("Previous row")} (PageUp)`} aria-label={t("Previous row")}>
          <ChevronLeft size={14} />
        </button>
        <span className="small">{t("Row {n} of {total}", { n: p.label, total: p.count })}</span>
        <button className="btn btn-ghost btn-icon" disabled={p.at >= p.count - 1} onClick={() => p.onMove(1)} title={`${t("Next row")} (PageDown)`} aria-label={t("Next row")}>
          <ChevronRight size={14} />
        </button>
      </div>
      {p.columns.map((col, c) => {
        const isDef = !!p.isDefault?.(p.row, c);
        const v = p.value(p.row, c);
        const ed = p.editor(c);
        const json = typeof v === "string" && (v[0] === "{" || v[0] === "[");
        return (
          <div key={c} className={`record-field ${p.selCol === c ? "sel" : ""}`}>
            <div className="record-name" title={col.name}>
              {p.keyColumns?.has(c) && <KeyRound size={11} className="ic-key" />}
              <span>{col.name}</span>
            </div>
            <div className="record-type">{col.typeName.toLowerCase()}</div>
            {ed ?? (
              <div
                className={`record-value gc ${valueClass(v, isDef)} ${p.edited(p.row, c) ? "edited" : ""} ${p.selCol === c ? "sel" : ""}`}
                title={!isDef && v !== null && cellText(v).length > 60 ? cellText(v).slice(0, 600) : undefined}
                onMouseDown={(e) => e.button === 0 && p.onSelect(c)}
                onDoubleClick={() => p.onOpen(c)}
              >
                {json && <Braces size={11} className="json-ic" />}
                {cellLabel(v, isDef)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface TransposedProps extends Common {
  /** Data rows, in the view's order. */
  view: number[];
  rowLabel: (row: number, at: number) => string;
  rowClass: (row: number) => string;
  sel: { r: number; c: number } | null;
  scroller: RefObject<HTMLDivElement | null>;
  onSelect: (at: number, col: number) => void;
  onOpen: (at: number, col: number) => void;
}

const REC_W = 180;
const NAME_W = 170;

/** The rows as columns, the columns as rows (read-only; double-click opens the record view).
 *  Virtualized across: a page of thousands of rows stays smooth. */
export function TransposedView(p: TransposedProps) {
  const virt = useVirtualizer({
    horizontal: true,
    count: p.view.length,
    getScrollElement: () => p.scroller.current,
    estimateSize: () => REC_W,
    overscan: 6,
  });
  const width = NAME_W + virt.getTotalSize();
  const items = virt.getVirtualItems();
  return (
    <div className="transposed" style={{ width, minWidth: "100%" }}>
      <div className="tr-line tr-head" style={{ width }}>
        <div className="tr-name gh num" style={{ width: NAME_W }} />
        {items.map((it) => (
          <div key={it.key} className="gh tr-rec" style={{ width: REC_W, left: NAME_W, transform: `translateX(${it.start}px)` }}>
            {p.rowLabel(p.view[it.index], it.index)}
          </div>
        ))}
      </div>
      {p.columns.map((col, c) => (
        <div key={c} className={`tr-line ${c % 2 ? "odd" : ""}`} style={{ width }}>
          <div className="tr-name gc num" style={{ width: NAME_W }} title={`${col.name} · ${col.typeName}`}>
            {p.keyColumns?.has(c) && <KeyRound size={11} className="ic-key" />}
            {col.name}
          </div>
          {items.map((it) => {
            const row = p.view[it.index];
            const isDef = !!p.isDefault?.(row, c);
            const v = p.value(row, c);
            const sel = p.sel?.r === it.index && p.sel.c === c;
            return (
              <div
                key={it.key}
                className={`gc tr-cell ${valueClass(v, isDef)} ${p.edited(row, c) ? "edited" : ""} ${sel ? "sel" : ""} ${p.rowClass(row)}`}
                style={{ width: REC_W, left: NAME_W, transform: `translateX(${it.start}px)` }}
                onMouseDown={(e) => e.button === 0 && p.onSelect(it.index, c)}
                onDoubleClick={() => p.onOpen(it.index, c)}
              >
                {cellLabel(v, isDef)}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
