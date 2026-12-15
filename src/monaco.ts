import "./monaco-core";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker.start?worker";
import { schema } from "./schema";
import { t } from "./i18n";
import { monacoTheme, onThemeChange } from "./theme";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
// Handy for poking at editors from devtools.
if (import.meta.env.DEV) (window as unknown as { monaco: typeof monaco }).monaco = monaco;

monaco.editor.defineTheme("rustgrip-dark", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "keyword", foreground: "FF9E64", fontStyle: "bold" },
    { token: "operator", foreground: "89DDFF" },
    { token: "string", foreground: "9ECE6A" },
    { token: "number", foreground: "E0AF68" },
    { token: "comment", foreground: "5C6370", fontStyle: "italic" },
    { token: "predefined", foreground: "7AA2F7" },
    { token: "identifier.quote", foreground: "C0CAF5" },
  ],
  colors: {
    "editor.background": "#14161B",
    "editor.foreground": "#D4D7DE",
    "editorLineNumber.foreground": "#3B404D",
    "editorLineNumber.activeForeground": "#8A90A0",
    "editor.lineHighlightBackground": "#1B1E25",
    "editor.selectionBackground": "#F9731633",
    "editorCursor.foreground": "#F97316",
    "editorWidget.background": "#1B1E25",
    "editorSuggestWidget.background": "#1B1E25",
    "editorSuggestWidget.selectedBackground": "#2A2E38",
    "editorIndentGuide.background1": "#22252D",
    "scrollbarSlider.background": "#ffffff14",
  },
});

monaco.editor.defineTheme("rustgrip-light", {
  base: "vs",
  inherit: true,
  rules: [
    { token: "keyword", foreground: "C2410C", fontStyle: "bold" },
    { token: "operator", foreground: "0E7490" },
    { token: "string", foreground: "3F7A12" },
    { token: "number", foreground: "A15C07" },
    { token: "comment", foreground: "6B7280", fontStyle: "italic" },
    { token: "predefined", foreground: "1D4ED8" },
    { token: "identifier.quote", foreground: "4338CA" },
  ],
  colors: {
    "editor.background": "#FFFFFF",
    "editor.foreground": "#1F2329",
    "editorLineNumber.foreground": "#A3A9B5",
    "editorLineNumber.activeForeground": "#4B5260",
    "editor.lineHighlightBackground": "#F4F5F7",
    "editor.selectionBackground": "#F9731633",
    "editorCursor.foreground": "#C2410C",
    "editorWidget.background": "#FFFFFF",
    "editorSuggestWidget.background": "#FFFFFF",
    "editorSuggestWidget.selectedBackground": "#E6E8EC",
    "editorIndentGuide.background1": "#E6E8EC",
    "scrollbarSlider.background": "#0000001f",
  },
});

monaco.editor.setTheme(monacoTheme());
onThemeChange(() => monaco.editor.setTheme(monacoTheme()));

/** Which connection/namespace the focused editor belongs to; drives completion. */
const editorContext = new Map<string, { connId: string | null; namespace: string | null; table?: string }>();

/** `table`: the table being filtered (WHERE box); its columns rank first. */
export function setEditorContext(model: monaco.editor.ITextModel, connId: string | null, namespace: string | null, table?: string) {
  editorContext.set(model.uri.toString(), { connId, namespace, table });
}

export function clearEditorContext(model: monaco.editor.ITextModel) {
  editorContext.delete(model.uri.toString());
}

const KEYWORDS = [
  "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "IN", "IS", "NULL", "LIKE", "BETWEEN", "ORDER BY", "GROUP BY",
  "HAVING", "LIMIT", "OFFSET", "JOIN", "LEFT JOIN", "RIGHT JOIN", "INNER JOIN", "ON", "AS", "DISTINCT", "INSERT INTO",
  "VALUES", "UPDATE", "SET", "DELETE FROM", "CREATE TABLE", "ALTER TABLE", "DROP TABLE", "CREATE INDEX", "UNION",
  "UNION ALL", "CASE", "WHEN", "THEN", "ELSE", "END", "COUNT", "SUM", "AVG", "MIN", "MAX", "COALESCE", "EXISTS",
  "BEGIN", "COMMIT", "ROLLBACK", "EXPLAIN", "WITH", "ASC", "DESC", "PRIMARY KEY", "FOREIGN KEY", "REFERENCES",
  "DEFAULT", "SHOW TABLES", "DESCRIBE",
];

