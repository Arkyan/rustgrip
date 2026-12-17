import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  CircleAlert,
  CircleCheck,
  ClipboardCopy,
  Diff,
  KeyRound,
  LoaderCircle,
  Minus,
  Play,
  Plus,
  RefreshCw,
  Save,
  Square,
  SquareTerminal,
  Table,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  api,
  errorMessage,
  isSql,
  KIND_LABEL,
  type Cell,
  type ConnectInfo,
  type ConnectionConfig,
  type DataCompareResult,
  type SchemaSnapshot,
  type SyncOptions,
} from "../api";
import type { ConnState, ConsoleTab } from "../App";
import { pairTables, defaultKey, commonColumns, volatileColumns, matchName, jobsOf } from "../dataCompare";
import { monaco } from "../monaco";
import { monacoTheme } from "../theme";
import { t, tn } from "../i18n";
import { toast } from "./Toasts";
import { confirmDialog } from "./Dialogs";
import { KindIcon } from "./KindIcon";
import { defaultTarget, language, Problem, rankConnections, SYSTEM_SCHEMAS } from "./SchemaCompare";
import "../dataCompare.css";

/** One side of a data comparison: a table, or a whole schema when `table` is left out. */
export interface DataCompareRef {
  connId: string;
  namespace: string;
  table?: string;
}

/** What a "datacompare" tab compares against (its source is the tab's connId / namespace). */
export interface DataCompareTab {
  targetConnId: string;
  targetNamespace: string;
  /** Table mode: the source and target tables. */
  table?: string;
  targetTable?: string;
  /** Just opened from the picker: compare at once (a restored tab waits for a click). */
  fresh?: boolean;
}

let openPicker: ((source: DataCompareRef | null) => void) | null = null;

/** Opens the "Compare data with…" dialog. */
export const compareData = (source: DataCompareRef | null) => openPicker?.(source);

interface HostProps {
  connections: ConnectionConfig[];
  conn: Record<string, ConnState>;
  onConnect: (id: string) => Promise<ConnectInfo | null>;
  onOpen: (source: DataCompareRef, target: DataCompareRef) => void;
}

export function DataCompareHost(p: HostProps) {
  const [req, setReq] = useState<{ source: DataCompareRef | null } | null>(null);
  useEffect(() => {
    openPicker = (source) => setReq({ source });
    return () => {
      openPicker = null;
    };
  }, []);
  if (!req) return null;
  return <Picker {...p} connections={p.connections.filter((c) => isSql(c.kind))} initial={req.source} onClose={() => setReq(null)} />;
}

type Loaded<T> = T | "loading" | "error";

