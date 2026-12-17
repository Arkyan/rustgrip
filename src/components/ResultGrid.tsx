import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpRight,
  Braces,
  ChevronDown,
  CircleSlash,
  ClipboardCopy,
  ClipboardPaste,
  Columns3,
  Columns4,
  FileCode,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Link2,
  LoaderCircle,
  PanelRight,
  Pencil,
  Plus,
  Rows3,
  Search,
  Table2,
  TableProperties,
  TextSelect,
  Trash2,
} from "lucide-react";
import { openMenu, type MenuItem } from "./ContextMenu";
import { exportResult, type ResultFormat } from "../transfer";
import type { Cell, StatementResult } from "../api";
import { fromPickerValue, nowFor, pickerKind, toPickerValue } from "../cellTypes";
import { fmtMs } from "./ResultsPanel";
import { toast } from "./Toasts";
import { ValueEditor, looksLikeJson } from "./ValueEditor";
import { t, tn } from "../i18n";
import { editKey, type Edits } from "../rowEdits";
import { canvasMeasure, cellText, fitWidth, FIT_ROWS, initialWidths, scaleWidths } from "../gridWidths";
import { ValuePanel } from "./ValuePanel";
import { gridFontSize, gridRowHeight, useAppearance } from "../appearance";
import { FORMAT_LABEL, toCsv, toHtml, toInsert, toJson, toMarkdown, toTsv, toUpdate, type CopyFormat, type SqlTarget } from "../gridFormats";
import { isPasteKey, needsConfirm, parseClipboard, planPaste, type PastePlan } from "../gridPaste";
import { gridCommands, type GridCommand } from "../gridCommands";
import { GridFooter, useAggregates } from "./GridFooter";
import { RecordView, TransposedView } from "./RecordView";
import { confirmDialog } from "./Dialogs";
import "../gridTools.css";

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

/** A cell pasted into the grid: data row (rows past the result's are new rows) and column. */
export interface PastedCell {
  row: number;
  col: number;
  value: Cell;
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
  /** SQL statements copied or saved from the grid: dialect, table, key (UPDATEs need one). */
  sqlTarget?: SqlTarget;
  /** Pasted values, as pending edits. With `addRows`, that many new rows come first (only when
   *  `onAddRow` is given: rows can be added). Without it, cells go through `onEdit` one by one. */
  onPaste?: (cells: PastedCell[], addRows: number) => void;
  /** The result has more rows than loaded (the selection's aggregates say so).
   *  Default: the result was cut at the row cap. */
  partial?: boolean;
}

interface Editing {
  r: number; // view index
  c: number;
  draft: string;
  touched: boolean;
}

type Mode = "grid" | "record" | "transpose";

const ordered = (a: number, b: number): [number, number] => (a <= b ? [a, b] : [b, a]);

