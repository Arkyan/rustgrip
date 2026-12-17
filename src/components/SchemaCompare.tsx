import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  CircleAlert,
  ClipboardCopy,
  Eye,
  GitCompareArrows,
  LoaderCircle,
  Minus,
  Plus,
  RefreshCw,
  Save,
  SquareTerminal,
  Table,
  TriangleAlert,
  X,
} from "lucide-react";
import { api, errorMessage, isSql, KIND_LABEL, type ConnectInfo, type ConnectionConfig, type SchemaSnapshot } from "../api";
import type { ConnState, ConsoleTab } from "../App";
import { compareSchemas, countChanges, renderScript, type Change, type DiffItem, type TableDiff } from "../schemaDiff";
import { monaco } from "../monaco";
import { monacoTheme } from "../theme";
import { t, tn } from "../i18n";
import { toast } from "./Toasts";
import { KindIcon } from "./KindIcon";

/** Where a comparison starts from: a schema of a connection (the sidebar), or nothing (command palette). */
export interface CompareRef {
  connId: string;
  namespace: string;
}

let openPicker: ((source: CompareRef | null) => void) | null = null;

/** Opens the "Compare schema with…" dialog. */
export const compareSchema = (source: CompareRef | null) => openPicker?.(source);

export const SYSTEM_SCHEMAS = new Set(["information_schema", "mysql", "performance_schema", "sys", "pg_catalog", "pg_toast"]);

interface HostProps {
  connections: ConnectionConfig[];
  conn: Record<string, ConnState>;
  onConnect: (id: string) => Promise<ConnectInfo | null>;
  onOpen: (source: CompareRef, target: CompareRef) => void;
}

export function CompareHost(p: HostProps) {
  const [req, setReq] = useState<{ source: CompareRef | null } | null>(null);
  useEffect(() => {
    openPicker = (source) => setReq({ source });
    return () => {
      openPicker = null;
    };
  }, []);
  if (!req) return null;
  // Schemas are a SQL thing: Redis connections aren't offered.
  return <ComparePicker {...p} connections={p.connections.filter((c) => isSql(c.kind))} initial={req.source} onClose={() => setReq(null)} />;
}

/** Same folder as `of` first, then the rest; the connection itself stays in the list (two schemas of one server). */
export function rankConnections(connections: ConnectionConfig[], of: ConnectionConfig | undefined) {
  const same = connections.filter((c) => of && (c.folder ?? null) === (of.folder ?? null));
  return { same, others: connections.filter((c) => !same.includes(c)) };
}

export function defaultTarget(connections: ConnectionConfig[], source: ConnectionConfig | undefined): ConnectionConfig | undefined {
  if (!source) return undefined;
  const { same, others } = rankConnections(connections, source);
  const pick = (list: ConnectionConfig[]) => list.find((c) => c.id !== source.id && c.kind === source.kind);
  return pick(same) ?? pick(others) ?? source;
}

