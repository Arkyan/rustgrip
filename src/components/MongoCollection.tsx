import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Braces, ChevronsDown, ClipboardCopy, Hash, ListTree, LoaderCircle, Pencil, Play, Plus, RefreshCw, SquareTerminal, Table, Trash2, X,
} from "lucide-react";
import { errorMessage } from "../api";
import type { ConnState } from "../App";
import { columnsOf, compactJson, docOf, idOf, mongoApi, parseJson, prettyDoc, type BVal, type MongoIndex } from "../mongo";
import { DocView, MongoDocEditor, MongoScalar, copyText } from "./MongoValue";
import { confirmDialog } from "./Dialogs";
import { fmtMs } from "./ResultsPanel";
import { toast } from "./Toasts";
import { t, tn } from "../i18n";

const PAGE = 50;

interface Props {
  connId: string;
  db: string;
  collection: string;
  state?: ConnState;
  onEnsureConnected: () => Promise<unknown>;
  onOpenConsole: (text?: string) => void;
}

interface Query {
  filter: string;
  sort: string;
  projection: string;
}

type Mode = "grid" | "tree" | "json";

/** One collection: a filter, sort and projection (relaxed JSON, like mongosh), pages of 50
 *  documents shown as a grid of top-level fields, as trees or as Extended JSON; documents are
 *  inserted, edited (only if unchanged meanwhile) and deleted by `_id`. */