for (const lang of ["sql", "mysql", "pgsql"]) {
  monaco.languages.registerCompletionItemProvider(lang, {
    triggerCharacters: [".", " "],
    async provideCompletionItems(model, position) {
      const ctx = editorContext.get(model.uri.toString());
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      const before = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
      const K = monaco.languages.CompletionItemKind;
      const suggestions: monaco.languages.CompletionItem[] = [];
      if (!ctx?.connId) return { suggestions };
      const { connId, namespace } = ctx;
      if (namespace) await schema.tables(connId, namespace).catch(() => {});

      // `alias.` or `table.` -> columns of that table
      const dotted = /([\w$]+)\.$/.exec(before);
      if (dotted) {
        const table = resolveAlias(model.getValue(), dotted[1]);
        let cols = schema.cachedColumns(connId, namespace, table);
        if (!cols && namespace && schema.cachedTables(connId, namespace).some((t) => t.name === table)) {
          cols = await schema.columns(connId, namespace, table).catch(() => undefined);
        }
        for (const c of cols ?? []) {
          suggestions.push({ label: c.name, kind: K.Field, detail: c.dataType, insertText: c.name, range, sortText: "0" });
        }
        return { suggestions };
      }

      // Columns of tables already referenced in the script rank first.
      const text = model.getValue();
      const referenced = new Set<string>(ctx.table ? [ctx.table] : []);
      for (const m of text.matchAll(/(?:from|join|update|into)\s+[`"]?([\w$]+)/gi)) referenced.add(m[1]);
      if (namespace) {
        await Promise.all(
          [...referenced]
            .filter((t) => schema.cachedTables(connId, namespace).some((x) => x.name === t))
            .map((t) => schema.columns(connId, namespace, t).catch(() => {})),
        );
      }

      for (const tbl of schema.cachedTables(connId, namespace)) {
        suggestions.push({
          label: tbl.name,
          kind: tbl.kind === "view" ? K.Interface : K.Struct,
          detail: t(tbl.kind),
          insertText: tbl.name,
          range,
          sortText: "1",
        });
        for (const c of schema.cachedColumns(connId, namespace, tbl.name) ?? []) {
          const rank = referenced.has(tbl.name) ? "0" : "2";
          suggestions.push({ label: c.name, kind: K.Field, detail: `${tbl.name} · ${c.dataType}`, insertText: c.name, range, sortText: rank });
        }
      }
      for (const k of KEYWORDS) {
        suggestions.push({ label: k, kind: K.Keyword, insertText: k, range, sortText: "3" });
      }
      return { suggestions };
    },
  });
}

/** `FROM users u` / `JOIN users AS u` -> "users" for alias "u". */
function resolveAlias(sql: string, alias: string): string {
  const escaped = alias.replace(/\$/g, "\\$");
  const re = new RegExp(`(?:from|join)\\s+[\`"]?([\\w$]+)[\`"]?(?:\\s+as)?\\s+${escaped}\\b`, "i");
  return re.exec(sql)?.[1] ?? alias;
}

export { monaco };

// Lightweight JSON highlighting for the value editor (no language worker needed).
monaco.languages.register({ id: "json-lite" });
monaco.languages.setLanguageConfiguration("json-lite", {
  brackets: [
    ["{", "}"],
    ["[", "]"],
  ],
  autoClosingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: '"', close: '"', notIn: ["string"] },
  ],
});
monaco.languages.setMonarchTokensProvider("json-lite", {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "type"],
      [/"(?:[^"\\]|\\.)*"/, "string"],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/\b(?:true|false|null)\b/, "keyword"],
      [/[{}[\],:]/, "delimiter"],
    ],
  },
});
