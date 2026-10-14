// In-memory fake backend so the UI can be worked on in a plain browser
// (`npm run dev`, outside Tauri). Never bundled into the app: main.tsx only
// imports it in dev mode when the Tauri runtime is absent.

type Row = (string | number | null)[];

const columns = [
  { name: "id", typeName: "INTEGER", dataType: "INTEGER", primaryKey: true },
  { name: "email", typeName: "TEXT", dataType: "TEXT", primaryKey: false },
  { name: "name", typeName: "TEXT", dataType: "TEXT", primaryKey: false },
  { name: "score", typeName: "REAL", dataType: "REAL", primaryKey: false },
];
const rows: Row[] = Array.from({ length: 1234 }, (_, i) => [i + 1, `user${i + 1}@example.com`, `User ${i + 1}`, i % 7 ? Math.round(i * 13.7) / 10 : null]);

const connection = { id: "demo", name: "Demo SQLite", kind: "sqlite", host: "", port: 0, user: "", filePath: "demo.db", color: "#F97316" };

const handlers: Record<string, (a: any) => unknown> = {
  list_connections: () => [connection],
  connect: () => ({ version: "SQLite 3.46 (mock)", namespaces: ["main"], tunnelPort: null }),
  list_namespaces: () => ["main"],
  list_tables: () => [{ name: "users", kind: "table" }, { name: "logs", kind: "table" }],
  list_columns: () => columns.map((c) => ({ name: c.name, dataType: c.dataType, nullable: !c.primaryKey, primaryKey: c.primaryKey, default: null })),
  fetch_table: ({ query }) => {
    let r = [...rows];
    if (query.orderBy) {
      const i = columns.findIndex((c) => c.name === query.orderBy.column);
      r.sort((a, b) => ((a[i] ?? -Infinity) > (b[i] ?? -Infinity) ? 1 : -1) * (query.orderBy.desc ? -1 : 1));
    }
    return {
      result: { columns, rows: r.slice(query.offset, query.offset + query.limit), rowsAffected: 0, truncated: false, elapsedMs: 1.2 },
      total: r.length,
    };
  },
  update_cells: ({ edits }) => {
    for (const e of edits) {
      const row = rows.find((r) => String(r[0]) === e.key[0].value);
      if (!row) throw "An edit matched 0 rows instead of 1. Nothing was saved.";
      row[columns.findIndex((c) => c.name === e.column)] = e.value;
    }
    return edits.length;
  },
  execute: () => ({ results: [{ columns, rows: rows.slice(0, 50), rowsAffected: 0, truncated: false, elapsedMs: 0.8 }], error: null, elapsedMs: 0.8 }),
  docker_discover: () => [],
};

(window as any).__TAURI_INTERNALS__ = {
  invoke: async (cmd: string, args: unknown) => {
    await new Promise((r) => setTimeout(r, 80));
    const h = handlers[cmd];
    if (!h) throw `mock: unknown command ${cmd}`;
    return h(args);
  },
  transformCallback: () => 0,
};

export {};
