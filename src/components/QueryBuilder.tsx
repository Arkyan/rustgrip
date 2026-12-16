import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Asterisk,
  Check,
  ClipboardCopy,
  Columns3,
  Eye,
  KeyRound,
  Link2,
  ListFilter,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  Search,
  Square,
  SquareTerminal,
  Table,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { api, errorMessage, type DbKind, type GraphTable, type SchemaGraph } from "../api";
import type { ConsoleTab, RunState } from "../App";
import {
  addTable,
  AGGREGATES,
  buildSql,
  emptyQuery,
  JOIN_TYPES,
  move,
  newColumn,
  newCondition,
  OPERATORS,
  qbId,
  removeTable,
  toggleColumn,
  type Aggregate,
  type ColRef,
  type JoinType,
  type Operator,
  type QbJoin,
  type QbQuery,
  type QbTable,
  type SortDir,
} from "../queryBuilder";
import { ResultsPanel } from "./ResultsPanel";
import type { Paging } from "../paging";
import { openMenu } from "./ContextMenu";
import { toast } from "./Toasts";
import { t } from "../i18n";

const W = 220;
const HEAD = 32;
const ROW = 22;
const EXPR = "\u0002expr";

interface Props {
  tab: ConsoleTab;
  kind: DbKind;
  connected: boolean;
  run?: RunState;
  onEnsureConnected: () => Promise<unknown>;
  onChange: (query: QbQuery, sql: string) => void;
  onRun: (sql: string) => void;
  onCancel: () => void;
  paging?: Paging;
  onOpenConsole: (sql: string) => void;
  onOpenTable: (table: string) => void;
}

const refKey = (r?: ColRef) => (r ? `${r.alias}\u0001${r.column}` : "");
const parseRef = (k: string): ColRef | undefined => {
  const [alias, column] = k.split("\u0001");
  return column === undefined ? undefined : { alias, column };
};
const sameRef = (a?: ColRef, b?: ColRef) => !!a && !!b && a.alias === b.alias && a.column === b.column;

const JOIN_LABEL: Record<JoinType, string> = { INNER: "Inner join: matching rows only", LEFT: "Left join: all rows of the left table", RIGHT: "Right join: all rows of the right table", FULL: "Full join: all rows of both" };
const JOIN_SHORT: Record<JoinType, string> = { INNER: "=", LEFT: "⟕", RIGHT: "⟖", FULL: "⟗" };

