import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage, quoteIdent, type ConnectInfo, type ConnectionConfig, type ScriptResult } from "./api";
import { schema } from "./schema";
import { Sidebar } from "./components/Sidebar";
import { Workspace } from "./components/Workspace";
import { ConnectionDialog } from "./components/ConnectionDialog";
import { Toasts, toast } from "./components/Toasts";
import { ContextMenuHost } from "./components/ContextMenu";
import { ImportHost } from "./components/ImportDialog";
import { DialogHost } from "./components/Dialogs";
import { CreateTableHost } from "./components/TableOps";
import { UpdateBanner } from "./components/UpdateBanner";
import { commands, history } from "./history";
import { CommandPalette } from "./components/CommandPalette";
import { disposeModel } from "./components/SqlEditor";
import type { QbQuery } from "./queryBuilder";
import { t, useLang } from "./i18n";
import { confirmDialog } from "./components/Dialogs";

export interface ConsoleTab {
  id: string;
  /** "table" = data editor for `table`, "diagram" = ER diagram of `namespace`,
   *  "builder" = visual query editor; default is a SQL console. */
  kind?: "console" | "table" | "diagram" | "builder";
  table?: string;
  view?: "data" | "structure" | "ddl";
  /** WHERE filter to apply when the table tab opens (relation navigation). */
  filter?: string;
  connId: string | null;
  namespace: string | null;
  title: string;
  sql: string;
  /** Visual query editor state ("builder" tabs). */
  query?: QbQuery;
}

export interface ConnState {
  status: "idle" | "connecting" | "connected" | "error";
  info?: ConnectInfo;
  error?: string;
}

export interface RunState {
  running: boolean;
  result?: ScriptResult;
  startedAt?: number;
  /** The user pressed Stop: the resulting error is a cancellation, not a failure. */
  cancelled?: boolean;
}

const STORAGE_KEY = "rustgrip.consoles.v1";

function loadConsoles(): { tabs: ConsoleTab[]; active: string | null } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    /* storage unavailable: start fresh */
  }
  return { tabs: [], active: null };
}

let counter = 0;
const newId = () => `c${Date.now().toString(36)}${(counter++).toString(36)}`;

