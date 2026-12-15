import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUpCircle, Eye, History, Plug, Plus, Search, SquareTerminal, Table, Workflow, XCircle } from "lucide-react";
import type { ConnectionConfig, TableInfo } from "../api";
import type { ConnState, ConsoleTab } from "../App";
import { schema } from "../schema";
import { KindIcon } from "./KindIcon";
import { commands } from "../history";

const SYSTEM_SCHEMAS = new Set(["information_schema", "mysql", "performance_schema", "sys", "pg_catalog"]);

interface Item {
  key: string;
  icon: ReactNode;
  label: string;
  detail?: string;
  group: "Tables" | "Tabs" | "Connections" | "Actions";
  /** Enter. `alt` is Shift+Enter, `ctrl` is Ctrl+Enter (when they make sense). */
  run: () => void;
  alt?: () => void;
  ctrl?: () => void;
}

interface Props {
  connections: ConnectionConfig[];
  conn: Record<string, ConnState>;
  tabs: ConsoleTab[];
  onClose: () => void;
  onOpenTable: (connId: string, ns: string, table: string, view?: "data" | "structure") => void;
  onOpenConsole: (connId: string | null, ns?: string | null, sql?: string) => void;
  onSelectTab: (id: string) => void;
  onConnect: (id: string) => void;
  onNewConnection: () => void;
  onHistory: () => void;
  onOpenBuilder: (connId: string, ns: string | null) => void;
  onCloseAll: () => void;
  quote: (connId: string, name: string) => string;
}

/** Subsequence match with bonuses for prefixes and word starts; null = no match. */
function score(text: string, q: string): number | null {
  if (!q) return 0;
  const t = text.toLowerCase();
  const idx = t.indexOf(q);
  if (idx === 0) return 1000 - t.length;
  if (idx > 0) return 700 - idx - t.length / 10 + (/[\s_.\-]/.test(t[idx - 1]) ? 100 : 0);
  let ti = 0;
  let s = 300;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return null;
    s -= found - ti;
    ti = found + 1;
  }
  return s - t.length / 10;
}