function ComparePicker({ connections, conn, onConnect, onOpen, initial, onClose }: HostProps & { initial: CompareRef | null; onClose: () => void }) {
  const firstSource = initial?.connId ?? (connections.find((c) => conn[c.id]?.status === "connected") ?? connections[0])?.id ?? "";
  const [srcId, setSrcId] = useState(firstSource);
  const [srcNs, setSrcNs] = useState(initial?.namespace ?? "");
  const [tgtId, setTgtId] = useState(() => defaultTarget(connections, connections.find((c) => c.id === firstSource))?.id ?? "");
  const [tgtNs, setTgtNs] = useState("");
  const [namespaces, setNamespaces] = useState<Record<string, string[] | "loading" | "error">>({});

  const src = connections.find((c) => c.id === srcId);
  const tgt = connections.find((c) => c.id === tgtId);

  /** Schemas of a connection, connecting it if needed. */
  const load = async (id: string) => {
    if (!id || namespaces[id]) return;
    const info = conn[id]?.status === "connected" ? conn[id].info : undefined;
    if (info) return setNamespaces((n) => ({ ...n, [id]: info.namespaces }));
    setNamespaces((n) => ({ ...n, [id]: "loading" }));
    const got = await onConnect(id);
    setNamespaces((n) => ({ ...n, [id]: got ? got.namespaces : "error" }));
  };

  useEffect(() => {
    load(srcId);
    load(tgtId);
  }, [srcId, tgtId]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickNs = (c: ConnectionConfig | undefined, list: string[], prefer: string[]) =>
    prefer.find((n) => n && list.includes(n)) ?? (c?.database && list.includes(c.database) ? c.database : list.find((n) => !SYSTEM_SCHEMAS.has(n)) ?? list[0] ?? "");

  // Default schemas once they're known: the source's own, the target's of the same name.
  const srcList = Array.isArray(namespaces[srcId]) ? (namespaces[srcId] as string[]) : null;
  const tgtList = Array.isArray(namespaces[tgtId]) ? (namespaces[tgtId] as string[]) : null;
  useEffect(() => {
    if (srcList && !srcList.includes(srcNs)) setSrcNs(pickNs(src, srcList, [initial?.namespace ?? ""]));
  }, [srcList, srcId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!tgtList || tgtList.includes(tgtNs)) return;
    // Another schema than the source's when both sides are the same connection.
    const sameConn = tgtId === srcId;
    setTgtNs(sameConn ? (tgtList.find((n) => n !== srcNs && !SYSTEM_SCHEMAS.has(n)) ?? srcNs) : pickNs(tgt, tgtList, [srcNs]));
  }, [tgtList, tgtId, srcNs]); // eslint-disable-line react-hooks/exhaustive-deps

  const kindMismatch = !!src && !!tgt && src.kind !== tgt.kind;
  const same = srcId === tgtId && srcNs === tgtNs;
  const ready = !!src && !!tgt && !!srcNs && !!tgtNs && !kindMismatch && !same;

  const swap = () => {
    setSrcId(tgtId);
    setTgtId(srcId);
    setSrcNs(tgtNs);
    setTgtNs(srcNs);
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

  const side = (title: string, c: ConnectionConfig | undefined, id: string, setId: (id: string) => void, ns: string, setNs: (ns: string) => void, other?: ConnectionConfig) => {
    const list = namespaces[id];
    return (
      <div className="rel-side">
        <span className="small muted">{title}</span>
        <select className="select wide" value={id} onChange={(e) => setId(e.target.value)}>
          {connOptions(other ?? c, other)}
        </select>
        {list === "loading" ? (
          <span className="small muted">
            <LoaderCircle size={12} className="spin" /> {t("Connecting…")}
          </span>
        ) : list === "error" ? (
          <span className="small err">{t("Couldn't connect")}</span>
        ) : (
          <select className="select wide" value={ns} onChange={(e) => setNs(e.target.value)} disabled={!list}>
            {(list ?? []).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        )}
      </div>
    );
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal relation-dialog" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="modal-head">
          <h2>{t("Compare schemas")}</h2>
          <button className="icon-btn" onClick={onClose} title={t("Close")} aria-label={t("Close")}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <p className="dialog-message">
            {t("Lists what differs in the structure (not the data) and writes the SQL that brings the target to the source's structure. Nothing is run.")}
          </p>
          <div className="rel-flow">
            {side(t("Source (the reference)"), src, srcId, setSrcId, srcNs, setSrcNs)}
            <button className="icon-btn cmp-swap" title={t("Swap source and target")} aria-label={t("Swap source and target")} onClick={swap}>
              <ArrowLeftRight size={16} />
            </button>
            {side(t("Target (to update)"), tgt, tgtId, setTgtId, tgtNs, setTgtNs, src)}
          </div>
          {kindMismatch && (
            <div className="warn-line">
              <TriangleAlert size={13} />{" "}
              {t("Both sides must be the same kind of database: {source} and {target} can't be compared.", { source: KIND_LABEL[src!.kind], target: KIND_LABEL[tgt!.kind] })}
            </div>
          )}
          {same && !kindMismatch && srcNs && (
            <div className="warn-line">
              <TriangleAlert size={13} /> {t("Pick another schema or connection to compare with.")}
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
              onOpen({ connId: srcId, namespace: srcNs }, { connId: tgtId, namespace: tgtNs });
              onClose();
            }}
          >
            <GitCompareArrows size={14} /> {t("Compare")}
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

export const language = (kind: string | undefined) => (kind === "mysql" || kind === "mariadb" ? "mysql" : kind === "postgres" ? "pgsql" : "sql");

const CHANGE_ICON: Record<Change, React.ReactNode> = {
  added: <Plus size={12} />,
  removed: <Minus size={12} />,
  changed: <ArrowRight size={12} />,
};

export function SchemaCompareView({ tab, connections, conn, onConnect, onUpdate, onOpenConsole }: ViewProps) {
  const target = tab.compare!;
  const src = connections.find((c) => c.id === tab.connId);
  const tgt = connections.find((c) => c.id === target.targetConnId);
  const srcNs = tab.namespace ?? "";
  const tgtNs = target.targetNamespace;
  const [snapshots, setSnapshots] = useState<{ source: SchemaSnapshot; target: SchemaSnapshot } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [destructive, setDestructive] = useState(false);
  const [reload, setReload] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<ReturnType<typeof monaco.editor.create> | null>(null);

  const connected = (id: string | undefined) => !!id && conn[id]?.status === "connected";
  const bothConnected = connected(src?.id) && connected(tgt?.id);
  const kindMismatch = !!src && !!tgt && src.kind !== tgt.kind;

  // Connect both sides (a restored tab), then read both schemas.
  useEffect(() => {
    for (const c of [src, tgt]) if (c && conn[c.id]?.status !== "connected" && conn[c.id]?.status !== "connecting" && conn[c.id]?.status !== "error") onConnect(c.id);
  }, [src?.id, tgt?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!src || !tgt || kindMismatch || !bothConnected) return;
    let live = true;
    setError(null);
    setSnapshots(null);
    Promise.all([api.schemaSnapshot(src.id, srcNs), api.schemaSnapshot(tgt.id, tgtNs)]).then(
      ([source, target]) => live && setSnapshots({ source, target }),
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [src?.id, tgt?.id, srcNs, tgtNs, bothConnected, kindMismatch, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const cmp = useMemo(
    () => (snapshots && src ? compareSchemas(src.kind, { namespace: srcNs, snapshot: snapshots.source }, { namespace: tgtNs, snapshot: snapshots.target }) : null),
    [snapshots, src, srcNs, tgtNs],
  );
  const label = (c: ConnectionConfig | undefined, ns: string) => `${c?.name ?? "?"} · ${ns}`;
  const script = useMemo(
    () =>
      cmp
        ? renderScript(cmp, {
            includeDestructive: destructive,
            header: [
              t("Brings {target} to the structure of {source}.", { target: label(tgt, tgtNs), source: label(src, srcNs) }),
              t("Generated by RustGrip: review it before running it."),
            ],
          })
        : "",
    [cmp, destructive, src, tgt, srcNs, tgtNs], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const counts = cmp ? countChanges(cmp) : null;

  useEffect(() => {
    if (!cmp || !host.current) return;
    const ed = monaco.editor.create(host.current, {
      value: "",
      language: language(src?.kind),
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
  }, [!!cmp, src?.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (editor.current && editor.current.getValue() !== script) editor.current.setValue(script);
  }, [script, !!cmp]); // eslint-disable-line react-hooks/exhaustive-deps

  const copy = () => navigator.clipboard.writeText(script).then(() => toast.success(t("Copied")));
  const save = async () => {
    try {
      const path = await api.pickFile({ save: true, defaultName: `${tgtNs}-migration.sql`, filters: [{ name: "SQL", extensions: ["sql"] }] });
      if (!path) return;
      await api.saveTextFile(path, script);
      toast.success(t("Saved to {file}", { file: path.split(/[\\/]/).pop() ?? path }));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const swap = () => {
    if (!tgt) return;
    onUpdate({
      connId: tgt.id,
      namespace: tgtNs,
      compare: { targetConnId: tab.connId ?? "", targetNamespace: srcNs },
      title: `${t("Compare")} · ${tgtNs} → ${srcNs}`,
    });
  };

  const sideChip = (c: ConnectionConfig | undefined, ns: string) => (
    <span className="cmp-chip" style={{ "--tab-color": c?.color || "var(--accent)" } as React.CSSProperties}>
      {c && <KindIcon kind={c.kind} size={13} />}
      <b>{c?.name ?? t("(deleted connection)")}</b>
      <span className="muted">{ns}</span>
    </span>
  );

  let body: React.ReactNode;
  if (!src || !tgt) body = <Problem text={t("One of the connections of this comparison no longer exists.")} />;
  else if (kindMismatch)
    body = <Problem text={t("Both sides must be the same kind of database: {source} and {target} can't be compared.", { source: KIND_LABEL[src.kind], target: KIND_LABEL[tgt.kind] })} />;
  else if (error) body = <Problem text={error} />;
  else if (!cmp)
    body = (
      <div className="results-empty">
        <LoaderCircle size={18} className="spin" /> {bothConnected ? t("Reading both schemas…") : t("Connecting…")}
      </div>
    );
  else
    body = (
      <div className="cmp-body">
        <div className="cmp-list">
          {cmp.diffs.length === 0 ? (
            <div className="cmp-same">{t("No differences: both schemas have the same structure.")}</div>
          ) : (
            cmp.diffs.map((d) => <DiffBlock key={`${d.kind}:${d.name}`} d={d} />)
          )}
        </div>
        <div className="cmp-script">
          <div className="cmp-script-head">
            <label className={`check small ${counts?.destructive ? "cmp-destructive" : ""}`} title={t("DROP TABLE, DROP COLUMN and type changes that can lose data")}>
              <input type="checkbox" checked={destructive} onChange={(e) => setDestructive(e.target.checked)} />
              {t("Include destructive changes")}
              {counts && counts.destructive > 0 && <span className="badge">{counts.destructive}</span>}
            </label>
            <div className="grow" />
            <button className="btn btn-ghost" onClick={copy}>
              <ClipboardCopy size={13} /> {t("Copy")}
            </button>
            <button className="btn btn-ghost" onClick={save}>
              <Save size={13} /> {t("Save to file")}
            </button>
            <button className="btn" onClick={() => tgt && onOpenConsole(tgt.id, tgtNs, script)} title={t("Opens the script in a console on the target, without running it")}>
              <SquareTerminal size={13} /> {t("Open in console")}
            </button>
          </div>
          <div className="cmp-editor-wrap">
            <div className="cmp-editor" ref={host} />
          </div>
        </div>
      </div>
    );

  return (
    <div className="cmp">
      <div className="toolbar cmp-toolbar">
        {sideChip(tgt, tgtNs)}
        <span className="muted small">{t("becomes like")}</span>
        {sideChip(src, srcNs)}
        <button className="icon-btn" title={t("Swap source and target")} aria-label={t("Swap source and target")} onClick={swap}>
          <ArrowLeftRight size={14} />
        </button>
        <button className="icon-btn" title={t("Compare again")} aria-label={t("Compare again")} onClick={() => setReload((n) => n + 1)} disabled={!bothConnected}>
          <RefreshCw size={14} />
        </button>
        <div className="grow" />
        {counts && (
          <span className="small muted">
            {tn(counts.tables, "{n} object differs", "{n} objects differ")} · {tn(counts.statements, "{n} statement", "{n} statements")}
            {counts.manual > 0 && <> · {tn(counts.manual, "{n} manual step", "{n} manual steps")}</>}
          </span>
        )}
      </div>
      {body}
    </div>
  );
}

export function Problem({ text }: { text: string }) {
  return (
    <div className="error-banner">
      <CircleAlert size={15} />
      <pre>{text}</pre>
    </div>
  );
}

const CHANGE_LABEL = (c: Change) => (c === "added" ? t("missing in target") : c === "removed" ? t("only in target") : t("changed"));

const OBJECT_LABEL: Record<DiffItem["object"], () => string> = {
  column: () => t("column"),
  primaryKey: () => t("primary key"),
  index: () => t("index"),
  foreignKey: () => t("foreign key"),
  check: () => t("check"),
  definition: () => t("definition"),
};

function DiffBlock({ d }: { d: TableDiff }) {
  return (
    <div className={`cmp-table ${d.change}`}>
      <div className="cmp-table-head">
        <span className={`cmp-change ${d.change}`}>{CHANGE_ICON[d.change]}</span>
        {d.kind === "view" ? <Eye size={13} className="ic-view" /> : <Table size={13} className="ic-table" />}
        <b className="mono">{d.name}</b>
        <span className="muted small">{CHANGE_LABEL(d.change)}</span>
        {d.change === "removed" && (
          <span className="badge cmp-badge-destructive" title={t("Can lose data")}>
            {t("destructive")}
          </span>
        )}
      </div>
      {d.change !== "removed" &&
        d.items.map((i, n) => (
          <div key={n} className={`cmp-item ${i.change}`}>
            <span className={`cmp-change ${i.change}`}>{CHANGE_ICON[i.change]}</span>
            <span className="muted small">{OBJECT_LABEL[i.object]()}</span>
            {i.object !== "definition" && <span className="mono">{i.name}</span>}
            {i.destructive && (
              <span className="badge cmp-badge-destructive" title={t("Can lose data")}>
                {t("destructive")}
              </span>
            )}
            {(i.before || i.after) && (
              <div className="cmp-values mono">
                {i.before && <span className="cmp-before">{i.before}</span>}
                {i.before && i.after && <ArrowRight size={11} className="muted" />}
                {i.after && <span className="cmp-after">{i.after}</span>}
              </div>
            )}
          </div>
        ))}
    </div>
  );
}