export default function App() {
  // The whole tree re-renders in the new language (no memoized components).
  useLang();
  const [connections, setConnections] = useState<ConnectionConfig[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [conn, setConn] = useState<Record<string, ConnState>>({});
  const [tabs, setTabs] = useState<ConsoleTab[]>(() => loadConsoles().tabs);
  const [active, setActive] = useState<string | null>(() => loadConsoles().active);
  const [runs, setRuns] = useState<Record<string, RunState>>({});
  const [dialog, setDialog] = useState<{ editing: ConnectionConfig | null; preset?: Partial<ConnectionConfig> } | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  useEffect(() => {
    api.listConnections().then(setConnections, (e) => toast.error(errorMessage(e)));
    api.listFolders().then(setFolders, (e) => toast.error(errorMessage(e)));
  }, []);

  // Persist consoles (debounced) so SQL survives restarts, like DataGrip scratch consoles.
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ tabs, active }));
      } catch {
        /* ignore */
      }
    }, 400);
    return () => clearTimeout(t);
  }, [tabs, active]);

  const connect = useCallback(async (id: string): Promise<ConnectInfo | null> => {
    setConn((s) => ({ ...s, [id]: { ...s[id], status: "connecting", error: undefined } }));
    try {
      const info = await api.connect(id);
      setConn((s) => ({ ...s, [id]: { status: "connected", info } }));
      return info;
    } catch (e) {
      const error = errorMessage(e);
      setConn((s) => ({ ...s, [id]: { status: "error", error } }));
      toast.error(error);
      return null;
    }
  }, []);

  const disconnect = useCallback(async (id: string) => {
    await api.disconnect(id).catch(() => {});
    schema.clear(id);
    setConn((s) => ({ ...s, [id]: { status: "idle" } }));
  }, []);

  const openConsole = useCallback(
    (connId: string | null, namespace: string | null = null, sql = "") => {
      const c = connections.find((x) => x.id === connId);
      const sameConn = tabsRef.current.filter((t) => t.connId === connId && (t.kind ?? "console") === "console").length;
      const tab: ConsoleTab = {
        id: newId(),
        connId,
        namespace: namespace ?? c?.database ?? null,
        title: c ? (sameConn ? `${c.name} (${sameConn + 1})` : c.name) : "Console",
        sql,
      };
      setTabs((t) => [...t, tab]);
      setActive(tab.id);
      if (connId && conn[connId]?.status !== "connected") connect(connId);
      return tab.id;
    },
    [connections, conn, connect],
  );

  const openTable = useCallback(
    (connId: string, namespace: string, table: string, view: "data" | "structure" = "data", filter?: string) => {
      const existing = tabsRef.current.find((t) => t.kind === "table" && t.connId === connId && t.namespace === namespace && t.table === table);
      if (existing) {
        setTabs((ts) => ts.map((t) => (t.id === existing.id ? { ...t, view, filter: filter ?? t.filter } : t)));
        return setActive(existing.id);
      }
      const tab: ConsoleTab = { id: newId(), kind: "table", connId, namespace, table, title: table, sql: "", view, filter };
      setTabs((t) => [...t, tab]);
      setActive(tab.id);
    },
    [],
  );

  /** Closes several tabs at once; the active tab moves to the nearest survivor. */
  const closeTabs = useCallback((ids: string[]) => {
    if (!ids.length) return;
    const gone = new Set(ids);
    ids.forEach(disposeModel);
    setTabs((t) => {
      const next = t.filter((x) => !gone.has(x.id));
      setActive((a) => {
        if (!a || !gone.has(a)) return a;
        const idx = t.findIndex((x) => x.id === a);
        // Prefer the closest remaining tab to the right, then to the left.
        const after = t.slice(idx + 1).find((x) => !gone.has(x.id));
        const before = t.slice(0, idx).reverse().find((x) => !gone.has(x.id));
        return (after ?? before)?.id ?? null;
      });
      return next;
    });
  }, []);

  const closeConsole = useCallback((id: string) => closeTabs([id]), [closeTabs]);

  const openDiagram = useCallback((connId: string, namespace: string) => {
    const existing = tabsRef.current.find((t) => t.kind === "diagram" && t.connId === connId && t.namespace === namespace);
    if (existing) return setActive(existing.id);
    const tab: ConsoleTab = { id: newId(), kind: "diagram", connId, namespace, title: `${t("ER")} · ${namespace}`, sql: "" };
    setTabs((t) => [...t, tab]);
    setActive(tab.id);
  }, []);

  const openBuilder = useCallback(
    (connId: string, namespace: string | null) => {
      const ns = namespace ?? connections.find((c) => c.id === connId)?.database ?? conn[connId]?.info?.namespaces[0] ?? "";
      const n = tabsRef.current.filter((t) => t.kind === "builder" && t.connId === connId && t.namespace === ns).length;
      const tab: ConsoleTab = { id: newId(), kind: "builder", connId, namespace: ns, title: `${t("Query")} · ${ns}${n ? ` (${n + 1})` : ""}`, sql: "" };
      setTabs((t) => [...t, tab]);
      setActive(tab.id);
      if (conn[connId]?.status !== "connected") connect(connId);
    },
    [connections, conn, connect],
  );

  const duplicateTab = useCallback((id: string) => {
    const src = tabsRef.current.find((t) => t.id === id);
    if (!src) return;
    const copy: ConsoleTab = { ...src, id: newId(), title: src.kind === "table" ? src.title : `${src.title} (copy)` };
    setTabs((t) => {
      const i = t.findIndex((x) => x.id === id);
      return [...t.slice(0, i + 1), copy, ...t.slice(i + 1)];
    });
    setActive(copy.id);
  }, []);

  const updateTab = useCallback((id: string, patch: Partial<ConsoleTab>) => {
    setTabs((t) => t.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  }, []);

  const run = useCallback(
    async (tabId: string, sql: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab?.connId || !sql.trim()) return;
      if (conn[tab.connId]?.status !== "connected") {
        if (!(await connect(tab.connId))) return;
      }
      const startedAt = Date.now();
      cancelledTabs.current.delete(tabId);
      setRuns((r) => ({ ...r, [tabId]: { ...r[tabId], running: true, cancelled: false, startedAt } }));
      try {
        const result = await api.execute(tab.connId, sql, tab.namespace);
        setRuns((r) => ({ ...r, [tabId]: { running: false, result, cancelled: r[tabId]?.cancelled } }));
        const withRows = result.results.filter((x) => x.columns.length);
        history.add({
          connId: tab.connId,
          connName: connections.find((c) => c.id === tab.connId)?.name ?? "?",
          namespace: tab.namespace,
          sql,
          at: startedAt,
          ms: Date.now() - startedAt,
          rows: withRows.length ? withRows.reduce((n, x) => n + x.rows.length, 0) : result.results.reduce((n, x) => n + x.rowsAffected, 0),
          error: result.error,
          cancelled: cancelledTabs.current.has(tabId),
        }, connections.find((c) => c.id === tab.connId)?.kind);
        // DDL may have changed the schema: drop the cache so the tree reloads.
        if (/^\s*(create|alter|drop|rename)\b/im.test(sql)) schema.clear(tab.connId);
      } catch (e) {
        setRuns((r) => ({ ...r, [tabId]: { running: false, result: { results: [], error: errorMessage(e), elapsedMs: 0 } } }));
      }
    },
    [conn, connect, connections],
  );

  const cancelledTabs = useRef(new Set<string>());
  const cancel = useCallback(async (tabId: string) => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (!tab?.connId) return;
    cancelledTabs.current.add(tabId);
    setRuns((r) => ({ ...r, [tabId]: { ...r[tabId], cancelled: true } }));
    try {
      await api.cancelQuery(tab.connId);
    } catch (e) {
      toast.error(t("Couldn't cancel: {error}", { error: errorMessage(e) }));
    }
  }, []);

  const saved = async (c: ConnectionConfig) => {
    setConnections((list) => (list.some((x) => x.id === c.id) ? list.map((x) => (x.id === c.id ? c : x)) : [...list, c]));
    setDialog(null);
    if (c.folder && !folders.includes(c.folder)) setFolders((f) => [...f, c.folder!]);
    if (conn[c.id]?.status === "connected") await disconnect(c.id);
  };

  const remove = async (c: ConnectionConfig) => {
    const ok = await confirmDialog({
      title: t("Delete connection"),
      message: t("Delete the connection “{name}” and its stored passwords? The database itself isn't touched.", { name: c.name }),
      confirmLabel: t("Delete"),
      danger: true,
    });
    if (!ok) return;
    if (conn[c.id]?.status === "connected") await disconnect(c.id);
    try {
      await api.deleteConnection(c.id);
      setConnections((list) => list.filter((x) => x.id !== c.id));
      setTabs((t) => t.map((x) => (x.connId === c.id ? { ...x, connId: null } : x)));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const [paletteOpen, setPaletteOpen] = useState(false);
  useEffect(() => commands.on("palette:open", () => setPaletteOpen(true)), []);
  useEffect(() => {
    // Capture phase: Ctrl+K must win over the SQL editor's own Ctrl+K chords.
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (k === "k" || k === "p")) {
        e.preventDefault();
        e.stopPropagation();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // Global shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "t") {
        e.preventDefault();
        const cur = tabsRef.current.find((t) => t.id === active);
        openConsole(cur?.connId ?? connections[0]?.id ?? null, cur?.namespace ?? null);
      } else if (mod && e.key.toLowerCase() === "w" && active) {
        e.preventDefault();
        closeConsole(active);
      } else if (mod && e.key.toLowerCase() === "n" && e.shiftKey) {
        e.preventDefault();
        setDialog({ editing: null });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, connections, openConsole, closeConsole]);

  return (
    <div className="app">
      <Sidebar
        connections={connections}
        folders={folders}
        conn={conn}
        onConnect={connect}
        onDisconnect={disconnect}
        onNew={(preset) => setDialog({ editing: null, preset })}
        onFoldersChanged={setFolders}
        onConnectionChanged={(c) => setConnections((list) => list.map((x) => (x.id === c.id ? c : x)))}
        onReloadConnections={() => api.listConnections().then(setConnections, (e) => toast.error(errorMessage(e)))}
        onEdit={(c) => setDialog({ editing: c })}
        onDelete={remove}
        onOpenConsole={openConsole}
        onOpenTable={openTable}
        onTableRenamed={(connId, ns, from, to) =>
          setTabs((ts) => ts.map((t) => (t.kind === "table" && t.connId === connId && t.namespace === ns && t.table === from ? { ...t, table: to, title: to } : t)))
        }
        onOpenDiagram={openDiagram}
        onOpenBuilder={openBuilder}
        onTableDropped={(connId, ns, table) =>
          closeTabs(tabsRef.current.filter((t) => t.kind === "table" && t.connId === connId && t.namespace === ns && t.table === table).map((t) => t.id))
        }
      />
      <Workspace
        tabs={tabs}
        active={active}
        connections={connections}
        conn={conn}
        runs={runs}
        onSelect={setActive}
        onClose={closeConsole}
        onCloseMany={closeTabs}
        onDuplicate={duplicateTab}
        onNewConsole={() => openConsole(connections[0]?.id ?? null)}
        onUpdate={updateTab}
        onRun={run}
        onCancel={cancel}
        onOpenConsole={openConsole}
        onNewConnection={() => setDialog({ editing: null })}
        onConnect={connect}
        onOpenTable={openTable}
      />
      {dialog && (
        <ConnectionDialog editing={dialog.editing} preset={dialog.preset} folders={folders} onClose={() => setDialog(null)} onSaved={saved} />
      )}
      {paletteOpen && (
        <CommandPalette
          connections={connections}
          conn={conn}
          tabs={tabs}
          onClose={() => setPaletteOpen(false)}
          onOpenTable={openTable}
          onOpenConsole={openConsole}
          onSelectTab={setActive}
          onConnect={connect}
          onNewConnection={() => setDialog({ editing: null })}
          onHistory={() => commands.emit("history:open")}
          onOpenBuilder={openBuilder}
          onCloseAll={() => closeTabs(tabsRef.current.map((t) => t.id))}
          quote={(connId, name) => {
            const kind = connections.find((c) => c.id === connId)?.kind;
            return kind ? quoteIdent(kind, name) : name;
          }}
        />
      )}
      <Toasts />
      <ContextMenuHost />
      <ImportHost />
      <CreateTableHost />
      <DialogHost />
      <UpdateBanner />
    </div>
  );
}