export function MongoCollection({ connId, db, collection, state, onEnsureConnected, onOpenConsole }: Props) {
  const connected = state?.status === "connected";
  const [input, setInput] = useState<Query>({ filter: "", sort: "", projection: "" });
  const [query, setQuery] = useState<Query>(input);
  const [docs, setDocs] = useState<string[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [count, setCount] = useState<number | "…" | null>(null);
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem("rustgrip.mongo.mode") as Mode) || "grid");
  const [editing, setEditing] = useState<{ original: string | null } | null>(null);
  const [showIndexes, setShowIndexes] = useState(false);

  useEffect(() => {
    if (!connected) onEnsureConnected();
  }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(
    async (skip: number, q: Query = query) => {
      setLoading(true);
      setError(null);
      try {
        const page = await mongoApi.find(connId, { db, collection, ...q, skip, limit: PAGE });
        setDocs((d) => (skip ? [...d, ...page.docs] : page.docs));
        setMore(page.more);
        setElapsed(page.elapsedMs);
      } catch (e) {
        setError(errorMessage(e));
        if (!skip) setDocs([]);
        setMore(false);
      } finally {
        setLoading(false);
      }
    },
    [connId, db, collection, query],
  );

  useEffect(() => {
    if (connected) load(0);
  }, [connected, load]);

  const apply = () => {
    setCount(null);
    setQuery({ ...input });
  };
  const setMode2 = (m: Mode) => {
    setMode(m);
    localStorage.setItem("rustgrip.mongo.mode", m);
  };

  const parsed = useMemo(
    () =>
      docs.map((text) => {
        try {
          return { text, v: docOf(text) };
        } catch {
          return { text, v: null as BVal | null };
        }
      }),
    [docs],
  );
  const columns = useMemo(() => columnsOf(parsed.flatMap((p) => (p.v ? [p.v] : []))), [parsed]);
  // A projected document isn't the whole document: saving it would drop the other fields.
  const projected = !!query.projection.trim();

  /** The document `text` read again by its `_id` (null when it's gone). */
  const reread = async (text: string): Promise<string | null> => {
    const id = idOf(text);
    if (!id) return null;
    const page = await mongoApi.find(connId, { db, collection, filter: `{"_id": ${id}}`, sort: "", projection: "", skip: 0, limit: 1 });
    return page.docs[0] ?? null;
  };

  const save = async (original: string | null, text: string) => {
    if (original === null) {
      const id = await mongoApi.insert(connId, db, collection, text);
      toast.success(t("Inserted the document {id}", { id }));
      return load(0);
    }
    await mongoApi.replace(connId, db, collection, original, text);
    const fresh = await reread(original);
    setDocs((d) => d.map((x) => (x === original ? (fresh ?? x) : x)));
    toast.success(t("Saved"));
  };

  const remove = async (text: string) => {
    const id = idOf(text);
    if (!id) return toast.error(t("This document has no _id"));
    const ok = await confirmDialog({
      title: t("Delete this document?"),
      message: (
        <>
          <p>{t("The document whose _id is {id} is deleted from {collection}.", { id, collection })}</p>
        </>
      ),
      confirmLabel: t("Delete"),
      danger: true,
    });
    if (!ok) return;
    try {
      await mongoApi.delete(connId, db, collection, id);
      setDocs((d) => d.filter((x) => x !== text));
      toast.success(t("Deleted"));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const countAll = async () => {
    setCount("…");
    try {
      setCount(await mongoApi.count(connId, db, collection, query.filter));
    } catch (e) {
      setCount(null);
      toast.error(errorMessage(e));
    }
  };

  const consoleText = () => {
    const args = [query.filter.trim() || "{}", ...(query.projection.trim() ? [query.projection.trim()] : [])];
    const name = /^[A-Za-z_][\w]*$/.test(collection) ? `db.${collection}` : `db.getCollection(${JSON.stringify(collection)})`;
    return `${name}.find(${args.join(", ")})${query.sort.trim() ? `.sort(${query.sort.trim()})` : ""}`;
  };

  const actions = (text: string) => (
    <span className="mc-actions" onClick={(e) => e.stopPropagation()}>
      <button className="icon-btn" title={projected ? t("Clear the projection to edit documents") : t("Edit")} aria-label={t("Edit")} disabled={projected} onClick={() => setEditing({ original: text })}>
        <Pencil size={12} />
      </button>
      <button className="icon-btn" title={t("Copy as Extended JSON")} aria-label={t("Copy as Extended JSON")} onClick={() => copyText(prettyDoc(text))}>
        <ClipboardCopy size={12} />
      </button>
      <button className="icon-btn danger" title={t("Delete")} aria-label={t("Delete")} onClick={() => remove(text)}>
        <Trash2 size={12} />
      </button>
    </span>
  );

  const field = (key: keyof Query, placeholder: string, label: string) => (
    <label className="mc-field">
      <span className="mc-label">{label}</span>
      <input
        className="mono"
        value={input[key]}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(e) => setInput({ ...input, [key]: e.target.value })}
        onKeyDown={(e) => e.key === "Enter" && apply()}
      />
    </label>
  );

  return (
    <div className="mc">
      <div className="toolbar mc-query">
        {field("filter", "{ status: 'paid', total: { $gt: 100 } }", t("Filter"))}
        {field("sort", "{ createdAt: -1 }", t("Sort"))}
        {field("projection", "{ name: 1, email: 1 }", t("Projection"))}
        <button className="btn btn-run" onClick={apply} disabled={!connected} title={t("Apply (Enter)")}>
          <Play size={13} fill="currentColor" /> {t("Find")}
        </button>
      </div>
      <div className="toolbar">
        <div className="segmented">
          <button className={mode === "grid" ? "on" : ""} onClick={() => setMode2("grid")} title={t("Grid of top-level fields")}>
            <Table size={13} /> {t("Grid")}
          </button>
          <button className={mode === "tree" ? "on" : ""} onClick={() => setMode2("tree")} title={t("Expandable documents")}>
            <ListTree size={13} /> {t("Tree")}
          </button>
          <button className={mode === "json" ? "on" : ""} onClick={() => setMode2("json")} title={t("Extended JSON, as stored")}>
            <Braces size={13} /> JSON
          </button>
        </div>
        <div className="sep" />
        <button className="btn btn-ghost" onClick={() => setEditing({ original: null })} disabled={!connected}>
          <Plus size={13} /> {t("Insert")}
        </button>
        <button className="btn btn-ghost" onClick={() => load(0)} disabled={!connected || loading} title={t("Reload")}>
          <RefreshCw size={13} />
        </button>
        <button className={`btn btn-ghost ${showIndexes ? "active" : ""}`} onClick={() => setShowIndexes(!showIndexes)} disabled={!connected}>
          <Hash size={13} /> {t("Indexes")}
        </button>
        <button className="btn btn-ghost" onClick={() => onOpenConsole(consoleText())} title={t("Open this query in a console")}>
          <SquareTerminal size={13} />
        </button>
        <div className="grow" />
        <span className="muted small">
          {docs.length > 0 && tn(docs.length, "{n} document shown", "{n} documents shown")}
          {elapsed !== null && ` · ${fmtMs(elapsed)}`}
        </span>
        <button className="btn btn-ghost" onClick={countAll} disabled={!connected} title={t("Count the documents matching the filter (countDocuments)")}>
          {count === null ? t("Count") : count === "…" ? <LoaderCircle size={13} className="spin" /> : tn(count, "{n} match", "{n} matches")}
        </button>
      </div>
      {showIndexes && connected && <IndexPanel connId={connId} db={db} collection={collection} />}
      {error && <div className="error-banner">{error}</div>}
      {projected && docs.length > 0 && <div className="warn-line">{t("A projection shows part of each document: clear it to edit documents.")}</div>}
      <div className="mc-body">
        {!loading && !docs.length && !error && connected && <div className="results-empty muted">{t("No document matches.")}</div>}
        {mode === "grid" && docs.length > 0 && (
          <table className="mc-grid">
            <thead>
              <tr>
                <th className="mc-num">#</th>
                {columns.map((c) => (
                  <th key={c}>{c}</th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {parsed.map((p, i) => (
                <tr key={i} onDoubleClick={() => !projected && setEditing({ original: p.text })}>
                  <td className="mc-num muted">{i + 1}</td>
                  {columns.map((c) => {
                    const v = p.v?.k === "doc" ? p.v.e.find(([k]) => k === c)?.[1] : undefined;
                    return <td key={c}>{v ? <MongoScalar v={v} /> : <span className="mv-missing" />}</td>;
                  })}
                  <td className="mc-row-actions">{actions(p.text)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {mode === "tree" &&
          parsed.map((p, i) => (
            <div key={i} className="mc-doc" onDoubleClick={() => !projected && setEditing({ original: p.text })}>
              {actions(p.text)}
              <DocView text={p.text} open={docs.length <= 5} />
            </div>
          ))}
        {mode === "json" &&
          docs.map((text, i) => (
            <div key={i} className="mc-doc">
              {actions(text)}
              <pre className="mono mc-json">{prettyDoc(text)}</pre>
            </div>
          ))}
        {(more || loading) && (
          <div className="paging-bar">
            <button className="btn btn-ghost" onClick={() => load(docs.length)} disabled={loading}>
              {loading ? <LoaderCircle size={13} className="spin" /> : <ChevronsDown size={13} />} {t("Load more")}
            </button>
          </div>
        )}
      </div>
      {editing && (
        <MongoDocEditor
          title={editing.original ? t("Edit document") : t("Insert a document into {collection}", { collection })}
          original={editing.original}
          initial={editing.original ? prettyDoc(editing.original) : "{\n  \n}"}
          onSave={(text) => save(editing.original, text)}
          onReload={editing.original ? async () => {
            const fresh = await reread(editing.original!);
            if (fresh) {
              setDocs((d) => d.map((x) => (x === editing.original ? fresh : x)));
              setEditing({ original: fresh });
            }
            return fresh;
          } : undefined}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

/** The collection's indexes: keys and options, dropped or created here. */
function IndexPanel({ connId, db, collection }: { connId: string; db: string; collection: string }) {
  const [indexes, setIndexes] = useState<MongoIndex[] | null>(null);
  const [keys, setKeys] = useState("");
  const [options, setOptions] = useState("");
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => {
    mongoApi.indexes(connId, db, collection).then(setIndexes, (e) => toast.error(errorMessage(e)));
  }, [connId, db, collection]);
  useEffect(reload, [reload]);

  const create = async () => {
    setBusy(true);
    try {
      const name = await mongoApi.createIndex(connId, db, collection, keys, options);
      toast.success(t("Created the index {name}", { name }));
      setKeys("");
      setOptions("");
      reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const drop = async (name: string) => {
    const ok = await confirmDialog({ title: t("Drop the index {name}?", { name }), message: t("Queries that use it get slower until it's created again."), confirmLabel: t("Drop"), danger: true });
    if (!ok) return;
    try {
      await mongoApi.dropIndex(connId, db, collection, name);
      reload();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="mc-indexes">
      {!indexes && <LoaderCircle size={13} className="spin" />}
      {indexes?.map((ix) => {
        let keysText = "";
        let rest = "";
        try {
          const n = parseJson(ix.spec);
          if (n.t === "obj") {
            keysText = compactJson(n.e.find(([k]) => k === "key")?.[1] ?? { t: "obj", e: [] });
            rest = n.e.filter(([k]) => !["key", "name", "v"].includes(k)).map(([k, v]) => `${k}: ${compactJson(v)}`).join(", ");
          }
        } catch {
          keysText = ix.spec;
        }
        return (
          <div key={ix.name} className="mc-index">
            <Hash size={12} className="muted" />
            <span className="mono">{ix.name}</span>
            <span className="mono muted">{keysText}</span>
            {rest && <span className="mono muted small">{rest}</span>}
            <span className="grow" />
            {ix.name !== "_id_" && (
              <button className="icon-btn danger" title={t("Drop")} aria-label={t("Drop")} onClick={() => drop(ix.name)}>
                <X size={12} />
              </button>
            )}
          </div>
        );
      })}
      <div className="mc-index-new">
        <input className="mono" value={keys} onChange={(e) => setKeys(e.target.value)} placeholder="{ email: 1 }" spellCheck={false} />
        <input className="mono" value={options} onChange={(e) => setOptions(e.target.value)} placeholder="{ unique: true }" spellCheck={false} />
        <button className="btn btn-ghost" onClick={create} disabled={busy || !keys.trim()}>
          <Plus size={13} /> {t("New index")}
        </button>
      </div>
    </div>
  );
}
