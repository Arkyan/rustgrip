import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CircleAlert, CircleCheck, CircleStop, ClipboardCopy, History, Play, Search, Trash2, X } from "lucide-react";
import { history, type HistoryEntry } from "../history";
import { fmtMs } from "./ResultsPanel";
import { toast } from "./Toasts";
import { locale, t, tn } from "../i18n";

interface Props {
  currentConnId: string | null;
  onInsert: (e: HistoryEntry) => void;
  onRun: (e: HistoryEntry) => void;
  onClose: () => void;
}

export function ago(at: number) {
  const s = (Date.now() - at) / 1000;
  if (s < 60) return t("just now");
  if (s < 3600) return t("{n} min ago", { n: Math.floor(s / 60) });
  if (s < 86400) return t("{n} h ago", { n: Math.floor(s / 3600) });
  const d = new Date(at);
  return s < 7 * 86400 ? d.toLocaleDateString(locale(), { weekday: "short", hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(locale());
}

/** Searchable list of executed queries. Enter puts the query in the console, Ctrl+Enter runs it. */
export function HistoryPanel({ currentConnId, onInsert, onRun, onClose }: Props) {
  const all = useSyncExternalStore(history.subscribe, history.all);
  const [query, setQuery] = useState("");
  const [onlyThis, setOnlyThis] = useState(!!currentConnId);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const items = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return all
      .filter((e) => !onlyThis || e.connId === currentConnId)
      .filter((e) => words.every((w) => e.sql.toLowerCase().includes(w) || e.connName.toLowerCase().includes(w)))
      .slice(0, 300);
  }, [all, query, onlyThis, currentConnId]);

  useEffect(() => setActive(0), [query, onlyThis]);
  useEffect(() => {
    list.current?.querySelector(".hist-item.active")?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (e: HistoryEntry | undefined, run: boolean) => {
    if (!e) return;
    onClose();
    if (run) onRun(e);
    else onInsert(e);
  };

  const onKey = (ev: React.KeyboardEvent) => {
    if (ev.key === "ArrowDown") setActive((a) => Math.min(a + 1, items.length - 1));
    else if (ev.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
    else if (ev.key === "Enter") pick(items[active], ev.ctrlKey || ev.metaKey);
    else if (ev.key === "Escape") onClose();
    else return;
    ev.preventDefault();
  };

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette history" onKeyDown={onKey}>
        <div className="palette-input">
          <History size={16} className="muted" />
          <input autoFocus placeholder={t("Search query history")} value={query} onChange={(e) => setQuery(e.target.value)} />
          {currentConnId && (
            <label className="check small">
              <input type="checkbox" checked={onlyThis} onChange={(e) => setOnlyThis(e.target.checked)} /> {t("This connection")}
            </label>
          )}
          <button className="icon-btn" onClick={onClose} title={t("Close")} aria-label={t("Close")}>
            <X size={15} />
          </button>
        </div>
        <div className="palette-list" ref={list}>
          {items.length === 0 && (
            <div className="palette-empty">
              <Search size={18} /> {all.length ? t("No matching query") : t("Queries you run will show up here")}
            </div>
          )}
          {items.map((e, i) => (
            <div key={e.id} className={`hist-item ${i === active ? "active" : ""}`} onMouseMove={() => setActive(i)} onClick={() => pick(e, false)}>
              <div className="hist-status">
                {e.cancelled ? <CircleStop size={13} className="muted" /> : e.error ? <CircleAlert size={13} className="err" /> : <CircleCheck size={13} className="ok" />}
              </div>
              <div className="hist-main">
                <pre className="hist-sql">{e.sql.length > 600 ? e.sql.slice(0, 600) + "…" : e.sql}</pre>
                <div className="hist-meta">
                  <span>{e.connName}</span>
                  {e.namespace && <span>· {e.namespace}</span>}
                  <span>· {ago(e.at)}</span>
                  <span>· {fmtMs(e.ms)}</span>
                  {e.rows !== null && <span>· {tn(e.rows, "{n} row", "{n} rows")}</span>}
                  {e.runs > 1 && <span>· {t("run {n}×", { n: e.runs })}</span>}
                  {e.error && !e.cancelled && <span className="err">· {e.error.slice(0, 80)}</span>}
                </div>
              </div>
              <div className="hist-actions" onClick={(ev) => ev.stopPropagation()}>
                <button className="icon-btn" title={t("Run ({shortcut})", { shortcut: "Ctrl+Enter" })} aria-label={t("Run ({shortcut})", { shortcut: "Ctrl+Enter" })} onClick={() => pick(e, true)}>
                  <Play size={13} />
                </button>
                <button className="icon-btn" title={t("Copy")} aria-label={t("Copy")} onClick={() => navigator.clipboard.writeText(e.sql).then(() => toast.success(t("Copied")))}>
                  <ClipboardCopy size={13} />
                </button>
                <button className="icon-btn danger" title={t("Remove from history")} aria-label={t("Remove from history")} onClick={() => history.remove(e.id)}>
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>↑↓</kbd> {t("navigate")} · <kbd>Enter</kbd> {t("put in console")} · <kbd>Ctrl+Enter</kbd> {t("run")}
          </span>
          <div className="grow" />
          {all.length > 0 && (
            <button
              className="btn btn-ghost"
              onClick={() => {
                const target = onlyThis && currentConnId ? currentConnId : undefined;
                if (confirm(target ? t("Clear the history of this connection?") : t("Clear the whole query history?"))) history.clear(target);
              }}
            >
              <Trash2 size={13} /> {t("Clear")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