export function QueryBuilder(p: Props) {
  const connId = p.tab.connId!;
  const ns = p.tab.namespace ?? "";
  const [q, setQ] = useState<QbQuery>(() => p.tab.query ?? emptyQuery());
  const [graph, setGraph] = useState<SchemaGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<"columns" | "conditions" | "results">("columns");
  const [search, setSearch] = useState("");
  const [link, setLink] = useState<{ from: ColRef; x: number; y: number } | null>(null);
  const [ghost, setGhost] = useState<{ table: string; x: number; y: number } | null>(null);
  const [bottom, setBottom] = useState(() => readBottom());
  const canvas = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);

  const built = useMemo(() => buildSql(p.kind, q), [p.kind, q]);

  // Persist into the tab (debounced: dragging a card changes the query on every frame).
  const onChange = useRef(p.onChange);
  onChange.current = p.onChange;
  useEffect(() => {
    const t = setTimeout(() => onChange.current(q, built.sql), 300);
    return () => clearTimeout(t);
  }, [q, built.sql]);

  const load = useCallback(async () => {
    setError(null);
    try {
      setGraph(await api.schemaGraph(connId, ns));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [connId, ns]);

  useEffect(() => {
    if (p.connected) load();
    else p.onEnsureConnected();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.connected, load]);

  const tableInfo = useCallback((name: string): GraphTable | undefined => graph?.tables.find((t) => t.name === name), [graph]);

  const run = () => {
    if (!built.sql || p.run?.running) return;
    setPanel("results");
    p.onRun(built.sql);
  };
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        runRef.current();
      }
    };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  }, []);

  // ---- canvas ----

  const cardHeight = (t: QbTable) => HEAD + (colsOf(t).length + 1) * ROW + 6;

  /** First place, in reading order, where a new card doesn't overlap the others. */
  const freeSpot = (table: string): { x: number; y: number } => {
    const gap = 40;
    const lanes = Math.max(1, Math.floor(((canvas.current?.clientWidth ?? 900) - 30) / (W + 70)));
    const h = HEAD + ((tableInfo(table)?.columns.length ?? 4) + 1) * ROW + 6;
    const free = (x: number, y: number) =>
      q.tables.every((t) => x + W + gap <= t.x || t.x + W + gap <= x || y + h + gap <= t.y || t.y + cardHeight(t) + gap <= y);
    for (let y = 30; y < 20000; y += 20) for (let i = 0; i < lanes; i++) if (free(30 + i * (W + 70), y)) return { x: 30 + i * (W + 70), y };
    return { x: 30, y: 30 };
  };

  const add = (table: string, at = freeSpot(table)) => setQ((cur) => addTable(cur, table, graph?.foreignKeys ?? [], at));

  const toWorld = (cx: number, cy: number) => {
    const el = canvas.current!;
    const r = el.getBoundingClientRect();
    return { x: cx - r.left + el.scrollLeft, y: cy - r.top + el.scrollTop };
  };

  const pointerDrag = (e: React.PointerEvent, move: (ev: PointerEvent) => void, end: (ev: PointerEvent) => void) => {
    e.preventDefault();
    const onMove = (ev: PointerEvent) => move(ev);
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      end(ev);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  /** Table list item: click adds it, dragging drops it where the pointer is. */
  const listDrag = (e: React.PointerEvent, table: string) => {
    if (e.button !== 0) return;
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    pointerDrag(
      e,
      (ev) => {
        if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        moved = true;
        setGhost({ table, x: ev.clientX, y: ev.clientY });
      },
      (ev) => {
        setGhost(null);
        if (!moved) return add(table);
        const r = canvas.current?.getBoundingClientRect();
        if (r && ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
          const w = toWorld(ev.clientX, ev.clientY);
          add(table, { x: Math.max(0, w.x - 40), y: Math.max(0, w.y - 14) });
        }
      },
    );
  };

  const cardDrag = (e: React.PointerEvent, alias: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    let lx = e.clientX;
    let ly = e.clientY;
    pointerDrag(
      e,
      (ev) => {
        const dx = ev.clientX - lx;
        const dy = ev.clientY - ly;
        lx = ev.clientX;
        ly = ev.clientY;
        setQ((cur) => ({ ...cur, tables: cur.tables.map((t) => (t.alias === alias ? { ...t, x: Math.max(0, t.x + dx), y: Math.max(0, t.y + dy) } : t)) }));
      },
      () => {},
    );
  };

  /** Drag a column's dot onto another table's column to join them. */
  const linkStart = (e: React.PointerEvent, from: ColRef) => {
    e.stopPropagation();
    setLink({ from, ...toWorld(e.clientX, e.clientY) });
    pointerDrag(
      e,
      (ev) => setLink((l) => l && { ...l, ...toWorld(ev.clientX, ev.clientY) }),
      (ev) => {
        setLink(null);
        const target = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-qcol]");
        const to = target && parseRef(target.dataset.qcol!);
        if (!to || sameRef(to, from) || to.column === "*") return;
        setQ((cur) => ({ ...cur, joins: [...cur.joins, { id: qbId("j"), left: from, right: to, type: "INNER" }] }));
      },
    );
  };

  const colsOf = (t: QbTable) => tableInfo(t.table)?.columns ?? [];
  const fkCols = useMemo(() => new Set((graph?.foreignKeys ?? []).flatMap((f) => f.columns.map((c) => `${f.table}.${c}`))), [graph]);

  const anchor = (r: ColRef, side: "l" | "r") => {
    const t = q.tables.find((x) => x.alias === r.alias);
    if (!t) return null;
    const idx = colsOf(t).findIndex((c) => c.name === r.column);
    // Row 0 is "* (all columns)".
    const y = t.y + HEAD + (idx < 0 ? 0 : (idx + 1) * ROW) + ROW / 2;
    return { x: t.x + (side === "r" ? W : 0), y };
  };

  const joinGeometry = (j: QbJoin) => {
    const a = q.tables.find((t) => t.alias === j.left.alias);
    const b = q.tables.find((t) => t.alias === j.right.alias);
    if (!a || !b) return null;
    if (a.alias === b.alias) {
      const s = anchor(j.left, "r")!;
      const t = anchor(j.right, "r")!;
      return { d: `M ${s.x} ${s.y} C ${s.x + 60} ${s.y}, ${t.x + 60} ${t.y}, ${t.x} ${t.y}`, mx: s.x + 45, my: (s.y + t.y) / 2 };
    }
    const leftFirst = a.x <= b.x;
    const s = anchor(j.left, leftFirst ? "r" : "l")!;
    const t = anchor(j.right, leftFirst ? "l" : "r")!;
    const k = leftFirst ? 1 : -1;
    const d = Math.max(40, Math.abs(t.x - s.x) / 2);
    return { d: `M ${s.x} ${s.y} C ${s.x + k * d} ${s.y}, ${t.x - k * d} ${t.y}, ${t.x} ${t.y}`, mx: (s.x + t.x) / 2, my: (s.y + t.y) / 2 };
  };

  const joinMenu = (e: React.MouseEvent, j: QbJoin) =>
    openMenu(e, [
      ...JOIN_TYPES.map((type) => ({
        label: t(JOIN_LABEL[type]),
        icon: j.type === type ? <Check size={13} /> : <span style={{ width: 13 }} />,
        run: () => setQ((cur) => ({ ...cur, joins: cur.joins.map((x) => (x.id === j.id ? { ...x, type } : x)) })),
      })),
      "-",
      {
        label: t("Swap sides"),
        run: () => setQ((cur) => ({ ...cur, joins: cur.joins.map((x) => (x.id === j.id ? { ...x, left: x.right, right: x.left } : x)) })),
      },
      { label: t("Delete join"), icon: <Trash2 size={13} />, danger: true, run: () => setQ((cur) => ({ ...cur, joins: cur.joins.filter((x) => x.id !== j.id) })) },
    ]);

  const world = useMemo(() => {
    let w = 600;
    let h = 400;
    for (const t of q.tables) {
      w = Math.max(w, t.x + W + 200);
      h = Math.max(h, t.y + HEAD + (colsOf(t).length + 1) * ROW + 200);
    }
    return { w, h };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.tables, graph]);

  // ---- grids ----

  const options = useMemo(
    () =>
      q.tables.map((t) => ({
        alias: t.alias,
        label: t.alias === t.table ? t.table : `${t.table} ${t.alias}`,
        columns: ["*", ...colsOf(t).map((c) => c.name)],
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q.tables, graph],
  );

  const refSelect = (value: ColRef | undefined, isExpr: boolean, onPick: (ref?: ColRef, expr?: boolean) => void, allowStar = true) => (
    <select
      className="select qb-select"
      value={isExpr ? EXPR : refKey(value)}
      onChange={(e) => (e.target.value === EXPR ? onPick(undefined, true) : onPick(parseRef(e.target.value), false))}
    >
      {!value && !isExpr && <option value="">{t("— pick a column —")}</option>}
      {options.map((o) => (
        <optgroup key={o.alias} label={o.label}>
          {o.columns
            .filter((c) => allowStar || c !== "*")
            .map((c) => (
              <option key={c} value={refKey({ alias: o.alias, column: c })}>
                {o.alias}.{c === "*" ? t("* (all columns)") : c}
              </option>
            ))}
        </optgroup>
      ))}
      <option value={EXPR}>{t("SQL expression…")}</option>
    </select>
  );

  const setColumn = (id: string, patch: Partial<QbQuery["columns"][number]>) => setQ((cur) => ({ ...cur, columns: cur.columns.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
  const setCondition = (id: string, patch: Partial<QbQuery["conditions"][number]>) =>
    setQ((cur) => ({ ...cur, conditions: cur.conditions.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));

  const startResize = (e: React.PointerEvent) => {
    const r = root.current!.getBoundingClientRect();
    pointerDrag(
      e,
      (ev) => setBottom(Math.min(0.8, Math.max(0.2, (r.bottom - ev.clientY) / r.height))),
      () =>
        setBottom((b) => {
          try {
            localStorage.setItem("rustgrip.qb.split", String(b));
          } catch {
            /* ignore */
          }
          return b;
        }),
    );
  };

  const copy = () => navigator.clipboard.writeText(built.sql).then(() => toast.success(t("SQL copied")));

  if (error)
    return (
      <div className="error-banner">
        <pre>{error}</pre>
        <button className="btn" onClick={load}>
          <RefreshCw size={13} /> {t("Retry")}
        </button>
      </div>
    );

  const tables = graph?.tables.filter((t) => !search.trim() || t.name.toLowerCase().includes(search.trim().toLowerCase())) ?? [];
  const linkFrom = link && anchor(link.from, "r");
  const running = p.run?.running;

  return (
    <div className="qb" ref={root}>
      <div className="toolbar">
        {running ? (
          <button className="btn btn-stop" onClick={p.onCancel} disabled={p.run?.cancelled} title={t("Stop (Ctrl+F2)")}>
            <Square size={12} fill="currentColor" /> {p.run?.cancelled ? t("Stopping…") : t("Stop")}
          </button>
        ) : (
          <button className="btn btn-run" disabled={!built.sql} onClick={run} title={t("Run the query (Ctrl+Enter)")}>
            <Play size={14} fill="currentColor" /> {t("Run")}
          </button>
        )}
        <button className="btn" disabled={!built.sql} onClick={() => p.onOpenConsole(built.sql)} title={t("Open the SQL in a new console to edit it by hand")}>
          <SquareTerminal size={14} /> {t("Open in console")}
        </button>
        <button className="btn btn-ghost" disabled={!built.sql} onClick={copy}>
          <ClipboardCopy size={14} /> {t("Copy SQL")}
        </button>
        <div className="sep" />
        <label className="check small" title={t("Remove duplicate rows")}>
          <input type="checkbox" checked={q.distinct} onChange={(e) => setQ({ ...q, distinct: e.target.checked })} /> {t("Distinct")}
        </label>
        <label className="check small qb-limit">
          {t("Limit")}
          <input
            type="number"
            min={0}
            placeholder={t("none")}
            value={q.limit || ""}
            onChange={(e) => setQ({ ...q, limit: Math.max(0, Number(e.target.value) || 0) })}
          />
        </label>
        <div className="grow" />
        <span className="muted small">{ns}</span>
        <button className="icon-btn" title={t("Reload the schema")} aria-label={t("Reload the schema")} onClick={load}>
          <RefreshCw size={14} />
        </button>
        <button
          className="icon-btn danger"
          title={t("Start over")} aria-label={t("Start over")}
          disabled={!q.tables.length}
          onClick={() => setQ(emptyQuery())}
        >
          <Trash2 size={14} />
        </button>
      </div>

      <div className="qb-top" style={{ height: `${(1 - bottom) * 100}%` }}>
        <aside className="qb-tables">
          <div className="search small-search">
            <Search size={13} />
            <input placeholder={t("Tables")} value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {!graph ? (
            <div className="muted small qb-pad">
              <LoaderCircle size={12} className="spin" /> {t("Loading…")}
            </div>
          ) : (
            <div className="qb-table-list">
              {tables.map((tb) => (
                <div key={tb.name} className="qb-table-item" title={t("Click or drag onto the canvas")} onPointerDown={(e) => listDrag(e, tb.name)}>
                  {tb.kind === "view" ? <Eye size={13} className="ic-view" /> : <Table size={13} className="ic-table" />}
                  <span className="ellipsis">{tb.name}</span>
                  {q.tables.some((x) => x.table === tb.name) && <span className="qb-used" />}
                </div>
              ))}
              {!tables.length && <div className="muted small qb-pad">{t("No table")}</div>}
            </div>
          )}
        </aside>

        <div className={`qb-canvas ${link ? "linking" : ""}`} ref={canvas}>
          {!q.tables.length && (
            <div className="qb-empty muted">
              <Columns3 size={30} strokeWidth={1.3} />
              <p>{t("Click a table on the left, or drag it here, to start.")}</p>
              <p className="small">{t("Tables are joined through their foreign keys; drag a column's dot onto another column to join them yourself.")}</p>
            </div>
          )}
          <div className="qb-world" style={{ width: world.w, height: world.h }}>
            <svg className="er-edges" width={world.w} height={world.h}>
              {q.joins.map((j) => {
                const g = joinGeometry(j);
                return g && <path key={j.id} d={g.d} className="er-edge qb-edge" />;
              })}
              {link && linkFrom && <path className="er-edge hot dashed" d={`M ${linkFrom.x} ${linkFrom.y} L ${link.x} ${link.y}`} />}
            </svg>
            {q.joins.map((j) => {
              const g = joinGeometry(j);
              if (!g) return null;
              return (
                <button
                  key={j.id}
                  className={`qb-join ${j.type !== "INNER" ? "outer" : ""}`}
                  style={{ left: g.mx, top: g.my }}
                  title={`${j.left.alias}.${j.left.column} = ${j.right.alias}.${j.right.column}\n${t(JOIN_LABEL[j.type])}\n${t("Click to change")}`}
                  onClick={(e) => joinMenu(e, j)}
                  onContextMenu={(e) => joinMenu(e, j)}
                >
                  {JOIN_SHORT[j.type]}
                </button>
              );
            })}

            {q.tables.map((tb) => {
              const info = tableInfo(tb.table);
              const cols = colsOf(tb);
              const all = q.columns.some((c) => sameRef(c.ref, { alias: tb.alias, column: "*" }));
              return (
                <div
                  key={tb.alias}
                  className={`er-card qb-card ${graph && !info ? "missing" : ""}`}
                  style={{ left: tb.x, top: tb.y, width: W }}
                  onContextMenu={(e) =>
                    openMenu(e, [
                      { label: t("Select every column"), icon: <Columns3 size={13} />, run: () => selectAll(tb) },
                      { label: t("Add a condition"), icon: <ListFilter size={13} />, run: () => addCondition({ alias: tb.alias, column: cols[0]?.name ?? "*" }) },
                      { label: t("Open data"), icon: <Table size={13} />, run: () => p.onOpenTable(tb.table) },
                      "-",
                      { label: t("Remove from query"), icon: <X size={13} />, danger: true, run: () => setQ((cur) => removeTable(cur, tb.alias)) },
                    ])
                  }
                >
                  <div className="er-head" onPointerDown={(e) => cardDrag(e, tb.alias)}>
                    {info?.kind === "view" ? <Eye size={13} className="ic-view" /> : <Table size={13} className="ic-table" />}
                    <span className="er-name">{tb.table}</span>
                    {tb.alias !== tb.table && <span className="qb-alias">{tb.alias}</span>}
                    <button className="icon-btn qb-card-x" title={t("Remove from query")} aria-label={t("Remove from query")} onClick={() => setQ((cur) => removeTable(cur, tb.alias))}>
                      <X size={12} />
                    </button>
                  </div>
                  <label className="er-col qb-col">
                    <input type="checkbox" checked={all} onChange={() => setQ((cur) => toggleColumn(cur, { alias: tb.alias, column: "*" }))} />
                    <Asterisk size={11} className="muted" />
                    <span className="er-col-name muted">{t("all columns")}</span>
                  </label>
                  {cols.map((c) => {
                    const ref = { alias: tb.alias, column: c.name };
                    const on = q.columns.some((x) => sameRef(x.ref, ref));
                    const filtered = q.conditions.some((x) => sameRef(x.ref, ref));
                    return (
                      <label key={c.name} className="er-col qb-col" data-qcol={refKey(ref)}>
                        <input type="checkbox" checked={on} onChange={() => setQ((cur) => toggleColumn(cur, ref))} />
                        {c.primaryKey ? (
                          <KeyRound size={11} className="ic-key" />
                        ) : fkCols.has(`${tb.table}.${c.name}`) ? (
                          <Link2 size={11} className="er-fk-ic" />
                        ) : (
                          <span className="er-col-pad" />
                        )}
                        <span className={`er-col-name ${c.nullable ? "" : "nn"}`}>{c.name}</span>
                        {filtered && <ListFilter size={11} className="accent" />}
                        <span className="er-col-type">{c.dataType.toLowerCase()}</span>
                        <span
                          className="er-dot"
                          title={t("Drag onto another column to join")}
                          onPointerDown={(e) => linkStart(e, ref)}
                          // Inside the row's <label>: don't let the click toggle the checkbox.
                          onClick={(e) => e.preventDefault()}
                        />
                      </label>
                    );
                  })}
                  {graph && !info && <div className="er-more warn">{t("Table not found in {ns}", { ns })}</div>}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="splitter" onPointerDown={startResize} />

      <div className="qb-bottom" style={{ height: `${bottom * 100}%` }}>
        <div className="qb-panel">
          <div className="result-tabs">
            <button className={`result-tab ${panel === "columns" ? "active" : ""}`} onClick={() => setPanel("columns")}>
              <Columns3 size={12} /> {t("Columns")} {q.columns.length > 0 && <span className="count">{q.columns.length}</span>}
            </button>
            <button className={`result-tab ${panel === "conditions" ? "active" : ""}`} onClick={() => setPanel("conditions")}>
              <ListFilter size={12} /> {t("Conditions")} {q.conditions.length > 0 && <span className="count">{q.conditions.length}</span>}
            </button>
            <button className={`result-tab ${panel === "results" ? "active" : ""}`} onClick={() => setPanel("results")}>
              <Table size={12} /> {t("Results")} {running && <LoaderCircle size={11} className="spin" />}
            </button>
          </div>
          {panel === "results" ? (
            <div className="qb-results">
              <ResultsPanel run={p.run} paging={p.paging} />
            </div>
          ) : panel === "columns" ? (
            <div className="qb-grid">
              <table className="struct-table">
                <thead>
                  <tr>
                    <th style={{ width: 52 }} />
                    <th>{t("Column")}</th>
                    <th style={{ width: 150 }}>{t("Aggregate")}</th>
                    <th style={{ width: 160 }}>{t("Name in result")}</th>
                    <th style={{ width: 60 }}>{t("Show")}</th>
                    <th style={{ width: 110 }}>{t("Sort")}</th>
                    <th style={{ width: 36 }} />
                  </tr>
                </thead>
                <tbody>
                  {q.columns.map((c, i) => (
                    <tr key={c.id} className={c.show ? "" : "qb-hidden"}>
                      <td className="qb-order">
                        <button className="icon-btn" title={t("Move up")} aria-label={t("Move up")} disabled={i === 0} onClick={() => setQ({ ...q, columns: move(q.columns, i, i - 1) })}>
                          <ArrowUp size={12} />
                        </button>
                        <button className="icon-btn" title={t("Move down")} aria-label={t("Move down")} disabled={i === q.columns.length - 1} onClick={() => setQ({ ...q, columns: move(q.columns, i, i + 1) })}>
                          <ArrowDown size={12} />
                        </button>
                      </td>
                      <td>
                        <div className="qb-ref">
                          {refSelect(c.ref, c.expr !== undefined, (ref, expr) => setColumn(c.id, expr ? { ref: undefined, expr: c.expr ?? "" } : { ref, expr: undefined }))}
                          {c.expr !== undefined && (
                            <input className="mono" autoFocus={!c.expr} placeholder={t("e.g. {example}", { example: "upper(u.name)" })} value={c.expr} onChange={(e) => setColumn(c.id, { expr: e.target.value })} />
                          )}
                        </div>
                      </td>
                      <td>
                        <select className="select qb-select" value={c.aggregate} onChange={(e) => setColumn(c.id, { aggregate: e.target.value as Aggregate })}>
                          {AGGREGATES.map((a) => (
                            <option key={a} value={a}>
                              {a ? aggregateLabel(a) : "—"}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input value={c.as} placeholder={c.ref?.column === "*" ? "" : (c.ref?.column ?? "")} onChange={(e) => setColumn(c.id, { as: e.target.value })} />
                      </td>
                      <td className="center">
                        <input type="checkbox" checked={c.show} onChange={(e) => setColumn(c.id, { show: e.target.checked })} />
                      </td>
                      <td>
                        <select className="select qb-select" value={c.sort} onChange={(e) => setColumn(c.id, { sort: e.target.value as SortDir })}>
                          <option value="">—</option>
                          <option value="ASC">{t("Ascending")}</option>
                          <option value="DESC">{t("Descending")}</option>
                        </select>
                      </td>
                      <td>
                        <button className="icon-btn danger" title={t("Remove")} aria-label={t("Remove")} onClick={() => setQ({ ...q, columns: q.columns.filter((x) => x.id !== c.id) })}>
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="qb-grid-foot">
                <button className="btn btn-ghost" disabled={!q.tables.length} onClick={() => setQ({ ...q, columns: [...q.columns, newColumn(undefined, "")] })}>
                  <Plus size={14} /> {t("Add expression")}
                </button>
                <span className="muted small">
                  {q.columns.length
                    ? t("Columns with an aggregate are computed per group of the others; sort order follows the list.")
                    : t("Tick columns in the tables above, or leave empty for all columns.")}
                </span>
              </div>
            </div>
          ) : (
            <div className="qb-grid">
              <table className="struct-table">
                <thead>
                  <tr>
                    <th style={{ width: 76 }} />
                    <th style={{ width: "24%" }}>{t("Column")}</th>
                    <th style={{ width: 130 }}>{t("Aggregate")}</th>
                    <th style={{ width: 170 }}>{t("Condition")}</th>
                    <th>{t("Value")}</th>
                    <th style={{ width: 36 }} />
                  </tr>
                </thead>
                <tbody>
                  {q.conditions.map((c, i) => {
                    const op = OPERATORS.find((o) => o.op === c.op)!;
                    return (
                      <tr key={c.id}>
                        <td>
                          {i === 0 ? (
                            <span className="muted small qb-where">{c.aggregate ? "HAVING" : "WHERE"}</span>
                          ) : (
                            <select className="select qb-select" value={c.link} onChange={(e) => setCondition(c.id, { link: e.target.value as "AND" | "OR" })}>
                              <option>AND</option>
                              <option>OR</option>
                            </select>
                          )}
                        </td>
                        <td>
                          <div className="qb-ref">
                            {refSelect(c.ref, c.expr !== undefined, (ref, expr) => setCondition(c.id, expr ? { ref: undefined, expr: c.expr ?? "" } : { ref, expr: undefined }))}
                            {c.expr !== undefined && <input className="mono" placeholder={t("e.g. {example}", { example: "lower(u.email)" })} value={c.expr} onChange={(e) => setCondition(c.id, { expr: e.target.value })} />}
                          </div>
                        </td>
                        <td>
                          <select className="select qb-select" value={c.aggregate} onChange={(e) => setCondition(c.id, { aggregate: e.target.value as Aggregate })}>
                            {AGGREGATES.map((a) => (
                              <option key={a} value={a}>
                                {a ? aggregateLabel(a) : t("— (each row)")}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <select className="select qb-select" value={c.op} onChange={(e) => setCondition(c.id, { op: e.target.value as Operator })}>
                            {OPERATORS.map((o) => (
                              <option key={o.op} value={o.op}>
                                {t(o.label)}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <div className="qb-values">
                            {op.values >= 1 && (
                              <input
                                className={c.op === "sql" ? "mono" : ""}
                                placeholder={c.op === "in" || c.op === "not in" ? "a, b, c" : c.op === "sql" ? t("e.g. {example}", { example: "> now() - interval '1 day'" }) : t("value, or :param")}
                                value={c.value}
                                onChange={(e) => setCondition(c.id, { value: e.target.value })}
                              />
                            )}
                            {op.values === 2 && (
                              <>
                                <span className="muted small">{t("and")}</span>
                                <input placeholder={t("value")} value={c.value2} onChange={(e) => setCondition(c.id, { value2: e.target.value })} />
                              </>
                            )}
                          </div>
                        </td>
                        <td>
                          <button className="icon-btn danger" title={t("Remove")} aria-label={t("Remove")} onClick={() => setQ({ ...q, conditions: q.conditions.filter((x) => x.id !== c.id) })}>
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="qb-grid-foot">
                <button className="btn btn-ghost" disabled={!q.tables.length} onClick={() => addCondition()}>
                  <Plus size={14} /> {t("Add condition")}
                </button>
                <span className="muted small">
                  {t("Text is quoted for you; numbers and :parameters are kept as they are. A condition on an aggregate filters the groups (HAVING).")}
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="qb-sql">
          <div className="qb-sql-head">
            <span className="small">SQL</span>
            <div className="grow" />
            <button className="icon-btn" title={t("Copy")} aria-label={t("Copy")} disabled={!built.sql} onClick={copy}>
              <ClipboardCopy size={13} />
            </button>
          </div>
          {built.warnings.map((w) => (
            <div key={w} className="warn-line">
              <TriangleAlert size={13} /> {w}
            </div>
          ))}
          {built.sql && <pre className="ddl-sql">{built.sql}</pre>}
          {q.joins.length > 0 && (
            <div className="qb-joins muted small">
              {q.joins.map((j) => (
                <button key={j.id} className="qb-join-line" onClick={(e) => joinMenu(e, j)}>
                  <Link2 size={11} /> {j.left.alias}.{j.left.column} {JOIN_SHORT[j.type]} {j.right.alias}.{j.right.column}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {ghost && (
        <div className="qb-ghost" style={{ left: ghost.x + 8, top: ghost.y + 8 }}>
          <Table size={13} className="ic-table" /> {ghost.table}
        </div>
      )}
    </div>
  );

  function selectAll(t: QbTable) {
    setQ((cur) => {
      const have = new Set(cur.columns.filter((c) => c.ref?.alias === t.alias).map((c) => c.ref!.column));
      const extra = colsOf(t)
        .filter((c) => !have.has(c.name))
        .map((c) => newColumn({ alias: t.alias, column: c.name }));
      return { ...cur, columns: [...cur.columns.filter((c) => !sameRef(c.ref, { alias: t.alias, column: "*" })), ...extra] };
    });
  }

  function addCondition(ref?: ColRef) {
    const first = q.tables[0];
    const fallback = first ? { alias: first.alias, column: colsOf(first)[0]?.name ?? "*" } : undefined;
    setQ((cur) => ({ ...cur, conditions: [...cur.conditions, newCondition(ref ?? fallback)] }));
    setPanel("conditions");
  }
}

function aggregateLabel(a: Aggregate) {
  const label = { COUNT: "Count", "COUNT DISTINCT": "Count distinct", SUM: "Sum", AVG: "Average", MIN: "Minimum", MAX: "Maximum", "": "" }[a];
  return label && t(label);
}

function readBottom() {
  try {
    const v = Number(localStorage.getItem("rustgrip.qb.split"));
    if (v >= 0.2 && v <= 0.8) return v;
  } catch {
    /* ignore */
  }
  return 0.42;
}
