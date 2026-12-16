import { useEffect, useRef, useState } from "react";
import { ClipboardCopy, Eraser, History, KeySquare, ListVideo, LoaderCircle, Play, Square, Star, StarPlus } from "lucide-react";
import type { ConnectionConfig } from "../api";
import type { ConnState, ConsoleTab, RunState } from "../App";
import { bytesOf, escaped, isText, replyText, type RBytes, type Reply } from "../redis";
import { SqlEditor, type SqlEditorHandle } from "./SqlEditor";
import { Elapsed, fmtMs } from "./ResultsPanel";
import { readSplit } from "./Workspace";
import { toast } from "./Toasts";
import { t, tn, translateBackend } from "../i18n";
import { cautionText, refusalText, type RedisLogEntry } from "../redisConsole";

interface Props {
  tab: ConsoleTab;
  editor: React.RefObject<SqlEditorHandle | null>;
  connections: ConnectionConfig[];
  state?: ConnState;
  run?: RunState;
  onUpdate: (patch: Partial<ConsoleTab>) => void;
  onRun: (text: string) => void;
  onCancel: () => void;
  onClear: () => void;
  onOpenKeys: (db: number) => void;
  onHistory: () => void;
  onFavorites: () => void;
  onSaveFavorite: () => void;
}

/** A Redis console: commands typed one per line (redis-cli quoting), run on the console's own
 *  connection, their replies listed below like in redis-cli. */
