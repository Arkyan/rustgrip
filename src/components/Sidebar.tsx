import { useEffect, useState } from "react";
import {
  ChevronDown, ChevronRight, Database, Eye, FolderTree, KeyRound, LoaderCircle, Pencil, Plug, Plus,
  RefreshCw, Search, SquareTerminal, Table, TableProperties, Trash2, Unplug,
} from "lucide-react";
import { KIND_LABEL, errorMessage, quoteIdent, type ColumnInfo, type ConnectionConfig, type TableInfo } from "../api";
import { schema } from "../schema";
import type { ConnState } from "../App";
import { toast } from "./Toasts";
import { KindIcon } from "./KindIcon";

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
        <button className="icon-btn" title="New connection (Ctrl+Shift+N)" onClick={p.onNew}>
          <Plus size={16} />
        </button>
      </div>
      <div className="search">
        <Search size={14} />
        <input placeholder="Filter connections & tables" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="tree">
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
      <div className="row row-conn" onClick={toggle} onDoubleClick={() => p.onOpenConsole(c.id)}>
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

  const shown = tables?.filter((t) => !filter || t.name.toLowerCase().includes(filter));
  if (filter && tables && !shown?.length) return null;

  return (
    <div className="node">
      <div className={`row ${props.system ? "dim" : ""}`} onClick={() => setOpen(!open)}>
        <Chevron open={open} />
        <FolderTree size={14} className="muted" />
        <span className="label">{ns}</span>
        {tables && <span className="count">{tables.length}</span>}
        {loading && <LoaderCircle size={13} className="spin muted" />}
        <span className="row-actions" onClick={(e) => e.stopPropagation()}>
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
            <TableNode key={t.name} c={c} ns={ns} t={t} onOpenConsole={props.onOpenConsole} onOpenTable={props.onOpenTable} />
          ))}
          {shown.length === 0 && <div className="row dim">No tables</div>}
        </div>
      )}
    </div>
  );
}

function TableNode({ c, ns, t, onOpenConsole, onOpenTable }: {
  c: ConnectionConfig;
  ns: string;
  t: TableInfo;
  onOpenConsole: Props["onOpenConsole"];
  onOpenTable: Props["onOpenTable"];
}) {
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
      <div className="row" onClick={() => onOpenTable(c.id, ns, t.name)} title="Open data">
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
