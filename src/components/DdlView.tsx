import { useEffect, useRef, useState } from "react";
import { CircleAlert, ClipboardCopy, LoaderCircle } from "lucide-react";
import { monaco } from "../monaco";
import { api, errorMessage, type DbKind } from "../api";
import { toast } from "./Toasts";
import { t } from "../i18n";
import { monacoTheme } from "../theme";

interface Props {
  connId: string;
  kind: DbKind | null;
  namespace: string;
  table: string;
  connected: boolean;
}

const language = (kind: DbKind | null) => (kind === "mysql" || kind === "mariadb" ? "mysql" : kind === "postgres" ? "pgsql" : "sql");

/** Creation SQL of a table or view, read-only, with a Copy button. */
export function DdlView({ connId, kind, namespace, table, connected }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [ddl, setDdl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!connected) return;
    let live = true;
    setDdl(null);
    setError(null);
    api.tableDdl(connId, namespace, table).then(
      (sql) => live && setDdl(sql),
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [connId, namespace, table, connected]);

  useEffect(() => {
    if (ddl === null || !host.current) return;
    const ed = monaco.editor.create(host.current, {
      value: ddl,
      language: language(kind),
      theme: monacoTheme(),
      readOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 13.5,
      lineHeight: 21,
      padding: { top: 10 },
      scrollBeyondLastLine: false,
      renderLineHighlight: "none",
      folding: true,
      tabSize: 2,
    });
    return () => ed.dispose();
  }, [ddl, kind]);

  const copy = () => {
    if (ddl !== null) navigator.clipboard.writeText(ddl).then(() => toast.success(t("Copied")));
  };

  if (error)
    return (
      <div className="error-banner">
        <CircleAlert size={15} />
        <pre>{error}</pre>
      </div>
    );
  if (ddl === null)
    return (
      <div className="results-empty">
        <LoaderCircle size={18} className="spin" /> {t("Loading {table}…", { table })}
      </div>
    );
  return (
    <div className="ddl-view">
      <div className="editor-host" ref={host} />
      <button className="btn ddl-copy" onClick={copy} title={t("Copy the creation SQL")}>
        <ClipboardCopy size={13} /> {t("Copy")}
      </button>
    </div>
  );
}
