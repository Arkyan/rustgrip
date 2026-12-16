import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, ClipboardCopy, Gauge, Info, ListTree, TriangleAlert, Undo2 } from "lucide-react";
import { HOT_SHARE, parsePlan, rawText, walk, type ExplainOutput, type Plan, type PlanNode } from "../plan";
import { toast } from "./Toasts";
import { fmtMs } from "./ResultsPanel";
import { locale, t } from "../i18n";

interface Props {
  out: ExplainOutput;
  /** Explain the same statement again, with or without ANALYZE. */
  onExplainAgain?: (analyze: boolean) => void;
  canAnalyze?: boolean;
}

type Column = "share" | "time" | "rows" | "loops" | "cost";

const COLUMN_WIDTH: Record<Column, string> = { share: "130px", time: "84px", rows: "116px", loops: "64px", cost: "92px" };

/** An execution plan: a tree of operations with their figures, or the server's raw output. */
export function PlanView({ out, onExplainAgain, canAnalyze }: Props) {
  const plan = useMemo(() => parsePlan(out), [out]);
  const raw = useMemo(() => rawText(out), [out]);
  const [mode, setMode] = useState<"tree" | "raw">("tree");
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const [details, setDetails] = useState<Set<number>>(() => new Set());
  const nodes = useMemo(() => (plan ? walk(plan.roots) : []), [plan]);
  const showRaw = mode === "raw" || !plan;

  const columns = useMemo(() => {
    if (!plan) return [];
    const has = (k: keyof PlanNode) => nodes.some((n) => n[k] !== undefined);
    const cols: Column[] = [];
    if (plan.metric) cols.push("share");
    if (plan.analyzed && has("time")) cols.push("time");
    if (has("rows") || has("actualRows")) cols.push("rows");
    if (plan.analyzed && has("loops")) cols.push("loops");
    if (has("cost")) cols.push("cost");
    return cols;
  }, [plan, nodes]);
  const template = ["minmax(280px, 1fr)", ...columns.map((c) => COLUMN_WIDTH[c])].join(" ");

  const toggle = (set: Set<number>, id: number) => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    return next;
  };
  const copy = () => navigator.clipboard.writeText(raw).then(() => toast.success(t("Copied")));

  return (
    <div className="plan">
      <div className="grid-toolbar plan-toolbar">
        <div className="segmented">
          <button className={!showRaw ? "on" : ""} disabled={!plan} onClick={() => setMode("tree")}>
            {t("Tree")}
          </button>
          <button className={showRaw ? "on" : ""} onClick={() => setMode("raw")}>
            {t("Raw")}
          </button>
        </div>
        <span className="plan-summary" title={out.query}>
          {summary(out, plan)}
        </span>
        {out.rolledBack && (
          <span className="badge-ro" title={t("ANALYZE ran the statement inside a transaction that was rolled back: nothing it changed was kept.")}>
            <Undo2 size={12} /> {t("Rolled back")}
          </span>
        )}
        <div className="grow" />
        {!showRaw && (
          <>
            <button className="btn btn-ghost" onClick={() => setCollapsed(new Set())} title={t("Expand all")}>
              <ChevronsUpDown size={13} />
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => setCollapsed(new Set(nodes.filter((n) => n.children.length && !plan!.roots.includes(n)).map((n) => n.id)))}
              title={t("Collapse all")}
            >
              <ChevronsDownUp size={13} />
            </button>
          </>
        )}
        {onExplainAgain && canAnalyze && (
          <button
            className="btn btn-ghost"
            onClick={() => onExplainAgain(!out.analyzed)}
            title={out.analyzed ? t("Show the estimated plan, without running the statement") : t("Run the statement to get the actual times and row counts")}
          >
            {out.analyzed ? <ListTree size={13} /> : <Gauge size={13} />} {out.analyzed ? t("Without Analyze") : t("With Analyze")}
          </button>
        )}
        <button className="btn btn-ghost" onClick={copy} title={t("Copy the plan as the server returned it")}>
          <ClipboardCopy size={13} /> {t("Copy")}
        </button>
      </div>
      {!plan && (
        <div className="info-banner">
          <Info size={15} /> {t("This plan can't be shown as a tree: here is what the server returned.")}
        </div>
      )}
      {showRaw ? (
        <pre className="plan-raw">{raw}</pre>
      ) : (
        <div className="plan-tree" style={{ "--plan-cols": template } as React.CSSProperties}>
          <div className="plan-row plan-head">
            <div>{t("Operation")}</div>
            {columns.map((c) => (
              <div key={c} className="num">
                {c === "share" ? (plan!.metric === "time" ? t("Time share") : t("Cost share")) : columnTitle(c, plan!)}
              </div>
            ))}
          </div>
          {plan!.roots.map((r) => (
            <NodeRows
              key={r.id}
              node={r}
              depth={0}
              columns={columns}
              plan={plan!}
              translate={out.format === "mysql-json" || out.format === "mariadb-json"}
              collapsed={collapsed}
              details={details}
              onToggle={(id) => setCollapsed((s) => toggle(s, id))}
              onDetails={(id) => setDetails((s) => toggle(s, id))}
            />
          ))}
          {plan!.props.length > 0 && (
            <div className="plan-notes">
              {plan!.props.map((p, i) => (
                <div key={i}>
                  <span className="muted">{p.label}:</span> {p.value}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function summary(out: ExplainOutput, plan: Plan | null): string {
  const parts = [out.analyzed ? "EXPLAIN ANALYZE" : "EXPLAIN"];
  if (plan?.planningMs !== undefined) parts.push(t("planning {time}", { time: fmtMs(plan.planningMs) }));
  if (plan?.executionMs !== undefined) parts.push(t("execution {time}", { time: fmtMs(plan.executionMs) }));
  else parts.push(fmtMs(out.elapsedMs));
  return parts.join(" · ");
}

function columnTitle(c: Column, plan: Plan): string {
  switch (c) {
    case "time":
      return t("Time");
    case "rows":
      return plan.analyzed ? t("Rows (est.)") : t("Est. rows");
    case "loops":
      return t("Loops");
    default:
      return t("Cost");
  }
}

interface RowProps {
  node: PlanNode;
  depth: number;
  columns: Column[];
  plan: Plan;
  /** The operations are named by RustGrip (MySQL / MariaDB JSON): translate them. */
  translate: boolean;
  collapsed: Set<number>;
  details: Set<number>;
  onToggle: (id: number) => void;
  onDetails: (id: number) => void;
}

function NodeRows(p: RowProps) {
  const { node: n, plan } = p;
  const open = !p.collapsed.has(n.id);
  const showDetails = p.details.has(n.id);
  const conds = n.props.filter((x) => x.cond);
  const others = n.props.filter((x) => !x.cond);
  const hot = (n.share ?? 0) >= HOT_SHARE;
  return (
    <>
      <div className={`plan-row ${hot ? "hot" : ""} ${n.neverExecuted ? "never" : ""} ${others.length ? "has-details" : ""}`} onClick={() => others.length && p.onDetails(n.id)}>
        <div className="plan-op" style={{ paddingLeft: 6 + p.depth * 18 }}>
          {n.children.length ? (
            <button
              className="plan-chevron"
              onClick={(e) => {
                e.stopPropagation();
                p.onToggle(n.id);
              }}
              title={open ? t("Collapse") : t("Expand")}
            >
              {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
          ) : (
            <span className="plan-chevron" />
          )}
          <div className="plan-op-body">
            {n.label && <div className="plan-label">{t(n.label)}</div>}
            <div className="plan-title">
              <b>{p.translate ? opText(n.op) : n.op}</b>
              {n.relation && (
                <span className="plan-rel">
                  {" "}
                  {t("on")} <span>{n.relation}</span>
                </span>
              )}
              {n.index && (
                <span className="plan-idx">
                  {" "}
                  {t("using")} <span>{n.index}</span>
                </span>
              )}
              {n.fullScan && (
                <span
                  className={`plan-badge ${n.bigScan ? "warn" : ""}`}
                  title={n.bigScan ? t("Reads the whole table, and it's big: an index on the filtered columns may help") : t("Reads the whole table")}
                >
                  {n.bigScan && <TriangleAlert size={11} />} {t("Full scan")}
                </span>
              )}
              {n.misestimate && (
                <span className="plan-badge warn" title={t("The planner expected {est} rows and got {actual}: stale statistics (ANALYZE the table) or correlated conditions", { est: fmtNum(n.rows!), actual: fmtNum(n.actualRows!) })}>
                  <TriangleAlert size={11} /> {n.misestimate.under ? t("{factor}× more rows than estimated", { factor: fmtFactor(n.misestimate.factor) }) : t("{factor}× fewer rows than estimated", { factor: fmtFactor(n.misestimate.factor) })}
                </span>
              )}
              {n.neverExecuted && <span className="plan-badge">{t("never executed")}</span>}
              {others.length > 0 && <span className="plan-more">{showDetails ? "−" : "+"}{others.length}</span>}
            </div>
            {conds.map((c, i) => (
              <div key={i} className="plan-cond">
                <span className="muted">{t(c.label)}:</span> <code>{c.value}</code>
              </div>
            ))}
            {showDetails &&
              others.map((c, i) => (
                <div key={i} className="plan-prop">
                  <span className="muted">{t(c.label)}:</span> {c.value}
                </div>
              ))}
          </div>
        </div>
        {p.columns.map((c) => (
          <div key={c} className="num">
            {cell(c, n, plan)}
          </div>
        ))}
      </div>
      {open && n.children.map((c) => <NodeRows key={c.id} {...p} node={c} depth={p.depth + 1} />)}
    </>
  );
}

function cell(c: Column, n: PlanNode, plan: Plan) {
  switch (c) {
    case "share": {
      if (n.share === undefined) return null;
      const pct = n.share * 100;
      const self = plan.metric === "time" ? n.selfTime : n.selfCost;
      return (
        <div
          className={`plan-share ${n.share >= 0.5 ? "very" : n.share >= HOT_SHARE ? "hot" : ""}`}
          title={plan.metric === "time" ? t("Own time (children excluded): {time}", { time: fmtMs(self ?? 0) }) : t("Own cost (children excluded): {cost}", { cost: fmtNum(self ?? 0) })}
        >
          <div className="plan-bar">
            <div style={{ width: `${Math.min(100, pct)}%` }} />
          </div>
          <span>{pct < 1 && pct > 0 ? "<1" : Math.round(pct)}%</span>
        </div>
      );
    }
    case "time":
      return n.time !== undefined ? <span title={n.selfTime !== undefined ? t("Own time (children excluded): {time}", { time: fmtMs(n.selfTime) }) : undefined}>{fmtMs(n.time)}</span> : null;
    case "rows":
      if (plan.analyzed && n.actualRows !== undefined) {
        return (
          <span className={n.misestimate ? "plan-mis" : ""}>
            {fmtNum(n.actualRows)}
            {n.rows !== undefined && <span className="muted"> ({fmtNum(n.rows)})</span>}
          </span>
        );
      }
      return n.rows !== undefined ? fmtNum(n.rows) : null;
    case "loops":
      return n.loops !== undefined ? fmtNum(n.loops) : null;
    case "cost":
      return n.cost !== undefined ? (
        <span title={n.startupCost !== undefined ? t("Startup {startup}, total {total}", { startup: fmtNum(n.startupCost), total: fmtNum(n.cost) }) : undefined}>{fmtNum(n.cost)}</span>
      ) : null;
  }
}

/** An operation named by RustGrip, in the UI's language (the servers' own names stay as they are). */
function opText(op: string): string {
  const block = /^Query block #(\d+)$/.exec(op);
  return block ? t("Query block #{id}", { id: block[1] }) : t(op);
}

function fmtNum(v: number): string {
  return v.toLocaleString(locale(), { maximumFractionDigits: Math.abs(v) < 10 ? 2 : Math.abs(v) < 1000 ? 1 : 0 });
}

function fmtFactor(f: number): string {
  return Math.round(f).toLocaleString(locale());
}