export function ResultGrid(p: Props) {
  const { result, edits } = p;
  const { columns, rows } = result;
  const [localSort, setLocalSort] = useState<Sort>(null);
  const sort = p.onSort ? (p.sort ?? null) : localSort;
  const [filter, setFilter] = useState("");
  // `sel.r` is a view index (position on screen); `selRows` holds data row indices.
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  const [selRows, setSelRows] = useState<Set<number>>(new Set());
  // Columns of the selection: a span, or null for whole rows (row numbers, Ctrl+A).
  const [colSpan, setColSpan] = useState<[number, number] | null>(null);
  const anchor = useRef<number | null>(null);
  const anchorCol = useRef<number | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [valueEd, setValueEd] = useState<{ row: number; col: number } | null>(null);
  const [mode, setMode] = useState<Mode>("grid");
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
  /** What a cell holds for copies and aggregates: DEFAULT cells are empty. */
  const isDefaultRef = useRef(p.isDefault);
  isDefaultRef.current = p.isDefault;
  const cellValue = useCallback(
    (r: number, c: number): Cell => {
      if (isDefaultRef.current?.(r, c)) return null;
      if (edits?.size) {
        const k = editKey(r, c);
        if (edits.has(k)) return edits.get(k)!;
      }
      return rows[r][c];
    },
    [rows, edits],
  );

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
    count: mode === "grid" ? view.length : 0,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowH,
    overscan: 20,
  });
  useEffect(() => virt.measure(), [rowH]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another font size: the columns keep their proportions, widths set by hand included.
  const fontSize = gridFontSize(look);
  const lastFontSize = useRef(fontSize);
  useEffect(() => {
    const ratio = fontSize / lastFontSize.current;
    lastFontSize.current = fontSize;
    if (ratio !== 1) setWidths((ws) => scaleWidths(ws, ratio));
  }, [fontSize]);

  const total = NUM_W + widths.reduce((a, b) => a + b, 0);

  const setRows = (next: Set<number>) => {
    setSelRows(next);
    p.onSelectionChange?.([...next]);
  };

  // Drop selected rows that no longer exist (after a reload or a removed new row).
  useEffect(() => {
    if ([...selRows].some((r) => r >= rows.length)) setRows(new Set([...selRows].filter((r) => r < rows.length)));
  }, [rows.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- selection -------------------------------------------------------------

  const allCols = useMemo(() => columns.map((_, i) => i), [columns]);
  const selCols = useMemo(() => (colSpan ? allCols.slice(colSpan[0], colSpan[1] + 1) : allCols), [colSpan, allCols]);
  const cellCount = selRows.size * selCols.length;
  const multi = cellCount > 1;
  /** Selected rows in the view's order. */
  const selInView = useMemo(() => (selRows.size ? view.filter((r) => selRows.has(r)) : []), [view, selRows]);
  const inCols = (c: number) => !colSpan || (c >= colSpan[0] && c <= colSpan[1]);

  /** Click on a cell or a row number (`whole`): plain, Shift (range) or Ctrl (toggle). */
  const pick = (vr: number, c: number, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, whole = false) => {
    const row = view[vr];
    setSel({ r: vr, c });
    if (e.shiftKey && anchor.current !== null) {
      const [a, b] = ordered(anchor.current, vr);
      setRows(new Set(view.slice(a, b + 1)));
      if (whole) setColSpan(null);
      else if (colSpan) setColSpan(ordered(anchorCol.current ?? c, c));
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selRows);
      if (next.has(row)) next.delete(row);
      else next.add(row);
      anchor.current = vr;
      setRows(next);
      if (whole) setColSpan(null);
      else if (colSpan) setColSpan([Math.min(colSpan[0], c), Math.max(colSpan[1], c)]);
    } else {
      anchor.current = vr;
      anchorCol.current = c;
      setRows(new Set([row]));
      setColSpan(whole ? null : [c, c]);
    }
  };

  /** Whole column(s): Ctrl+click on a header, Ctrl+Space. */
  const selectColumn = (c: number, extend: boolean) => {
    if (!view.length) return;
    setRows(new Set(view));
    setColSpan(extend && anchorCol.current !== null ? ordered(anchorCol.current, c) : [c, c]);
    if (!extend) anchorCol.current = c;
    anchor.current = 0;
    setSel({ r: sel?.r ?? 0, c });
  };

  const selectAll = () => {
    if (!view.length) return;
    setRows(new Set(view));
    setColSpan(null);
    anchor.current = 0;
    if (!sel) setSel({ r: 0, c: 0 });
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

  /** `done` is the (translated) toast shown once copied; `html`: also put it as rich text. */
  const copy = async (text: string, done: string, html?: string) => {
    try {
      if (html && typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([text], { type: "text/plain" }), "text/html": new Blob([html], { type: "text/html" }) })]);
      } else await navigator.clipboard.writeText(text);
      toast.success(done);
    } catch {
      toast.error(t("Clipboard unavailable"));
    }
  };

  const select = (r: number, c: number) => {
    setSel({ r, c });
    anchor.current = r;
    anchorCol.current = c;
    setColSpan([c, c]);
    if (view[r] !== undefined) setRows(new Set([view[r]]));
    if (mode === "grid") virt.scrollToIndex(r);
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
    if (row === undefined || !canEdit(row, c) || mode === "transpose") return;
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

  // ---- copy as -----------------------------------------------------------------

  const target: SqlTarget = p.sqlTarget ?? { kind: null, table: null };
  /** UPDATEs need the key, and only make sense where the grid can be edited. */
  const canUpdate = !!p.onEdit && !!target.table && !!target.key?.length;

  /** Rows and columns copied: the selected cells, or every row shown. A single cell selected
   *  copies its whole row. */
  const scopeOf = (all: boolean) => {
    const rowIdx = all || !selInView.length ? view : selInView;
    const cols = all || !multi ? allCols : selCols;
    return { rowIdx, cols };
  };

  /** `leftOut`: binary values not loaded in full, kept out of UPDATEs. */
  const formatted = (format: CopyFormat, all: boolean): { text: string; rows: number; leftOut?: number } | null => {
    const { rowIdx, cols } = scopeOf(all);
    const gridCols = cols.map((c) => columns[c]);
    const sub: SqlTarget = { ...target, columns: target.columns ? cols.map((c) => target.columns![c]) : null };
    const cells = () => rowIdx.map((r) => cols.map((c) => cellValue(r, c)));
    switch (format) {
      case "tsv":
        return { text: toTsv(gridCols, cells()), rows: rowIdx.length };
      case "csv":
        return { text: toCsv(gridCols, cells()), rows: rowIdx.length };
      case "insert":
        return { text: toInsert(gridCols, cells(), sub), rows: rowIdx.length };
      case "json":
        return { text: toJson(gridCols, cells()), rows: rowIdx.length };
      case "markdown":
        return { text: toMarkdown(gridCols, cells()), rows: rowIdx.length };
      case "html":
        return { text: toHtml(gridCols, cells()), rows: rowIdx.length };
      case "update": {
        if (!canUpdate) return null;
        const names = target.columns ?? columns.map((c) => c.name);
        const keyIdx = target.key!.map((k) => names.indexOf(k));
        // Rows not saved yet (new rows) have no key as read: they are left out.
        const upd = rowIdx.map((r) => ({ values: cols.map((c) => cellValue(r, c)), key: keyIdx.map((i) => (i >= 0 ? rows[r][i] : null)) }));
        const out = toUpdate(gridCols, upd, sub);
        return out && { text: out.statements.join("\n"), rows: out.statements.length, leftOut: out.leftOut };
      }
    }
  };

  const copyAs = (format: CopyFormat, all = false) => {
    const out = formatted(format, all);
    if (!out) {
      toast.info(t("UPDATE statements need a result that can be edited, with a key"));
      return;
    }
    if (!out.text && out.leftOut) {
      toast.error(t("Nothing to copy: the binary values to set aren't loaded in full in the grid, an UPDATE would cut them"));
      return;
    }
    if (!out.text) {
      toast.info(t("Nothing to copy"));
      return;
    }
    if (out.leftOut)
      toast.info(
        tn(
          out.leftOut,
          "{n} binary value isn't loaded in full: left out of the UPDATE",
          "{n} binary values aren't loaded in full: left out of the UPDATE",
        ),
      );
    copy(out.text, tn(out.rows, "Copied {n} row ({format})", "Copied {n} rows ({format})", { format: FORMAT_LABEL[format] }), format === "html" ? out.text : undefined);
  };

  const copyMenu = (all: boolean): MenuItem[] =>
    (["tsv", "csv", "insert", "update", "json", "markdown", "html"] as CopyFormat[])
      .filter((f) => f !== "update" || canUpdate)
      .map((f) => ({
        label: FORMAT_LABEL[f],
        icon: f === "insert" || f === "update" ? <FileCode size={13} /> : f === "json" ? <Braces size={13} /> : f === "tsv" || f === "csv" ? <Rows3 size={13} /> : <FileText size={13} />,
        run: () => copyAs(f, all),
      }));

  /** Copy-as menu under the toolbar button, or at the selected cell (Ctrl+Alt+C). */
  const openCopyMenu = (x: number, y: number) => openMenu({ clientX: x, clientY: y, preventDefault: () => {} }, copyMenu(!multi));

  // ---- paste -------------------------------------------------------------------

  const canPaste = !!p.onEdit && (!!p.editable || !!p.onPaste);

  const paste = async (text: string) => {
    if (!canPaste) {
      if (p.onReadOnly && sel && view[sel.r] !== undefined) p.onReadOnly(view[sel.r], sel.c);
      else toast.info(t("This result is read-only"));
      return;
    }
    const data = parseClipboard(text);
    if (!data.length) return;
    const start = sel && view[sel.r] !== undefined ? sel : { r: 0, c: 0 };
    const plan = planPaste(data, {
      start,
      view,
      columns: columns.map((c) => c.name),
      rowCount: rows.length,
      addRows: !!p.onAddRow,
      editable: (r, c) => !!p.editable?.(r, c),
      selection: multi ? { rows: selInView, cols: selCols } : undefined,
    });
    if (!plan.cells.length) {
      toast.info(plan.readOnly ? t("Nothing pasted: those cells can't be edited") : t("Nothing to paste"));
      return;
    }
    if (needsConfirm(plan, start, columns.length) && !(await confirmPaste(plan, start.c))) return;
    if (p.onPaste) p.onPaste(plan.cells, plan.newRows);
    else for (const cell of plan.cells) p.onEdit!(cell.row, cell.col, cell.value);
    const rowsTouched = new Set(plan.cells.map((c) => c.row)).size;
    toast.success(
      plan.newRows
        ? tn(plan.newRows, "Pasted {cells} values ({n} new row): Ctrl+S saves them", "Pasted {cells} values ({n} new rows): Ctrl+S saves them", { cells: plan.cells.length })
        : tn(rowsTouched, "Pasted {cells} values into {n} row: Ctrl+S saves them", "Pasted {cells} values into {n} rows: Ctrl+S saves them", { cells: plan.cells.length }),
    );
  };

  const confirmPaste = (plan: PastePlan, c0: number) => {
    const shown = plan.cells.filter((c) => c.row === plan.cells[0].row);
    return confirmDialog({
      title: t("Paste {n} values?", { n: plan.cells.length }),
      confirmLabel: t("Paste"),
      message: (
        <div className="paste-preview">
          <p>
            {tn(plan.height, "{n} row", "{n} rows")} × {tn(plan.width, "{n} column", "{n} columns")}
            {plan.header && ` · ${t("first line skipped: it names the columns")}`}
          </p>
          <ul>
            {plan.newRows > 0 && <li>{tn(plan.newRows, "{n} new row is added", "{n} new rows are added")}</li>}
            {plan.outside > 0 && <li className="warn">{tn(plan.outside, "{n} value is past the last column: skipped", "{n} values are past the last column: skipped")}</li>}
            {plan.dropped > 0 && <li className="warn">{tn(plan.dropped, "{n} row is past the last row: skipped", "{n} rows are past the last row: skipped")}</li>}
            {plan.readOnly > 0 && <li className="warn">{tn(plan.readOnly, "{n} value falls on a read-only cell: skipped", "{n} values fall on read-only cells: skipped")}</li>}
            {c0 === 0 && plan.width !== columns.length && <li className="warn">{t("The rows have {n} values, the grid {total} columns", { n: plan.width, total: columns.length })}</li>}
          </ul>
          <table>
            <tbody>
              {shown.slice(0, 8).map((c) => (
                <tr key={c.col}>
                  <th>{columns[c.col].name}</th>
                  <td className={c.value === null ? "null" : ""}>{c.value === null ? "NULL" : String(c.value).slice(0, 80)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">{t("The values become pending changes: review them, then Ctrl+S saves them.")}</p>
        </div>
      ),
    });
  };

  const pasteFromClipboard = async () => {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      toast.error(t("Clipboard unavailable"));
      return;
    }
    paste(text);
  };

  // ---- views -------------------------------------------------------------------

  const switchMode = (m: Mode) => {
    const next = mode === m ? "grid" : m;
    if (editing) commit();
    if (!sel && view.length && next !== "grid") setSel({ r: 0, c: 0 });
    setMode(next);
    if (next === "grid" && sel) setTimeout(() => virt.scrollToIndex(sel.r), 0);
    setTimeout(() => scroller.current?.focus(), 0);
  };

  // Command palette: this grid, when it was focused last.
  const commandRef = useRef<(c: GridCommand) => void>(() => {});
  commandRef.current = (c) => {
    if (c.kind === "view") switchMode(c.mode);
    else if (c.kind === "copy") copyAs(c.format, !multi);
    else if (c.kind === "paste") pasteFromClipboard();
    else selectAll();
    scroller.current?.focus();
  };
  const registration = useMemo(() => ({ el: () => scroller.current, run: (c: GridCommand) => commandRef.current(c) }), []);
  useEffect(() => () => gridCommands.remove(registration), [registration]);

  // ---- keyboard ------------------------------------------------------------------

  const onKey = (e: React.KeyboardEvent) => {
    if (editing) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (e.altKey && e.key === "Insert" && p.onAddRow) {
      e.preventDefault();
      p.onAddRow();
      return;
    }
    // Ctrl+Alt+R: record view, Ctrl+Alt+T: transposed (again: back to the grid).
    if (mod && e.altKey && (key === "r" || key === "t")) {
      e.preventDefault();
      // Not Ctrl+T (new console) for the app.
      e.stopPropagation();
      switchMode(key === "r" ? "record" : "transpose");
      return;
    }
    if (mod && !e.altKey && key === "a") {
      e.preventDefault();
      selectAll();
      return;
    }
    // Ctrl/Cmd+V: read the clipboard here. Cancelling the key also cancels the `paste` event
    // where it would fire (WebView2), so the values are pasted once.
    if (isPasteKey(e, e.target as HTMLElement)) {
      e.preventDefault();
      pasteFromClipboard();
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
    if (mod && e.altKey && key === "c") {
      e.preventDefault();
      const cell = scroller.current?.querySelector(".gc.sel")?.getBoundingClientRect();
      const box = scroller.current!.getBoundingClientRect();
      openCopyMenu(cell ? cell.left : box.left + 40, cell ? cell.bottom + 2 : box.top + 40);
      return;
    }
    // Ctrl+Space: the column, Shift+Space: the rows (as in a spreadsheet).
    if (e.key === " " && (mod || e.shiftKey) && mode === "grid") {
      e.preventDefault();
      if (mod) selectColumn(sel.c, e.shiftKey);
      else {
        if (!selRows.has(row)) setRows(new Set([row]));
        setColSpan(null);
      }
      return;
    }
    if (p.onReadOnly && !canEdit(row, sel.c) && (e.key === "Delete" || (e.key.length === 1 && !mod && !e.altKey) || (mod && e.altKey && key === "n"))) {
      p.onReadOnly(row, sel.c);
      return;
    }
    if (mod && key === "c") {
      e.preventDefault();
      // Several cells: TSV without the header, ready to paste in a spreadsheet (or back here).
      if (multi) {
        const { rowIdx, cols } = scopeOf(false);
        copy(toTsv(cols.map((c) => columns[c]), rowIdx.map((r) => cols.map((c) => cellValue(r, c))), false), tn(cellCount, "Copied {n} cell", "Copied {n} cells"));
      } else copy(fmtCopy(value(row, sel.c)), t("Copied cell"));
      return;
    }
    // Ctrl+Alt+N (DataGrip) sets NULL.
    if (mod && e.altKey && key === "n" && canEdit(row, sel.c)) {
      e.preventDefault();
      p.onEdit!(row, sel.c, null);
      return;
    }
    // Ctrl+B / F4 follows a relation, like in DataGrip.
    if (((mod && key === "b") || e.key === "F4") && p.onFollow && p.link?.(sel.c)) {
      e.preventDefault();
      p.onFollow(row, sel.c);
      return;
    }
    if (e.key === "Enter" && e.shiftKey) {
      e.preventDefault();
      setValueEd({ row, col: sel.c });
      return;
    }
    if (mode === "transpose" && (e.key === "Enter" || e.key === "F2")) {
      e.preventDefault();
      switchMode("record");
      return;
    }
    if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      openCell(sel.r, sel.c);
      return;
    }
    // Typing a character starts editing with it, like a spreadsheet.
    if (e.key.length === 1 && !mod && !e.altKey && canEdit(row, sel.c) && mode !== "transpose") {
      e.preventDefault();
      beginEdit(sel.r, sel.c, e.key);
      return;
    }
    if (mode !== "grid") {
      // Record view: up / down go through the fields, PageUp / PageDown through the rows.
      // Transposed: the rows are across.
      const rec = mode === "record";
      const moves: Record<string, [number, number]> = rec
        ? { ArrowUp: [0, -1], ArrowDown: [0, 1], Tab: [0, e.shiftKey ? -1 : 1], PageUp: [-1, 0], PageDown: [1, 0] }
        : { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], Tab: [e.shiftKey ? -1 : 1, 0] };
      const m = moves[e.key];
      if (m) {
        e.preventDefault();
        select(clamp(sel.r + m[0], 0, view.length - 1), clamp(sel.c + m[1], 0, columns.length - 1));
        if (!rec) scroller.current?.querySelector(".tr-cell.sel")?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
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
      } else if (e.shiftKey && e.key !== "Tab") {
        // Shift+Left/Right extends the columns.
        setSel({ r, c });
        if (!selRows.has(row)) setRows(new Set([row]));
        setColSpan(ordered(anchorCol.current ?? sel.c, c));
      } else select(r, c);
    }
  };

  const tsvRows = (rowIdx: number[]) => toTsv(columns, rowIdx.map((i) => columns.map((_, c) => cellValue(i, c))), false);

  const onContextMenu = (e: React.MouseEvent, vr: number, c: number, whole = false) => {
    const row = view[vr];
    // Right-clicking inside the selection keeps it.
    if (!selRows.has(row) || (!whole && !inCols(c))) pick(vr, c, { shiftKey: false, ctrlKey: false, metaKey: false }, whole);
    else setSel({ r: vr, c });
    const editableCell = canEdit(row, c);
    const rowsSel = targetRows(row);
    const n = rowsSel.length;
    const extra = p.menuExtra?.(row, c) ?? [];
    const several = selRows.has(row) && multi && (whole || inCols(c));
    openMenu(e, [
      ...extra.map((x, i) => ({ ...x, icon: <Link2 size={13} />, hint: i === 0 && p.link?.(c) ? "Ctrl+B" : undefined })),
      "-",
      { label: editableCell ? t("Open in editor") : t("View value"), hint: "Shift+Enter", icon: <Braces size={13} />, run: () => setValueEd({ row, col: c }) },
      editableCell && mode !== "transpose" && { label: t("Edit cell"), hint: "Enter", icon: <Pencil size={13} />, run: () => beginEdit(vr, c) },
      editableCell && { label: t("Set NULL"), hint: "Ctrl+Alt+N", icon: <CircleSlash size={13} />, run: () => p.onEdit!(row, c, null) },
      "-",
      several
        ? {
            label: tn(cellCount, "Copy {n} cell", "Copy {n} cells"),
            hint: "Ctrl+C",
            icon: <ClipboardCopy size={13} />,
            run: () => {
              const { rowIdx, cols } = scopeOf(false);
              copy(toTsv(cols.map((x) => columns[x]), rowIdx.map((r) => cols.map((x) => cellValue(r, x))), false), tn(cellCount, "Copied {n} cell", "Copied {n} cells"));
            },
          }
        : { label: t("Copy value"), hint: "Ctrl+C", icon: <ClipboardCopy size={13} />, run: () => copy(fmtCopy(value(row, c)), t("Copied cell")) },
      { label: tn(n, "Copy row (TSV)", "Copy {n} rows (TSV)"), icon: <Rows3 size={13} />, run: () => copy(tsvRows(view.filter((r) => rowsSel.includes(r))), tn(n, "Copied row", "Copied {n} rows")) },
      { label: t("Copy as"), icon: <FileCode size={13} />, items: copyMenu(false) },
      { label: t("Copy column name"), icon: <Columns3 size={13} />, run: () => copy(columns[c].name, t("Copied column name")) },
      canPaste && { label: t("Paste"), hint: "Ctrl+V", icon: <ClipboardPaste size={13} />, run: () => pasteFromClipboard() },
      "-",
      mode === "grid" && { label: t("Select column"), hint: "Ctrl+Space", icon: <TextSelect size={13} />, run: () => selectColumn(c, false) },
      { label: mode === "record" ? t("Back to the grid") : t("Record view"), hint: "Ctrl+Alt+R", icon: <TableProperties size={13} />, run: () => switchMode("record") },
      "-",
      p.onAddRow && { label: t("Add row"), hint: "Alt+Insert", icon: <Plus size={13} />, run: () => p.onAddRow!() },
      p.onDeleteRows && { label: tn(n, "Delete row", "Delete {n} rows"), hint: "Delete", icon: <Trash2 size={13} />, danger: true, run: () => p.onDeleteRows!(rowsSel) },
    ]);
  };

  // ---- aggregates -----------------------------------------------------------------

  const types = useMemo(() => columns.map((c) => c.typeName), [columns]);
  const aggCols = selCols;
  const aggTypes = useMemo(() => aggCols.map((c) => types[c]), [aggCols, types]);
  const { agg, busy } = useAggregates(multi ? selInView : null, aggCols, cellValue, aggTypes);
  const partial = p.partial ?? (result.truncated || result.cursor != null);

  // ---- render ---------------------------------------------------------------------

  const editorInput = (vr: number, ci: number, enterMove: [number, number], tabMove: (back: boolean) => [number, number]) => {
    if (!editing || editing.r !== vr || editing.c !== ci) return null;
    const col = columns[ci];
    const ri = view[vr];
    const kind = pickerKind(col.typeName);
    return (
      <div className={`gc editing ${kind ? "picker" : ""}`} style={mode === "grid" ? { width: widths[ci] } : undefined}>
        <input
          autoFocus
          type={kind === "date" ? "date" : kind === "time" ? "time" : kind === "datetime" ? "datetime-local" : "text"}
          step={kind && kind !== "date" ? 1 : undefined}
          value={editing.draft}
          placeholder={p.isDefault?.(ri, ci) ? "DEFAULT" : ""}
          aria-label={col.name}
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
              commit(enterMove);
            } else if (e.key === "Tab") {
              e.preventDefault();
              commit(tabMove(e.shiftKey));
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
  };

  const rowLabel = (ri: number) => ((p.rowClass?.(ri) ?? "").includes("row-new") ? "+" : String((p.rowOffset ?? 0) + ri + 1));
  const recordAt = sel && view[sel.r] !== undefined ? sel.r : view.length ? 0 : -1;

  const saveItems: [ResultFormat, string, React.ReactNode][] = [
    ["csv", "CSV", <Rows3 size={13} />],
    ["csvSafe", t("CSV (safe for Excel)"), <Rows3 size={13} />],
    ["xlsx", "Excel (.xlsx)", <FileSpreadsheet size={13} />],
    ["json", "JSON", <Braces size={13} />],
    ["sql", "SQL INSERT", <FileCode size={13} />],
    ["markdown", "Markdown", <FileText size={13} />],
    ["html", "HTML", <FileText size={13} />],
  ];

  return (
    <div className="grid-wrap">
      <div className="grid-toolbar">
        <div className="search small-search">
          <Search size={13} />
          <input placeholder={t("Search in page")} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <button
          className="btn btn-ghost"
          title={`${multi ? t("Copy the selected cells as…") : t("Copy every row shown as…")} (Ctrl+Alt+C)`}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            openCopyMenu(r.left, r.bottom + 4);
          }}
        >
          <ClipboardCopy size={13} /> {t("Copy as")} <ChevronDown size={12} />
        </button>
        {(p.exportable ?? !p.onEdit) && (
          <button
            className="btn btn-ghost"
            title={t("Save the result to a file")}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              openMenu(
                { clientX: r.left, clientY: r.bottom + 4, preventDefault: () => {} },
                saveItems.map(([f, label, icon]) => ({ label: t("Save as {format}…", { format: label }), icon, run: () => exportResult(result, f, target) })),
              );
            }}
          >
            <ArrowDownToLine size={13} /> {t("Save")}
          </button>
        )}
        <div className="segmented grid-modes" role="group" aria-label={t("Layout")}>
          <button className={mode === "grid" ? "on" : ""} onClick={() => switchMode("grid")} aria-pressed={mode === "grid"} title={t("Grid")} aria-label={t("Grid")}>
            <Table2 size={13} />
          </button>
          <button
            className={mode === "record" ? "on" : ""}
            onClick={() => switchMode("record")}
            aria-pressed={mode === "record"}
            title={`${t("Record view: the selected row as a form")} (Ctrl+Alt+R)`}
            aria-label={t("Record view")}
          >
            <TableProperties size={13} />
          </button>
          <button
            className={mode === "transpose" ? "on" : ""}
            onClick={() => switchMode("transpose")}
            aria-pressed={mode === "transpose"}
            title={`${t("Transposed: rows as columns")} (Ctrl+Alt+T)`}
            aria-label={t("Transposed")}
          >
            <Columns4 size={13} />
          </button>
        </div>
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
      <div
        className={`grid ${mode !== "grid" ? `grid-${mode}` : ""}`}
        ref={scroller}
        tabIndex={0}
        onKeyDown={onKey}
        onFocus={() => gridCommands.focus(registration)}
        // Paste from elsewhere than the keyboard (the window's Edit menu): Ctrl/Cmd+V is `onKey`'s.
        onPaste={(e) => {
          if (editing || (e.target as HTMLElement).closest("input, textarea")) return;
          e.preventDefault();
          paste(e.clipboardData.getData("text/plain"));
        }}
      >
        {mode === "record" && recordAt >= 0 ? (
          <RecordView
            columns={columns}
            value={value}
            isDefault={p.isDefault}
            edited={(r, c) => !!edits?.has(editKey(r, c))}
            keyColumns={p.keyColumns}
            row={view[recordAt]}
            at={recordAt}
            count={view.length}
            label={rowLabel(view[recordAt])}
            rowClass={p.rowClass?.(view[recordAt]) ?? ""}
            selCol={sel ? sel.c : null}
            editor={(c) => editorInput(recordAt, c, [0, 1], (back) => [0, back ? -1 : 1])}
            onSelect={(c) => select(recordAt, c)}
            onOpen={(c) => openCell(recordAt, c)}
            onMove={(d) => select(clamp(recordAt + d, 0, view.length - 1), sel?.c ?? 0)}
          />
        ) : mode === "transpose" ? (
          <TransposedView
            columns={columns}
            value={value}
            isDefault={p.isDefault}
            edited={(r, c) => !!edits?.has(editKey(r, c))}
            keyColumns={p.keyColumns}
            view={view}
            rowLabel={(ri) => rowLabel(ri)}
            rowClass={(ri) => p.rowClass?.(ri) ?? ""}
            sel={sel}
            scroller={scroller}
            onSelect={(at, c) => select(at, c)}
            onOpen={(at, c) => {
              select(at, c);
              setMode("record");
            }}
          />
        ) : (
        <div style={{ width: total, minWidth: "100%" }}>
          <div className="grid-head" style={{ width: total }}>
            <div className="gh num" style={{ width: NUM_W }} onClick={selectAll} title={`${t("Select all")} (Ctrl+A)`} />
            {columns.map((c, i) => (
              <div
                key={i}
                className={`gh ${sort?.col === i ? "sorted" : ""} ${colSpan && selRows.size === view.length && view.length > 0 && inCols(i) ? "col-sel" : ""}`}
                style={{ width: widths[i] }}
                onClick={(e) => (e.ctrlKey || e.metaKey ? selectColumn(i, e.shiftKey) : toggleSort(i))}
                title={[c.typeName ? `${c.name} · ${c.typeName}` : c.name, p.columnNote?.(i), t("Ctrl+click: select the column")].filter(Boolean).join("\n")}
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
              const rowSel = selRows.has(ri);
              return (
                <div
                  key={vr.key}
                  className={`gr ${vr.index % 2 ? "odd" : ""} ${rowSel ? "row-sel" : ""} ${extra} ${editing?.r === vr.index ? "has-editor" : ""}`}
                  style={{ transform: `translateY(${vr.start}px)`, width: total }}
                >
                  <div
                    className="gc num"
                    style={{ width: NUM_W }}
                    onMouseDown={(e) => e.button === 0 && pick(vr.index, sel?.c ?? 0, e, true)}
                    onContextMenu={(e) => onContextMenu(e, vr.index, sel?.c ?? 0, true)}
                  >
                    {extra.includes("row-new") ? "+" : (p.rowOffset ?? 0) + ri + 1}
                  </div>
                  {columns.map((_col, ci) => {
                    const ed = editorInput(vr.index, ci, [1, 0], (back) => [0, back ? -1 : 1]);
                    if (ed) return <Fragment key={ci}>{ed}</Fragment>;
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
                        className={`gc ${isDef ? "def" : cellClass(v)} ${edited ? "edited" : ""} ${sel?.r === vr.index && sel.c === ci ? "sel" : ""} ${multi && rowSel && inCols(ci) ? "in-sel" : ""}`}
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
        )}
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

      <GridFooter agg={multi ? agg : null} busy={multi && busy} partial={partial} onCopy={(text, what) => copy(text, t("Copied {what}", { what }))} />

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
