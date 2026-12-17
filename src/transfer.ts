import { api, errorMessage, type FileFilter, type StatementResult } from "./api";
import { resultCsv } from "./csv";
import { toHtml, toInsert, toJson, toMarkdown, type SqlTarget } from "./gridFormats";
import { toast } from "./components/Toasts";
import { t, tn } from "./i18n";

export type ExportFormat = "csv" | "json" | "sql" | "xlsx";

const FILTERS: Record<ExportFormat | "md" | "html", FileFilter> = {
  csv: { name: "CSV", extensions: ["csv"] },
  json: { name: "JSON", extensions: ["json"] },
  sql: { name: "SQL", extensions: ["sql"] },
  xlsx: { name: "Excel", extensions: ["xlsx"] },
  md: { name: "Markdown", extensions: ["md"] },
  html: { name: "HTML", extensions: ["html"] },
};

/** Save dialog; null when cancelled (or if the dialog itself fails, which is reported). */
async function pickSave(defaultName: string, filter: FileFilter): Promise<string | null> {
  try {
    return await api.pickFile({ save: true, defaultName, filters: [filter] });
  } catch (e) {
    toast.error(errorMessage(e));
    return null;
  }
}

/** Whole table (with the current WHERE filter) to a file, streamed by the backend.
 *  `safeCsv`: text cells a spreadsheet would run as formulas get a leading `'`. */
export async function exportTable(connId: string, namespace: string, table: string, format: ExportFormat, filter?: string | null, safeCsv = false) {
  const path = await pickSave(`${table}.${format}`, FILTERS[format]);
  if (!path) return;
  toast.info(t("Exporting {table}…", { table }));
  try {
    const n = await api.exportTable(connId, { namespace, table, filter: filter || null, format, path, safeCsv });
    toast.success(tn(n, "Exported {n} row to {file}", "Exported {n} rows to {file}", { file: path.split(/[\\/]/).pop() ?? path }));
  } catch (e) {
    toast.error(t("Export failed: {error}", { error: errorMessage(e) }));
  }
}

export async function dumpSchema(connId: string, namespace: string, includeData: boolean) {
  const path = await pickSave(`${namespace}-${new Date().toISOString().slice(0, 10)}.sql`, FILTERS.sql);
  if (!path) return;
  toast.info(t("Dumping {namespace}…", { namespace }));
  try {
    const n = await api.dumpSchema(connId, namespace, path, includeData);
    const file = path.split(/[\\/]/).pop() ?? path;
    toast.success(
      includeData ? tn(n, "Dump written: {n} row → {file}", "Dump written: {n} rows → {file}", { file }) : t("Dump written: structure only → {file}", { file }),
    );
  } catch (e) {
    toast.error(t("Dump failed: {error}", { error: errorMessage(e) }));
  }
}

/** Opens a .sql file; returns its text or null if cancelled. */
export async function pickSqlFile(): Promise<{ name: string; text: string } | null> {
  let path: string | null;
  try {
    path = await api.pickFile({ save: false, filters: [{ name: "SQL", extensions: ["sql", "txt"] }] });
    if (!path) return null;
    return { name: path.split(/[\\/]/).pop() ?? "script.sql", text: await api.readTextFile(path) };
  } catch (e) {
    toast.error(errorMessage(e));
    return null;
  }
}

/** Formats a result in memory can be saved as. */
export type ResultFormat = "csv" | "csvSafe" | "json" | "sql" | "markdown" | "html" | "xlsx";

const EXT: Record<ResultFormat, keyof typeof FILTERS> = { csv: "csv", csvSafe: "csv", json: "json", sql: "sql", markdown: "md", html: "html", xlsx: "xlsx" };

/** A result already in memory to a file. `target`: the table and dialect of SQL INSERTs. */
export async function exportResult(result: StatementResult, format: ResultFormat, target?: SqlTarget) {
  const ext = EXT[format];
  const path = await pickSave(`result.${ext}`, FILTERS[ext]);
  if (!path) return;
  const { columns, rows } = result;
  try {
    if (format === "xlsx") await api.saveXlsx(path, columns, rows);
    else {
      const text =
        format === "csv" || format === "csvSafe"
          ? resultCsv(result, format === "csvSafe")
          : format === "json"
            ? toJson(columns, rows) + "\n"
            : format === "sql"
              ? toInsert(columns, rows, target ?? { kind: null, table: null }) + "\n"
              : format === "markdown"
                ? toMarkdown(columns, rows) + "\n"
                : `<!DOCTYPE html>\n<meta charset="utf-8">\n${toHtml(columns, rows)}\n`;
      await api.saveTextFile(path, text);
    }
    const n = rows.length;
    toast.success(
      result.truncated || result.cursor != null ? tn(n, "Saved {n} row (result was truncated)", "Saved {n} rows (result was truncated)") : tn(n, "Saved {n} row", "Saved {n} rows"),
    );
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

// ---- CSV import dialog, opened from anywhere (table toolbar, tree menu) ----

export interface ImportTarget {
  connId: string;
  namespace: string;
  table: string;
}

let openImport: ((t: ImportTarget) => void) | null = null;
export const registerImportHost = (fn: ((t: ImportTarget) => void) | null) => (openImport = fn);
export const importCsv = (t: ImportTarget) => openImport?.(t);
