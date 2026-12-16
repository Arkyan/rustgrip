import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, CircleAlert, ClipboardCopy, LoaderCircle, RotateCcw, X } from "lucide-react";
import { errorMessage } from "../api";
import { docOf, prettyDoc, shellText, typeName, type BVal } from "../mongo";
import { monaco } from "../monaco";
import { monacoTheme } from "../theme";
import { toast } from "./Toasts";
import { t, translateBackend } from "../i18n";

/** A value on one line, coloured by type (`ObjectId('…')`, `ISODate('…')`, `{…} 3 fields`). */
export function MongoScalar({ v, deep = false }: { v: BVal; deep?: boolean }) {
  return (
    <span className={`mv mv-${v.k}`} title={typeName(v)}>
      {shellText(v, deep)}
    </span>
  );
}

/** A closed document on one line, its first fields shown (`{ _id: ObjectId('…'), status: 'paid', … }`), so the
 *  documents of a list can be told apart without opening them. */
function DocPreview({ v }: { v: Extract<BVal, { k: "doc" }> }) {
  const shown = v.e.slice(0, 8);
  return (
    <span className="mt-preview" title={typeName(v)}>
      {"{ "}
      {shown.map(([k, x], i) => (
        <span key={k}>
          {i > 0 && ", "}
          <span className="mt-key">{k}</span>: <MongoScalar v={x} />
        </span>
      ))}
      {v.e.length > shown.length && ", …"}
      {" }"}
    </span>
  );
}

/** A document or a value as an expandable tree: nested documents and arrays open on click. */
export function MongoTree({ v, name, depth = 0, open: initiallyOpen = depth === 0 }: { v: BVal; name?: string; depth?: number; open?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const nested = v.k === "doc" || v.k === "arr";
  const children: [string, BVal][] = v.k === "doc" ? v.e : v.k === "arr" ? v.a.map((x, i) => [String(i), x]) : [];
  return (
    <div className="mt-node">
      <div className={`mt-row ${nested ? "mt-branch" : ""}`} style={{ paddingLeft: depth * 14 }} onClick={() => nested && setOpen(!open)}>
        {nested ? open ? <ChevronDown size={12} className="chev" /> : <ChevronRight size={12} className="chev" /> : <span className="mt-chev-space" />}
        {name !== undefined && <span className={v.k === "arr" || /^\d+$/.test(name) ? "mt-key mt-index" : "mt-key"}>{name}</span>}
        {name !== undefined && <span className="mt-colon">:</span>}
        {nested && open ? (
          <span className="mv muted">{v.k === "doc" ? `{ ${typeName(v)} }` : `[ ${children.length} ]`}</span>
        ) : v.k === "doc" && v.e.length ? (
          <DocPreview v={v} />
        ) : (
          <MongoScalar v={v} />
        )}
        {!nested && <span className="mt-type">{typeName(v)}</span>}
      </div>
      {nested && open && children.map(([k, x]) => <MongoTree key={k} v={x} name={k} depth={depth + 1} open={false} />)}
    </div>
  );
}

/** A document's text as a tree; text that doesn't read is shown as it is. */
export function DocView({ text, open }: { text: string; open?: boolean }) {
  try {
    return <MongoTree v={docOf(text)} open={open} />;
  } catch {
    return <pre className="mono">{text}</pre>;
  }
}

export const copyText = (text: string) =>
  navigator.clipboard.writeText(text).then(
    () => toast.success(t("Copied")),
    () => toast.error(t("Clipboard unavailable")),
  );

interface EditorProps {
  title: string;
  /** The document as read (Extended JSON), or null for a new one. */
  original: string | null;
  /** The starting text (a new document's template, or the document indented). */
  initial: string;
  onSave: (text: string) => Promise<void>;
  /** Reads the document again (after a "changed meanwhile" refusal): its new text, or null when gone. */
  onReload?: () => Promise<string | null>;
  onClose: () => void;
}

/** A document in a JSON editor: Extended JSON as read, shell syntax accepted too
 *  (`ObjectId("…")`, `ISODate("…")`, unquoted keys). */
export function MongoDocEditor({ title, original, initial, onSave, onReload, onClose }: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = useRef<() => void>(() => {});
  save.current = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(editor.current!.getValue());
      onClose();
    } catch (e) {
      const msg = errorMessage(e);
      setError(msg);
      setChanged(msg === translateBackend("The document changed meanwhile: reload it and edit it again"));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      value: initial,
      language: "mongo",
      theme: monacoTheme(),
      automaticLayout: true,
      minimap: { enabled: false },
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 13,
      lineHeight: 20,
      folding: true,
      showFoldingControls: "always",
      scrollBeyondLastLine: false,
      padding: { top: 10 },
      tabSize: 2,
    });
    editor.current = ed;
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => save.current());
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save.current());
    ed.addCommand(monaco.KeyCode.Escape, () => onClose());
    ed.focus();
    return () => ed.dispose();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const reload = async () => {
    if (!onReload) return;
    try {
      const fresh = await onReload();
      if (fresh === null) return setError(translateBackend("The document no longer exists"));
      editor.current!.setValue(prettyDoc(fresh));
      setError(null);
      setChanged(false);
      toast.info(t("Reloaded: your changes were replaced by the current document"));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal value-editor">
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t("Close")} title={t("Close")}>
            <X size={16} />
          </button>
        </div>
        <div className="value-editor-host" ref={host} />
        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={() => copyText(editor.current!.getValue())}>
            <ClipboardCopy size={13} /> {t("Copy")}
          </button>
          {changed && onReload && (
            <button className="btn btn-ghost" onClick={reload}>
              <RotateCcw size={13} /> {t("Reload")}
            </button>
          )}
          <div className="grow" />
          {error ? (
            <span className="json-status err" title={error}>
              <CircleAlert size={13} /> {error}
            </span>
          ) : (
            <span className="muted small">{original ? t("Saved only if nobody changed the document meanwhile") : t("Extended JSON or shell syntax: ObjectId(\"…\"), ISODate(\"…\")")}</span>
          )}
          <button className="btn btn-ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="btn btn-primary" onClick={() => save.current()} disabled={busy} title="Ctrl+Enter">
            {busy && <LoaderCircle size={13} className="spin" />} {original ? t("Save") : t("Insert")}
          </button>
        </div>
      </div>
    </div>
  );
}
