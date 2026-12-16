import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronsDown, ClipboardCopy, Clock, Eye, LoaderCircle, Pencil, Plus, RefreshCw, TextCursorInput, Trash2 } from "lucide-react";
import { errorMessage } from "../api";
import { escaped, formatBytes, formatTtl, hexDump, isText, prettyJson, redisApi, text, bytesOf, type Edit, type KeyMeta, type RBytes, type ReadPage, type StreamEntry } from "../redis";
import { ValueEditor } from "./ValueEditor";
import { confirmDialog, promptDialog } from "./Dialogs";
import { toast } from "./Toasts";
import { t, tn } from "../i18n";

/** Elements read per page (hash / set / list / sorted set / stream). */
const PAGE = 200;
/** A string value is read up to this size; bigger ones are shown cut (read-only). */
const STRING_MAX = 1024 * 1024;

interface Props {
  connId: string;
  db: number;
  name: RBytes;
  /** The key was renamed (new name) or deleted (null). */
  onGone: (renamedTo: RBytes | null) => void;
  /** Something changed the key (its type, TTL or size in the list may be stale). */
  onChanged: () => void;
}

type Rows =
  | { type: "string"; value: RBytes; size: number; truncated: boolean }
  | { type: "hash"; entries: [RBytes, RBytes][]; cursor: string }
  | { type: "set"; members: RBytes[]; cursor: string }
  | { type: "list"; items: RBytes[] }
  | { type: "zset"; entries: [RBytes, string][] }
  | { type: "stream"; entries: StreamEntry[] }
  | { type: "other" };

/** What's open in the full-size editor: a value to edit (or only read) and what to do with it. */
interface Editing {
  title: string;
  typeName: string;
  value: string;
  readOnly: boolean;
  apply?: (v: string) => Promise<unknown>;
}

const binaryReadOnly = () => t("Binary values are read-only here (editing them as text would change their bytes)");

