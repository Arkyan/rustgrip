import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ClipboardCopy, Eye, KeyRound, LayoutGrid, Link2, LoaderCircle, Maximize, RefreshCw, Search, Table, TableProperties, X } from "lucide-react";
import { api, errorMessage, type DbKind, type ForeignKey, type GraphTable, type SchemaGraph } from "../api";
import { defaultFkName, FK_ACTIONS, generateDdl, type ColumnDraft, type FkDraft } from "../ddl";
import { applyDdl, shownStatements, useRebuildPreview } from "../rebuild";
import { schema } from "../schema";
import { openMenu } from "./ContextMenu";
import { toast } from "./Toasts";
import { t, tn } from "../i18n";

const W = 230;
const HEAD = 32;
const ROW = 22;
const GAP_X = 130;
const GAP_Y = 36;

type Pos = Record<string, { x: number; y: number }>;

interface Props {
  connId: string;
  kind: DbKind;
  namespace: string;
  onOpenTable: (ns: string, table: string, view: "data" | "structure") => void;
}

const storageKey = (connId: string, ns: string) => `rustgrip.er.${connId}.${ns}`;
const loadPositions = (k: string): Pos => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? "{}");
  } catch {
    return {};
  }
};

/** Referenced tables on the left, the tables pointing at them to the right; loners in a grid after. */
function autoLayout(g: SchemaGraph, height: (t: GraphTable) => number): Pos {
  const parents = new Map<string, Set<string>>();
  for (const f of g.foreignKeys) {
    if (f.table === f.refTable) continue;
    if (!parents.has(f.table)) parents.set(f.table, new Set());
    parents.get(f.table)!.add(f.refTable);
  }
  const related = new Set(g.foreignKeys.flatMap((f) => [f.table, f.refTable]));
  const rank = new Map<string, number>();
  const visiting = new Set<string>();
  const rankOf = (t: string): number => {
    if (rank.has(t)) return rank.get(t)!;
    if (visiting.has(t)) return 0; // cycle
    visiting.add(t);
    const ps = [...(parents.get(t) ?? [])];
    const r = ps.length ? 1 + Math.max(...ps.map(rankOf)) : 0;
    visiting.delete(t);
    rank.set(t, r);
    return r;
  };
  const pos: Pos = {};
  const byRank = new Map<number, GraphTable[]>();
  for (const t of g.tables.filter((t) => related.has(t.name))) {
    const r = rankOf(t.name);
    if (!byRank.has(r)) byRank.set(r, []);
    byRank.get(r)!.push(t);
  }
  let maxRank = -1;
  for (const [r, ts] of [...byRank].sort((a, b) => a[0] - b[0])) {
    maxRank = Math.max(maxRank, r);
    let y = 40;
    for (const t of ts.sort((a, b) => a.name.localeCompare(b.name))) {
      pos[t.name] = { x: 40 + r * (W + GAP_X), y };
      y += height(t) + GAP_Y;
    }
  }
  // Tables without relations: columns of cards to the right.
  const loners = g.tables.filter((t) => !related.has(t.name));
  let x = 40 + (maxRank + 1) * (W + GAP_X);
  let y = 40;
  for (const t of loners) {
    if (y > 40 && y + height(t) > 1400) {
      x += W + 40;
      y = 40;
    }
    pos[t.name] = { x, y };
    y += height(t) + GAP_Y;
  }
  return pos;
}

