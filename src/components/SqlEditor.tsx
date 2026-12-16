import { useEffect, useImperativeHandle, useRef } from "react";
import { monaco, setEditorContext, setEditorKind } from "../monaco";
import { statementAt } from "../sql";
import { statementAt as mongoStatementAt } from "../mongo";
import type { DbKind } from "../api";
import type { ConsoleTab } from "../App";
import { monacoTheme } from "../theme";

export interface SqlEditorHandle {
  runCurrent: () => void;
  /** The statement at the cursor (or the selection), flashed: what Run would run. */
  currentStatement: () => string | null;
  runAll: () => void;
  /** Appends SQL (or Redis commands) at the end of the console (separated by a blank line) and selects it. */
  insert: (sql: string) => void;
  /** The selected text, or the whole console when nothing is selected. */
  selectionOrAll: () => string;
  /** Formats the selection, or the whole console when nothing is selected (one undoable edit). */
  format: () => void;
}

interface Props {
  ref?: React.Ref<SqlEditorHandle>;
  tab: ConsoleTab;
  kind: DbKind | null;
  onChange: (sql: string) => void;
  onRun: (sql: string) => void;
}

const language = (kind: DbKind | null) =>
  kind === "mysql" || kind === "mariadb" ? "mysql" : kind === "postgres" ? "pgsql" : kind === "redis" ? "redis" : kind === "mongo" ? "mongo" : "sql";

// One model per console: keeps undo history and cursor when switching tabs.
const models = new Map<string, monaco.editor.ITextModel>();
const viewStates = new Map<string, monaco.editor.ICodeEditorViewState | null>();

/** The cursor of each console (line, column), for the status bar. */
const cursors = new Map<string, [number, number]>();
const cursorListeners = new Set<() => void>();
export const cursorPos = {
  get: (tabId: string) => cursors.get(tabId) ?? null,
  subscribe(l: () => void) {
    cursorListeners.add(l);
    return () => {
      cursorListeners.delete(l);
    };
  },
};
function setCursor(tabId: string, line: number, col: number) {
  const prev = cursors.get(tabId);
  if (prev && prev[0] === line && prev[1] === col) return;
  cursors.set(tabId, [line, col]);
  cursorListeners.forEach((l) => l());
}

export function disposeModel(tabId: string) {
  cursors.delete(tabId);
  const model = models.get(tabId);
  if (model) setEditorKind(model, null);
  model?.dispose();
  models.delete(tabId);
  viewStates.delete(tabId);
}

