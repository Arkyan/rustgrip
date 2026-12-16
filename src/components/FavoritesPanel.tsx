import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ClipboardCopy, FileInput, Pencil, Play, Search, Star, Trash2, X } from "lucide-react";
import type { ConnectionConfig } from "../api";
import { favorites, type Favorite } from "../favorites";
import { ago } from "./HistoryPanel";
import { confirmDialog, promptDialog } from "./Dialogs";
import { toast } from "./Toasts";
import { t } from "../i18n";

interface Props {
  connections: ConnectionConfig[];
  /** SQL of the active console (its selection if any), or null when no console is active. */
  consoleSql: () => string | null;
  onOpen: (f: Favorite) => void;
  onRun: (f: Favorite) => void;
  onClose: () => void;
}

/** Saved queries. Enter opens one in a new console, Ctrl+Enter runs it, F2 renames it. */
export function FavoritesPanel({ connections, consoleSql, onOpen, onRun, onClose }: Props) {
  const all = useSyncExternalStore(favorites.subscribe, favorites.all);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const connName = (id: string | null) => (id ? (connections.find((c) => c.id === id)?.name ?? t("deleted connection")) : t("no connection"));

  const items = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((f) => {
      const text = `${f.name}\n${f.sql}\n${connections.find((c) => c.id === f.connId)?.name ?? ""}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [all, query, connections]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => setActive((a) => Math.min(a, Math.max(items.length - 1, 0))), [items.length]);
  useEffect(() => {
    list.current?.querySelector(".hist-item.active")?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (f: Favorite | undefined, run: boolean) => {
    if (!f) return;
    onClose();
    if (run) onRun(f);
    else onOpen(f);
  };

  // The dialogs take the focus: give it back to the search field so the keys keep working.
  const refocus = () => setTimeout(() => input.current?.focus(), 0);

  const rename = async (f: Favorite) => {
    const name = await promptDialog({ title: t("Rename favorite"), label: t("Name"), initial: f.name, confirmLabel: t("Rename") });
    if (name && !favorites.rename(f.id, name)) toast.error(t("A favorite named “{name}” already exists", { name }));
    refocus();
  };

  const update = async (f: Favorite) => {
    const sql = consoleSql()?.trim();
    if (!sql) return toast.error(t("The console is empty"));
    const ok = await confirmDialog({
      title: t("Update favorite"),
      message: t("Replace the query of “{name}” with the console's SQL?", { name: f.name }),
      confirmLabel: t("Update"),
    });
    if (ok) {
      favorites.update(f.id, sql);
      toast.success(t("Favorite “{name}” updated", { name: f.name }));
    }
    refocus();
  };

  const remove = async (f: Favorite) => {
    const ok = await confirmDialog({
      title: t("Delete favorite"),
      message: t("Delete the favorite “{name}”?", { name: f.name }),
      confirmLabel: t("Delete"),
      danger: true,
    });
    if (ok) favorites.remove(f.id);
    refocus();
  };

  const onKey = (ev: React.KeyboardEvent) => {
    if (ev.key === "ArrowDown") setActive((a) => Math.min(a + 1, items.length - 1));
    else if (ev.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
    else if (ev.key === "Enter") pick(items[active], ev.ctrlKey || ev.metaKey);
    else if (ev.key === "F2" && items[active]) rename(items[active]);
    else if (ev.key === "Escape") onClose();
    else return;
    ev.preventDefault();
  };

  const canUpdate = consoleSql() !== null;

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette history favorites" onKeyDown={onKey}>
        <div className="palette-input">
          <Star size={16} className="muted" />
          <input ref={input} autoFocus placeholder={t("Search favorites")} value={query} onChange={(e) => setQuery(e.target.value)} />
          <button className="icon-btn" onClick={onClose} title={t("Close")} aria-label={t("Close")}>
            <X size={15} />
          </button>
        </div>
        <div className="palette-list" ref={list}>
          {items.length === 0 && (
            <div className="palette-empty">
              <Search size={18} />{" "}
              {all.length ? t("No matching favorite") : t("Save a console's query with the star button or {shortcut}", { shortcut: "Ctrl+Shift+S" })}
            </div>
          )}
          {items.map((f, i) => (
            <div key={f.id} className={`hist-item ${i === active ? "active" : ""}`} onMouseMove={() => setActive(i)} onClick={() => pick(f, false)}>
              <div className="hist-status">
                <Star size={13} className="fav-star" />
              </div>
              <div className="hist-main">
                <div className="fav-name">{f.name}</div>
                <pre className="hist-sql">{f.sql.length > 600 ? f.sql.slice(0, 600) + "…" : f.sql}</pre>
                <div className="hist-meta">
                  <span>{connName(f.connId)}</span>
                  <span>· {t("saved {when}", { when: ago(f.updatedAt) })}</span>
                </div>
              </div>
              <div className="hist-actions" onClick={(ev) => ev.stopPropagation()}>
                <button className="icon-btn" title={t("Run ({shortcut})", { shortcut: "Ctrl+Enter" })} aria-label={t("Run ({shortcut})", { shortcut: "Ctrl+Enter" })} onClick={() => pick(f, true)}>
                  <Play size={13} />
                </button>
                <button className="icon-btn" title={t("Rename (F2)")} aria-label={t("Rename (F2)")} onClick={() => rename(f)}>
                  <Pencil size={13} />
                </button>
                <button
                  className="icon-btn"
                  title={canUpdate ? t("Replace with the console's SQL") : t("Open a console to update this favorite")} aria-label={canUpdate ? t("Replace with the console's SQL") : t("Open a console to update this favorite")}
                  disabled={!canUpdate}
                  onClick={() => update(f)}
                >
                  <FileInput size={13} />
                </button>
                <button className="icon-btn" title={t("Copy")} aria-label={t("Copy")} onClick={() => navigator.clipboard.writeText(f.sql).then(() => toast.success(t("Copied")))}>
                  <ClipboardCopy size={13} />
                </button>
                <button className="icon-btn danger" title={t("Delete")} aria-label={t("Delete")} onClick={() => remove(f)}>
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>↑↓</kbd> {t("navigate")} · <kbd>Enter</kbd> {t("open in a new console")} · <kbd>Ctrl+Enter</kbd> {t("run")} · <kbd>F2</kbd> {t("rename")}
          </span>
        </div>
      </div>
    </div>
  );
}