export function ErDiagram({ connId, kind, namespace, onOpenTable }: Props) {
  const [graph, setGraph] = useState<SchemaGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pos, setPos] = useState<Pos>({});
  const [view, setView] = useState({ x: 0, y: 0, z: 1 });
  const [keysOnly, setKeysOnly] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [link, setLink] = useState<{ table: string; col: string; x: number; y: number } | null>(null);
  const [newRel, setNewRel] = useState<{ table: string; col: string; refTable: string; refCol: string } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const key = storageKey(connId, namespace);
  const viewRef = useRef(view);
  viewRef.current = view;

  const fkCols = useMemo(() => {
    const s = new Set<string>();
    for (const f of graph?.foreignKeys ?? []) {
      f.columns.forEach((c) => s.add(`${f.table}.${c}`));
      f.refColumns.forEach((c) => s.add(`${f.refTable}.${c}`));
    }
    return s;
  }, [graph]);

  const visibleCols = useCallback(
    (t: GraphTable) => (keysOnly ? t.columns.filter((c) => c.primaryKey || fkCols.has(`${t.name}.${c.name}`)) : t.columns),
    [keysOnly, fkCols],
  );
  const height = useCallback((t: GraphTable) => HEAD + visibleCols(t).length * ROW + 6, [visibleCols]);

  const fit = useCallback((p: Pos, g: SchemaGraph) => {
    const el = host.current;
    if (!el || !g.tables.length) return;
    const xs = g.tables.map((t) => p[t.name]?.x ?? 0);
    const ys = g.tables.map((t) => p[t.name]?.y ?? 0);
    const maxY = Math.max(...g.tables.map((t) => (p[t.name]?.y ?? 0) + HEAD + t.columns.length * ROW));
    const [minX, minY, maxX] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) + W];
    const z = Math.min(1, (el.clientWidth - 60) / (maxX - minX || 1), (el.clientHeight - 60) / (maxY - minY || 1));
    setView({ z: Math.max(0.2, z), x: 30 - minX * z, y: 30 - minY * z });
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const g = await api.schemaGraph(connId, namespace);
      const saved = loadPositions(key);
      const auto = autoLayout(g, (t) => HEAD + t.columns.length * ROW + 6);
      const p: Pos = {};
      for (const t of g.tables) p[t.name] = saved[t.name] ?? auto[t.name];
      setGraph(g);
      setPos(p);
      setTimeout(() => fit(p, g), 0);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [connId, namespace, key, fit]);

  useEffect(() => {
    load();
  }, [load]);

  const savePositions = (p: Pos) => {
    try {
      localStorage.setItem(key, JSON.stringify(p));
    } catch {
      /* positions just won't persist */
    }
  };

  const relayout = () => {
    if (!graph) return;
    const p = autoLayout(graph, height);
    setPos(p);
    savePositions(p);
    fit(p, graph);
  };

  /** Screen point -> diagram coordinates. */
  const toWorld = (cx: number, cy: number) => {
    const r = host.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (cx - r.left - v.x) / v.z, y: (cy - r.top - v.y) / v.z };
  };

  // Wheel zooms around the pointer.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      setView((v) => {
        const z = Math.min(2, Math.max(0.15, v.z * Math.exp(-e.deltaY * 0.0015)));
        const px = e.clientX - r.left;
        const py = e.clientY - r.top;
        return { z, x: px - ((px - v.x) / v.z) * z, y: py - ((py - v.y) / v.z) * z };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [graph]);

  const drag = (e: React.PointerEvent, move: (dx: number, dy: number) => void, end?: () => void) => {
    e.preventDefault();
    let lx = e.clientX;
    let ly = e.clientY;
    const onMove = (ev: PointerEvent) => {
      move(ev.clientX - lx, ev.clientY - ly);
      lx = ev.clientX;
      ly = ev.clientY;
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      end?.();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const panStart = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(".er-card")) return;
    drag(e, (dx, dy) => setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy })));
  };

  const cardDrag = (e: React.PointerEvent, table: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    let latest = pos;
    drag(
      e,
      (dx, dy) =>
        setPos((p) => {
          const z = viewRef.current.z;
          latest = { ...p, [table]: { x: p[table].x + dx / z, y: p[table].y + dy / z } };
          return latest;
        }),
      () => savePositions(latest),
    );
  };

  /** Drag from a column's dot to the column it should reference. */
  const linkStart = (e: React.PointerEvent, table: string, col: string) => {
    e.preventDefault();
    e.stopPropagation();
    const w = toWorld(e.clientX, e.clientY);
    setLink({ table, col, ...w });
    const onMove = (ev: PointerEvent) => setLink((l) => l && { ...l, ...toWorld(ev.clientX, ev.clientY) });
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setLink(null);
      const target = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-col]");
      if (!target) return;
      const [refTable, refCol] = [target.dataset.table!, target.dataset.col!];
      if (refTable === table && refCol === col) return;
      setNewRel({ table, col, refTable, refCol });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const anchor = (table: string, col: string, side: "l" | "r") => {
    const t = graph!.tables.find((x) => x.name === table);
    const p = pos[table];
    if (!t || !p) return null;
    const idx = visibleCols(t).findIndex((c) => c.name === col);
    return { x: p.x + (side === "r" ? W : 0), y: p.y + (idx < 0 ? HEAD / 2 : HEAD + idx * ROW + ROW / 2) };
  };

  const edgePath = (f: ForeignKey) => {
    const a = pos[f.table];
    const b = pos[f.refTable];
    if (!a || !b) return null;
    const refCol = f.refColumns[0] || graph!.tables.find((t) => t.name === f.refTable)?.columns.find((c) => c.primaryKey)?.name || "";
    if (f.table === f.refTable) {
      // Self reference: a loop on the right side.
      const s = anchor(f.table, f.columns[0], "r")!;
      const t = anchor(f.refTable, refCol, "r")!;
      return `M ${s.x} ${s.y} C ${s.x + 60} ${s.y}, ${t.x + 60} ${t.y}, ${t.x} ${t.y}`;
    }
    const childLeft = a.x + W / 2 > b.x + W / 2;
    const s = anchor(f.table, f.columns[0], childLeft ? "l" : "r")!;
    const t = anchor(f.refTable, refCol, childLeft ? "r" : "l")!;
    const d = Math.max(50, Math.abs(t.x - s.x) / 2);
    const k = childLeft ? -1 : 1;
    return `M ${s.x} ${s.y} C ${s.x + k * d} ${s.y}, ${t.x - k * d} ${t.y}, ${t.x} ${t.y}`;
  };

  const focusTable = (name: string) => {
    const p = pos[name];
    const el = host.current;
    if (!p || !el) return;
    setView((v) => ({ ...v, x: el.clientWidth / 2 - (p.x + W / 2) * v.z, y: el.clientHeight / 3 - p.y * v.z }));
    setHover(name);
  };

  const matches = search.trim() ? graph?.tables.filter((t) => t.name.toLowerCase().includes(search.trim().toLowerCase())) ?? [] : [];

  if (error)
    return (
      <div className="error-banner">
        <pre>{error}</pre>
      </div>
    );
  if (!graph)
    return (
      <div className="results-empty">
        <LoaderCircle size={18} className="spin" /> {t("Loading schema…")}
      </div>
    );

  const linkFrom = link && anchor(link.table, link.col, "r");
  // The dot is drawn between the two halves of the sentence.
  const dragHint = t("drag a column's {dot} onto another column to link them").split("{dot}");

  return (
    <div className="er">
      <div className="toolbar">
        <div className="search small-search er-search">
          <Search size={13} />
          <input
            placeholder={t("Find table")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && matches[0] && focusTable(matches[0].name)}
          />
          {search && (
            <button className="icon-btn" onClick={() => setSearch("")} title={t("Clear the filter")} aria-label={t("Clear the filter")}>
              <X size={12} />
            </button>
          )}
        </div>
        <label className="check small">
          <input type="checkbox" checked={keysOnly} onChange={(e) => setKeysOnly(e.target.checked)} /> {t("Keys only")}
        </label>
        <div className="grow" />
        <span className="muted small">
          {tn(graph.tables.length, "{n} table", "{n} tables")} · {tn(graph.foreignKeys.length, "{n} relation", "{n} relations")} · {dragHint[0]}
          <span className="er-dot-inline" />
          {dragHint[1]}
        </span>
        <span className="muted small mono">{Math.round(view.z * 100)}%</span>
        <button className="icon-btn" title={t("Fit to screen")} aria-label={t("Fit to screen")} onClick={() => fit(pos, graph)}>
          <Maximize size={14} />
        </button>
        <button className="icon-btn" title={t("Auto layout")} aria-label={t("Auto layout")} onClick={relayout}>
          <LayoutGrid size={14} />
        </button>
        <button className="icon-btn" title={t("Reload")} aria-label={t("Reload")} onClick={load}>
          <RefreshCw size={14} />
        </button>
      </div>

      <div
        className={`er-canvas ${link ? "linking" : ""}`}
        ref={host}
        onPointerDown={panStart}
        onContextMenu={(e) =>
          !(e.target as HTMLElement).closest(".er-card") &&
          openMenu(e, [
            { label: t("Fit to screen"), icon: <Maximize size={13} />, run: () => fit(pos, graph) },
            { label: t("Auto layout"), icon: <LayoutGrid size={13} />, run: relayout },
            { label: keysOnly ? t("Show all columns") : t("Show keys only"), icon: <KeyRound size={13} />, run: () => setKeysOnly(!keysOnly) },
            { label: t("Reload"), icon: <RefreshCw size={13} />, run: load },
          ])
        }
      >
        <div className="er-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
          <svg className="er-edges" width="1" height="1">
            <defs>
              {(["", "-hot"] as const).map((v) => (
                <g key={v}>
                  <marker id={`er-one${v}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" orient="auto">
                    <path d="M 0 1 L 9 5 L 0 9" fill="none" style={{ stroke: v ? "var(--accent)" : "var(--fg-3)" }} strokeWidth="1.6" />
                  </marker>
                  <marker id={`er-many${v}`} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7">
                    <circle cx="5" cy="5" r="3" style={{ fill: v ? "var(--accent)" : "var(--fg-3)" }} />
                  </marker>
                </g>
              ))}
            </defs>
            {graph.foreignKeys.map((f, i) => {
              const d = edgePath(f);
              if (!d) return null;
              const hot = hover && (f.table === hover || f.refTable === hover);
              return (
                <path
                  key={i}
                  d={d}
                  className={`er-edge ${hot ? "hot" : hover ? "dim" : ""}`}
                  markerStart={`url(#er-many${hot ? "-hot" : ""})`}
                  markerEnd={`url(#er-one${hot ? "-hot" : ""})`}
                >
                  <title>{`${f.table}(${f.columns.join(", ")}) → ${f.refTable}(${f.refColumns.join(", ")})${f.onDelete !== "NO ACTION" ? ` · ON DELETE ${f.onDelete}` : ""}`}</title>
                </path>
              );
            })}
            {link && linkFrom && <path className="er-edge hot dashed" d={`M ${linkFrom.x} ${linkFrom.y} L ${link.x} ${link.y}`} />}
          </svg>

          {graph.tables.map((tb) => {
            const p = pos[tb.name];
            if (!p) return null;
            const cols = visibleCols(tb);
            const hidden = tb.columns.length - cols.length;
            const found = matches.some((m) => m.name === tb.name);
            return (
              <div
                key={tb.name}
                className={`er-card ${hover === tb.name ? "hot" : ""} ${found ? "found" : ""} ${tb.kind === "view" ? "view" : ""}`}
                style={{ left: p.x, top: p.y, width: W }}
                onPointerEnter={() => setHover(tb.name)}
                onPointerLeave={() => setHover((h) => (h === tb.name ? null : h))}
                onContextMenu={(e) =>
                  openMenu(e, [
                    { label: t("Open data"), icon: <Table size={13} />, run: () => onOpenTable(namespace, tb.name, "data") },
                    { label: t("Edit structure"), icon: <TableProperties size={13} />, run: () => onOpenTable(namespace, tb.name, "structure") },
                    { label: t("Copy name"), icon: <ClipboardCopy size={13} />, run: () => navigator.clipboard.writeText(tb.name).then(() => toast.success(t("Copied"))) },
                  ])
                }
              >
                <div className="er-head" onPointerDown={(e) => cardDrag(e, tb.name)} onDoubleClick={() => onOpenTable(namespace, tb.name, "data")}>
                  {tb.kind === "view" ? <Eye size={13} className="ic-view" /> : <Table size={13} className="ic-table" />}
                  <span className="er-name">{tb.name}</span>
                  <span className="er-count">{tb.columns.length}</span>
                </div>
                {cols.map((c) => {
                  const isFk = fkCols.has(`${tb.name}.${c.name}`) && !c.primaryKey;
                  return (
                    <div key={c.name} className="er-col" data-table={tb.name} data-col={c.name}>
                      {c.primaryKey ? <KeyRound size={11} className="ic-key" /> : isFk ? <Link2 size={11} className="er-fk-ic" /> : <span className="er-col-pad" />}
                      <span className={`er-col-name ${c.nullable ? "" : "nn"}`}>{c.name}</span>
                      <span className="er-col-type">{c.dataType.toLowerCase()}</span>
                      {tb.kind !== "view" && <span className="er-dot" title={t("Drag onto the column this one references")} onPointerDown={(e) => linkStart(e, tb.name, c.name)} />}
                    </div>
                  );
                })}
                {hidden > 0 && <div className="er-more">{tn(hidden, "+{n} column", "+{n} columns")}</div>}
              </div>
            );
          })}
        </div>
      </div>

      {newRel && (
        <NewRelationDialog
          kind={kind}
          connId={connId}
          namespace={namespace}
          graph={graph}
          {...newRel}
          onClose={() => setNewRel(null)}
          onCreated={() => {
            schema.invalidate(connId, namespace, newRel.table);
            setNewRel(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function NewRelationDialog(p: {
  kind: DbKind;
  connId: string;
  namespace: string;
  graph: SchemaGraph;
  table: string;
  col: string;
  refTable: string;
  refCol: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [onDelete, setOnDelete] = useState("NO ACTION");
  const [onUpdate, setOnUpdate] = useState("NO ACTION");
  const [busy, setBusy] = useState(false);
  const child = p.graph.tables.find((t) => t.name === p.table)!;
  const parent = p.graph.tables.find((t) => t.name === p.refTable)!;
  const c = child.columns.find((x) => x.name === p.col)!;
  const r = parent.columns.find((x) => x.name === p.refCol)!;

  const plan = useMemo(() => {
    const drafts: ColumnDraft[] = child.columns.map((x, i) => ({
      key: `c${i}`,
      orig: { name: x.name, dataType: x.dataType, nullable: x.nullable, primaryKey: x.primaryKey, default: null, extra: null },
      name: x.name,
      type: x.dataType,
      nullable: x.nullable,
      default: "",
      dropped: false,
    }));
    const fk: FkDraft = {
      key: "new",
      name: defaultFkName(p.table, [p.col]),
      columns: [p.col],
      refNamespace: p.namespace,
      refTable: p.refTable,
      refColumns: [p.refCol],
      onDelete,
      onUpdate,
      dropped: false,
    };
    return generateDdl(p.kind, p.namespace, p.table, drafts, [fk]);
  }, [p, child, onDelete, onUpdate]);
  // SQLite: a relation on an existing column rebuilds the table.
  const rebuild = useRebuildPreview(p.connId, p.namespace, p.table, plan.rebuild);
  const statements = shownStatements(plan, rebuild);
  const problems = rebuild?.error ? [...plan.problems, rebuild.error] : plan.problems;

  const norm = (t: string) => t.toLowerCase().replace(/\(\d+\)/, "").trim();
  const warnings = [
    norm(c.dataType) !== norm(r.dataType) && t("Types differ ({a} vs {b}): the database may refuse it.", { a: c.dataType, b: r.dataType }),
    !r.primaryKey && t("{ref} isn't a primary key: it needs a UNIQUE index.", { ref: `${p.refTable}.${p.refCol}` }),
  ].filter(Boolean) as string[];

  const create = async () => {
    setBusy(true);
    try {
      await applyDdl(p.connId, p.namespace, p.table, plan);
      toast.success(t("Relation {from} → {to} created", { from: `${p.table}.${p.col}`, to: `${p.refTable}.${p.refCol}` }));
      p.onCreated();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const actions = FK_ACTIONS.filter((a) => !(a === "SET DEFAULT" && (p.kind === "mysql" || p.kind === "mariadb")));
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="modal small-modal" onKeyDown={(e) => e.key === "Escape" && p.onClose()}>
        <div className="modal-head">
          <h2>
            <Link2 size={15} className="accent" /> {t("New relation")}
          </h2>
          <button className="icon-btn" onClick={p.onClose} title={t("Close")} aria-label={t("Close")}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="er-rel-line mono">
            {p.table}.<b>{p.col}</b> <span className="muted">→</span> {p.refTable}.<b>{p.refCol}</b>
          </div>
          <div className="form-grid">
            <label>
              {t("On delete")}
              <select className="select" value={onDelete} onChange={(e) => setOnDelete(e.target.value)}>
                {actions.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </label>
            <label>
              {t("On update")}
              <select className="select" value={onUpdate} onChange={(e) => setOnUpdate(e.target.value)}>
                {actions.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </label>
          </div>
          {[...warnings, ...problems, ...(rebuild?.plan?.warnings ?? [])].map((w) => (
            <div key={w} className="warn-line">
              {w}
            </div>
          ))}
          {statements.length > 0 && <pre className="ddl-sql">{statements.join(";\n")};</pre>}
        </div>
        <div className="modal-foot">
          <div className="grow" />
          <button className="btn btn-ghost" onClick={p.onClose}>
            {t("Cancel")}
          </button>
          <button className="btn btn-primary" disabled={busy || !!problems.length || !statements.length || !!rebuild?.loading} onClick={create}>
            {busy && <LoaderCircle size={13} className="spin" />} {t("Create relation")}
          </button>
        </div>
      </div>
    </div>
  );
}