export function SqlEditor({ ref, tab, kind, onChange, onRun }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const cbs = useRef({ onChange, onRun });
  cbs.current = { onChange, onRun };
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const currentTab = useRef<string | null>(null);
  const flash = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);

  const currentStatement = (): string | null => {
    const ed = editor.current;
    const model = ed?.getModel();
    if (!ed || !model) return null;
    const sel = ed.getSelection();
    if (sel && !sel.isEmpty()) return model.getValueInRange(sel);
    // Redis: one command per line, the line under the cursor.
    if (kindRef.current === "redis") {
      const line = ed.getPosition()!.lineNumber;
      const text = model.getLineContent(line);
      if (!text.trim()) return null;
      flash.current?.set([{ range: new monaco.Range(line, 1, line, model.getLineMaxColumn(line)), options: { className: "stmt-flash", isWholeLine: false } }]);
      setTimeout(() => flash.current?.clear(), 450);
      return text;
    }
    const text = model.getValue();
    // MongoDB: statements end at a line's end or a `;`, as the backend splits them.
    const mongoSpan = kindRef.current === "mongo" ? mongoStatementAt(text, model.getOffsetAt(ed.getPosition()!)) : null;
    const span = mongoSpan ? { start: mongoSpan[0], end: mongoSpan[1] } : kindRef.current === "mongo" ? null : statementAt(text, model.getOffsetAt(ed.getPosition()!));
    if (!span) return null;
    const start = model.getPositionAt(span.start);
    const end = model.getPositionAt(span.end);
    flash.current?.set([
      { range: monaco.Range.fromPositions(start, end), options: { className: "stmt-flash", isWholeLine: false } },
    ]);
    setTimeout(() => flash.current?.clear(), 450);
    return text.slice(span.start, span.end);
  };

  const runCurrent = () => {
    const sql = currentStatement();
    if (sql) cbs.current.onRun(sql);
  };

  const runAll = () => {
    const v = editor.current?.getModel()?.getValue();
    if (v) cbs.current.onRun(v);
  };

  const insert = (sql: string) => {
    const ed = editor.current;
    const model = ed?.getModel();
    if (!ed || !model) return;
    const text = kindRef.current === "redis" || kindRef.current === "mongo" ? sql.trim() : sql.trim().replace(/;?$/, ";");
    const last = model.getLineCount();
    const lastCol = model.getLineMaxColumn(last);
    const sep = model.getValue().trim() ? (model.getLineContent(last).trim() ? "\n\n" : "\n") : "";
    ed.executeEdits("history", [{ range: new monaco.Range(last, lastCol, last, lastCol), text: sep + text }]);
    const end = model.getPositionAt(model.getValue().length);
    const start = model.getPositionAt(model.getValue().length - text.length);
    ed.setSelection(monaco.Selection.fromPositions(start, end));
    ed.revealPositionInCenter(end);
    ed.focus();
  };

  const selectionOrAll = () => {
    const ed = editor.current;
    const model = ed?.getModel();
    if (!ed || !model) return "";
    const sel = ed.getSelection();
    return sel && !sel.isEmpty() ? model.getValueInRange(sel) : model.getValue();
  };

  const format = () => {
    const ed = editor.current;
    if (!ed?.getModel()) return;
    ed.focus();
    const sel = ed.getSelection();
    // Monaco's own actions (Shift+Alt+F / Format Selection), backed by the providers in monaco.ts.
    void ed.getAction(sel && !sel.isEmpty() ? "editor.action.formatSelection" : "editor.action.formatDocument")?.run();
  };

  const actions = useRef({ runCurrent, currentStatement, runAll, insert, selectionOrAll, format });
  actions.current = { runCurrent, currentStatement, runAll, insert, selectionOrAll, format };
  useImperativeHandle(
    ref,
    () => ({
      runCurrent: () => actions.current.runCurrent(),
      currentStatement: () => actions.current.currentStatement(),
      runAll: () => actions.current.runAll(),
      insert: (sql: string) => actions.current.insert(sql),
      selectionOrAll: () => actions.current.selectionOrAll(),
      format: () => actions.current.format(),
    }),
    [],
  );

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      theme: monacoTheme(),
      automaticLayout: true,
      minimap: { enabled: false },
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 13.5,
      lineHeight: 21,
      fontLigatures: true,
      padding: { top: 10 },
      scrollBeyondLastLine: false,
      renderLineHighlight: "line",
      smoothScrolling: true,
      cursorBlinking: "smooth",
      cursorSmoothCaretAnimation: "on",
      tabSize: 2,
      wordBasedSuggestions: "off",
      quickSuggestions: { other: true, comments: false, strings: false },
      suggest: { showWords: false },
      model: null,
    });
    editor.current = ed;
    flash.current = ed.createDecorationsCollection();
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => actions.current.runCurrent());
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => actions.current.runAll());
    // Go to definition, as in DataGrip (F12 and Ctrl+click work too).
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyB, () => ed.trigger("keyboard", "editor.action.revealDefinition", null));

    const cursorSub = ed.onDidChangeCursorPosition((e) => currentTab.current && setCursor(currentTab.current, e.position.lineNumber, e.position.column));

    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = ed.onDidChangeModelContent(() => {
      clearTimeout(timer);
      const value = ed.getValue();
      timer = setTimeout(() => cbs.current.onChange(value), 250);
    });
    return () => {
      clearTimeout(timer);
      sub.dispose();
      cursorSub.dispose();
      if (currentTab.current) viewStates.set(currentTab.current, ed.saveViewState());
      ed.dispose();
      editor.current = null;
    };
  }, []);

  // Swap model when the active console changes.
  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    if (currentTab.current && currentTab.current !== tab.id) viewStates.set(currentTab.current, ed.saveViewState());
    let model = models.get(tab.id);
    if (!model || model.isDisposed()) {
      // After a hot reload this module's map is empty but Monaco still holds the console's model.
      const uri = monaco.Uri.parse(`inmemory://console/${tab.id}.sql`);
      model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(tab.sql, language(kind), uri);
      models.set(tab.id, model);
    }
    if (ed.getModel() !== model) {
      ed.setModel(model);
      const vs = viewStates.get(tab.id);
      if (vs) ed.restoreViewState(vs);
    }
    currentTab.current = tab.id;
    const at = ed.getPosition();
    if (at) setCursor(tab.id, at.lineNumber, at.column);
    ed.focus();
  }, [tab.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const model = models.get(tab.id);
    if (!model) return;
    monaco.editor.setModelLanguage(model, language(kind));
    // One Redis command per line: Enter after a complete command name starts the next line
    // instead of accepting the (identical) suggestion.
    editor.current?.updateOptions({ acceptSuggestionOnEnter: kind === "redis" ? "smart" : "on" });
    setEditorContext(model, tab.connId, tab.namespace);
    setEditorKind(model, kind);
  }, [tab.id, tab.connId, tab.namespace, kind]);

  return <div className="editor-host" ref={host} />;
}
