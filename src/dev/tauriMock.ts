// In-memory fake backend so the UI can be worked on in a plain browser
// (`npm run dev`, outside Tauri). Never bundled into the app: main.tsx only
// imports it in dev mode when the Tauri runtime is absent.

type Row = (string | number | null)[];

const columns = [
  { name: "id", typeName: "INTEGER", dataType: "INTEGER", primaryKey: true, extra: "auto_increment" },
  { name: "email", typeName: "TEXT", dataType: "TEXT", primaryKey: false, extra: null },
  { name: "name", typeName: "TEXT", dataType: "TEXT", primaryKey: false, extra: null },
  { name: "score", typeName: "REAL", dataType: "REAL", primaryKey: false, extra: null },
  { name: "created_at", typeName: "DATETIME", dataType: "DATETIME", primaryKey: false, extra: null },
  { name: "birthday", typeName: "DATE", dataType: "DATE", primaryKey: false, extra: null },
  { name: "vehicle", typeName: "JSON", dataType: "JSON", primaryKey: false, extra: null },
];
const vehicle = (i: number) =>
  JSON.stringify({ model: -1041692462 + i, plate: `CXO${8670 + i}`, fuelLevel: 65.0, neonEnabled: [false, false, false, false], extras: { "1": false, "2": 1 }, neonColor: [255, 0, 255] });
const rows: Row[] = Array.from({ length: 1234 }, (_, i) => [
  i + 1,
  `user${i + 1}@example.com`,
  `User ${i + 1}`,
  i % 7 ? Math.round(i * 13.7) / 10 : null,
  `2024-0${(i % 9) + 1}-1${i % 10} 1${i % 10}:2${i % 10}:0${i % 10}`,
  i % 3 ? `199${i % 10}-0${(i % 9) + 1}-2${i % 9}` : null,
  i % 4 ? vehicle(i) : null,
]);

const connection = { id: "demo", name: "Demo SQLite", kind: "sqlite", host: "", port: 0, user: "", filePath: "demo.db", color: "#F97316" };

const handlers: Record<string, (a: any) => unknown> = {
  list_connections: () => [connection],
  connect: () => ({ version: "SQLite 3.46 (mock)", namespaces: ["main"], tunnelPort: null }),
  list_namespaces: () => ["main"],
  list_tables: () => [{ name: "users", kind: "table" }, { name: "logs", kind: "table" }],
  list_columns: () =>
    columns.map((c) => ({ name: c.name, dataType: c.dataType, nullable: !c.primaryKey, primaryKey: c.primaryKey, default: null, extra: c.extra })),
  run_ddl: ({ statements }) => {
    console.info("[mock] DDL", statements);
  },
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
  apply_changes: ({ changes }) => {
    const find = (key: any[]) => {
      const row = rows.find((r) => String(r[0]) === key[0].value);
      if (!row) throw "A row update matched 0 rows instead of 1. Nothing was saved.";
      return row;
    };
    for (const e of changes.updates) find(e.key)[columns.findIndex((c) => c.name === e.column)] = e.value;
    for (const k of changes.deletes) rows.splice(rows.indexOf(find(k)), 1);
    for (const values of changes.inserts) {
      const row: Row = columns.map(() => null);
      row[0] = Math.max(0, ...rows.map((r) => Number(r[0]))) + 1;
      for (const v of values) row[columns.findIndex((c) => c.name === v.column)] = v.value;
      rows.push(row);
    }
    return changes.updates.length + changes.deletes.length + changes.inserts.length;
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
