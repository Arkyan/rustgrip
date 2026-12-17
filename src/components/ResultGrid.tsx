import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpRight, Braces, CircleSlash, ClipboardCopy, Columns3, KeyRound, Link2, LoaderCircle, PanelRight, Pencil, Plus, Rows3, Search, Trash2 } from "lucide-react";
import { openMenu } from "./ContextMenu";
import { exportResult } from "../transfer";
import type { Cell, StatementResult } from "../api";
import { fromPickerValue, nowFor, pickerKind, toPickerValue } from "../cellTypes";
import { fmtMs } from "./ResultsPanel";
import { toast } from "./Toasts";
import { ValueEditor, looksLikeJson } from "./ValueEditor";
import { t, tn } from "../i18n";
import { editKey, type Edits } from "../rowEdits";
import { canvasMeasure, cellText, fitWidth, FIT_ROWS, initialWidths } from "../gridWidths";
import { ValuePanel } from "./ValuePanel";
import { gridFontSize, gridRowHeight, useAppearance } from "../appearance";

const PANEL_KEY = "rustgrip.valuePanel";
function readPanel() {
  try {
    return localStorage.getItem(PANEL_KEY) === "1";
  } catch {
    return false;
  }
}
/** Rough width of a cell's text at 12.5 px, to tell whether the cell cuts it (then it gets a tooltip). */
const CHAR_W = 7.6;
const TIP_MAX = 600;

const NUM_W = 56;

export type Sort = { col: number; dir: 1 | -1 } | null;

export { editKey, type Edits } from "../rowEdits";

/** Ask the grid to select (and optionally start editing) a cell; `seq` makes repeats distinct. */
export interface FocusRequest {
  row: number;
  col: number;
  edit: boolean;
  seq: number;
}

interface Props {
  result: StatementResult;
  running: boolean;
  /** Editing is enabled when both are given. Indices are into result.rows. */
  editable?: (row: number, col: number) => boolean;
  edits?: Edits;
  onEdit?: (row: number, col: number, value: Cell) => void;
  /** Cells shown as DEFAULT (unset cells of new rows). */
  isDefault?: (row: number, col: number) => boolean;
  rowClass?: (row: number) => string;
  onSelectionChange?: (rows: number[]) => void;
  onDeleteRows?: (rows: number[]) => void;
  onAddRow?: () => void;
  focus?: FocusRequest | null;
  /** Foreign key columns: target shown in the header, values get a "go to" arrow. */
  link?: (col: number) => string | null;
  onFollow?: (row: number, col: number) => void;
  /** Extra context menu entries for a cell (relation navigation...). */
  menuExtra?: (row: number, col: number) => { label: string; run: () => void }[];
  /** Server-side sort (table editor). Without it, sorting is done locally. */
  sort?: Sort;
  onSort?: (s: Sort) => void;
  rowOffset?: number;
  keyColumns?: Set<number>;
  /** Replaces the default row count / timing on the right of the toolbar. */
  status?: React.ReactNode;
  /** Typing / Delete / Ctrl+Alt+N on a cell that can't be edited (to say why). */
  onReadOnly?: (row: number, col: number) => void;
  /** Toolbar items shown before the row count (badges, save buttons). */
  actions?: React.ReactNode;
  /** Offer "Save the result to a file" (default: only when not editable). */
  exportable?: boolean;
  /** Extra line in a column header's tooltip. */
  columnNote?: (col: number) => string | null;
}

interface Editing {
  r: number; // view index
  c: number;
  draft: string;
  touched: boolean;
}