function Picker({ connections, conn, onConnect, onOpen, initial, onClose }: HostProps & { initial: DataCompareRef | null; onClose: () => void }) {
  const firstSource = initial?.connId ?? (connections.find((c) => conn[c.id]?.status === "connected") ?? connections[0])?.id ?? "";
  const [mode, setMode] = useState<"tables" | "schemas">(initial && !initial.table ? "schemas" : "tables");
  const [srcId, setSrcId] = useState(firstSource);
  const [srcNs, setSrcNs] = useState(initial?.namespace ?? "");
  const [srcTable, setSrcTable] = useState(initial?.table ?? "");
  const [tgtId, setTgtId] = useState(() => defaultTarget(connections, connections.find((c) => c.id === firstSource))?.id ?? "");
  const [tgtNs, setTgtNs] = useState("");
  const [tgtTable, setTgtTable] = useState("");
  const [namespaces, setNamespaces] = useState<Record<string, Loaded<string[]>>>({});
  const [tables, setTables] = useState<Record<string, Loaded<string[]>>>({});

  const src = connections.find((c) => c.id === srcId);
  const tgt = connections.find((c) => c.id === tgtId);

  const loadNamespaces = async (id: string) => {
    if (!id || namespaces[id]) return;
    const info = conn[id]?.status === "connected" ? conn[id].info : undefined;
    if (info) return setNamespaces((n) => ({ ...n, [id]: info.namespaces }));
    setNamespaces((n) => ({ ...n, [id]: "loading" }));
    const got = await onConnect(id);
    setNamespaces((n) => ({ ...n, [id]: got ? got.namespaces : "error" }));
  };
  const loadTables = (id: string, ns: string) => {
    const k = `${id}\u0000${ns}`;
    if (!id || !ns || tables[k] || !Array.isArray(namespaces[id])) return;
    setTables((m) => ({ ...m, [k]: "loading" }));
    api.listTables(id, ns).then(
      (list) => setTables((m) => ({ ...m, [k]: list.filter((x) => x.kind === "table").map((x) => x.name) })),
      () => setTables((m) => ({ ...m, [k]: "error" })),
    );
  };
  const tablesOf = (id: string, ns: string) => tables[`${id}\u0000${ns}`];

  useEffect(() => {
    loadNamespaces(srcId);
    loadNamespaces(tgtId);
  }, [srcId, tgtId]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickNs = (c: ConnectionConfig | undefined, list: string[], prefer: string[]) =>
    prefer.find((n) => n && list.includes(n)) ?? (c?.database && list.includes(c.database) ? c.database : list.find((n) => !SYSTEM_SCHEMAS.has(n)) ?? list[0] ?? "");
  const srcList = Array.isArray(namespaces[srcId]) ? (namespaces[srcId] as string[]) : null;
  const tgtList = Array.isArray(namespaces[tgtId]) ? (namespaces[tgtId] as string[]) : null;
  useEffect(() => {
    if (srcList && !srcList.includes(srcNs)) setSrcNs(pickNs(src, srcList, [initial?.namespace ?? ""]));
  }, [srcList, srcId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!tgtList || tgtList.includes(tgtNs)) return;
    const sameConn = tgtId === srcId;
    // Tables of one schema can be compared with each other; two schemas need two.
    setTgtNs(sameConn && mode === "schemas" ? (tgtList.find((n) => n !== srcNs && !SYSTEM_SCHEMAS.has(n)) ?? srcNs) : pickNs(tgt, tgtList, [srcNs]));
  }, [tgtList, tgtId, srcNs]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (mode === "tables") {
      loadTables(srcId, srcNs);
      loadTables(tgtId, tgtNs);
    }
  }, [mode, srcId, srcNs, tgtId, tgtNs, namespaces]); // eslint-disable-line react-hooks/exhaustive-deps

  // Default tables: the source's first, the target's of the same name.
  const srcTables = tablesOf(srcId, srcNs);
  const tgtTables = tablesOf(tgtId, tgtNs);
  useEffect(() => {
    if (Array.isArray(srcTables) && !srcTables.includes(srcTable)) setSrcTable(srcTables.includes(initial?.table ?? "") ? initial!.table! : (srcTables[0] ?? ""));
  }, [srcTables]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!Array.isArray(tgtTables)) return;
    const sameSchema = tgtId === srcId && tgtNs === srcNs;
    const match = matchName(srcTable, tgtTables);
    if (sameSchema) {
      if (!tgtTables.includes(tgtTable) || tgtTable === srcTable) setTgtTable(tgtTables.find((n) => n !== srcTable) ?? "");
    } else if (match !== null) setTgtTable(match);
    else if (!tgtTables.includes(tgtTable)) setTgtTable(tgtTables[0] ?? "");
  }, [tgtTables, srcTable]); // eslint-disable-line react-hooks/exhaustive-deps

  const same = srcId === tgtId && srcNs === tgtNs && (mode === "schemas" || srcTable === tgtTable);
  const kindDiffers = !!src && !!tgt && src.kind !== tgt.kind && !(["mysql", "mariadb"].includes(src.kind) && ["mysql", "mariadb"].includes(tgt.kind));
  const ready = !!src && !!tgt && !!srcNs && !!tgtNs && !same && (mode === "schemas" || (!!srcTable && !!tgtTable));

  const swap = () => {
    setSrcId(tgtId);
    setTgtId(srcId);
    setSrcNs(tgtNs);
    setTgtNs(srcNs);
    setSrcTable(tgtTable);
    setTgtTable(srcTable);
  };

  const connOptions = (of: ConnectionConfig | undefined, other: ConnectionConfig | undefined) => {
    const { same: inFolder, others } = rankConnections(connections, of);
    const option = (c: ConnectionConfig) => (
      <option key={c.id} value={c.id}>
        {c.name}
        {other && c.kind !== other.kind ? ` (${KIND_LABEL[c.kind]})` : ""}
      </option>
    );
    if (!of || !inFolder.length || !others.length) return connections.map(option);
    return (
      <>
        <optgroup label={of.folder ? t("Folder {name}", { name: of.folder }) : t("No folder")}>{inFolder.map(option)}</optgroup>
        <optgroup label={t("Other connections")}>{others.map(option)}</optgroup>
      </>
    );
  };

  const side = (
    title: string,
    c: ConnectionConfig | undefined,
    id: string,
    setId: (id: string) => void,
    ns: string,
    setNs: (ns: string) => void,
    table: string,
    setTable: (t: string) => void,
    other?: ConnectionConfig,
  ) => {
    const list = namespaces[id];
    const tlist = tablesOf(id, ns);
    return (
      <div className="rel-side">
        <span className="small muted">{title}</span>
        <select className="select wide" value={id} onChange={(e) => setId(e.target.value)} aria-label={t("Connection")}>
          {connOptions(other ?? c, other)}
        </select>
        {list === "loading" ? (
          <span className="small muted">
            <LoaderCircle size={12} className="spin" /> {t("Connecting…")}
          </span>
        ) : list === "error" ? (
          <span className="small err">{t("Couldn't connect")}</span>
        ) : (
          <select className="select wide" value={ns} onChange={(e) => setNs(e.target.value)} disabled={!list} aria-label={t("Schema")}>
            {(list ?? []).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        )}
        {mode === "tables" &&
          (tlist === "loading" ? (
            <span className="small muted">
              <LoaderCircle size={12} className="spin" /> {t("Loading…")}
            </span>
          ) : tlist === "error" ? (
            <span className="small err">{t("Couldn't list the tables")}</span>
          ) : (
            <select className="select wide" value={table} onChange={(e) => setTable(e.target.value)} disabled={!tlist} aria-label={t("Table")}>
              {(tlist ?? []).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          ))}
      </div>
    );
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal relation-dialog" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="modal-head">
          <h2>{t("Compare data")}</h2>
          <button className="icon-btn" onClick={onClose} title={t("Close")} aria-label={t("Close")}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <p className="dialog-message">
            {t("Compares the rows of two tables, matched on their key, and writes the SQL that makes the target's rows the same as the source's. Nothing runs without your confirmation.")}
          </p>
          <div className="segmented dc-mode">
            <button className={mode === "tables" ? "on" : ""} onClick={() => setMode("tables")}>
              {t("Two tables")}
            </button>
            <button className={mode === "schemas" ? "on" : ""} onClick={() => setMode("schemas")}>
              {t("Two schemas (tables of the same name)")}
            </button>
          </div>
          <div className="rel-flow">
            {side(t("Source (the reference)"), src, srcId, setSrcId, srcNs, setSrcNs, srcTable, setSrcTable)}
            <button className="icon-btn cmp-swap" title={t("Swap source and target")} aria-label={t("Swap source and target")} onClick={swap}>
              <ArrowLeftRight size={16} />
            </button>
            {side(t("Target (to update)"), tgt, tgtId, setTgtId, tgtNs, setTgtNs, tgtTable, setTgtTable, src)}
          </div>
          {kindDiffers && (
            <div className="warn-line">
              <TriangleAlert size={13} />{" "}
              {t("{source} and {target}: values are compared by meaning (numbers, dates, text), and the script is written for {target}. Check it before running it.", {
                source: KIND_LABEL[src!.kind],
                target: KIND_LABEL[tgt!.kind],
              })}
            </div>
          )}
          {same && !!srcNs && (
            <div className="warn-line">
              <TriangleAlert size={13} /> {mode === "tables" ? t("Pick another table to compare with.") : t("Pick another schema or connection to compare with.")}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <div className="grow" />
          <button className="btn btn-ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button
            className="btn btn-primary"
            disabled={!ready}
            onClick={() => {
              const table = mode === "tables";
              onOpen({ connId: srcId, namespace: srcNs, table: table ? srcTable : undefined }, { connId: tgtId, namespace: tgtNs, table: table ? tgtTable : undefined });
              onClose();
            }}
          >
            <Diff size={14} /> {t("Compare")}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- the comparison tab -----------------------------------------------------------------------------

interface ViewProps {
  tab: ConsoleTab;
  connections: ConnectionConfig[];
  conn: Record<string, ConnState>;
  onConnect: (id: string) => Promise<unknown>;
  onUpdate: (patch: Partial<ConsoleTab>) => void;
  onOpenConsole: (connId: string, namespace: string, sql: string) => void;
}

type Status = "idle" | "queued" | "running" | "done" | "error" | "cancelled";

interface Pair {
  source: string;
  target: string;
  /** Columns on both sides (source names). */
  columns: string[];
  key: string[];
  exclude: string[];
  status: Status;
  result?: DataCompareResult;
  error?: string;
  job?: number;
}

type Category = "different" | "onlySource" | "onlyTarget";

let nextJob = Math.floor(Math.random() * 1e9);

const total = (r: DataCompareResult) => r.counts.different + r.counts.onlySource + r.counts.onlyTarget;

const PAGE = 200;

export function DataCompareView({ tab, connections, conn, onConnect, onUpdate, onOpenConsole }: ViewProps) {
  const target = tab.dataCompare!;
  const src = connections.find((c) => c.id === tab.connId);
  const tgt = connections.find((c) => c.id === target.targetConnId);
  const srcNs = tab.namespace ?? "";
  const tgtNs = target.targetNamespace;
  const tableMode = !!target.table;
  const [snapshots, setSnapshots] = useState<{ source: SchemaSnapshot; target: SchemaSnapshot } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pairs, setPairs] = useState<Pair[]>([]);
  const [lonely, setLonely] = useState<{ onlySource: string[]; onlyTarget: string[] }>({ onlySource: [], onlyTarget: [] });
  const [selected, setSelected] = useState(0);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ sourceRows: number; targetRows: number } | null>(null);
  const [view, setView] = useState<"rows" | "script">("rows");
  const [reload, setReload] = useState(0);
  const pairsRef = useRef<Pair[]>([]);
  pairsRef.current = pairs;
  const stop = useRef(false);
  const current = useRef<number | null>(null);

  const connected = (id: string | undefined) => !!id && conn[id]?.status === "connected";
  const bothConnected = connected(src?.id) && connected(tgt?.id);

  useEffect(() => {
    for (const c of [src, tgt]) if (c && conn[c.id]?.status !== "connected" && conn[c.id]?.status !== "connecting" && conn[c.id]?.status !== "error") onConnect(c.id);
  }, [src?.id, tgt?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Both structures: tables to pair, their columns and keys.
  useEffect(() => {
    if (!src || !tgt || !bothConnected) return;
    let live = true;
    setError(null);
    Promise.all([api.schemaSnapshot(src.id, srcNs), api.schemaSnapshot(tgt.id, tgtNs)]).then(
      ([source, target]) => live && setSnapshots({ source, target }),
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [src?.id, tgt?.id, srcNs, tgtNs, bothConnected, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  // The pairs, keeping the user's key and exclusions when the structure is read again.
  useEffect(() => {
    if (!snapshots) return;
    let list: Pair[];
    if (tableMode) {
      const s = snapshots.source.tables.find((x) => x.name === target.table);
      const g = snapshots.target.tables.find((x) => x.name === target.targetTable);
      if (!s || !g) {
        setError(t("Table {name} not found", { name: !s ? `${srcNs}.${target.table}` : `${tgtNs}.${target.targetTable}` }));
        return;
      }
      const columns = commonColumns(s, g);
      const key = defaultKey(s);
      list = [{ source: s.name, target: g.name, columns, key: key && key.every((k) => columns.includes(k)) ? key : [], exclude: [], status: "idle" }];
      setLonely({ onlySource: [], onlyTarget: [] });
    } else {
      const p = pairTables(snapshots.source.tables, snapshots.target.tables);
      list = p.pairs.map((x) => ({ source: x.source, target: x.target, columns: x.columns, key: x.key ?? [], exclude: [], status: "idle" }));
      setLonely({ onlySource: p.onlySource, onlyTarget: p.onlyTarget });
    }
    const before = pairsRef.current;
    // The new pairs start without a result: the old comparisons' rows are released.
    releaseJobs(before);
    list = list.map((p) => {
      const old = before.find((o) => o.source === p.source && o.target === p.target);
      const keep = (cols: string[]) => cols.filter((c) => p.columns.includes(c));
      if (old) return { ...p, key: keep(old.key).length ? keep(old.key) : p.key, exclude: keep(old.exclude) };
      return { ...p, exclude: volatileColumns(p.columns).filter((c) => !p.key.includes(c)) };
    });
    setPairs(list);
    if (target.fresh) {
      onUpdate({ dataCompare: { ...target, fresh: false } });
      run(list.map((_, i) => i), list);
    }
  }, [snapshots]); // eslint-disable-line react-hooks/exhaustive-deps

  // Comparisons are forgotten with the tab.
  useEffect(
    () => () => {
      stop.current = true;
      if (current.current !== null) api.dataCompareCancel(current.current).catch(() => {});
      const jobs = jobsOf(pairsRef.current);
      if (jobs.length) api.dataCompareRelease(jobs).catch(() => {});
    },
    [],
  );

  /** Forgets the backend comparisons of pairs that are replaced (not the one running). */
  const releaseJobs = (list: Pair[]) => {
    const jobs = jobsOf(list, current.current);
    if (jobs.length) api.dataCompareRelease(jobs).catch(() => {});
  };

  const patch = (i: number, p: Partial<Pair>) => setPairs((list) => list.map((x, n) => (n === i ? { ...x, ...p } : x)));

  /** Compares the pairs `which`, one after the other. */
  const run = async (which: number[], list = pairsRef.current) => {
    if (!src || !tgt || running) return;
    const todo = which.filter((i) => list[i]?.key.length);
    if (!todo.length) return;
    stop.current = false;
    setRunning(true);
    setPairs((l) => l.map((x, n) => (todo.includes(n) ? { ...x, status: "queued", error: undefined } : x)));
    for (const i of todo) {
      if (stop.current) break;
      const p = pairsRef.current[i] ?? list[i];
      if (p.job !== undefined) api.dataCompareRelease([p.job]).catch(() => {});
      const job = ++nextJob;
      current.current = job;
      patch(i, { status: "running", job, result: undefined });
      setProgress({ sourceRows: 0, targetRows: 0 });
      const timer = window.setInterval(() => {
        api.dataCompareProgress(job).then((pr) => pr && current.current === job && setProgress(pr), () => {});
      }, 250);
      try {
        const result = await api.dataCompare(src.id, tgt.id, {
          job,
          source: { namespace: srcNs, table: p.source },
          target: { namespace: tgtNs, table: p.target },
          key: p.key,
          exclude: p.exclude,
        });
        patch(i, { status: "done", result });
      } catch (e) {
        const cancelled = String(e).includes("Comparison cancelled");
        patch(i, { status: cancelled ? "cancelled" : "error", error: cancelled ? undefined : errorMessage(e) });
        if (cancelled) stop.current = true;
      } finally {
        window.clearInterval(timer);
      }
    }
    setPairs((l) => l.map((x) => (x.status === "queued" ? { ...x, status: "idle" } : x)));
    current.current = null;
    setProgress(null);
    setRunning(false);
  };

  const cancel = () => {
    stop.current = true;
    if (current.current !== null) api.dataCompareCancel(current.current).catch(() => {});
  };

  const swap = () => {
    if (!tgt) return;
    const t2 = { ...target, targetConnId: tab.connId ?? "", targetNamespace: srcNs, table: target.targetTable, targetTable: target.table, fresh: false };
    onUpdate({ connId: tgt.id, namespace: tgtNs, dataCompare: t2, title: titleOf(t2.table ?? tgtNs, t2.targetTable ?? srcNs) });
    releaseJobs(pairsRef.current);
    setPairs([]);
    setSnapshots(null);
    setReload((n) => n + 1);
  };

  const sideChip = (c: ConnectionConfig | undefined, ns: string, table?: string) => (
    <span className="cmp-chip" style={{ "--tab-color": c?.color || "var(--accent)" } as React.CSSProperties}>
      {c && <KindIcon kind={c.kind} size={13} />}
      <b>{c?.name ?? t("(deleted connection)")}</b>
      <span className="muted">{table ? `${ns}.${table}` : ns}</span>
    </span>
  );

  const done = pairs.filter((p) => p.status === "done" && p.result);
  const differing = done.filter((p) => total(p.result!) > 0);
  const pair = pairs[selected];
  const runningIndex = pairs.findIndex((p) => p.status === "running");

  let body: React.ReactNode;
  if (!src || !tgt) body = <Problem text={t("One of the connections of this comparison no longer exists.")} />;
  else if (error) body = <Problem text={error} />;
  else if (!snapshots || (!pairs.length && tableMode))
    body = (
      <div className="results-empty">
        <LoaderCircle size={18} className="spin" /> {bothConnected ? t("Reading both structures…") : t("Connecting…")}
      </div>
    );
  else if (view === "script")
    body = (
      <ScriptPanel
        pairs={differing}
        kind={tgt.kind}
        header={[
          t("Makes the rows of {target} the same as those of {source}.", {
            target: `${tgt.name} · ${tgtNs}${tableMode ? `.${target.targetTable}` : ""}`,
            source: `${src.name} · ${srcNs}${tableMode ? `.${target.table}` : ""}`,
          }),
          t("Generated by RustGrip: review it before running it."),
        ]}
        fileName={`${tableMode ? target.targetTable : tgtNs}-sync.sql`}
        targetName={`${tgt.name} · ${tgtNs}`}
        onOpenConsole={(sql) => onOpenConsole(tgt.id, tgtNs, sql)}
        onApply={async (opts) => {
          const jobs = differing.map((p) => p.job!);
          const n = await api.dataCompareApply(tgt.id, jobs, opts);
          toast.success(tn(n, "{n} row changed on the target", "{n} rows changed on the target"));
          const again = differing.map((p) => pairs.indexOf(p));
          setView("rows");
          run(again);
        }}
      />
    );
  else
    body = (
      <div className={tableMode ? "dc-body single" : "dc-body"}>
        {!tableMode && (
          <div className="dc-list">
            {pairs.length === 0 && <div className="cmp-same">{t("No table of the same name on both sides.")}</div>}
            {pairs.map((p, i) => (
              <button key={p.source} className={`dc-pair ${i === selected ? "on" : ""}`} onClick={() => setSelected(i)}>
                <Table size={13} className="ic-table" />
                <span className="dc-pair-name mono" title={p.source === p.target ? p.source : `${p.source} → ${p.target}`}>
                  {p.source === p.target ? p.source : `${p.source} → ${p.target}`}
                </span>
                <PairStatus p={p} />
              </button>
            ))}
            {[...lonely.onlySource.map((n) => [n, t("only in source")]), ...lonely.onlyTarget.map((n) => [n, t("only in target")])].map(([n, why]) => (
              <div key={`${why}:${n}`} className="dc-pair lonely" title={t("Not compared: the table exists on one side only (see Compare schema)")}>
                <Table size={13} className="muted" />
                <span className="dc-pair-name mono">{n}</span>
                <span className="small muted">{why}</span>
              </div>
            ))}
          </div>
        )}
        {pair ? (
          <PairDetails
            key={`${pair.source}:${pair.target}`}
            p={pair}
            running={running}
            progress={pair.status === "running" ? progress : null}
            onChange={(x) => patch(selected, x)}
            onCompare={() => run([selected])}
          />
        ) : (
          <div />
        )}
      </div>
    );

  const tablesWithKey = pairs.filter((p) => p.key.length).length;
  return (
    <div className="cmp dc">
      <div className="toolbar cmp-toolbar">
        {sideChip(tgt, tgtNs, target.targetTable)}
        <span className="muted small">{t("becomes like")}</span>
        {sideChip(src, srcNs, target.table)}
        <button className="icon-btn" title={t("Swap source and target")} aria-label={t("Swap source and target")} onClick={swap} disabled={running}>
          <ArrowLeftRight size={14} />
        </button>
        <button className="icon-btn" title={t("Read the structures again")} aria-label={t("Read the structures again")} onClick={() => setReload((n) => n + 1)} disabled={running || !bothConnected}>
          <RefreshCw size={14} />
        </button>
        {running ? (
          <button className="btn btn-stop" onClick={cancel} title={t("Stops the comparison")}>
            <Square size={12} /> {t("Stop")}
          </button>
        ) : tableMode ? null : (
          <button className="btn" onClick={() => run(pairs.map((_, i) => i))} disabled={!tablesWithKey || !bothConnected}>
            <Play size={13} /> {done.length ? t("Compare all again") : t("Compare all")}
          </button>
        )}
        {running && !tableMode && runningIndex >= 0 && (
          <span className="small muted">{t("Table {n} of {total}", { n: pairs.filter((p) => p.status === "done" || p.status === "error").length + 1, total: pairs.filter((p) => p.key.length).length })}</span>
        )}
        <div className="grow" />
        <div className="segmented">
          <button className={view === "rows" ? "on" : ""} onClick={() => setView("rows")}>
            {t("Differences")}
          </button>
          <button className={view === "script" ? "on" : ""} onClick={() => setView("script")} disabled={running || !differing.length} title={!differing.length ? t("Nothing to synchronise yet") : undefined}>
            {t("Sync script")}
          </button>
        </div>
      </div>
      {body}
    </div>
  );
}

const titleOf = (source: string, target: string) => `${t("Data")} · ${source} → ${target}`;
export const dataCompareTitle = titleOf;

function PairStatus({ p }: { p: Pair }) {
  if (p.status === "running" || p.status === "queued") return <LoaderCircle size={12} className={p.status === "running" ? "spin" : "muted"} />;
  if (p.status === "error") return <CircleAlert size={13} className="err" aria-label={t("Error")} />;
  if (!p.key.length)
    return (
      <span className="small dc-warn" title={t("No primary key or unique NOT NULL key: pick the key columns")}>
        {t("no key")}
      </span>
    );
  if (p.status === "cancelled") return <span className="small muted">{t("stopped")}</span>;
  if (p.status !== "done" || !p.result) return null;
  const c = p.result.counts;
  if (!total(p.result)) return <CircleCheck size={13} className="dc-ok" aria-label={t("Identical")} />;
  return (
    <span className="dc-mini mono">
      {c.different > 0 && <span className="dc-c-diff">≠{c.different.toLocaleString()}</span>}
      {c.onlySource > 0 && <span className="dc-c-src">+{c.onlySource.toLocaleString()}</span>}
      {c.onlyTarget > 0 && <span className="dc-c-tgt">−{c.onlyTarget.toLocaleString()}</span>}
    </span>
  );
}

function PairDetails({
  p,
  running,
  progress,
  onChange,
  onCompare,
}: {
  p: Pair;
  running: boolean;
  progress: { sourceRows: number; targetRows: number } | null;
  onChange: (x: Partial<Pair>) => void;
  onCompare: () => void;
}) {
  const r = p.result;
  const [cat, setCat] = useState<Category>(() => (r && !r.counts.different ? (r.counts.onlySource ? "onlySource" : "onlyTarget") : "different"));
  const [options, setOptions] = useState(!p.key.length);
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [cat, r]);
  useEffect(() => {
    if (r && r.counts[cat] === 0) {
      const first = (["different", "onlySource", "onlyTarget"] as Category[]).find((c) => r.counts[c] > 0);
      if (first) setCat(first);
    }
  }, [r]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleKey = (c: string) => onChange({ key: p.key.includes(c) ? p.key.filter((k) => k !== c) : [...p.key, c], exclude: p.exclude.filter((e) => e !== c) });
  const toggleExclude = (c: string) => onChange({ exclude: p.exclude.includes(c) ? p.exclude.filter((e) => e !== c) : [...p.exclude, c] });
  const stale = !!r && (r.key.join("\u0000") !== p.key.join("\u0000") || [...r.excluded].sort().join("\u0000") !== [...p.exclude].sort().join("\u0000"));

  return (
    <div className="dc-details">
      <div className="dc-head">
        <b className="mono">{p.source === p.target ? p.source : `${p.source} → ${p.target}`}</b>
        <span className="small muted">
          <KeyRound size={11} /> {p.key.length ? p.key.join(", ") : t("no key")}
          {p.exclude.length > 0 && <> · {t("ignored: {columns}", { columns: p.exclude.join(", ") })}</>}
        </span>
        <button className={`btn btn-ghost ${options ? "on" : ""}`} onClick={() => setOptions(!options)} aria-expanded={options}>
          {t("Key and columns")}
        </button>
        <div className="grow" />
        {r && !running && (
          <span className="small muted">
            {t("{source} source rows, {target} target rows", { source: r.sourceRows, target: r.targetRows })} · {(r.elapsedMs / 1000).toFixed(1)} s
          </span>
        )}
        <button className={stale || !r ? "btn btn-primary" : "btn"} onClick={onCompare} disabled={running || !p.key.length}>
          <Play size={13} /> {r ? t("Compare again") : t("Compare")}
        </button>
      </div>
      {options && (
        <div className="dc-options">
          <div className="dc-opt-row">
            <span className="small muted dc-opt-label">{t("Key")}</span>
            <div className="chips">
              {p.columns.map((c) => (
                <button key={c} className={`chip ${p.key.includes(c) ? "on" : ""}`} onClick={() => toggleKey(c)} aria-pressed={p.key.includes(c)}>
                  {p.key.includes(c) && <span className="chip-n">{p.key.indexOf(c) + 1}</span>}
                  {c}
                </button>
              ))}
            </div>
          </div>
          <div className="dc-opt-row">
            <span className="small muted dc-opt-label">{t("Ignore")}</span>
            <div className="chips">
              {p.columns
                .filter((c) => !p.key.includes(c))
                .map((c) => (
                  <button key={c} className={`chip ${p.exclude.includes(c) ? "on dc-excluded" : ""}`} onClick={() => toggleExclude(c)} aria-pressed={p.exclude.includes(c)}>
                    {c}
                  </button>
                ))}
            </div>
          </div>
          <div className="small muted">
            {t("Rows are matched on the key (it must be unique on both sides). Ignored columns aren't compared nor updated, but new rows get their value.")}
          </div>
        </div>
      )}
      {p.status === "running" || p.status === "queued" ? (
        <div className="results-empty">
          <LoaderCircle size={18} className="spin" />{" "}
          {p.status === "queued"
            ? t("Waiting…")
            : progress
              ? t("Reading both tables in key order… {source} / {target} rows", { source: progress.sourceRows, target: progress.targetRows })
              : t("Reading both tables in key order…")}
        </div>
      ) : p.status === "error" ? (
        <Problem text={p.error ?? ""} />
      ) : !p.key.length ? (
        <div className="results-empty">
          <TriangleAlert size={16} className="dc-warn" /> {t("This table has no primary key nor unique NOT NULL key: pick the columns that identify a row.")}
        </div>
      ) : !r ? (
        <div className="results-empty">{p.status === "cancelled" ? t("Stopped.") : t("Not compared yet.")}</div>
      ) : (
        <>
          <div className="dc-summary">
            <span className="dc-count dc-ok">
              <CircleCheck size={13} /> {tn(r.counts.identical, "{n} identical", "{n} identical")}
            </span>
            {(
              [
                ["different", r.counts.different, <Diff size={13} key="d" />, t("Different")],
                ["onlySource", r.counts.onlySource, <Plus size={13} key="s" />, t("Only in source")],
                ["onlyTarget", r.counts.onlyTarget, <Minus size={13} key="t" />, t("Only in target")],
              ] as [Category, number, React.ReactNode, string][]
            ).map(([c, n, icon, label]) => (
              <button key={c} className={`dc-tab dc-tab-${c} ${cat === c ? "on" : ""}`} onClick={() => setCat(c)} disabled={!n}>
                {icon} {label} <span className="dc-tab-n">{n.toLocaleString()}</span>
              </button>
            ))}
            <div className="grow" />
            {stale && <span className="small dc-warn">{t("The key or ignored columns changed: compare again")}</span>}
          </div>
          {(r.onlySourceColumns.length > 0 || r.onlyTargetColumns.length > 0 || !r.complete) && (
            <div className="dc-notes small">
              {r.onlySourceColumns.length > 0 && <span>{t("Columns only in source (not compared): {columns}", { columns: r.onlySourceColumns.join(", ") })}</span>}
              {r.onlyTargetColumns.length > 0 && <span>{t("Columns only in target (not compared): {columns}", { columns: r.onlyTargetColumns.join(", ") })}</span>}
              {!r.complete && (
                <span className="dc-warn">
                  <TriangleAlert size={12} /> {t("Only the first {n} rows of each category are kept (the counts are exact): the full script can be saved to a file.", { n: Math.max(r.different.length, r.onlySource.length, r.onlyTarget.length) })}
                </span>
              )}
            </div>
          )}
          {total(r) === 0 ? (
            <div className="results-empty dc-ok">
              <CircleCheck size={18} /> {t("Same data: every row of both tables is identical.")}
            </div>
          ) : (
            <RowsTable r={r} cat={cat} shown={shown} onMore={() => setShown((n) => n + PAGE * 5)} />
          )}
        </>
      )}
    </div>
  );
}

function Value({ v }: { v: Cell }) {
  if (v === null) return <span className="dc-null">NULL</span>;
  const s = typeof v === "string" ? v : String(v);
  return <>{s.length > 300 ? `${s.slice(0, 300)}…` : s}</>;
}

const cellTitle = (v: Cell) => (v === null ? "NULL" : String(v).slice(0, 2000));

function RowsTable({ r, cat, shown, onMore }: { r: DataCompareResult; cat: Category; shown: number; onMore: () => void }) {
  const head = [...r.key, ...r.columns];
  const nk = r.key.length;
  const rows = cat === "different" ? r.different : cat === "onlySource" ? r.onlySource : r.onlyTarget;
  const kept = rows.length;
  const count = r.counts[cat];
  return (
    <div className="dc-rows">
      <table className="dc-table">
        <thead>
          <tr>
            {cat === "different" && <th className="dc-side" />}
            {head.map((h, i) => (
              <th key={h} className={i < nk ? "dc-key" : ""}>
                {i < nk && <KeyRound size={10} />} {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cat === "different"
            ? r.different.slice(0, shown).map((d, n) => {
                const changed = new Set(d.changed);
                return (
                  <Fragment key={n}>
                    <tr className="dc-row-src">
                      <td className="dc-side" title={t("Source")}>
                        {t("source")}
                      </td>
                      {d.source.map((v, i) =>
                        i < nk ? (
                          <td key={i} rowSpan={2} className="dc-keycell" title={cellTitle(v)}>
                            <Value v={v} />
                          </td>
                        ) : (
                          <td key={i} className={changed.has(i) ? "dc-changed-src" : ""} title={cellTitle(v)}>
                            <Value v={v} />
                          </td>
                        ),
                      )}
                    </tr>
                    <tr className="dc-row-tgt">
                      <td className="dc-side" title={t("Target")}>
                        {t("target")}
                      </td>
                      {d.target.map((v, i) =>
                        i < nk ? null : (
                          <td key={i} className={changed.has(i) ? "dc-changed-tgt" : "dc-same"} title={cellTitle(v)}>
                            <Value v={v} />
                          </td>
                        ),
                      )}
                    </tr>
                  </Fragment>
                );
              })
            : (rows as Cell[][]).slice(0, shown).map((row, n) => (
                <tr key={n} className={cat === "onlySource" ? "dc-row-add" : "dc-row-del"}>
                  {row.map((v, i) => (
                    <td key={i} className={i < nk ? "dc-keycell" : ""} title={cellTitle(v)}>
                      <Value v={v} />
                    </td>
                  ))}
                </tr>
              ))}
        </tbody>
      </table>
      {(shown < kept || kept < count) && (
        <div className="dc-more small muted">
          {t("{shown} of {count} rows shown", { shown: Math.min(shown, kept), count })}
          {shown < kept && (
            <button className="btn btn-ghost" onClick={onMore}>
              {t("Show more")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ScriptPanel({
  pairs,
  kind,
  header,
  fileName,
  targetName,
  onOpenConsole,
  onApply,
}: {
  pairs: Pair[];
  kind: ConnectionConfig["kind"];
  header: string[];
  fileName: string;
  targetName: string;
  onOpenConsole: (sql: string) => void;
  onApply: (o: SyncOptions) => Promise<void>;
}) {
  const [opts, setOpts] = useState<SyncOptions>({ insert: true, update: true, delete: false });
  const [script, setScript] = useState<{ sql: string; statements: number } | { error: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // The editor's element, in state: it is unmounted while an error is shown, and a new one comes back.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const editor = useRef<ReturnType<typeof monaco.editor.create> | null>(null);
  const jobs = useMemo(() => pairs.map((p) => p.job!), [pairs]);
  const complete = pairs.every((p) => p.result?.complete);
  const counts = pairs.reduce(
    (a, p) => ({ i: a.i + p.result!.counts.onlySource, u: a.u + p.result!.counts.different, d: a.d + p.result!.counts.onlyTarget }),
    { i: 0, u: 0, d: 0 },
  );

  useEffect(() => {
    if (!complete) return setScript(null);
    let live = true;
    api.dataCompareScript(jobs, opts, header).then(
      (s) => live && setScript(s),
      (e) => live && setScript({ error: errorMessage(e) }),
    );
    return () => {
      live = false;
    };
  }, [jobs, opts, complete]); // eslint-disable-line react-hooks/exhaustive-deps

  const sql = script && "sql" in script ? script.sql : "";
  useEffect(() => {
    if (!host) return;
    const ed = monaco.editor.create(host, {
      value: "",
      language: language(kind),
      theme: monacoTheme(),
      readOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 13,
      lineHeight: 20,
      padding: { top: 10 },
      scrollBeyondLastLine: false,
      renderLineHighlight: "none",
      tabSize: 2,
    });
    editor.current = ed;
    return () => {
      ed.dispose();
      editor.current = null;
    };
  }, [kind, host]);
  // Runs after the effect above: a new editor gets the script at once.
  useEffect(() => {
    if (editor.current && editor.current.getValue() !== sql) editor.current.setValue(sql);
  }, [sql, host]);

  const statements = script && "sql" in script ? script.statements : 0;
  const copy = () => navigator.clipboard.writeText(sql).then(() => toast.success(t("Copied")));
  const save = async () => {
    try {
      const path = await api.pickFile({ save: true, defaultName: fileName, filters: [{ name: "SQL", extensions: ["sql"] }] });
      if (!path) return;
      setBusy(true);
      if (complete) await api.saveTextFile(path, sql);
      else {
        const n = await api.dataCompareSave(jobs, opts, header, path);
        toast.success(tn(n, "{n} statement written", "{n} statements written"));
      }
      toast.success(t("Saved to {file}", { file: path.split(/[\\/]/).pop() ?? path }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    const ok = await confirmDialog({
      title: t("Apply the sync script"),
      message: t("Runs {n} statements on {target} in one transaction: if one fails, or doesn't change exactly one row (the target changed since the comparison), nothing is changed.", {
        n: statements,
        target: targetName,
      }),
      confirmLabel: t("Apply"),
      danger: opts.delete,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await onApply(opts);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const check = (k: keyof SyncOptions, label: string, n: number, danger = false) => (
    <label className={`check small ${danger && opts[k] ? "cmp-destructive" : ""}`}>
      <input type="checkbox" checked={opts[k]} onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })} />
      {label}
      <span className="badge">{n.toLocaleString()}</span>
    </label>
  );

  return (
    <div className="cmp-script dc-script">
      <div className="cmp-script-head">
        {check("insert", t("INSERT rows only in source"), counts.i)}
        {check("update", t("UPDATE different rows"), counts.u)}
        {check("delete", t("DELETE rows only in target"), counts.d, true)}
        <div className="grow" />
        {busy && <LoaderCircle size={14} className="spin" />}
        <button className="btn btn-ghost" onClick={copy} disabled={!complete || !statements}>
          <ClipboardCopy size={13} /> {t("Copy")}
        </button>
        <button className="btn btn-ghost" onClick={save} disabled={busy || (complete && !statements)}>
          <Save size={13} /> {complete ? t("Save to file") : t("Save the full script…")}
        </button>
        <button className="btn" onClick={() => onOpenConsole(sql)} disabled={!complete || !statements} title={t("Opens the script in a console on the target, without running it")}>
          <SquareTerminal size={13} /> {t("Open in console")}
        </button>
        <button className="btn btn-primary" onClick={apply} disabled={busy || !complete || !statements}>
          <Play size={13} /> {t("Apply…")}
        </button>
      </div>
      {!complete ? (
        <div className="results-empty dc-incomplete">
          <TriangleAlert size={16} className="dc-warn" />
          {t("More rows differ than were kept: the script can't be shown nor applied from here. Save the full script to a file: the tables are compared again and every statement is written.")}
        </div>
      ) : script && "error" in script ? (
        <Problem text={script.error} />
      ) : (
        <div className="cmp-editor-wrap">
          <div className="cmp-editor" ref={setHost} />
        </div>
      )}
    </div>
  );
}
