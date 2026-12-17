import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CircleAlert, CircleStop, Database, LoaderCircle, PanelBottomClose, PanelBottomOpen, Server, Unplug } from "lucide-react";
import { isSql, type ConnectionConfig } from "../api";
import type { ConnState, RunState } from "../App";
import { autoEditorHeight, runSummary } from "../consoleStatus";
import { cursorPos } from "./SqlEditor";
import { Elapsed, fmtMs } from "./ResultsPanel";
import { KindIcon } from "./KindIcon";
import { TxStatus } from "./TxControls";
import { t, tn } from "../i18n";

const SPLIT_KEY = "rustgrip.split";
const COLLAPSED_KEY = "rustgrip.resultsCollapsed";

/** The editor's share of the console once the splitter was dragged; null: fitted to the text. */
export function readSplit(): number | null {
  try {
    const v = Number(localStorage.getItem(SPLIT_KEY));
    if (v > 0.1 && v < 0.9) return v;
  } catch {
    /* ignore */
  }
  return null;
}

function store(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function readCollapsed() {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

interface Props {
  tabId: string;
  editor: React.ReactNode;
  results: React.ReactNode;
  /** Lines of the console's text: the editor's height until the splitter is dragged. */
  lines: number;
  connection: ConnectionConfig | null;
  state?: ConnState;
  /** Schema (SQL), database (MongoDB) or "db0" (Redis) the console runs in. */
  namespace?: string | null;
  run?: RunState;
}

/** A console's body: the editor, the splitter, the results (which can be hidden) and the
 *  status bar. Drag the splitter to resize (remembered), double-click it to fit the editor to
 *  its text again. */
export function ConsoleFrame(p: Props) {
  const [split, setSplit] = useState<number | null>(readSplit);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const body = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);

  const collapse = (on: boolean) => {
    setCollapsed(on);
    store(COLLAPSED_KEY, on ? "1" : null);
  };
  // A new run shows its results.
  useEffect(() => {
    if (p.run?.running && collapsed) collapse(false);
  }, [p.run?.startedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const startDrag = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const rect = body.current!.getBoundingClientRect();
    let last: number | null = null;
    const move = (ev: PointerEvent) => {
      last = Math.min(0.85, Math.max(0.15, (ev.clientY - rect.top) / rect.height));
      setSplit(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (last !== null) store(SPLIT_KEY, String(last));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const reset = () => {
    setSplit(null);
    store(SPLIT_KEY, null);
  };

  const style: React.CSSProperties = collapsed
    ? { flex: 1 }
    : split !== null
      ? { height: `${split * 100}%` }
      : { height: autoEditorHeight(p.lines), maxHeight: "55%" };

  return (
    <div className="console-body" ref={body}>
      <div className="editor-pane" ref={pane} style={style}>
        {p.editor}
      </div>
      {!collapsed && (
        <div
          className="splitter"
          role="separator"
          aria-orientation="horizontal"
          title={t("Drag to resize, double-click to fit the editor to its text")}
          onPointerDown={startDrag}
          onDoubleClick={reset}
        />
      )}
      <div className="results-pane" hidden={collapsed}>
        {p.results}
      </div>
      <ConsoleStatus {...p} collapsed={collapsed} onToggle={() => collapse(!collapsed)} />
    </div>
  );
}

function ConsoleStatus(p: Props & { collapsed: boolean; onToggle: () => void }) {
  const cursor = useSyncExternalStore(cursorPos.subscribe, () => cursorPos.get(p.tabId));
  const c = p.connection;
  const summary = runSummary(p.run);
  const status = p.state?.status;
  return (
    <div className="console-status" role="status">
      {c ? (
        <span className="cs-item cs-conn" title={c.name}>
          <span className="conn-color" style={{ background: c.color || "var(--accent)" }} />
          <KindIcon kind={c.kind} size={13} />
          <span className="cs-text">{c.name}</span>
        </span>
      ) : (
        <span className="cs-item muted">{t("No connection")}</span>
      )}
      {c && p.namespace && (
        <span className="cs-item" title={t("Runs in {name}", { name: p.namespace })}>
          <Database size={12} />
          <span className="cs-text">{p.namespace}</span>
        </span>
      )}
      {status === "connecting" ? (
        <span className="cs-item muted">
          <LoaderCircle size={12} className="spin" /> {t("connecting…")}
        </span>
      ) : status === "error" ? (
        <span className="cs-item err" title={p.state?.error}>
          <CircleAlert size={12} /> {t("Connection failed")}
        </span>
      ) : p.state?.info ? (
        <span className="cs-item muted" title={p.state.info.version}>
          <Server size={12} />
          <span className="cs-text">{p.state.info.version}</span>
        </span>
      ) : (
        c && (
          <span className="cs-item muted">
            <Unplug size={12} /> {t("Not connected")}
          </span>
        )
      )}
      <span className="grow" />
      {c && isSql(c.kind) && <TxStatus connId={c.id} />}
      {p.run?.running ? (
        <span className="cs-item">
          <LoaderCircle size={12} className="spin" /> {t("Running…")} <Elapsed since={p.run.startedAt} />
        </span>
      ) : (
        summary && (
          <span className={`cs-item ${summary.failed ? "err" : ""}`} title={t("Last run")}>
            {summary.cancelled ? (
              <>
                <CircleStop size={12} /> {t("Cancelled")}
              </>
            ) : summary.failed ? (
              <>
                <CircleAlert size={12} /> {t("Failed")}
              </>
            ) : null}
            {summary.rows !== null && <span>{tn(summary.rows, "{n} row", "{n} rows") + (summary.more ? "+" : "")}</span>}
            {summary.affected !== null && <span>{tn(summary.affected, "{n} affected", "{n} affected")}</span>}
            <span className="muted">{fmtMs(summary.elapsedMs)}</span>
          </span>
        )
      )}
      {cursor && (
        <span className="cs-item muted cs-cursor" title={t("Line and column of the cursor")}>
          {t("Ln {line}, Col {col}", { line: cursor[0], col: cursor[1] })}
        </span>
      )}
      <button
        className="icon-btn cs-toggle"
        onClick={p.onToggle}
        title={p.collapsed ? t("Show the results") : t("Hide the results")}
        aria-label={p.collapsed ? t("Show the results") : t("Hide the results")}
        aria-pressed={p.collapsed}
      >
        {p.collapsed ? <PanelBottomOpen size={13} /> : <PanelBottomClose size={13} />}
      </button>
    </div>
  );
}