export function ResultGrid(p: Props) {
  const { result, edits } = p;
  const { columns, rows } = result;
  const [localSort, setLocalSort] = useState<Sort>(null);
  const sort = p.onSort ? (p.sort ?? null) : localSort;
  const [filter, setFilter] = useState("");
  // `sel.r` is a view index (position on screen); `selRows` holds data row indices.
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  const [selRows, setSelRows] = useState<Set<number>>(new Set());
  const anchor = useRef<number | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [valueEd, setValueEd] = useState<{ row: number; col: number } | null>(null);
  /** Header icons before a column's name (primary key, foreign key): part of its fitted width. */
  const iconsOf = (c: number) => (p.keyColumns?.has(c) ? 1 : 0) + (p.link?.(c) ? 1 : 0);
  const [widths, setWidths] = useState<number[]>(() => initialWidths(columns, rows, canvasMeasure, iconsOf));
  const scroller = useRef<HTMLDivElement>(null);
  const canEdit = (row: number, c: number) => !!p.onEdit && !!p.editable?.(row, c);
  const [panel, setPanel] = useState(readPanel);
  const togglePanel = () => {
    setPanel(!panel);
    try {
      localStorage.setItem(PANEL_KEY, panel ? "0" : "1");
    } catch {
      /* ignore */
    }
  };

  useEffect(() => setWidths(initialWidths(columns, rows, canvasMeasure, iconsOf)), [result.columns]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // Row height and font follow the appearance settings (density, monospace font).
  const look = useAppearance();
  const rowH = gridRowHeight(look);
  const charW = (CHAR_W * gridFontSize(look)) / 12.5;
  const virt = useVirtualizer({
    count: view.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowH,
    overscan: 20,
  });
  useEffect(() => virt.measure(), [rowH]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another font: the widths fitted to the text are refitted.
  const fontKey = `${look.monoFont}/${look.monoSize}`;
  const lastFont = useRef(fontKey);
  useEffect(() => {
    if (lastFont.current === fontKey) return;
    lastFont.current = fontKey;
    setWidths(initialWidths(columns, rows, canvasMeasure, iconsOf));
  }, [fontKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = NUM_W + widths.reduce((a, b) => a + b, 0);

  const setRows = (next: Set<number>) => {
    setSelRows(next);
    p.onSelectionChange?.([...next]);
  };

  // Drop selected rows that no longer exist (after a reload or a removed new row).
  useEffect(() => {
    if ([...selRows].some((r) => r >= rows.length)) setRows(new Set([...selRows].filter((r) => r < rows.length)));
  }, [rows.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Click on a cell or a row number: plain, Shift (range) or Ctrl (toggle). */
  const pick = (vr: number, c: number, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    const row = view[vr];
    setSel({ r: vr, c });
    if (e.shiftKey && anchor.current !== null) {
      const [a, b] = [Math.min(anchor.current, vr), Math.max(anchor.current, vr)];
      setRows(new Set(view.slice(a, b + 1)));
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selRows);
      if (next.has(row)) next.delete(row);
      else next.add(row);
      anchor.current = vr;
      setRows(next);
    } else {
      anchor.current = vr;
      setRows(new Set([row]));
    }
  };

  const toggleSort = (c: number) => {
    const next: Sort = sort?.col !== c ? { col: c, dir: 1 } : sort.dir === 1 ? { col: c, dir: -1 } : null;
    if (p.onSort) p.onSort(next);
    else setLocalSort(next);
  };

  /** Double-click on a column's edge: fit it to its header and the values of the rows shown. */
  const fitColumn = (c: number) => {
    function* values() {
      const n = Math.min(FIT_ROWS, view.length);
      for (let i = 0; i < n; i++) yield value(view[i], c);
    }
    const w = fitWidth({ ...columns[c], icons: iconsOf(c) }, values(), canvasMeasure);
    setWidths((ws) => ws.map((v, i) => (i === c ? w : v)));
  };

  const startResize = (e: React.PointerEvent, c: number) => {
    if (e.button !== 0) return;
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

  /** `done` is the (translated) toast shown once copied. */
  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(done);
    } catch {
      toast.error(t("Clipboard unavailable"));
    }
  };

  const select = (r: number, c: number) => {
    setSel({ r, c });
    anchor.current = r;
    if (view[r] !== undefined) setRows(new Set([view[r]]));
    virt.scrollToIndex(r);
  };

  /** JSON values open the full editor; everything else edits inline. */
  const openCell = (r: number, c: number, initial?: string) => {
    const row = view[r];
    if (row === undefined) return;
    if (initial === undefined && (looksLikeJson(columns[c].typeName, value(row, c)) || !canEdit(row, c))) {
      setValueEd({ row, col: c });
      return;
    }
    beginEdit(r, c, initial);
  };

  const beginEdit = (r: number, c: number, initial?: string) => {
    const row = view[r];
    if (row === undefined || !canEdit(row, c)) return;
    const kind = pickerKind(columns[c].typeName);
    const v = value(row, c);
    const isDef = p.isDefault?.(row, c);
    const current = v === null || isDef ? "" : String(v);
    settled.current = false;
    // Typing a character over a date cell just opens the picker on the current value.
    if (kind) setEditing({ r, c, draft: toPickerValue(kind, current), touched: false });
    else setEditing({ r, c, draft: initial ?? current, touched: initial !== undefined });
  };

  // External focus requests (e.g. "add row" jumps into the new row's first cell).
  useEffect(() => {
    if (!p.focus) return;
    const r = view.indexOf(p.focus.row);
    if (r < 0) return;
    select(r, p.focus.col);
    if (p.focus.edit) setTimeout(() => beginEdit(r, p.focus!.col), 0);
    else scroller.current?.focus();
  }, [p.focus?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // Unmounting the focused input fires a blur; this stops that blur from committing after Esc/Enter.
  const settled = useRef(false);

  const commit = (move?: [number, number]) => {
    if (!editing || settled.current) return;
    settled.current = true;
    const row = view[editing.r];
    const kind = pickerKind(columns[editing.c].typeName);
    const draft = kind ? fromPickerValue(kind, editing.draft, columns[editing.c].typeName) : editing.draft;
    const before = value(row, editing.c);
    const isDef = p.isDefault?.(row, editing.c);
    // Only record real changes; leaving an empty input keeps NULL / DEFAULT.
    const changed = editing.touched && (isDef ? draft !== "" : !(before === null && draft === "") && String(before) !== draft);
    if (changed) p.onEdit!(row, editing.c, draft);
    setEditing(null);
    if (move) select(clamp(editing.r + move[0], 0, view.length - 1), clamp(editing.c + move[1], 0, columns.length - 1));
    scroller.current?.focus();
  };

  const cancel = () => {
    settled.current = true;
    setEditing(null);
    scroller.current?.focus();
  };

  const targetRows = (row: number) => (selRows.has(row) && selRows.size ? [...selRows] : [row]);

  const onKey = (e: React.KeyboardEvent) => {
    if (editing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.altKey && e.key === "Insert" && p.onAddRow) {
      e.preventDefault();
      p.onAddRow();
      return;
    }
    if (!sel) return;
    const row = view[sel.r];
    if (row === undefined) return;
    if ((e.key === "Delete" || (mod && e.key === "Backspace")) && p.onDeleteRows) {
      e.preventDefault();
      p.onDeleteRows(targetRows(row));
      return;
    }
    if (p.onReadOnly && !canEdit(row, sel.c) && (e.key === "Delete" || (e.key.length === 1 && !mod && !e.altKey) || (mod && e.altKey && e.key.toLowerCase() === "n"))) {
      p.onReadOnly(row, sel.c);
      return;
    }
    if (mod && e.key.toLowerCase() === "c") {
      e.preventDefault();
      copy(fmtCopy(value(row, sel.c)), t("Copied cell"));
      return;
    }
    // Ctrl+Alt+N (DataGrip) sets NULL.
    if (mod && e.altKey && e.key.toLowerCase() === "n" && canEdit(row, sel.c)) {
      e.preventDefault();
      p.onEdit!(row, sel.c, null);
      return;
    }
    // Ctrl+B / F4 follows a relation, like in DataGrip.
    if (((mod && e.key.toLowerCase() === "b") || e.key === "F4") && p.onFollow && p.link?.(sel.c)) {
      e.preventDefault();
      p.onFollow(row, sel.c);
      return;
    }
    if (e.key === "Enter" && e.shiftKey) {
      e.preventDefault();
      setValueEd({ row, col: sel.c });
      return;
    }
    if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      openCell(sel.r, sel.c);
      return;
    }
    // Typing a character starts editing with it, like a spreadsheet.
    if (e.key.length === 1 && !mod && !e.altKey && canEdit(row, sel.c)) {
      e.preventDefault();
      beginEdit(sel.r, sel.c, e.key);
      return;
    }
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Tab: [0, e.shiftKey ? -1 : 1] };
    const m = moves[e.key];
    if (m) {
      e.preventDefault();
      const r = clamp(sel.r + m[0], 0, view.length - 1);
      const c = clamp(sel.c + m[1], 0, columns.length - 1);
      if (e.shiftKey && m[0] !== 0) {
        // Shift+Up/Down extends the row selection.
        setSel({ r, c });
        const a = anchor.current ?? sel.r;
        setRows(new Set(view.slice(Math.min(a, r), Math.max(a, r) + 1)));
        virt.scrollToIndex(r);
      } else select(r, c);
    }
  };

  const tsv = (rowIdx: number[]) =>
    rowIdx.map((i) => rows[i].map((_, c) => (value(i, c) === null ? "" : String(value(i, c)).replace(/[\t\n]/g, " "))).join("\t")).join("\n");

  const asDelimited = (sep: string) => {
    const esc = (v: Cell) => {
      const s = v === null ? "" : String(v);
      return sep === "," && /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s.replace(/[\t\n]/g, " ");
    };
    return [columns.map((c) => esc(c.name)).join(sep), ...view.map((i) => rows[i].map((_, c) => esc(value(i, c))).join(sep))].join("\n");
  };

  const onContextMenu = (e: React.MouseEvent, vr: number, c: number) => {
    const row = view[vr];
    // Right-clicking inside a multi-row selection keeps it.
    if (!selRows.has(row)) pick(vr, c, { shiftKey: false, ctrlKey: false, metaKey: false });
    else setSel({ r: vr, c });
    const editableCell = canEdit(row, c);
    const rowsSel = targetRows(row);
    const n = rowsSel.length;
    const extra = p.menuExtra?.(row, c) ?? [];
    openMenu(e, [
      ...extra.map((x, i) => ({ ...x, icon: <Link2 size={13} />, hint: i === 0 && p.link?.(c) ? "Ctrl+B" : undefined })),
      "-",
      { label: editableCell ? t("Open in editor") : t("View value"), hint: "Shift+Enter", icon: <Braces size={13} />, run: () => setValueEd({ row, col: c }) },
      editableCell && { label: t("Edit cell"), hint: "Enter", icon: <Pencil size={13} />, run: () => beginEdit(vr, c) },
      editableCell && { label: t("Set NULL"), hint: "Ctrl+Alt+N", icon: <CircleSlash size={13} />, run: () => p.onEdit!(row, c, null) },
      "-",
      { label: t("Copy value"), hint: "Ctrl+C", icon: <ClipboardCopy size={13} />, run: () => copy(fmtCopy(value(row, c)), t("Copied cell")) },
      { label: tn(n, "Copy row (TSV)", "Copy {n} rows (TSV)"), icon: <Rows3 size={13} />, run: () => copy(tsv(rowsSel), tn(n, "Copied row", "Copied {n} rows")) },
      { label: t("Copy column name"), icon: <Columns3 size={13} />, run: () => copy(columns[c].name, t("Copied column name")) },
      "-",
      p.onAddRow && { label: t("Add row"), hint: "Alt+Insert", icon: <Plus size={13} />, run: () => p.onAddRow!() },
      p.onDeleteRows && { label: tn(n, "Delete row", "Delete {n} rows"), hint: "Delete", icon: <Trash2 size={13} />, danger: true, run: () => p.onDeleteRows!(rowsSel) },
    ]);
  };

  return (
    <div className="grid-wrap">
      <div className="grid-toolbar">
        <div className="search small-search">
          <Search size={13} />
          <input placeholder={t("Search in page")} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <button className="btn btn-ghost" onClick={() => copy(asDelimited("\t"), tn(view.length, "Copied {n} row ({format})", "Copied {n} rows ({format})", { format: "TSV" }))}>
          <ClipboardCopy size={13} /> TSV
        </button>
        <button className="btn btn-ghost" onClick={() => copy(asDelimited(","), tn(view.length, "Copied {n} row ({format})", "Copied {n} rows ({format})", { format: "CSV" }))}>
          <ClipboardCopy size={13} /> CSV
        </button>
        {(p.exportable ?? !p.onEdit) && (
          <button
            className="btn btn-ghost"
            title={t("Save the result to a file")}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              openMenu({ clientX: r.left, clientY: r.bottom + 4, preventDefault: () => {} }, [
                { label: t("Save as {format}…", { format: "CSV" }), icon: <Rows3 size={13} />, run: () => exportResult(result, "csv") },
                { label: t("Save as {format}…", { format: t("CSV (safe for Excel)") }), icon: <Rows3 size={13} />, run: () => exportResult(result, "csv", true) },
                { label: t("Save as {format}…", { format: "JSON" }), icon: <Braces size={13} />, run: () => exportResult(result, "json") },
              ]);
            }}
          >
            <ArrowDownToLine size={13} /> {t("Save")}
          </button>
        )}
        <button
          className={`btn btn-ghost btn-icon btn-toggle ${panel ? "on" : ""}`}
          onClick={togglePanel}
          aria-pressed={panel}
          title={t("Value panel: the selected cell's value, JSON indented")}
          aria-label={t("Value panel")}
        >
          <PanelRight size={14} />
        </button>
        <div className="grow" />
        {p.actions}
        {p.running && <LoaderCircle size={13} className="spin muted" />}
        {p.status ?? (
          <span className="muted small">
            {view.length !== rows.length
              ? tn(rows.length, "{shown} of {n} row", "{shown} of {n} rows", { shown: view.length })
              : tn(rows.length, "{n} row", "{n} rows")}
            {result.truncated && <span className="warn"> ({t("truncated")})</span>} · {fmtMs(result.elapsedMs)}
          </span>
        )}
      </div>
      <div className="grid-body">
      <div className="grid" ref={scroller} tabIndex={0} onKeyDown={onKey}>
        <div style={{ width: total, minWidth: "100%" }}>
          <div className="grid-head" style={{ width: total }}>
            <div className="gh num" style={{ width: NUM_W }} />
            {columns.map((c, i) => (
              <div
                key={i}
                className={`gh ${sort?.col === i ? "sorted" : ""}`}
                style={{ width: widths[i] }}
                onClick={() => toggleSort(i)}
                title={[c.typeName ? `${c.name} · ${c.typeName}` : c.name, p.columnNote?.(i)].filter(Boolean).join("\n")}
              >
                {/* Name first; the type follows when the column is wide enough for all of it, else it wraps out of sight. */}
                <span className="gh-main">
                  {p.keyColumns?.has(i) && <KeyRound size={11} className="ic-key" />}
                  {p.link?.(i) && (
                    <span className="fk-head" title={t("References {target}", { target: p.link(i)! })}>
                      <Link2 size={11} />
                    </span>
                  )}
                  <span className="gh-name">{c.name}</span>
                  {sort?.col === i && (sort.dir === 1 ? <ArrowUp size={12} className="gh-sort" /> : <ArrowDown size={12} className="gh-sort" />)}
                </span>
                {c.typeName && <span className="gh-type">{c.typeName.toLowerCase()}</span>}
                <span
                  className="gh-resize"
                  title={t("Drag to resize, double-click to fit")}
                  onPointerDown={(e) => startResize(e, i)}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    fitColumn(i);
                  }}
                />
              </div>
            ))}
          </div>
          <div style={{ height: virt.getTotalSize(), position: "relative" }}>
            {virt.getVirtualItems().map((vr) => {
              const ri = view[vr.index];
              const extra = p.rowClass?.(ri) ?? "";
              return (
                <div
                  key={vr.key}
                  className={`gr ${vr.index % 2 ? "odd" : ""} ${selRows.has(ri) ? "row-sel" : ""} ${extra} ${editing?.r === vr.index ? "has-editor" : ""}`}
                  style={{ transform: `translateY(${vr.start}px)`, width: total }}
                >
                  <div
                    className="gc num"
                    style={{ width: NUM_W }}
                    onMouseDown={(e) => e.button === 0 && pick(vr.index, sel?.c ?? 0, e)}
                    onContextMenu={(e) => onContextMenu(e, vr.index, sel?.c ?? 0)}
                  >
                    {extra.includes("row-new") ? "+" : (p.rowOffset ?? 0) + ri + 1}
                  </div>
                  {columns.map((col, ci) => {
                    if (editing && editing.r === vr.index && editing.c === ci) {
                      const kind = pickerKind(col.typeName);
                      return (
                        <div key={ci} className={`gc editing ${kind ? "picker" : ""}`} style={{ width: widths[ci] }}>
                          <input
                            autoFocus
                            type={kind === "date" ? "date" : kind === "time" ? "time" : kind === "datetime" ? "datetime-local" : "text"}
                            step={kind && kind !== "date" ? 1 : undefined}
                            value={editing.draft}
                            placeholder={p.isDefault?.(ri, ci) ? "DEFAULT" : ""}
                            ref={(el) => {
                              // Open the calendar right away for date/time columns.
                              if (el && kind && !el.dataset.opened) {
                                el.dataset.opened = "1";
                                try {
                                  el.showPicker();
                                } catch {
                                  /* needs a user gesture; the calendar icon still works */
                                }
                              }
                            }}
                            onChange={(e) => setEditing({ ...editing, draft: e.target.value, touched: true })}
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
                          {kind && (
                            <button
                              className="now-btn"
                              title={t("Now")}
                              onMouseDown={(e) => {
                                // Keep focus in the input so it doesn't blur-commit.
                                e.preventDefault();
                                setEditing({ ...editing, draft: nowFor(kind, col.typeName), touched: true });
                              }}
                            >
                              {t("now")}
                            </button>
                          )}
                        </div>
                      );
                    }
                    const isDef = p.isDefault?.(ri, ci);
                    const v = value(ri, ci);
                    const edited = edits?.has(editKey(ri, ci));
                    const json = typeof v === "string" && (v[0] === "{" || v[0] === "[");
                    const text = isDef || v === null ? "" : cellText(v);
                    // Values the cell cuts get a tooltip with (the start of) the whole text.
                    const cut = text.length * charW + (json ? 34 : 18) > widths[ci] || text.includes("\n");
                    return (
                      <div
                        key={ci}
                        className={`gc ${isDef ? "def" : cellClass(v)} ${edited ? "edited" : ""} ${sel?.r === vr.index && sel.c === ci ? "sel" : ""}`}
                        style={{ width: widths[ci] }}
                        title={cut ? (text.length > TIP_MAX ? `${text.slice(0, TIP_MAX)}…` : text) : undefined}
                        onMouseDown={(e) => e.button === 0 && pick(vr.index, ci, e)}
                        onDoubleClick={() => openCell(vr.index, ci)}
                        onContextMenu={(e) => onContextMenu(e, vr.index, ci)}
                      >
                        {json && <Braces size={11} className="json-ic" />}
                        {isDef ? "DEFAULT" : v === null ? "NULL" : String(v)}
                        {v !== null && !isDef && p.onFollow && p.link?.(ci) && (
                          <button
                            className="fk-go"
                            title={`${t("Go to {target}", { target: p.link(ci)! })} (Ctrl+B)`}
                            aria-label={t("Go to {target}", { target: p.link(ci)! })}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              p.onFollow!(ri, ci);
                            }}
                          >
                            <ArrowUpRight size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {panel && (
        <ValuePanel
          column={sel && view[sel.r] !== undefined ? columns[sel.c] : null}
          value={sel && view[sel.r] !== undefined ? (p.isDefault?.(view[sel.r], sel.c) ? null : value(view[sel.r], sel.c)) : null}
          isDefault={!!sel && view[sel.r] !== undefined && !!p.isDefault?.(view[sel.r], sel.c)}
          editable={!!sel && view[sel.r] !== undefined && canEdit(view[sel.r], sel.c)}
          onOpen={() => sel && view[sel.r] !== undefined && setValueEd({ row: view[sel.r], col: sel.c })}
          onCopy={(text) => copy(text, t("Copied cell"))}
          onClose={togglePanel}
        />
      )}
      </div>

      {valueEd && (
        <ValueEditor
          column={columns[valueEd.col].name}
          typeName={columns[valueEd.col].typeName}
          value={p.isDefault?.(valueEd.row, valueEd.col) ? null : value(valueEd.row, valueEd.col)}
          readOnly={!canEdit(valueEd.row, valueEd.col)}
          onApply={(v) => {
            const before = value(valueEd.row, valueEd.col);
            if (String(before) !== String(v)) p.onEdit!(valueEd.row, valueEd.col, v);
          }}
          onClose={() => {
            setValueEd(null);
            setTimeout(() => scroller.current?.focus(), 0);
          }}
        />
      )}
    </div>
  );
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
