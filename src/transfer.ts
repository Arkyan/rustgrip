import { api, errorMessage, type Cell, type FileFilter, type StatementResult } from "./api";
import { toast } from "./components/Toasts";

export type ExportFormat = "csv" | "json" | "sql";

const FILTERS: Record<ExportFormat, FileFilter> = {
  csv: { name: "CSV", extensions: ["csv"] },
  json: { name: "JSON", extensions: ["json"] },
  sql: { name: "SQL", extensions: ["sql"] },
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

const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;

/** Whole table (with the current WHERE filter) to a file, streamed by the backend. */
export async function exportTable(connId: string, namespace: string, table: string, format: ExportFormat, filter?: string | null) {
  const path = await pickSave(`${table}.${format}`, FILTERS[format]);
  if (!path) return;
  toast.info(`Exporting ${table}…`);
  try {
    const n = await api.exportTable(connId, { namespace, table, filter: filter || null, format, path });
    toast.success(`Exported ${plural(n, "row")} to ${path.split(/[\\/]/).pop()}`);
  } catch (e) {
    toast.error(`Export failed: ${errorMessage(e)}`);
  }
}

export async function dumpSchema(connId: string, namespace: string, includeData: boolean) {
  const path = await pickSave(`${namespace}-${new Date().toISOString().slice(0, 10)}.sql`, FILTERS.sql);
  if (!path) return;
  toast.info(`Dumping ${namespace}…`);
  try {
    const n = await api.dumpSchema(connId, namespace, path, includeData);
    toast.success(`Dump written: ${includeData ? plural(n, "row") : "structure only"} → ${path.split(/[\\/]/).pop()}`);
  } catch (e) {
    toast.error(`Dump failed: ${errorMessage(e)}`);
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

const csvField = (v: Cell) => {
  if (v === null) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** A console result (already in memory) to CSV / JSON. */
export async function exportResult(result: StatementResult, format: "csv" | "json") {
  const path = await pickSave(`result.${format}`, FILTERS[format]);
  if (!path) return;
  const names = result.columns.map((c) => c.name);
  const text =
    format === "csv"
      ? [names.map(csvField).join(","), ...result.rows.map((r) => r.map(csvField).join(","))].join("\r\n") + "\r\n"
      : JSON.stringify(result.rows.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i]]))), null, 2) + "\n";
  try {
    await api.saveTextFile(path, text);
    toast.success(`Saved ${plural(result.rows.length, "row")}${result.truncated ? " (result was truncated)" : ""}`);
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