export function CommandPalette(p: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [tables, setTables] = useState<{ connId: string; ns: string; t: TableInfo }[]>([]);
  const list = useRef<HTMLDivElement>(null);

  // Gather the tables of every connected database (cached after the first time).
  useEffect(() => {
    let alive = true;
    const jobs: Promise<void>[] = [];
    const found: { connId: string; ns: string; t: TableInfo }[] = [];
    for (const c of p.connections) {
      const info = p.conn[c.id]?.info;
      if (p.conn[c.id]?.status !== "connected" || !info) continue;
      for (const ns of info.namespaces.filter((n) => !SYSTEM_SCHEMAS.has(n)).slice(0, 40)) {
        jobs.push(
          schema.tables(c.id, ns).then(
            (ts) => {
              for (const t of ts) found.push({ connId: c.id, ns, t });
              if (alive) setTables([...found]);
            },
            () => {},
          ),
        );
      }
    }
    return () => {
      alive = false;
    };
  }, [p.connections, p.conn]);

  const items = useMemo(() => {
    const out: Item[] = [];
    const connName = (id: string | null) => p.connections.find((c) => c.id === id)?.name ?? "";
    const multiConn = new Set(tables.map((x) => x.connId)).size > 1;
    for (const { connId, ns, t } of tables) {
      out.push({
        key: `t:${connId}:${ns}:${t.name}`,
        icon: t.kind === "view" ? <Eye size={14} className="ic-view" /> : <Table size={14} className="ic-table" />,
        label: t.name,
        detail: multiConn ? `${connName(connId)} · ${ns}` : ns,
        group: "Tables",
        run: () => p.onOpenTable(connId, ns, t.name),
        alt: () => p.onOpenTable(connId, ns, t.name, "structure"),
        ctrl: () => p.onOpenConsole(connId, ns, `SELECT *\nFROM ${p.quote(connId, t.name)}\nLIMIT 500;`),
      });
    }
    for (const t of p.tabs) {
      out.push({
        key: `tab:${t.id}`,
        icon: t.kind === "table" ? <Table size={14} /> : <SquareTerminal size={14} />,
        label: t.title,
        detail: "open tab",
        group: "Tabs",
        run: () => p.onSelectTab(t.id),
      });
    }
    for (const c of p.connections) {
      const connected = p.conn[c.id]?.status === "connected";
      out.push({
        key: `c:${c.id}`,
        icon: <KindIcon kind={c.kind} size={15} />,
        label: c.name,
        detail: connected ? "new console" : "connect",
        group: "Connections",
        run: () => (connected ? p.onOpenConsole(c.id) : p.onConnect(c.id)),
      });
    }
    const actions: [string, ReactNode, () => void, string?][] = [
      ["New console", <SquareTerminal size={14} />, () => p.onOpenConsole(p.connections[0]?.id ?? null), "Ctrl+T"],
      ["New connection", <Plus size={14} />, p.onNewConnection, "Ctrl+Shift+N"],
      ["Query history", <History size={14} />, p.onHistory, "Ctrl+Shift+H"],
      [
        "New query builder",
        <Workflow size={14} />,
        () => {
          const c = p.connections.find((x) => p.conn[x.id]?.status === "connected") ?? p.connections[0];
          if (c) p.onOpenBuilder(c.id, null);
        },
      ],
      ["Close all tabs", <XCircle size={14} />, p.onCloseAll],
      ["Check for updates", <ArrowUpCircle size={14} />, () => commands.emit("update:check")],
      ["Connect all", <Plug size={14} />, () => p.connections.forEach((c) => p.conn[c.id]?.status !== "connected" && p.onConnect(c.id))],
    ];
    for (const [label, icon, run, hint] of actions) out.push({ key: `a:${label}`, icon, label, detail: hint, group: "Actions", run });
    return out;
  }, [tables, p]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      // No query: tabs and actions first, then a few tables.
      const order = { Tabs: 0, Actions: 1, Connections: 2, Tables: 3 };
      return [...items].sort((a, b) => order[a.group] - order[b.group]).slice(0, 60);
    }
    return items
      .map((it) => ({ it, s: score(it.label, q) ?? (it.detail && score(`${it.detail} ${it.label}`, q) !== null ? score(`${it.detail} ${it.label}`, q)! - 200 : null) }))
      .filter((x): x is { it: Item; s: number } => x.s !== null)
      .sort((a, b) => b.s - a.s)
      .slice(0, 80)
      .map((x) => x.it);
  }, [items, query]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector(".pal-item.active")?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const go = (it: Item | undefined, mode: "run" | "alt" | "ctrl" = "run") => {
    if (!it) return;
    p.onClose();
    (it[mode] ?? it.run)();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, shown.length - 1));
    else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
    else if (e.key === "Enter") go(shown[active], e.shiftKey ? "alt" : e.ctrlKey || e.metaKey ? "ctrl" : "run");
    else if (e.key === "Escape") p.onClose();
    else return;
    e.preventDefault();
  };

  let lastGroup = "";
  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="palette" onKeyDown={onKey}>
        <div className="palette-input">
          <Search size={16} className="muted" />
          <input autoFocus placeholder="Search tables, tabs, connections, actions…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="palette-list" ref={list}>
          {shown.length === 0 && (
            <div className="palette-empty">
              <Search size={18} /> Nothing matches “{query}”
            </div>
          )}
          {shown.map((it, i) => {
            const header = !query.trim() && it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            return (
              <div key={it.key}>
                {header && <div className="pal-group">{header}</div>}
                <div className={`pal-item ${i === active ? "active" : ""}`} onMouseMove={() => setActive(i)} onClick={() => go(it)}>
                  <span className="pal-icon">{it.icon}</span>
                  <span className="pal-label">{it.label}</span>
                  {it.detail && <span className="pal-detail">{it.detail}</span>}
                </div>
              </div>
            );
          })}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>Enter</kbd> open · <kbd>Shift+Enter</kbd> structure · <kbd>Ctrl+Enter</kbd> query in console · <kbd>Esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}
