import { useEffect, useRef, useState } from "react";
import { Braces, Check, CircleAlert, ClipboardCopy, Minimize2, X } from "lucide-react";
import { monaco } from "../monaco";
import type { Cell } from "../api";
import { toast } from "./Toasts";
import { t } from "../i18n";
import { monacoTheme } from "../theme";

interface Props {
  column: string;
  typeName: string;
  value: Cell;
  readOnly: boolean;
  onApply: (v: Cell) => void;
  onClose: () => void;
}

/** True for JSON columns, or text that parses as a JSON object/array. */
export function looksLikeJson(typeName: string, v: Cell): boolean {
  if (/json/i.test(typeName)) return true;
  if (typeof v !== "string") return false;
  const t = v.trimStart();
  if (t[0] !== "{" && t[0] !== "[") return false;
  try {
    JSON.parse(v);
    return true;
  } catch {
    return false;
  }
}

function pretty(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** Full-size editor for one cell: JSON (formatted, validated) or long text. */
export function ValueEditor({ column, typeName, value, readOnly, onApply, onClose }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const isJson = looksLikeJson(typeName, value);
  // JSON is shown formatted; when applied it's minified back unless the original was multi-line.
  const original = value === null ? "" : String(value);
  const wasCompact = !original.includes("\n");
  const [error, setError] = useState<string | null>(null);
  const apply = useRef<() => void>(() => {});

  apply.current = () => {
    if (readOnly) return onClose();
    const text = editor.current!.getValue();
    if (isJson && text.trim()) {
      try {
        const parsed = JSON.parse(text);
        onApply(wasCompact ? JSON.stringify(parsed) : JSON.stringify(parsed, null, 2));
      } catch (e) {
        setError(String(e));
        return;
      }
    } else onApply(text);
    onClose();
  };

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      value: isJson ? pretty(original) : original,
      language: isJson ? "json-lite" : "plaintext",
      theme: monacoTheme(),
      readOnly,
      automaticLayout: true,
      minimap: { enabled: false },
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 13,
      lineHeight: 20,
      wordWrap: isJson ? "off" : "on",
      folding: true,
      showFoldingControls: "always",
      scrollBeyondLastLine: false,
      padding: { top: 10 },
      tabSize: 2,
      renderLineHighlight: "line",
    });
    editor.current = ed;
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => apply.current());
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => apply.current());
    ed.addCommand(monaco.KeyCode.Escape, () => onClose());
    const sub = ed.onDidChangeModelContent(() => {
      if (!isJson) return;
      const text = ed.getValue();
      try {
        if (text.trim()) JSON.parse(text);
        setError(null);
      } catch (e) {
        setError(String(e).replace(/^SyntaxError: /, ""));
      }
    });
    ed.focus();
    return () => {
      sub.dispose();
      ed.dispose();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const reformat = (indent: boolean) => {
    const ed = editor.current!;
    try {
      const parsed = JSON.parse(ed.getValue());
      ed.executeEdits("format", [{ range: ed.getModel()!.getFullModelRange(), text: JSON.stringify(parsed, null, indent ? 2 : 0) }]);
    } catch {
      toast.error(t("Invalid JSON: fix it before formatting"));
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal value-editor">
        <div className="modal-head">
          <h2>
            {isJson && <Braces size={15} className="accent" />} {column}
            <span className="hint mono"> {typeName.toLowerCase()}</span>
          </h2>
          <button className="icon-btn" onClick={onClose} title={t("Close")} aria-label={t("Close")}>
            <X size={16} />
          </button>
        </div>
        <div className="value-editor-host" ref={host} />
        <div className="modal-foot">
          {isJson && (
            <>
              <button className="btn btn-ghost" onClick={() => reformat(true)} disabled={readOnly}>
                <Braces size={13} /> {t("Format")}
              </button>
              <button className="btn btn-ghost" onClick={() => reformat(false)} disabled={readOnly}>
                <Minimize2 size={13} /> {t("Minify")}
              </button>
            </>
          )}
          <button
            className="btn btn-ghost"
            onClick={() => navigator.clipboard.writeText(editor.current!.getValue()).then(() => toast.success(t("Copied")))}
          >
            <ClipboardCopy size={13} /> {t("Copy")}
          </button>
          <div className="grow" />
          {error ? (
            <span className="json-status err" title={error}>
              <CircleAlert size={13} /> {error}
            </span>
          ) : (
            isJson && (
              <span className="json-status ok">
                <Check size={13} /> {t("valid JSON")}
              </span>
            )
          )}
          <button className="btn btn-ghost" onClick={onClose}>
            {readOnly ? t("Close") : t("Cancel")}
          </button>
          {!readOnly && (
            <button className="btn btn-primary" onClick={() => apply.current()} disabled={!!error} title="Ctrl+Enter">
              {t("Apply")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
