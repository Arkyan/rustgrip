# Rustgrip

A fast, modern database client: a lightweight alternative to DataGrip.
**Tauri 2** (100% Rust backend) + **React** / **Monaco** frontend.

## Features (v0.1)

- **SQLite, MySQL, MariaDB, PostgreSQL** (sqlx, TLS via rustls)
- **SSH tunnels** (russh, password or private key, host key *trust-on-first-use* with a mismatch alert)
- **Docker detection**: lists running MySQL/MariaDB/Postgres containers and pre-fills port, user, password and database from their env vars
- Passwords stored in the **OS keychain** (Windows Credential Manager / macOS Keychain / Secret Service), never in plain text
- **Consoles** like DataGrip: one dedicated DB connection per session (`USE`, `SET`, transactions and temp tables persist), SQL kept across restarts
- `Ctrl+Enter` runs the statement under the cursor, `Ctrl+Shift+Enter` the whole script (one result tab per statement; if a statement fails, the results before it are kept)
- **Schema-aware autocompletion** (tables, columns, `alias.` → columns)
- **Virtualized grid**: 10k rows smooth, sorting, filtering, resizable columns, keyboard navigation, TSV/CSV copy
- Lazy-loaded schema tree (connections → schemas → tables/views → columns, PK, types)
- **Data editor**: clicking a table opens its data (500-row pages, server-side sorting, `WHERE` filter).
  Double-click / `Enter` / typing to edit a cell, `Ctrl+Alt+N` = NULL, `Ctrl+S` to submit.
  Changes are applied in **one transaction** via parameterized UPDATEs on the primary key; if a row no longer matches exactly, nothing is saved.
  `Alt+Insert` adds a row (unset cells = DEFAULT), `Delete` marks the selected rows for deletion (Shift/Ctrl+click for multi-select).
  Tables without a primary key: insert only.
- **Cell editors**: native date / datetime / timestamp / time pickers (with a "now" button); JSON cells
  (JSON columns or text that parses as JSON) open a full editor with highlighting, folding, Format / Minify and live validation.
  Right-click a cell for the context menu (editor, NULL, copy, add / delete rows).
- **WHERE filter with autocompletion** (the table's columns first, then the other tables and SQL keywords).
- **Structure editor** (Data / Structure tab, or the icon on a table in the tree): add, drop, rename columns, change
  type / NOT NULL / DEFAULT, with a preview of the generated `ALTER TABLE` before applying. Postgres and SQLite apply it in a
  transaction; on SQLite, changing the type / NULL / DEFAULT of an existing column (table rebuild) isn't supported yet.

## Development

Prerequisites: Rust (stable), Node 20+.

```bash
npm install
npm run tauri dev
```

Release build (installer in `src-tauri/target/release/bundle/`):

```bash
npm run tauri build
```

UI only in a browser (mocked backend, no DB needed): `npm run dev` then http://localhost:1420

Backend tests:

```bash
cd src-tauri && cargo test
```

## Architecture

```
src-tauri/src/
  lib.rs      Tauri commands + state (sessions, store)
  config.rs   saved connections (JSON) + keychain secrets + known_hosts
  db.rs       sessions per backend, script execution, value → JSON conversion, introspection
  tunnel.rs   SSH local port forwarding (russh, direct-tcpip)
  docker.rs   container detection (bollard)
src/
  App.tsx                 global state, consoles, shortcuts
  components/Sidebar      schema tree
  components/Workspace    tabs, toolbar, editor/results split
  components/SqlEditor    Monaco (one model per console)
  components/ResultGrid   virtualized grid
  monaco.ts / monaco-core.ts   minimal Monaco (SQL only) + autocompletion
```

## Roadmap

- [ ] Query cancellation (`KILL QUERY` / `pg_cancel_backend`)

- [ ] Structure: indexes, foreign keys, create / drop table, SQLite table rebuild
- [ ] CSV / JSON / SQL export to file, import
- [ ] Query history, favorites
- [ ] DDL view, indexes, foreign keys, ER diagram
- [ ] SSH agent / ProxyJump, SSL certificates
- [ ] Pagination of large results (server-side cursor) instead of the 10k cap
- [ ] Redis, MongoDB, ClickHouse
