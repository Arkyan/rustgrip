// In-memory fake backend so the UI can be worked on in a plain browser
// (`npm run dev`, outside Tauri). Never bundled into the app: main.tsx only
// imports it in dev mode when the Tauri runtime is absent.

type Row = (string | number | null)[];
type Col = { name: string; typeName: string; dataType: string; primaryKey: boolean; extra: string | null };

const col = (name: string, type: string, primaryKey = false, extra: string | null = null): Col => ({ name, typeName: type, dataType: type, primaryKey, extra });

const vehicle = (i: number) =>
  JSON.stringify({ model: -1041692462 + i, plate: `CXO${8670 + i}`, fuelLevel: 65.0, neonEnabled: [false, false, false, false], extras: { "1": false, "2": 1 }, neonColor: [255, 0, 255] });

const tables: Record<string, { columns: Col[]; rows: Row[] }> = {
  users: {
    columns: [
      col("id", "INTEGER", true, "auto_increment"),
      col("email", "TEXT"),
      col("name", "TEXT"),
      col("score", "REAL"),
      col("created_at", "DATETIME"),
      col("birthday", "DATE"),
      col("vehicle", "JSON"),
    ],
    rows: Array.from({ length: 1234 }, (_, i) => [
      i + 1,
      `user${i + 1}@example.com`,
      `User ${i + 1}`,
      i % 7 ? Math.round(i * 13.7) / 10 : null,
      `2024-0${(i % 9) + 1}-1${i % 10} 1${i % 10}:2${i % 10}:0${i % 10}`,
      i % 3 ? `199${i % 10}-0${(i % 9) + 1}-2${i % 9}` : null,
      i % 4 ? vehicle(i) : null,
    ]),
  },
  logs: {
    columns: [col("id", "INTEGER", true, "auto_increment"), col("user_id", "INTEGER"), col("action", "TEXT"), col("at", "DATETIME")],
    rows: Array.from({ length: 300 }, (_, i) => [i + 1, (i % 40) + 1, ["login", "logout", "buy", "sell"][i % 4], `2024-05-0${(i % 9) + 1} 12:00:00`]),
  },
};

const fkLogsUsers = {
  name: "fk_logs_user_id",
  namespace: "main",
  table: "logs",
  columns: ["user_id"],
  refNamespace: "main",
  refTable: "users",
  refColumns: ["id"],
  onUpdate: "NO ACTION",
  onDelete: "CASCADE",
};

let cancelSlow: (() => void) | null = null;

const connection = { id: "demo", name: "Demo SQLite", kind: "sqlite", host: "", port: 0, user: "", filePath: "demo.db", color: "#F97316", folder: "Shop" as string | null };
let connections: (typeof connection)[] = [
  connection,
  { ...connection, id: "demo-admin", name: "Demo SQLite (admin)", color: "#EF4444" },
  { ...connection, id: "scratch", name: "Scratch", color: "#22C55E", folder: null },
];
let folders = ["Shop", "Empty project"];

/** Understands the `"col" = value` filters produced by relation navigation. */
function applyFilter(t: { columns: Col[]; rows: Row[] }, filter: string | null): Row[] {
  const m = filter && /^"?(\w+)"?\s*=\s*'?(.*?)'?$/.exec(filter.trim());
  if (!m) return [...t.rows];
  const i = t.columns.findIndex((c) => c.name === m[1]);
  return t.rows.filter((r) => String(r[i]) === m[2]);
}

