import { useEffect, useRef, useState } from "react";
import { ChevronsDown, ClipboardCopy, Eraser, History, ListVideo, LoaderCircle, Play, Square, Star, StarPlus } from "lucide-react";
import type { ConnectionConfig } from "../api";
import type { ConnState, ConsoleTab, RunState } from "../App";
import { DEFAULT_DB, cautionText, docOf, parseJson, prettyDoc, refusalText, type MongoLogEntry } from "../mongo";
import { SqlEditor, type SqlEditorHandle } from "./SqlEditor";
import { Elapsed, fmtMs } from "./ResultsPanel";
import { readSplit } from "./Workspace";
import { DocView, MongoScalar, copyText } from "./MongoValue";
import { t, tn, translateBackend } from "../i18n";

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
  onMore: (entryId: number) => void;
  onHistory: () => void;
  onFavorites: () => void;
  onSaveFavorite: () => void;
}

/** A MongoDB console: mongosh-like statements (parsed, not evaluated as JavaScript), run one after
 *  the other in the tab's database; results listed below with their timing, documents paged. */
export function MongoConsole(p: Props) {
  const { tab, run, state } = p;
  const [split, setSplit] = useState(readSplit);
  const body = useRef<HTMLDivElement>(null);
  const out = useRef<HTMLDivElement>(null);
  const entries = run?.mongo?.entries ?? [];
  const db = tab.namespace || DEFAULT_DB;
  const conns = p.connections.filter((c) => c.kind === "mongo");
  const dbs = state?.info?.namespaces ?? [];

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
          <button className="btn btn-stop" onClick={p.onCancel} disabled={run.cancelled} title={t("Stop: the running operation is killed on the server ({shortcut})", { shortcut: "Ctrl+F2" })}>
            <Square size={12} fill="currentColor" /> {run.cancelled ? t("Stopping…") : t("Stop")}
            <Elapsed since={run.startedAt} />
          </button>
        ) : (
          <button className="btn btn-run" disabled={!tab.connId} onClick={() => p.editor.current?.runCurrent()} title={t("Run the statement under the cursor, or the selection ({shortcut})", { shortcut: "Ctrl+Enter" })}>
            <Play size={14} fill="currentColor" /> {t("Run")}
          </button>
        )}
        <button className="btn" disabled={!tab.connId || run?.running} onClick={() => p.editor.current?.runAll()} title={t("Run every statement ({shortcut})", { shortcut: "Ctrl+Shift+Enter" })}>
          <ListVideo size={14} /> {t("Run all")}
        </button>
        <div className="sep" />
        <select
          className="select"
          value={tab.connId ?? ""}
          onChange={(e) => {
            const c = conns.find((x) => x.id === e.target.value);
            p.onUpdate({ connId: c?.id ?? null, namespace: c?.database || DEFAULT_DB, title: c?.name ?? "Console" });
          }}
        >
          <option value="">{t("— no connection —")}</option>
          {conns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {state?.info && (
          <select className="select" value={db} onChange={(e) => p.onUpdate({ namespace: e.target.value })} title={t("Database (use)")}>
            {(dbs.includes(db) ? dbs : [db, ...dbs]).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        )}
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
          <SqlEditor ref={p.editor} tab={tab} kind="mongo" onChange={(sql) => p.onUpdate({ sql })} onRun={p.onRun} />
        </div>
        <div className="splitter" onPointerDown={startDrag} />
        <div className="results-pane">
          <div className="redis-out" ref={out}>
            {!entries.length && !run?.running && (
              <div className="results-empty">
                <span className="muted">
                  {t("db.<collection>.find({...}), aggregate([...]), insertOne({...}), db.runCommand({...}), show dbs, use <db>. Ctrl+Enter runs the statement under the cursor. Not a JavaScript shell: statements are read, not evaluated.")}
                </span>
              </div>
            )}
            {entries.map((e) => (
              <LogEntry key={e.id} e={e} onMore={() => p.onMore(e.id)} />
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

function replyCopy(e: MongoLogEntry): string {
  const r = e.reply;
  if (!r) return "";
  if (r.type === "text") return r.text;
  if (r.type === "value") return prettyDoc(r.json);
  return [...r.docs, ...(e.more ?? [])].map(prettyDoc).join("\n");
}

function LogEntry({ e, onMore }: { e: MongoLogEntry; onMore: () => void }) {
  const r = e.reply;
  const docs = r?.type === "docs" ? [...r.docs, ...(e.more ?? [])] : [];
  return (
    <div className="redis-entry">
      <div className="redis-cmd">
        <span className="redis-prompt">{e.db}&gt;</span>
        <span className="redis-line">{e.statement}</span>
        <span className="grow" />
        {r && <span className="muted small">{fmtMs(e.elapsedMs)}</span>}
        {r && (
          <button className="icon-btn" title={t("Copy the result")} aria-label={t("Copy the result")} onClick={() => copyText(replyCopy(e))}>
            <ClipboardCopy size={12} />
          </button>
        )}
      </div>
      {e.refused && <div className="redis-refused">{refusalText(e.refused)}</div>}
      {e.unconfirmed && <div className="redis-refused">{t("Not run: {why}", { why: cautionText(e.unconfirmed) })}</div>}
      {e.error && <div className="redis-error">{translateBackend(e.error)}</div>}
      {r?.type === "text" && <pre className="redis-reply mono mg-text">{r.text}</pre>}
      {r?.type === "value" && (
        <div className="redis-reply">
          <ValueView json={r.json} />
        </div>
      )}
      {r?.type === "docs" && (
        <div className="redis-reply">
          {!docs.length && <span className="r-nil">{t("(no documents)")}</span>}
          {docs.map((d, i) => (
            <div key={i} className="mg-doc">
              <DocView text={d} open={docs.length <= 3} />
            </div>
          ))}
          <div className="muted small mg-count">
            {tn(docs.length, "{n} document", "{n} documents")}
            {e.open && (
              <button className="btn btn-ghost" onClick={onMore}>
                <ChevronsDown size={13} /> {t("Load more")}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** A value: documents and arrays as a tree, scalars on one line. */
function ValueView({ json }: { json: string }) {
  try {
    const n = parseJson(json);
    if (n.t === "obj" || n.t === "arr") {
      const v = docOf(json);
      if (v.k === "doc" || v.k === "arr") return <DocView text={json} open />;
      return <MongoScalar v={v} deep />;
    }
    return <MongoScalar v={docOf(json)} deep />;
  } catch {
    return <pre className="mono">{json}</pre>;
  }
}
