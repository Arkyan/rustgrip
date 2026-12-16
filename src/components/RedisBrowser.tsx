import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight, ChevronsDown, Folder, KeyRound, LoaderCircle, Plus, RefreshCw, Search, SquareTerminal, X } from "lucide-react";
import { errorMessage } from "../api";
import type { ConnState } from "../App";
import { buildKeyTree, escaped, flattenTree, formatBytes, formatTtl, idOf, KEY_TYPES, redisApi, text, type KeyEntry, type KeyType, type RBytes, type RedisDb } from "../redis";
import { RedisKeyView } from "./RedisKeyView";
import { toast } from "./Toasts";
import { t, tn } from "../i18n";

/** Keys asked per "load more" (SCAN goes on until it has about this many, or a time budget). */
const PAGE = 1000;
const ROW = 24;

interface Props {
  connId: string;
  db: number;
  state?: ConnState;
  onEnsureConnected: () => Promise<unknown>;
  onDb: (db: number) => void;
  onOpenConsole: (text?: string) => void;
}

/** The keys of one Redis database: SCAN page by page (never KEYS), grouped by ":" in a tree,
 *  each with its type and TTL; the selected key opens on the right. */
export function RedisBrowser({ connId, db, state, onEnsureConnected, onDb, onOpenConsole }: Props) {
  const connected = state?.status === "connected";
  const [dbs, setDbs] = useState<RedisDb[]>([]);
  const [pattern, setPattern] = useState("");
  const [applied, setApplied] = useState("");
  const [kind, setKind] = useState<string>("");
  const [keys, setKeys] = useState<KeyEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<RBytes | null>(null);
  const [creating, setCreating] = useState(false);
  const scanId = useRef(0);

  useEffect(() => {
    if (!connected) onEnsureConnected();
  }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadDbs = useCallback(() => {
    if (connected) redisApi.databases(connId).then(setDbs, () => {});
  }, [connId, connected]);
  useEffect(loadDbs, [loadDbs]);

  /** A first page (from cursor "0"), or the next one. Older scans still running are ignored. */
  const scan = useCallback(
    async (from: string, keep: KeyEntry[]) => {
      const id = ++scanId.current;
      setLoading(true);
      setError(null);
      try {
        const glob = !applied ? "*" : /[*?[]/.test(applied) ? applied : `*${applied}*`;
        const page = await redisApi.scan(connId, { db, cursor: from, pattern: glob, count: PAGE, kind: kind || null });
        if (id !== scanId.current) return;
        // SCAN may return a key twice across pages.
        const seen = new Set(keep.map((k) => idOf(k.key)));
        setKeys([...keep, ...page.keys.filter((k) => !seen.has(idOf(k.key)))]);
        setCursor(page.cursor === "0" ? null : page.cursor);
      } catch (e) {
        if (id === scanId.current) setError(errorMessage(e));
      } finally {
        if (id === scanId.current) setLoading(false);
      }
    },
    [connId, db, applied, kind],
  );

  const reload = useCallback(() => {
    setKeys([]);
    setCursor(null);
    if (connected) scan("0", []);
  }, [scan, connected]);
  useEffect(reload, [reload]);

  useEffect(() => setSelected(null), [db]);

  const tree = useMemo(() => buildKeyTree(keys), [keys]);
  // With a filter the folders open by themselves: what matched is what the user wants to see.
  const rows = useMemo(() => flattenTree(tree, (p) => !!applied || open.has(p)), [tree, open, applied]);

  const scroller = useRef<HTMLDivElement>(null);
  const virt = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => ROW, overscan: 20 });

  const toggle = (path: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });

  const total = dbs.find((d) => d.index === db)?.keys;
  const selectedId = selected ? idOf(selected) : null;

  /** After an edit: the key's type / TTL in the list may be stale, read them again on the next scan. */
  const onGone = (renamedTo: RBytes | null) => {
    const id = selectedId;
    setKeys((ks) => (renamedTo ? ks.map((k) => (idOf(k.key) === id ? { ...k, key: renamedTo } : k)) : ks.filter((k) => idOf(k.key) !== id)));
    setSelected(renamedTo);
    loadDbs();
  };

  return (
    <div className="rb">
      <div className="toolbar">
        <select className="select" value={String(db)} onChange={(e) => onDb(Number(e.target.value))} title={t("Database")}>
          {(dbs.length ? dbs : [{ index: db, keys: 0, expires: 0 }]).map((d) => (
            <option key={d.index} value={d.index}>
              db{d.index}
              {d.keys ? ` (${d.keys.toLocaleString()})` : ""}
            </option>
          ))}
        </select>
        <form
          className="rb-search"
          onSubmit={(e) => {
            e.preventDefault();
            setApplied(pattern.trim());
          }}
        >
          <Search size={13} className="muted" />
          <input
            className="rb-search-input"
            placeholder={t("Filter keys: text or glob pattern (user:*:cart), Enter to apply")}
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
          />
          {pattern && (
            <button
              type="button"
              className="icon-btn"
              title={t("Clear the filter")} aria-label={t("Clear the filter")}
              onClick={() => {
                setPattern("");
                setApplied("");
              }}
            >
              <X size={12} />
            </button>
          )}
        </form>
        <select className="select" value={kind} onChange={(e) => setKind(e.target.value)} title={t("Type")}>
          <option value="">{t("All types")}</option>
          {KEY_TYPES.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
        <button
          className="btn btn-ghost"
          onClick={() => {
            reload();
            loadDbs();
          }}
          disabled={loading}
          title={t("Scan again")}
        >
          <RefreshCw size={13} className={loading ? "spin" : ""} />
        </button>
        <div className="sep" />
        <button className="btn btn-ghost" onClick={() => setCreating(true)} disabled={!connected}>
          <Plus size={14} /> {t("New key")}
        </button>
        <button className="btn btn-ghost" onClick={() => onOpenConsole()} title={t("Open a Redis console on this database")}>
          <SquareTerminal size={14} /> {t("Console")}
        </button>
        <div className="grow" />
        {state?.status === "connecting" && (
          <span className="muted small">
            <LoaderCircle size={12} className="spin" /> {t("connecting…")}
          </span>
        )}
        {state?.status === "error" && <span className="err small ellipsis">{state.error}</span>}
      </div>
      <div className="rb-body">
        <div className="rb-list">
          <div className="rb-count muted">
            {total !== undefined && !applied && !kind
              ? t("{n} of {total} keys loaded", { n: keys.length.toLocaleString(), total: total.toLocaleString() })
              : tn(keys.length, "{n} key loaded", "{n} keys loaded")}
            {loading && <LoaderCircle size={12} className="spin" />}
          </div>
          {error && <div className="error-banner">{error}</div>}
          <div className="rb-scroll" ref={scroller}>
            <div style={{ height: virt.getTotalSize(), position: "relative" }}>
              {virt.getVirtualItems().map((v) => {
                const r = rows[v.index];
                const style: React.CSSProperties = { position: "absolute", top: 0, left: 0, right: 0, height: ROW, transform: `translateY(${v.start}px)`, paddingLeft: 6 + r.depth * 14 };
                if (r.kind === "folder")
                  return (
                    <div key={`f:${r.folder.path}`} className="row rb-row" style={style} onClick={() => toggle(r.folder.path)}>
                      {r.open ? <ChevronDown size={13} className="chev" /> : <ChevronRight size={13} className="chev" />}
                      <Folder size={13} className="muted" />
                      <span className="label">{r.folder.name || t("(empty)")}</span>
                      <span className="count">{r.folder.count.toLocaleString()}</span>
                    </div>
                  );
                const id = idOf(r.entry.key);
                return (
                  <div
                    key={id}
                    className={`row rb-row rb-key ${id === selectedId ? "selected" : ""}`}
                    style={style}
                    onClick={() => setSelected(r.entry.key)}
                    title={escaped(r.entry.key)}
                  >
                    <span className={`rk-type rk-${r.entry.kind}`}>{shortType(r.entry.kind)}</span>
                    <span className="label mono">{r.label || t("(empty)")}</span>
                    {r.entry.ttlMs >= 0 && <span className="rb-ttl">{formatTtl(r.entry.ttlMs, "")}</span>}
                    {r.entry.memory !== null && <span className="rb-mem">{formatBytes(r.entry.memory)}</span>}
                  </div>
                );
              })}
            </div>
            {!loading && !keys.length && !error && connected && <div className="results-empty muted">{cursor ? t("Nothing matches in what was read so far: Load more reads further") : applied || kind ? t("No key matches") : t("This database is empty")}</div>}
          </div>
          {cursor && (
            <div className="paging-bar">
              <button className="btn btn-ghost" onClick={() => scan(cursor, keys)} disabled={loading} title={t("Continue the SCAN where it stopped")}>
                {loading ? <LoaderCircle size={13} className="spin" /> : <ChevronsDown size={13} />} {t("Load more")}
              </button>
            </div>
          )}
        </div>
        <div className="rb-detail">
          {selected ? (
            <RedisKeyView
              key={`${db}:${selectedId}`}
              connId={connId}
              db={db}
              name={selected}
              onGone={onGone}
              onChanged={loadDbs}
            />
          ) : (
            <div className="results-empty muted">
              <KeyRound size={16} /> {t("Select a key to see its value")}
            </div>
          )}
        </div>
      </div>
      {creating && (
        <NewKeyDialog
          connId={connId}
          db={db}
          onClose={() => setCreating(false)}
          onCreated={(key, kind) => {
            setCreating(false);
            setKeys((ks) => [{ key, kind, ttlMs: -1, memory: null }, ...ks.filter((k) => idOf(k.key) !== idOf(key))]);
            setSelected(key);
            loadDbs();
          }}
        />
      )}
    </div>
  );
}