const handlers: Record<string, (a: any) => unknown> = {
  list_connections: () => connections,
  save_connection: ({ config }) => {
    const c = { ...config, id: config.id || `c${connections.length}`, folder: config.folder?.trim() || null };
    const i = connections.findIndex((x) => x.id === c.id);
    if (i >= 0) connections[i] = c;
    else connections.push(c);
    if (c.folder && !folders.includes(c.folder)) folders.push(c.folder);
    return c;
  },
  delete_connection: ({ id }) => {
    connections = connections.filter((c) => c.id !== id);
  },
  list_folders: () => folders,
  add_folder: ({ name }) => {
    if (!folders.includes(name.trim())) folders.push(name.trim());
    return name.trim();
  },
  rename_folder: ({ from, to }) => {
    folders = [...new Set(folders.map((f) => (f === from ? to : f)))];
    connections.forEach((c) => c.folder === from && (c.folder = to));
    return to;
  },
  delete_folder: ({ name }) => {
    folders = folders.filter((f) => f !== name);
    connections.forEach((c) => c.folder === name && (c.folder = null));
  },
  move_connection: ({ id, folder }) => {
    const c = connections.find((x) => x.id === id)!;
    c.folder = folder;
    if (folder && !folders.includes(folder)) folders.push(folder);
    return c;
  },
  connect: () => ({ version: "SQLite 3.46 (mock)", namespaces: ["main"], tunnelPort: null }),
  list_namespaces: () => ["main"],
  list_tables: () => Object.keys(tables).map((name) => ({ name, kind: "table" })),
  list_columns: ({ table }) =>
    tables[table].columns.map((c) => ({ name: c.name, dataType: c.dataType, nullable: !c.primaryKey, primaryKey: c.primaryKey, default: null, extra: c.extra })),
  schema_graph: () => ({
    tables: Object.entries(tables).map(([name, t]) => ({
      name,
      kind: "table",
      columns: t.columns.map((c) => ({ name: c.name, dataType: c.dataType, nullable: !c.primaryKey, primaryKey: c.primaryKey })),
    })),
    foreignKeys: [fkLogsUsers],
  }),
  table_meta: ({ table }) => ({
    foreignKeys: table === "logs" ? [fkLogsUsers] : [],
    referencedBy: table === "users" ? [fkLogsUsers] : [],
    indexes: [{ name: `pk_${table}`, columns: ["id"], unique: true, primary: true }],
  }),
  // "Demo SQLite" is the up-to-date schema; the other connections are a slightly older copy of it.
  schema_snapshot: ({ id }) => {
    const pk = { name: "PRIMARY", columns: ["id"], unique: true, primary: true, constraint: true, definition: null };
    const snapshot = Object.entries(tables).map(([name, t]) => ({
      name,
      kind: "table",
      columns: t.columns.map((c) => ({ name: c.name, dataType: c.dataType, nullable: !c.primaryKey, primaryKey: c.primaryKey, default: null, extra: null })),
      foreignKeys: name === "logs" ? [fkLogsUsers] : [],
      indexes: [pk, ...(name === "logs" ? [{ name: "idx_logs_at", columns: ["at"], unique: false, primary: false, constraint: false, definition: "CREATE INDEX idx_logs_at ON logs (at)" }] : [])],
      checks: [],
      definition: (handlers.table_ddl({ table: name }) as string).trim().replace(/;$/, ""),
    }));
    if (id === "demo") {
      snapshot.push({ ...snapshot[0], name: "active_users", kind: "view", columns: [], foreignKeys: [], indexes: [], definition: "CREATE VIEW active_users AS SELECT * FROM users WHERE score > 0" });
      return { tables: snapshot };
    }
    const users = snapshot.find((t) => t.name === "users")!;
    users.columns = users.columns.filter((c) => c.name !== "vehicle").map((c) => (c.name === "score" ? { ...c, dataType: "TEXT" } : c));
    users.columns.push({ name: "legacy_code", dataType: "TEXT", nullable: true, primaryKey: false, default: null, extra: null });
    const logs = snapshot.find((t) => t.name === "logs")!;
    logs.foreignKeys = [];
    logs.indexes = [pk];
    snapshot.push({ ...logs, name: "old_sessions", columns: logs.columns.slice(0, 2), definition: 'CREATE TABLE "old_sessions" (id INTEGER PRIMARY KEY, user_id INTEGER)' });
    return { tables: snapshot };
  },
  table_ddl: ({ table }) => {
    const t = tables[table];
    if (!t) throw "No such table or view";
    const cols = t.columns.map((c) => `  "${c.name}" ${c.dataType}${c.primaryKey ? " PRIMARY KEY" : ""}`);
    if (table === "logs") cols.push('  FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE');
    return `CREATE TABLE "${table}" (\n${cols.join(",\n")}\n);\n`;
  },
  run_ddl: ({ statements }) => {
    console.info("[mock] DDL", statements);
    for (const sql of statements as string[]) {
      const name = (re: RegExp) => re.exec(sql)?.[1];
      const created = name(/^CREATE TABLE "main"\."(\w+)"/);
      if (created) tables[created] = { columns: [col("id", "INTEGER", true, "auto_increment"), col("name", "TEXT")], rows: [] };
      const dropped = name(/^DROP TABLE "main"\."(\w+)"/);
      if (dropped) delete tables[dropped];
      const renamed = /^ALTER TABLE "main"\."(\w+)" RENAME TO "(\w+)"/.exec(sql);
      if (renamed) {
        tables[renamed[2]] = tables[renamed[1]];
        delete tables[renamed[1]];
      }
    }
  },
  // The real plan comes from the stored CREATE TABLE; the mock only shows its shape and changes nothing.
  sqlite_rebuild: ({ table, spec, apply }) => {
    if (apply) console.info("[mock] rebuild", table, spec);
    const tmp = `"main"."_rustgrip_new_${table}"`;
    return {
      script: [
        "PRAGMA foreign_keys = OFF",
        "PRAGMA legacy_alter_table = ON",
        "BEGIN",
        `CREATE TABLE ${tmp} (...)`,
        `INSERT INTO ${tmp} (...) SELECT ... FROM "main"."${table}"`,
        `DROP TABLE "main"."${table}"`,
        `ALTER TABLE ${tmp} RENAME TO "${table}"`,
        `PRAGMA "main".foreign_key_check("${table}")`,
        "COMMIT",
        "PRAGMA legacy_alter_table = OFF",
        "PRAGMA foreign_keys = ON",
      ],
      warnings: [],
    };
  },
  fetch_table: ({ query }) => {
    const t = tables[query.table];
    const r = applyFilter(t, query.filter);
    if (query.orderBy) {
      const i = t.columns.findIndex((c) => c.name === query.orderBy.column);
      r.sort((a, b) => ((a[i] ?? -Infinity) > (b[i] ?? -Infinity) ? 1 : -1) * (query.orderBy.desc ? -1 : 1));
    }
    return {
      result: { columns: t.columns, rows: r.slice(query.offset, query.offset + query.limit), rowsAffected: 0, truncated: false, elapsedMs: 1.2 },
      total: r.length,
    };
  },
  apply_changes: ({ table, changes }) => {
    const t = tables[table];
    const find = (key: any[]) => {
      const row = t.rows.find((r) => String(r[0]) === key[0].value);
      if (!row) throw "A row update matched 0 rows instead of 1. Nothing was saved.";
      return row;
    };
    for (const e of changes.updates) find(e.key)[t.columns.findIndex((c) => c.name === e.column)] = e.value;
    for (const k of changes.deletes) t.rows.splice(t.rows.indexOf(find(k)), 1);
    for (const values of changes.inserts) {
      const row: Row = t.columns.map(() => null);
      row[0] = Math.max(0, ...t.rows.map((r) => Number(r[0]))) + 1;
      for (const v of values) row[t.columns.findIndex((c) => c.name === v.column)] = v.value;
      t.rows.push(row);
    }
    return changes.updates.length + changes.deletes.length + changes.inserts.length;
  },
  cancel_query: () => {
    cancelSlow?.();
  },
  // Any script containing SLEEP runs until it's cancelled (or 30 s), to try the Stop button.
  execute: async ({ sql }) => {
    if (/sleep/i.test(sql)) {
      const cancelled = await new Promise<boolean>((resolve) => {
        const t = setTimeout(() => resolve(false), 30000);
        cancelSlow = () => {
          clearTimeout(t);
          resolve(true);
        };
      });
      if (cancelled) return { results: [], error: "Query execution was interrupted", elapsedMs: 0 };
    }
    // "many_rows" stands for a large result: 10 000 rows first, then pages up to 25 000.
    if (/many_rows/i.test(sql)) {
      mockCursor = { id: (mockCursor?.id ?? 0) + 1, next: 10_000 };
      const result = { columns: [{ name: "n", typeName: "INTEGER" }], rows: manyRows(0, 10_000), rowsAffected: 0, truncated: false, elapsedMs: 3.1, readOnly: "computed" };
      return { results: [{ ...result, cursor: mockCursor.id }], error: null, elapsedMs: 3.1 };
    }
    mockCursor = null;
    return handlers.executeResult(null);
  },
  fetch_rows: ({ cursor, max }) => {
    const open = mockCursor;
    if (!open || open.id !== cursor) throw "This result is no longer open: run the query again to get more rows";
    const end = Math.min(MANY_ROWS, open.next + max);
    const rows = manyRows(open.next, end);
    open.next = end;
    const more = end < MANY_ROWS;
    if (!more) mockCursor = null;
    return { rows, more, rest: [], error: null };
  },
  release_rows: ({ cursor }) => {
    if (mockCursor?.id === cursor) mockCursor = null;
  },
  // Editable in place: the columns come from "users", with its primary key.
  executeResult: () => ({
    results: [
      {
        columns: tables.users.columns,
        rows: tables.users.rows.slice(0, 50),
        rowsAffected: 0,
        truncated: false,
        elapsedMs: 0.8,
        source: { namespace: "main", table: "users", columns: tables.users.columns.map((c) => c.name), key: ["id"] },
      },
    ],
    error: null,
    elapsedMs: 0.8,
  }),
  docker_discover: () => [],
  export_table: ({ request }) => {
    console.info("[mock] export", request);
    return tables[request.table].rows.length;
  },
  dump_schema: ({ namespace }) => {
    console.info("[mock] dump", namespace);
    return Object.values(tables).reduce((n, t) => n + t.rows.length, 0);
  },
  preview_csv: ({ delimiter }) => ({
    delimiter: delimiter ?? ",",
    rows: [["email", "name", "score"], ["new1@example.com", "New One", "1.5"], ["new2@example.com", "New Two", ""]],
  }),
  import_csv: ({ request }) => {
    const t = tables[request.table];
    t.rows.push([Math.max(...t.rows.map((r) => Number(r[0]))) + 1, "new1@example.com", "New One", 1.5, null, null, null]);
    return 2;
  },
  read_text_file: () => "-- opened from a file\nSELECT 1;",
  save_text_file: ({ path }) => console.info("[mock] save", path),
  pick_file: ({ request }) => (request.save ? `C:/Users/demo/${request.defaultName ?? "export.csv"}` : "C:/Users/demo/data.csv"),
};

const MANY_ROWS = 25_000;
let mockCursor: { id: number; next: number } | null = null;
function manyRows(from: number, to: number) {
  return Array.from({ length: to - from }, (_, i) => [from + i + 1]);
}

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