/** One key: its type, TTL, size and encoding, its content page by page, and the edits its type allows. */
export function RedisKeyView({ connId, db, name, onGone, onChanged }: Props) {
  const [meta, setMeta] = useState<KeyMeta | null>(null);
  /** When `meta` was read: its TTL counts down from there. */
  const [metaAt, setMetaAt] = useState(0);
  const [rows, setRows] = useState<Rows | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What's typed, and what's read: the key is read again once typing pauses, not at each keystroke.
  const [filterInput, setFilterInput] = useState("");
  const [filter, setFilter] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setFilter(filterInput), 250);
    return () => clearTimeout(timer);
  }, [filterInput]);
  /** The latest read: an older one that answers after it is dropped. */
  const reading = useRef(0);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);

  /** First page (or the next one with `more`) of the key's content. */
  const load = useCallback(
    async (more?: Rows) => {
      const id = ++reading.current;
      const latest = () => id === reading.current;
      setLoading(true);
      setError(null);
      try {
        const m = await redisApi.keyMeta(connId, db, name);
        if (!latest()) return;
        setMeta(m);
        setMetaAt(Date.now());
        if (!m.exists) return setRows(null);
        const page = await readPage(connId, db, name, m.kind, more, filter);
        if (latest()) setRows((prev) => merge(more ? prev : null, page));
      } catch (e) {
        if (latest()) setError(errorMessage(e));
      } finally {
        if (latest()) setLoading(false);
      }
    },
    [connId, db, name, filter],
  );

  useEffect(() => {
    setRows(null);
    load();
  }, [load]);

  /** Runs an edit, then reads the key again from the start (a page further could have moved). */
  const edit = async (e: Edit, done?: string) => {
    setBusy(true);
    try {
      await redisApi.edit(connId, db, name, e);
      if (done) toast.success(done);
      if (e.op === "delete") return onGone(null);
      if (e.op === "rename") return onGone(e.to);
      onChanged();
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
      throw err;
    } finally {
      setBusy(false);
    }
  };
  const tryEdit = (e: Edit, done?: string) => edit(e, done).catch(() => {});

  const setTtl = async () => {
    const current = meta && meta.ttlMs >= 0 ? String(Math.ceil(meta.ttlMs / 1000)) : "";
    const v = await promptDialog({ title: t("Time to live"), label: t("Seconds before the key expires (empty: never)"), initial: current, confirmLabel: t("Apply") });
    if (v === null) return;
    if (!v.trim()) return tryEdit({ op: "expire", ttlMs: null }, t("The key no longer expires"));
    const s = Number(v.trim());
    if (!Number.isFinite(s) || s <= 0) return toast.error(t("The time to live must be more than 0"));
    tryEdit({ op: "expire", ttlMs: Math.round(s * 1000) });
  };

  const rename = async () => {
    if (!isText(name)) return toast.error(t("Binary key names can't be renamed here"));
    const v = await promptDialog({ title: t("Rename the key"), label: t("New name"), initial: name.text, confirmLabel: t("Rename") });
    if (v === null || v === name.text) return;
    if (!v) return toast.error(t("The key name can't be empty"));
    tryEdit({ op: "rename", to: text(v) });
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: t("Delete the key?"),
      message: t("The key {key} and its value are deleted. This can't be undone.", { key: escaped(name) }),
      confirmLabel: t("Delete"),
      danger: true,
    });
    if (ok) tryEdit({ op: "delete" }, t("Key deleted"));
  };

  const copyName = () => navigator.clipboard.writeText(escaped(name)).then(() => toast.success(t("Copied")));

  return (
    <div className="rk-view">
      <div className="rk-head">
        <div className="rk-title">
          <span className="rk-name mono" title={escaped(name)}>
            {escaped(name)}
          </span>
          {!isText(name) && <span className="r-tag">{t("binary")}</span>}
          <button className="icon-btn" title={t("Copy the key name")} aria-label={t("Copy the key name")} onClick={copyName}>
            <ClipboardCopy size={13} />
          </button>
        </div>
        {meta?.exists && (
          <div className="rk-meta">
            <span className={`rk-type rk-${meta.kind}`}>{meta.kind}</span>
            <span title={t("Time to live")}>
              <Clock size={12} /> <LiveTtl key={metaAt} ms={meta.ttlMs} onExpired={() => load()} />
            </span>
            {meta.length !== null && <span>{lengthText(meta.kind, meta.length)}</span>}
            {meta.memory !== null && <span title={t("Memory used (MEMORY USAGE)")}>{formatBytes(meta.memory)}</span>}
            {meta.encoding && <span title={t("Internal encoding (OBJECT ENCODING)")}>{meta.encoding}</span>}
          </div>
        )}
        <div className="rk-actions">
          <button className="btn btn-ghost" onClick={() => load()} disabled={loading} title={t("Read the key again")}>
            <RefreshCw size={13} className={loading ? "spin" : ""} />
          </button>
          <button className="btn btn-ghost" onClick={setTtl} disabled={!meta?.exists || busy}>
            <Clock size={13} /> {t("TTL")}
          </button>
          <button className="btn btn-ghost" onClick={rename} disabled={!meta?.exists || busy}>
            <TextCursorInput size={13} /> {t("Rename")}
          </button>
          <button className="btn btn-ghost danger" onClick={remove} disabled={!meta?.exists || busy}>
            <Trash2 size={13} /> {t("Delete")}
          </button>
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {meta && !meta.exists && <div className="results-empty">{t("The key no longer exists")}</div>}
      {rows && (
        <div className="rk-body">
          {rows.type === "string" && <StringView rows={rows} onEdit={(v) => setEditing(v)} edit={edit} />}
          {(rows.type === "hash" || rows.type === "set") && (
            <div className="rk-filter">
              <input
                className="text-input"
                placeholder={rows.type === "hash" ? t("Filter fields (glob pattern)") : t("Filter members (glob pattern)")}
                value={filterInput}
                onChange={(e) => setFilterInput(e.target.value)}
              />
            </div>
          )}
          {filter.trim() && !loading && ((rows.type === "hash" && !rows.entries.length) || (rows.type === "set" && !rows.members.length)) && (
            <div className="rk-none muted small">
              {rows.cursor !== "0"
                ? t("Nothing matches in what was read so far: Load more reads further")
                : rows.type === "hash"
                  ? t("No field matches")
                  : t("No member matches")}
            </div>
          )}
          {rows.type === "hash" && <HashView rows={rows} busy={busy} edit={edit} tryEdit={tryEdit} open={setEditing} />}
          {rows.type === "list" && <ListView rows={rows} busy={busy} edit={edit} tryEdit={tryEdit} open={setEditing} />}
          {rows.type === "set" && <SetView rows={rows} busy={busy} edit={edit} tryEdit={tryEdit} open={setEditing} />}
          {rows.type === "zset" && <ZsetView rows={rows} busy={busy} edit={edit} tryEdit={tryEdit} open={setEditing} />}
          {rows.type === "stream" && <StreamView rows={rows} busy={busy} edit={edit} tryEdit={tryEdit} open={setEditing} />}
          {rows.type === "other" && (
            <div className="results-empty muted">{t("Values of type {type} (a module's type) aren't shown here: use the console.", { type: meta?.kind ?? "?" })}</div>
          )}
          {hasMore(rows, meta) && (
            <div className="paging-bar">
              <span>{loadedText(rows, meta)}</span>
              <button className="btn btn-ghost" onClick={() => load(rows)} disabled={loading}>
                {loading ? <LoaderCircle size={13} className="spin" /> : <ChevronsDown size={13} />} {t("Load more")}
              </button>
            </div>
          )}
        </div>
      )}
      {editing && (
        <ValueEditor
          column={editing.title}
          typeName={editing.typeName}
          value={editing.value}
          readOnly={editing.readOnly}
          onClose={() => setEditing(null)}
          onApply={(v) => {
            const apply = editing.apply;
            if (!apply) return setEditing(null);
            apply(v === null ? "" : String(v)).then(
              () => setEditing(null),
              () => {},
            );
          }}
        />
      )}
    </div>
  );
}