const shortType = (k: string) => ({ string: "str", hash: "hash", list: "list", set: "set", zset: "zset", stream: "strm" })[k] ?? k.slice(0, 4);

function NewKeyDialog({ connId, db, onClose, onCreated }: { connId: string; db: number; onClose: () => void; onCreated: (key: RBytes, kind: string) => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<KeyType>("string");
  const [field, setField] = useState("");
  const [value, setValue] = useState("");
  const [score, setScore] = useState("0");
  const [ttl, setTtl] = useState("");
  const [busy, setBusy] = useState(false);

  const create = async () => {
    if (!name) return toast.error(t("The key name can't be empty"));
    const seconds = ttl.trim() ? Number(ttl.trim()) : null;
    if (seconds !== null && (!Number.isFinite(seconds) || seconds <= 0)) return toast.error(t("The time to live must be more than 0"));
    setBusy(true);
    try {
      await redisApi.createKey(connId, db, {
        key: text(name),
        kind,
        field: kind === "hash" || kind === "stream" ? text(field) : null,
        value: text(value),
        score: kind === "zset" ? score.trim() || "0" : null,
        ttlMs: seconds === null ? null : Math.round(seconds * 1000),
      });
      toast.success(t("Key created"));
      onCreated(text(name), kind);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const fieldLabel = kind === "stream" ? t("First field") : t("Field");
  const valueLabel = kind === "string" ? t("Value") : kind === "list" ? t("First element") : kind === "set" || kind === "zset" ? t("First member") : t("Value");

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="modal"
        style={{ width: 460 }}
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        <div className="modal-head">
          <h2>{t("New key in db{n}", { n: db })}</h2>
          <button type="button" className="icon-btn" onClick={onClose} title={t("Close")} aria-label={t("Close")}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="form-grid">
            <label className="span2">
              {t("Name")}
              <input className="mono" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="user:42:profile" />
            </label>
            <label>
              {t("Type")}
              <select className="select" value={kind} onChange={(e) => setKind(e.target.value as KeyType)}>
                {KEY_TYPES.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("Time to live")}
              <input value={ttl} onChange={(e) => setTtl(e.target.value)} placeholder={t("seconds (empty: never expires)")} />
            </label>
            {(kind === "hash" || kind === "stream") && (
              <label className="span2">
                {fieldLabel}
                <input className="mono" value={field} onChange={(e) => setField(e.target.value)} />
              </label>
            )}
            <label className={kind === "zset" ? "" : "span2"}>
              {valueLabel}
              {kind === "string" ? (
                <textarea className="text-input rk-textarea" rows={4} value={value} onChange={(e) => setValue(e.target.value)} />
              ) : (
                <input className="mono" value={value} onChange={(e) => setValue(e.target.value)} />
              )}
            </label>
            {kind === "zset" && (
              <label>
                {t("Score")}
                <input className="mono" value={score} onChange={(e) => setScore(e.target.value)} />
              </label>
            )}
          </div>
        </div>
        <div className="modal-foot">
          <div className="grow" />
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy && <LoaderCircle size={13} className="spin" />} {t("Create")}
          </button>
        </div>
      </form>
    </div>
  );
}
