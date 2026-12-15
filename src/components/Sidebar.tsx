import { useEffect, useState } from "react";
import {
  ArchiveRestore, ChevronDown, ChevronRight, ClipboardCopy, Database, DatabaseBackup, FileCode, FileSpreadsheet, FileUp, Eye, FolderTree, KeyRound, LoaderCircle, Pencil, Plug, Plus,
  Eraser, Network, PencilLine, RefreshCw, Search, SquareTerminal, Table, TableProperties, Grid2x2Plus, Trash2, Unplug, Workflow,
} from "lucide-react";
import { openMenu } from "./ContextMenu";
import { commands } from "../history";
import { dumpSchema, exportTable, importCsv, pickSqlFile } from "../transfer";
import { dropTable, newTable, renameTable, truncateTable } from "./TableOps";
import { KIND_LABEL, errorMessage, quoteIdent, type ColumnInfo, type ConnectionConfig, type TableInfo } from "../api";
import { schema } from "../schema";
import type { ConnState } from "../App";
import { toast } from "./Toasts";
import { KindIcon } from "./KindIcon";

const copyText = (text: string, what: string) =>
  navigator.clipboard.writeText(text).then(
    () => toast.success(`Copied ${what}`),
    () => toast.error("Clipboard unavailable"),
  );

interface Props {
  connections: ConnectionConfig[];
  conn: Record<string, ConnState>;
  onConnect: (id: string) => Promise<unknown>;
  onDisconnect: (id: string) => void;
  onNew: () => void;
  onEdit: (c: ConnectionConfig) => void;
  onDelete: (c: ConnectionConfig) => void;
  onOpenConsole: (connId: string, namespace?: string | null, sql?: string) => void;
  onOpenTable: (connId: string, namespace: string, table: string, view?: "data" | "structure") => void;
  onTableRenamed: (connId: string, namespace: string, from: string, to: string) => void;
  onTableDropped: (connId: string, namespace: string, table: string) => void;
  onOpenDiagram: (connId: string, namespace: string) => void;
  onOpenBuilder: (connId: string, namespace: string) => void;
}

const SYSTEM_SCHEMAS = new Set(["information_schema", "mysql", "performance_schema", "sys", "pg_catalog"]);