/** The TTL read with the key, counting down: a key's expiry moves on even when nothing is read again. */
function LiveTtl({ ms, onExpired }: { ms: number; onExpired: () => void }) {
  const [since] = useState(() => Date.now());
  const [now, setNow] = useState(since);
  const expired = useRef(onExpired);
  expired.current = onExpired;
  const left = ms < 0 ? ms : Math.max(0, ms - (now - since));
  useEffect(() => {
    if (ms < 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ms]);
  useEffect(() => {
    // Read the key again once it should be gone: the view then says it no longer exists.
    if (ms >= 0 && left === 0) expired.current();
  }, [ms, left]);
  return <>{formatTtl(left, t("no expiry"))}</>;
}

async function readPage(connId: string, db: number, key: RBytes, kind: string, more: Rows | undefined, filter: string): Promise<ReadPage | null> {
  const pattern = filter.trim() ? (/[*?[]/.test(filter) ? filter : `*${filter}*`) : "*";
  switch (kind) {
    case "string":
      return redisApi.read(connId, db, key, { type: "string", maxBytes: STRING_MAX });
    case "hash":
      return redisApi.read(connId, db, key, { type: "hash", cursor: more?.type === "hash" ? more.cursor : "0", pattern, count: PAGE });
    case "set":
      return redisApi.read(connId, db, key, { type: "set", cursor: more?.type === "set" ? more.cursor : "0", pattern, count: PAGE });
    case "list":
      return redisApi.read(connId, db, key, { type: "list", start: more?.type === "list" ? more.items.length : 0, count: PAGE });
    case "zset":
      return redisApi.read(connId, db, key, { type: "zset", start: more?.type === "zset" ? more.entries.length : 0, count: PAGE });
    case "stream": {
      const last = more?.type === "stream" ? more.entries[more.entries.length - 1]?.id : undefined;
      return redisApi.read(connId, db, key, { type: "stream", after: last ?? null, count: PAGE });
    }
    default:
      return null;
  }
}

function merge(prev: Rows | null, page: ReadPage | null): Rows {
  if (!page) return { type: "other" };
  switch (page.type) {
    case "string":
      return page;
    case "hash":
      return { type: "hash", cursor: page.cursor, entries: [...(prev?.type === "hash" ? prev.entries : []), ...page.entries] };
    case "set":
      return { type: "set", cursor: page.cursor, members: [...(prev?.type === "set" ? prev.members : []), ...page.members] };
    case "list":
      return { type: "list", items: [...(prev?.type === "list" ? prev.items : []), ...page.items] };
    case "zset":
      return { type: "zset", entries: [...(prev?.type === "zset" ? prev.entries : []), ...page.entries] };
    case "stream":
      return { type: "stream", entries: [...(prev?.type === "stream" ? prev.entries : []), ...page.entries] };
  }
}

function hasMore(rows: Rows, meta: KeyMeta | null): boolean {
  switch (rows.type) {
    case "hash":
    case "set":
      return rows.cursor !== "0";
    case "list":
      return meta?.length != null && rows.items.length < meta.length;
    case "zset":
    case "stream":
      return meta?.length != null && rows.entries.length < meta.length;
    default:
      return false;
  }
}

function loadedText(rows: Rows, meta: KeyMeta | null): string {
  const n = rows.type === "hash" || rows.type === "zset" || rows.type === "stream" ? rows.entries.length : rows.type === "set" ? rows.members.length : rows.type === "list" ? rows.items.length : 0;
  return meta?.length != null ? t("{n} of {total} loaded", { n, total: meta.length }) : t("{n} loaded", { n });
}

function lengthText(kind: string, n: number): string {
  switch (kind) {
    case "string":
      return formatBytes(n);
    case "hash":
      return tn(n, "{n} field", "{n} fields");
    case "stream":
      return tn(n, "{n} entry", "{n} entries");
    case "set":
    case "zset":
      return tn(n, "{n} member", "{n} members");
    default:
      return tn(n, "{n} element", "{n} elements");
  }
}

// ---- per type ------------------------------------------------------------------

interface ViewProps<R> {
  rows: R;
  busy: boolean;
  edit: (e: Edit, done?: string) => Promise<void>;
  tryEdit: (e: Edit, done?: string) => Promise<void>;
  open: (e: Editing) => void;
}

/** One value in a table cell: escaped on one line, binary tagged, the whole value on click. */
function Value({ v, title, onOpen }: { v: RBytes; title: string; onOpen: (e: Editing) => void }) {
  const s = escaped(v);
  return (
    <span className="rk-cell" onDoubleClick={() => onOpen(viewOf(v, title))} title={s.length > 200 ? `${s.slice(0, 200)}…` : s}>
      {s.length > 500 ? `${s.slice(0, 500)}…` : s}
      {!isText(v) && <span className="r-tag">{t("binary")}</span>}
    </span>
  );
}

const viewOf = (v: RBytes, title: string): Editing => ({
  title,
  typeName: "",
  value: isText(v) ? (prettyJson(v) ?? v.text) : `${escaped(v)}\n\n${hexDump(bytesOf(v))}`,
  readOnly: true,
});

/** An edit button: opens the value in the editor, or says why binary values aren't editable. */
function EditButton({ v, title, busy, open, apply }: { v: RBytes; title: string; busy: boolean; open: (e: Editing) => void; apply: (s: string) => Promise<unknown> }) {
  if (!isText(v))
    return (
      <button className="icon-btn" title={binaryReadOnly()} aria-label={binaryReadOnly()} onClick={() => open(viewOf(v, title))}>
        <Eye size={13} />
      </button>
    );
  return (
    <button className="icon-btn" disabled={busy} title={t("Edit the value")} aria-label={t("Edit the value")} onClick={() => open({ title, typeName: "", value: v.text, readOnly: false, apply })}>
      <Pencil size={13} />
    </button>
  );
}

function StringView({ rows, onEdit, edit }: { rows: Extract<Rows, { type: "string" }>; onEdit: (e: Editing) => void; edit: (e: Edit, done?: string) => Promise<void> }) {
  const json = prettyJson(rows.value);
  const binary = !isText(rows.value);
  const [mode, setMode] = useState<"text" | "json" | "hex">(binary ? "hex" : json ? "json" : "text");
  const editable = !binary && !rows.truncated;
  const shown = mode === "hex" ? hexDump(bytesOf(rows.value)) : mode === "json" && json ? json : binary ? escaped(rows.value) : (rows.value as { text: string }).text;
  return (
    <div className="rk-strview">
      <div className="rk-bar">
        <div className="segmented">
          <button className={mode === "text" ? "on" : ""} onClick={() => setMode("text")}>
            {binary ? t("Escaped") : t("Text")}
          </button>
          {json && (
            <button className={mode === "json" ? "on" : ""} onClick={() => setMode("json")}>
              JSON
            </button>
          )}
          <button className={mode === "hex" ? "on" : ""} onClick={() => setMode("hex")}>
            Hex
          </button>
        </div>
        {rows.truncated && <span className="warn-line">{t("First {shown} of {size} shown: the value is read-only here", { shown: formatBytes(STRING_MAX), size: formatBytes(rows.size) })}</span>}
        {binary && <span className="muted small">{binaryReadOnly()}</span>}
        <div className="grow" />
        <button
          className="btn"
          disabled={!editable}
          title={editable ? undefined : binary ? binaryReadOnly() : t("Too large to edit here")}
          onClick={() =>
            isText(rows.value) &&
            onEdit({ title: t("String value"), typeName: json ? "json" : "", value: rows.value.text, readOnly: false, apply: (v) => edit({ op: "setString", value: text(v) }, t("Saved")) })
          }
        >
          <Pencil size={13} /> {t("Edit")}
        </button>
      </div>
      <pre className="rk-pre">{shown}</pre>
    </div>
  );
}

/** A small form under a table: inputs then an add button. */
function AddForm({ fields, label, busy, onAdd }: { fields: { name: string; placeholder: string; width?: number }[]; label: string; busy: boolean; onAdd: (v: string[]) => Promise<void> }) {
  const [values, setValues] = useState(fields.map(() => ""));
  const submit = async () => {
    try {
      await onAdd(values);
      setValues(fields.map(() => ""));
    } catch {
      /* the toast said why */
    }
  };
  return (
    <form
      className="rk-add"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {fields.map((f, i) => (
        <input
          key={f.name}
          className="text-input"
          style={f.width ? { minWidth: 0, width: f.width } : undefined}
          placeholder={f.placeholder}
          value={values[i]}
          onChange={(e) => setValues((v) => v.map((x, j) => (j === i ? e.target.value : x)))}
        />
      ))}
      <button className="btn" type="submit" disabled={busy}>
        <Plus size={13} /> {label}
      </button>
    </form>
  );
}

function HashView({ rows, busy, edit, tryEdit, open }: ViewProps<Extract<Rows, { type: "hash" }>>) {
  return (
    <>
      <table className="rk-table">
        <thead>
          <tr>
            <th>{t("Field")}</th>
            <th>{t("Value")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.entries.map(([f, v], i) => (
            <tr key={i}>
              <td>
                <Value v={f} title={t("Field")} onOpen={open} />
              </td>
              <td>
                <Value v={v} title={escaped(f)} onOpen={open} />
              </td>
              <td className="rk-row-actions">
                <EditButton v={v} title={escaped(f)} busy={busy} open={open} apply={(s) => edit({ op: "hashSet", field: f, value: text(s) })} />
                <button className="icon-btn" disabled={busy} title={t("Delete the field")} aria-label={t("Delete the field")} onClick={() => tryEdit({ op: "hashDelete", field: f })}>
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <AddForm
        busy={busy}
        label={t("Set field")}
        fields={[
          { name: "field", placeholder: t("Field") },
          { name: "value", placeholder: t("Value") },
        ]}
        onAdd={([f, v]) => {
          if (!f) return Promise.reject(toast.error(t("The field name can't be empty")));
          return edit({ op: "hashSet", field: text(f), value: text(v) });
        }}
      />
    </>
  );
}

function ListView({ rows, busy, edit, tryEdit, open }: ViewProps<Extract<Rows, { type: "list" }>>) {
  return (
    <>
      <table className="rk-table">
        <thead>
          <tr>
            <th className="rk-num">{t("Index")}</th>
            <th>{t("Element")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.items.map((v, i) => (
            <tr key={i}>
              <td className="rk-num muted">{i}</td>
              <td>
                <Value v={v} title={`[${i}]`} onOpen={open} />
              </td>
              <td className="rk-row-actions">
                <EditButton v={v} title={`[${i}]`} busy={busy} open={open} apply={(s) => edit({ op: "listSet", index: i, value: text(s), expected: v })} />
                <button className="icon-btn" disabled={busy} title={t("Remove this element")} aria-label={t("Remove this element")} onClick={() => tryEdit({ op: "listRemove", index: i, expected: v })}>
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ListPush busy={busy} edit={edit} />
    </>
  );
}

function ListPush({ busy, edit }: { busy: boolean; edit: (e: Edit) => Promise<void> }) {
  const [head, setHead] = useState(false);
  return (
    <div className="rk-add-wrap">
      <div className="segmented">
        <button className={head ? "on" : ""} onClick={() => setHead(true)} title="LPUSH">
          {t("At the head")}
        </button>
        <button className={!head ? "on" : ""} onClick={() => setHead(false)} title="RPUSH">
          {t("At the tail")}
        </button>
      </div>
      <AddForm busy={busy} label={t("Push")} fields={[{ name: "value", placeholder: t("Element") }]} onAdd={([v]) => edit({ op: "listPush", value: text(v), head })} />
    </div>
  );
}

function SetView({ rows, busy, edit, tryEdit, open }: ViewProps<Extract<Rows, { type: "set" }>>) {
  return (
    <>
      <table className="rk-table">
        <thead>
          <tr>
            <th>{t("Member")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.members.map((m, i) => (
            <tr key={i}>
              <td>
                <Value v={m} title={t("Member")} onOpen={open} />
              </td>
              <td className="rk-row-actions">
                <button className="icon-btn" disabled={busy} title={t("Remove the member")} aria-label={t("Remove the member")} onClick={() => tryEdit({ op: "setRemove", member: m })}>
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <AddForm busy={busy} label={t("Add")} fields={[{ name: "member", placeholder: t("Member") }]} onAdd={([m]) => edit({ op: "setAdd", member: text(m) })} />
    </>
  );
}

function ZsetView({ rows, busy, edit, tryEdit, open }: ViewProps<Extract<Rows, { type: "zset" }>>) {
  const changeScore = async (m: RBytes, score: string) => {
    const v = await promptDialog({ title: t("Change the score"), label: escaped(m), initial: score, confirmLabel: t("Apply") });
    if (v !== null && v.trim() !== score) tryEdit({ op: "zsetAdd", member: m, score: v.trim() });
  };
  return (
    <>
      <table className="rk-table">
        <thead>
          <tr>
            <th className="rk-num">{t("Rank")}</th>
            <th>{t("Member")}</th>
            <th className="rk-num">{t("Score")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.entries.map(([m, score], i) => (
            <tr key={i}>
              <td className="rk-num muted">{i}</td>
              <td>
                <Value v={m} title={t("Member")} onOpen={open} />
              </td>
              <td className="rk-num mono">{score}</td>
              <td className="rk-row-actions">
                <button className="icon-btn" disabled={busy} title={t("Change the score")} aria-label={t("Change the score")} onClick={() => changeScore(m, score)}>
                  <Pencil size={13} />
                </button>
                <button className="icon-btn" disabled={busy} title={t("Remove the member")} aria-label={t("Remove the member")} onClick={() => tryEdit({ op: "zsetRemove", member: m })}>
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <AddForm
        busy={busy}
        label={t("Add")}
        fields={[
          { name: "member", placeholder: t("Member") },
          { name: "score", placeholder: t("Score"), width: 110 },
        ]}
        onAdd={([m, s]) => edit({ op: "zsetAdd", member: text(m), score: s.trim() || "0" })}
      />
    </>
  );
}

function StreamView({ rows, busy, edit, tryEdit, open }: ViewProps<Extract<Rows, { type: "stream" }>>) {
  const [id, setId] = useState("");
  const [fields, setFields] = useState("");
  const add = async () => {
    // One "field=value" per line (the first "=" separates them).
    const pairs: [RBytes, RBytes][] = [];
    for (const line of fields.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const at = line.indexOf("=");
      pairs.push(at < 0 ? [text(line.trim()), text("")] : [text(line.slice(0, at).trim()), text(line.slice(at + 1))]);
    }
    if (!pairs.length) return toast.error(t("A stream entry needs at least one field"));
    try {
      await edit({ op: "streamAdd", id: id.trim() || null, fields: pairs });
      setFields("");
      setId("");
    } catch {
      /* the toast said why */
    }
  };
  return (
    <>
      <table className="rk-table">
        <thead>
          <tr>
            <th>{t("Id")}</th>
            <th>{t("Fields")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.entries.map((e) => (
            <tr key={e.id}>
              <td className="mono rk-id">{e.id}</td>
              <td>
                <div className="rk-fields">
                  {e.fields.map(([f, v], i) => (
                    <span key={i} className="rk-field">
                      <span className="muted">{escaped(f)}</span> <Value v={v} title={`${e.id} · ${escaped(f)}`} onOpen={open} />
                    </span>
                  ))}
                </div>
              </td>
              <td className="rk-row-actions">
                <button className="icon-btn" disabled={busy} title={t("Delete the entry")} aria-label={t("Delete the entry")} onClick={() => tryEdit({ op: "streamDelete", id: e.id })}>
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="rk-add rk-add-stream">
        <input className="text-input" style={{ minWidth: 0, width: 150 }} placeholder={t("Id (empty: *)")} value={id} onChange={(e) => setId(e.target.value)} />
        <textarea className="text-input rk-textarea" placeholder={t("One field=value per line")} value={fields} onChange={(e) => setFields(e.target.value)} rows={3} />
        <button className="btn" disabled={busy} onClick={add}>
          <Plus size={13} /> {t("Add entry")}
        </button>
      </div>
    </>
  );
}
