import { useEffect, useRef } from "react";
import { clearEditorContext, monaco, setEditorContext } from "../monaco";
import type { DbKind } from "../api";
import { monacoTheme } from "../theme";

interface Props {
  connId: string;
  kind: DbKind | null;
  namespace: string;
  table: string;
  value: string;
  onChange: (v: string) => void;
  onSubmit: (v: string) => void;
}

let seq = 0;

/** Single-line SQL editor for the WHERE filter, with schema-aware completion
 *  (the table's own columns first). Enter applies, unless a suggestion is open. */
export function WhereInput({ connId, kind, namespace, table, value, onChange, onSubmit }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const cbs = useRef({ onChange, onSubmit });
  cbs.current = { onChange, onSubmit };

  useEffect(() => {
    const lang = kind === "mysql" || kind === "mariadb" ? "mysql" : kind === "postgres" ? "pgsql" : "sql";
    const model = monaco.editor.createModel(value, lang, monaco.Uri.parse(`inmemory://where/${++seq}.sql`));
    setEditorContext(model, connId, namespace, table);
    const ed = monaco.editor.create(host.current!, {
      model,
      theme: monacoTheme(),
      automaticLayout: true,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 12.5,
      lineHeight: 26,
      lineNumbers: "off",
      glyphMargin: false,
      folding: false,
      lineDecorationsWidth: 8,
      lineNumbersMinChars: 0,
      minimap: { enabled: false },
      scrollbar: { vertical: "hidden", horizontal: "hidden", handleMouseWheel: false, alwaysConsumeMouseWheel: false },
      overviewRulerLanes: 0,
      overviewRulerBorder: false,
      hideCursorInOverviewRuler: true,
      renderLineHighlight: "none",
      scrollBeyondLastColumn: 0,
      scrollBeyondLastLine: false,
      wordWrap: "off",
      contextmenu: true,
      fixedOverflowWidgets: true,
      wordBasedSuggestions: "off",
      quickSuggestions: { other: true, comments: false, strings: false },
      suggest: { showWords: false },
      placeholder: "id > 10 AND name LIKE 'a%'",
    });
    editor.current = ed;
    ed.addCommand(monaco.KeyCode.Enter, () => cbs.current.onSubmit(ed.getValue().trim()), "!suggestWidgetVisible");
    const sub = ed.onDidChangeModelContent(() => {
      const v = ed.getValue();
      // Keep it on one line (pasted multi-line conditions get joined).
      if (/[\r\n]/.test(v)) {
        ed.setValue(v.replace(/\s*[\r\n]+\s*/g, " "));
        ed.setPosition({ lineNumber: 1, column: ed.getValue().length + 1 });
        return;
      }
      cbs.current.onChange(v);
    });
    return () => {
      sub.dispose();
      clearEditorContext(model);
      ed.dispose();
      model.dispose();
    };
  }, [connId, kind, namespace, table]); // eslint-disable-line react-hooks/exhaustive-deps

  // External resets (e.g. clearing the filter).
  useEffect(() => {
    const ed = editor.current;
    if (ed && ed.getValue() !== value) ed.setValue(value);
  }, [value]);

  return <div className="where-editor" ref={host} />;
}