export function Sidebar(p: Props) {
  const [filter, setFilter] = useState("");
  const f = filter.trim().toLowerCase();
  const visible = p.connections.filter((c) => !f || c.name.toLowerCase().includes(f) || p.conn[c.id]?.status === "connected");

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <div className="brand">
          <span className="brand-mark" />
          Rustgrip
        </div>
        <div className="head-actions">
          <button className="icon-btn" title="Search everything (Ctrl+K)" onClick={() => commands.emit("palette:open")}>
            <Search size={15} />
          </button>
          <button className="icon-btn" title="New connection (Ctrl+Shift+N)" onClick={p.onNew}>
            <Plus size={16} />
          </button>
        </div>
      </div>
      <div className="search">
        <Search size={14} />
        <input placeholder="Filter connections & tables" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div
        className="tree"
        onContextMenu={(e) =>
          e.target === e.currentTarget && openMenu(e, [{ label: "New connection", hint: "Ctrl+Shift+N", icon: <Plus size={13} />, run: p.onNew }])
        }
      >
        {visible.map((c) => (
          <ConnectionNode key={c.id} c={c} state={p.conn[c.id]} filter={f} {...p} />
        ))}
        {p.connections.length === 0 && (
          <div className="empty-side">
            <Database size={28} strokeWidth={1.5} />
            <p>No connections yet</p>
            <button className="btn btn-primary" onClick={p.onNew}>
              <Plus size={14} /> New connection
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}

function ConnectionNode({ c, state, filter, ...p }: Props & { c: ConnectionConfig; state?: ConnState; filter: string }) {
  const [open, setOpen] = useState(false);
  const status = state?.status ?? "idle";
  const namespaces = state?.info?.namespaces ?? [];
  const sorted = [...namespaces].sort((a, b) => Number(SYSTEM_SCHEMAS.has(a)) - Number(SYSTEM_SCHEMAS.has(b)));

  const toggle = async () => {
    if (!open && status !== "connected") {
      setOpen(true);
      await p.onConnect(c.id);
    } else setOpen(!open);
  };

  return (
    <div className="node">
      <div
        className="row row-conn"
        onClick={toggle}
        onDoubleClick={() => p.onOpenConsole(c.id)}
        onContextMenu={(e) =>
          openMenu(e, [
            { label: "New console", icon: <SquareTerminal size={13} />, run: () => p.onOpenConsole(c.id) },
            {
              label: "Open SQL file…",
              icon: <FileCode size={13} />,
              run: async () => {
                const f = await pickSqlFile();
                if (f) p.onOpenConsole(c.id, null, f.text);
              },
            },
            "-",
            status === "connected"
              ? { label: "Disconnect", icon: <Unplug size={13} />, run: () => p.onDisconnect(c.id) }
              : { label: "Connect", icon: <Plug size={13} />, run: () => p.onConnect(c.id) },
            status === "connected" && {
              label: "Refresh schema",
              icon: <RefreshCw size={13} />,
              run: async () => {
                schema.clear(c.id);
                await p.onDisconnect(c.id);
                await p.onConnect(c.id);
              },
            },
            "-",
            { label: "Edit connection", icon: <Pencil size={13} />, run: () => p.onEdit(c) },
            { label: "Copy name", icon: <ClipboardCopy size={13} />, run: () => copyText(c.name, "connection name") },
            "-",
            { label: "Delete connection", icon: <Trash2 size={13} />, danger: true, run: () => p.onDelete(c) },
          ])
        }
      >
        <Chevron open={open} />
        <span className="conn-color" style={{ background: c.color || "var(--accent)" }} />
        <KindIcon kind={c.kind} />
        <span className="label" title={`${KIND_LABEL[c.kind]}${c.ssh ? " via SSH" : ""}`}>
          {c.name}
        </span>
        {c.ssh && <span className="badge">SSH</span>}
        {c.dockerContainer && <span className="badge">Docker</span>}
        {status === "connecting" && <LoaderCircle size={13} className="spin muted" />}
        {status === "connected" && <span className="dot-ok" title={state?.info?.version} />}
        {status === "error" && <span className="dot-err" title={state?.error} />}
        <span className="row-actions" onClick={(e) => e.stopPropagation()}>
          <button className="icon-btn" title="New console" onClick={() => p.onOpenConsole(c.id)}>
            <SquareTerminal size={14} />
          </button>
          <button className="icon-btn" title="Edit" onClick={() => p.onEdit(c)}>
            <Pencil size={14} />
          </button>
          {status === "connected" ? (
            <button className="icon-btn" title="Disconnect" onClick={() => p.onDisconnect(c.id)}>
              <Unplug size={14} />
            </button>
          ) : (
            <button className="icon-btn" title="Connect" onClick={() => p.onConnect(c.id)}>
              <Plug size={14} />
            </button>
          )}
          <button className="icon-btn danger" title="Delete" onClick={() => p.onDelete(c)}>
            <Trash2 size={14} />
          </button>
        </span>
      </div>
      {open && status === "connected" && (
        <div className="children">
          {sorted.map((ns) => (
            <NamespaceNode
              key={ns}
              c={c}
              ns={ns}
              system={SYSTEM_SCHEMAS.has(ns)}
              defaultOpen={sorted.length === 1 || ns === c.database}
              filter={filter}
              onOpenConsole={p.onOpenConsole}
              onOpenTable={p.onOpenTable}
              onTableRenamed={p.onTableRenamed}
              onTableDropped={p.onTableDropped}
              onOpenDiagram={p.onOpenDiagram}
              onOpenBuilder={p.onOpenBuilder}
            />
          ))}
        </div>
      )}
      {open && status === "error" && <div className="children error-line">{state?.error}</div>}
    </div>
  );
}

function NamespaceNode(props: {
  c: ConnectionConfig;
  ns: string;
  system: boolean;
  defaultOpen: boolean;
  filter: string;
  onOpenConsole: Props["onOpenConsole"];
  onOpenTable: Props["onOpenTable"];
  onTableRenamed: Props["onTableRenamed"];
  onTableDropped: Props["onTableDropped"];
  onOpenDiagram: Props["onOpenDiagram"];
  onOpenBuilder: Props["onOpenBuilder"];
}) {
  const { c, ns, filter } = props;
  const [open, setOpen] = useState(props.defaultOpen);
  const [tables, setTables] = useState<TableInfo[] | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async (refresh = false) => {
    setLoading(true);
    try {
      setTables(await schema.tables(c.id, ns, refresh));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && !tables) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Table created / dropped / renamed somewhere: reload the list.
  useEffect(
    () =>
      schema.onTablesChanged((connId, n) => {
        if (connId === c.id && n === ns) {
          setOpen(true);
          load(true);
        }
      }),
    [c.id, ns], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const create = () => newTable({ connId: c.id, kind: c.kind, namespace: ns }, (name) => props.onOpenTable(c.id, ns, name, "structure"));

  const shown = tables?.filter((t) => !filter || t.name.toLowerCase().includes(filter));
  if (filter && tables && !shown?.length) return null;

  return (
    <div className="node">
      <div
        className={`row ${props.system ? "dim" : ""}`}
        onClick={() => setOpen(!open)}
        onContextMenu={(e) =>
          openMenu(e, [
            { label: "New table…", icon: <Grid2x2Plus size={13} />, run: create },
            { label: "ER diagram", icon: <Network size={13} />, run: () => props.onOpenDiagram(c.id, ns) },
            { label: "Query builder", icon: <Workflow size={13} />, run: () => props.onOpenBuilder(c.id, ns) },
            { label: "New console here", icon: <SquareTerminal size={13} />, run: () => props.onOpenConsole(c.id, ns) },
            {
              label: "Refresh",
              icon: <RefreshCw size={13} />,
              run: () => {
                setOpen(true);
                load(true);
              },
            },
            { label: "Copy name", icon: <ClipboardCopy size={13} />, run: () => copyText(ns, "schema name") },
            "-",
            {
              label: c.kind === "postgres" ? "Dump data to SQL file…" : "Dump to SQL file (structure + data)…",
              icon: <DatabaseBackup size={13} />,
              run: () => dumpSchema(c.id, ns, true),
            },
            c.kind !== "postgres" && { label: "Dump structure only…", icon: <ArchiveRestore size={13} />, run: () => dumpSchema(c.id, ns, false) },
          ])
        }
      >
        <Chevron open={open} />
        <FolderTree size={14} className="muted" />
        <span className="label">{ns}</span>
        {tables && <span className="count">{tables.length}</span>}
        {loading && <LoaderCircle size={13} className="spin muted" />}
        <span className="row-actions" onClick={(e) => e.stopPropagation()}>
          <button className="icon-btn" title="ER diagram" onClick={() => props.onOpenDiagram(c.id, ns)}>
            <Network size={14} />
          </button>
          <button className="icon-btn" title="Query builder" onClick={() => props.onOpenBuilder(c.id, ns)}>
            <Workflow size={14} />
          </button>
          <button className="icon-btn" title="New table" onClick={create}>
            <Grid2x2Plus size={14} />
          </button>
          <button className="icon-btn" title="New console here" onClick={() => props.onOpenConsole(c.id, ns)}>
            <SquareTerminal size={14} />
          </button>
          <button className="icon-btn" title="Refresh" onClick={() => load(true)}>
            <RefreshCw size={13} />
          </button>
        </span>
      </div>
      {open && shown && (
        <div className="children">
          {shown.map((t) => (
            <TableNode
              key={t.name}
              c={c}
              ns={ns}
              t={t}
              onOpenConsole={props.onOpenConsole}
              onOpenTable={props.onOpenTable}
              onTableRenamed={props.onTableRenamed}
              onTableDropped={props.onTableDropped}
            />
          ))}
          {shown.length === 0 && <div className="row dim">No tables</div>}
        </div>
      )}
    </div>
  );
}

function TableNode({ c, ns, t, onOpenConsole, onOpenTable, onTableRenamed, onTableDropped }: {
  c: ConnectionConfig;
  ns: string;
  t: TableInfo;
  onOpenConsole: Props["onOpenConsole"];
  onOpenTable: Props["onOpenTable"];
  onTableRenamed: Props["onTableRenamed"];
  onTableDropped: Props["onTableDropped"];
}) {
  const ref = { connId: c.id, kind: c.kind, namespace: ns, table: t.name };
  const [open, setOpen] = useState(false);
  const [cols, setCols] = useState<ColumnInfo[] | null>(null);

  useEffect(() => {
    if (open && !cols) schema.columns(c.id, ns, t.name).then(setCols, (e) => toast.error(errorMessage(e)));
  }, [open, cols, c.id, ns, t.name]);

  // Refresh the column list after a structure change made elsewhere.
  useEffect(
    () =>
      schema.onInvalidate((connId, n, table) => {
        if (connId === c.id && n === ns && table === t.name) setCols(null);
      }),
    [c.id, ns, t.name],
  );

  const query = () => {
    // Warm the column cache so autocompletion knows this table right away.
    schema.columns(c.id, ns, t.name).catch(() => {});
    onOpenConsole(c.id, ns, `SELECT *\nFROM ${quoteIdent(c.kind, t.name)}\nLIMIT 500;`);
  };

  return (
    <div className="node">
      <div
        className="row"
        onClick={() => onOpenTable(c.id, ns, t.name)}
        title="Open data"
        onContextMenu={(e) =>
          openMenu(e, [
            { label: "Open data", icon: <Table size={13} />, run: () => onOpenTable(c.id, ns, t.name) },
            { label: "Edit structure", icon: <TableProperties size={13} />, run: () => onOpenTable(c.id, ns, t.name, "structure") },
            { label: "Query in console", icon: <SquareTerminal size={13} />, run: query },
            "-",
            { label: "Copy name", icon: <ClipboardCopy size={13} />, run: () => copyText(t.name, "table name") },
            { label: "Copy SELECT", icon: <ClipboardCopy size={13} />, run: () => copyText(`SELECT * FROM ${quoteIdent(c.kind, t.name)}`, "query") },
            "-",
            { label: "Export as CSV…", icon: <FileSpreadsheet size={13} />, run: () => exportTable(c.id, ns, t.name, "csv") },
            { label: "Export as SQL INSERTs…", icon: <FileCode size={13} />, run: () => exportTable(c.id, ns, t.name, "sql") },
            { label: "Import CSV…", icon: <FileUp size={13} />, run: () => importCsv({ connId: c.id, namespace: ns, table: t.name }) },
            "-",
            {
              label: "Refresh columns",
              icon: <RefreshCw size={13} />,
              run: () => {
                schema.invalidate(c.id, ns, t.name);
                setOpen(true);
              },
            },
            "-",
            t.kind === "table" && {
              label: "Rename…",
              icon: <PencilLine size={13} />,
              run: async () => {
                const to = await renameTable(ref);
                if (to) onTableRenamed(c.id, ns, t.name, to);
              },
            },
            t.kind === "table" && { label: "Empty table…", icon: <Eraser size={13} />, danger: true, run: () => truncateTable(ref) },
            t.kind === "table" && {
              label: "Drop table…",
              icon: <Trash2 size={13} />,
              danger: true,
              run: async () => {
                if (await dropTable(ref)) onTableDropped(c.id, ns, t.name);
              },
            },
          ])
        }
      >
        <span
          className="chev-hit"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(!open);
          }}
          title="Columns"
        >
          <Chevron open={open} />
        </span>
        {t.kind === "view" ? <Eye size={14} className="ic-view" /> : <Table size={14} className="ic-table" />}
        <span className="label">{t.name}</span>
        <span className="row-actions" onClick={(e) => e.stopPropagation()}>
          <button className="icon-btn" title="Edit structure" onClick={() => onOpenTable(c.id, ns, t.name, "structure")}>
            <TableProperties size={13} />
          </button>
          <button className="icon-btn" title="Query in console" onClick={query}>
            <SquareTerminal size={13} />
          </button>
        </span>
      </div>
      {open && (
        <div className="children">
          {!cols && <div className="row dim">Loading…</div>}
          {cols?.map((col) => (
            <div
              key={col.name}
              className="row row-col"
              title={col.default ? `default ${col.default}` : undefined}
              onDoubleClick={() => onOpenTable(c.id, ns, t.name, "structure")}
              onContextMenu={(e) =>
                openMenu(e, [
                  { label: "Copy name", icon: <ClipboardCopy size={13} />, run: () => copyText(col.name, "column name") },
                  { label: "Edit structure", icon: <TableProperties size={13} />, run: () => onOpenTable(c.id, ns, t.name, "structure") },
                ])
              }
            >
              <span className="chev-space" />
              {col.primaryKey ? <KeyRound size={12} className="ic-key" /> : <span className="col-dot" />}
              <span className="label">{col.name}</span>
              <span className="type">
                {col.dataType.toLowerCase()}
                {col.nullable ? "" : " · not null"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return open ? <ChevronDown size={14} className="chev" /> : <ChevronRight size={14} className="chev" />;
}