export function RedisConsole(p: Props) {
  const { tab, run, state } = p;
  const [split, setSplit] = useState(readSplit);
  const body = useRef<HTMLDivElement>(null);
  const out = useRef<HTMLDivElement>(null);
  const log = run?.redis;
  const entries = log?.entries ?? [];
  const db = Number(tab.namespace ?? 0) || 0;
  const redisConns = p.connections.filter((c) => c.kind === "redis");

  // Follow the newest reply.
  useEffect(() => {
    out.current?.scrollTo({ top: out.current.scrollHeight });
  }, [entries.length]);

  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const rect = body.current!.getBoundingClientRect();
    const move = (ev: PointerEvent) => setSplit(Math.min(0.85, Math.max(0.15, (ev.clientY - rect.top) / rect.height)));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setSplit((s) => {
        try {
          localStorage.setItem("rustgrip.split", String(s));
        } catch {
          /* ignore */
        }
        return s;
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <>
      <div className="toolbar">
        {run?.running ? (
          <button className="btn btn-stop" onClick={p.onCancel} disabled={run.cancelled} title={t("Stop the running command: its connection is closed, the console reconnects ({shortcut})", { shortcut: "Ctrl+F2" })}>
            <Square size={12} fill="currentColor" /> {run.cancelled ? t("Stopping…") : t("Stop")}
            <Elapsed since={run.startedAt} />
          </button>
        ) : (
          <button className="btn btn-run" disabled={!tab.connId} onClick={() => p.editor.current?.runCurrent()} title={t("Run the command on the cursor's line, or the selected lines ({shortcut})", { shortcut: "Ctrl+Enter" })}>
            <Play size={14} fill="currentColor" /> {t("Run")}
          </button>
        )}
        <button className="btn" disabled={!tab.connId || run?.running} onClick={() => p.editor.current?.runAll()} title={t("Run every line, one command per line ({shortcut})", { shortcut: "Ctrl+Shift+Enter" })}>
          <ListVideo size={14} /> {t("Run all")}
        </button>
        <div className="sep" />
        <select
          className="select"
          value={tab.connId ?? ""}
          onChange={(e) => {
            const c = redisConns.find((x) => x.id === e.target.value);
            p.onUpdate({ connId: c?.id ?? null, namespace: c?.database || "0", title: c?.name ?? "Console" });
          }}
        >
          <option value="">{t("— no connection —")}</option>
          {redisConns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {state?.info && (
          <select className="select" value={String(db)} onChange={(e) => p.onUpdate({ namespace: e.target.value })} title={t("Database (SELECT)")}>
            {(state.info.namespaces.length ? state.info.namespaces : [String(db)]).map((n) => (
              <option key={n} value={n}>
                db{n}
              </option>
            ))}
          </select>
        )}
        {log?.multi && (
          <span className="badge badge-warn" title={t("A transaction is open: commands are queued until EXEC or DISCARD")}>
            MULTI
          </span>
        )}
        <button className="btn btn-ghost" disabled={!tab.connId} onClick={() => p.onOpenKeys(db)} title={t("Browse the keys of this database")}>
          <KeySquare size={14} /> {t("Keys")}
        </button>
        <button className="btn btn-ghost" onClick={p.onHistory} title={t("Query history ({shortcut})", { shortcut: "Ctrl+Shift+H" })}>
          <History size={14} /> {t("History")}
        </button>
        <button className="btn btn-ghost" onClick={p.onSaveFavorite} title={t("Save the query (or the selection) to favorites ({shortcut})", { shortcut: "Ctrl+Shift+S" })} aria-label={t("Save to favorites")}>
          <StarPlus size={14} />
        </button>
        <button className="btn btn-ghost" onClick={p.onFavorites} title={t("Favorite queries")} aria-label={t("Favorite queries")}>
          <Star size={14} />
        </button>
        <button className="btn btn-ghost" disabled={!entries.length} onClick={p.onClear} title={t("Clear the output")} aria-label={t("Clear the output")}>
          <Eraser size={14} />
        </button>
        <div className="grow" />
        {state?.status === "connecting" && (
          <span className="muted small">
            <LoaderCircle size={12} className="spin" /> {t("connecting…")}
          </span>
        )}
        {state?.info && <span className="muted small ellipsis" title={state.info.version}>{state.info.version}</span>}
      </div>
      <div className="console-body" ref={body}>
        <div className="editor-pane" style={{ height: `${split * 100}%` }}>
          <SqlEditor ref={p.editor} tab={tab} kind="redis" onChange={(sql) => p.onUpdate({ sql })} onRun={p.onRun} />
        </div>
        <div className="splitter" onPointerDown={startDrag} />
        <div className="results-pane">
          <div className="redis-out" ref={out}>
            {!entries.length && !run?.running && (
              <div className="results-empty">
                <span className="muted">{t("One command per line, quoted like in redis-cli. Ctrl+Enter runs the line under the cursor.")}</span>
              </div>
            )}
            {entries.map((e) => (
              <LogEntry key={e.id} e={e} />
            ))}
            {run?.running && (
              <div className="redis-running muted">
                <LoaderCircle size={13} className="spin" /> {t("Running…")}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function LogEntry({ e }: { e: RedisLogEntry }) {
  const copy = () =>
    e.reply &&
    navigator.clipboard.writeText(replyText(e.reply)).then(
      () => toast.success(t("Copied")),
      () => toast.error(t("Clipboard unavailable")),
    );
  return (
    <div className="redis-entry">
      <div className="redis-cmd">
        <span className="redis-prompt">db{e.db}&gt;</span>
        <span className="redis-line">{e.command}</span>
        <span className="grow" />
        {e.reply && <span className="muted small">{fmtMs(e.elapsedMs)}</span>}
        {e.reply && (
          <button className="icon-btn" title={t("Copy the reply")} onClick={copy}>
            <ClipboardCopy size={12} />
          </button>
        )}
      </div>
      {e.refused && <div className="redis-refused">{refusalText(e.refused)}</div>}
      {e.unconfirmed && <div className="redis-refused">{t("Not run: {why}", { why: cautionText(e.unconfirmed) })}</div>}
      {e.error && <div className="redis-error">{translateBackend(e.error)}</div>}
      {e.reply && (
        <div className="redis-reply">
          <ReplyView r={e.reply} />
        </div>
      )}
    </div>
  );
}

/** A reply laid out like redis-cli's: numbered elements, nested arrays indented. */
export function ReplyView({ r }: { r: Reply }) {
  switch (r.type) {
    case "nil":
      return <span className="r-nil">(nil)</span>;
    case "int":
      return <span className="r-num">(integer) {r.value}</span>;
    case "double":
      return <span className="r-num">(double) {r.value}</span>;
    case "bigNumber":
      return <span className="r-num">(big number) {r.value}</span>;
    case "bool":
      return <span className="r-num">({r.value ? "true" : "false"})</span>;
    case "simple":
      return <span className="r-simple">{r.value}</span>;
    case "error":
      return <span className="r-error">(error) {r.message}</span>;
    case "verbatim":
      return <pre className="r-verbatim">{r.text}</pre>;
    case "bulk":
      return (
        <span className="r-bulk">
          "{escaped(r.value)}"
          {!isText(r.value) && <span className="r-tag">{t("binary")}</span>}
          {r.truncated && <span className="r-tag">{t("first {shown} of {size} bytes", { shown: approxShown(r), size: r.size })}</span>}
        </span>
      );
    case "array":
    case "set":
    case "push": {
      if (!r.items.length) return <span className="r-nil">{r.type === "set" ? "(empty set)" : "(empty array)"}</span>;
      const w = String(r.items.length).length;
      return (
        <div className="r-list">
          {r.type === "push" && <div className="r-tag">push · {r.kind}</div>}
          {r.items.map((it, i) => (
            <div className="r-item" key={i}>
              <span className="r-index" style={{ minWidth: `${w + 1.5}ch` }}>
                {i + 1})
              </span>
              <ReplyView r={it} />
            </div>
          ))}
          {r.type !== "push" && r.more > 0 && <div className="r-more">{tn(r.more, "… and {n} more element (not shown)", "… and {n} more elements (not shown)")}</div>}
        </div>
      );
    }
    case "map": {
      if (!r.entries.length) return <span className="r-nil">(empty hash)</span>;
      const w = String(r.entries.length).length;
      return (
        <div className="r-list">
          {r.entries.map(([k, v], i) => (
            <div className="r-item" key={i}>
              <span className="r-index" style={{ minWidth: `${w + 1.5}ch` }}>
                {i + 1}#
              </span>
              <ReplyView r={k} />
              <span className="r-arrow">=&gt;</span>
              <ReplyView r={v} />
            </div>
          ))}
          {r.more > 0 && <div className="r-more">{tn(r.more, "… and {n} more element (not shown)", "… and {n} more elements (not shown)")}</div>}
        </div>
      );
    }
  }
}

const approxShown = (r: { value: RBytes }) => bytesOf(r.value).length;
