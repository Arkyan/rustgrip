<img src="src-tauri/icons/icon.svg" width="72" alt="RustGrip logo: a G gripping an R">

# RustGrip

[![CI](https://github.com/yazouv/rustgrip/actions/workflows/ci.yml/badge.svg)](https://github.com/yazouv/rustgrip/actions/workflows/ci.yml)

A fast, modern database client: a lightweight alternative to DataGrip.
**Tauri 2** (100% Rust backend) + **React** / **Monaco** frontend.

![RustGrip: a console with its results, next to the connection folders and the schema tree](docs/screenshots/console.png)

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/data-editor.png" alt="Data editor with pending changes"><br>
      <b>Data editor</b>: edit cells, add and delete rows, then submit everything in one transaction.</td>
    <td width="50%"><img src="docs/screenshots/autocompletion.png" alt="Context-aware autocompletion"><br>
      <b>Autocompletion</b>: the columns of the tables in scope, then functions and keywords.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/er-diagram.png" alt="ER diagram"><br>
      <b>ER diagram</b>: relations drawn column to column; drag a column onto another to add a foreign key.</td>
    <td><img src="docs/screenshots/query-builder.png" alt="Visual query builder"><br>
      <b>Query builder</b>: pick tables and columns, joins come from the foreign keys, the SQL is written live.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/schema-compare.png" alt="Schema compare"><br>
      <b>Schema compare</b>: what differs between two schemas and the SQL that aligns them, destructive changes left out.</td>
    <td><img src="docs/screenshots/command-palette.png" alt="Command palette"><br>
      <b>Command palette</b> (<code>Ctrl+K</code>): tables of every connected database, tabs, connections and actions.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/light-theme.png" alt="Light theme"><br>
      <b>Light theme</b>: follows the system, or pick it yourself.</td>
    <td><img src="docs/screenshots/ddl-view.png" alt="DDL view"><br>
      <b>DDL view</b>: the creation SQL of a table or view, with its keys, indexes and triggers.</td>
  </tr>
</table>

<sub>Taken in the browser build with the demo data of <code>npm run dev</code> (mocked backend).</sub>

## Features

- **SQLite, MySQL, MariaDB, PostgreSQL** (sqlx, TLS via rustls: off, if available, required, or required with
  certificate / host name verification, optionally against your own CA certificate; client certificates (mutual TLS)
  for MySQL / MariaDB / Postgres, with an unencrypted PEM key)
- **SSH tunnels** (russh, password, private key or SSH agent (OpenSSH agent / Pageant on Windows, `SSH_AUTH_SOCK`
  elsewhere), optional jump host (ProxyJump), host keys *trust-on-first-use* with a mismatch alert, jump host included)
- **SQLite over SSH**: open a SQLite file that lives on a server (a Laravel `database/database.sqlite` on a dev
  server, say) without copying it. In the connection dialog, pick SQLite, then *On a server, over SSH*: the path of
  the file on the server (absolute, `~/...`, or relative to the SSH user's home), the SSH settings (password, key or
  agent, jump host, host key check, as for tunnels) and optionally the `sqlite3` binary to use. RustGrip runs the
  server's own `sqlite3` command-line tool (3.28 or later) over SSH and talks to it; the file never leaves the server.
  - *Test* says which SQLite version runs, the absolute path the file resolved to, whether it's in WAL mode, and
    whether it's writable, and if not, why: the file isn't writable, or its folder isn't (SQLite writes its journal,
    `-wal` and `-shm` files next to the database, so writing needs both). A missing file is an error, unless
    *Create the database file if it doesn't exist* is ticked.
  - The server needs `sqlite3`, which PHP's `pdo_sqlite` doesn't provide: `sudo apt install sqlite3` (Debian /
    Ubuntu), `sudo dnf install sqlite` (RHEL / Fedora), `apk add sqlite` (Alpine). The SSH user's login shell must
    be able to run `sh -c '...'` (bash, dash, ash, zsh...).
  - Another program (the application) can keep using the database: every session waits up to 5 s for a lock
    (`.timeout 5000`) before reporting *database is locked*, and WAL databases are read without waiting for writers.
  - Everything local SQLite offers works the same: consoles (their session state kept), schema tree, data editor,
    structure editor and table rebuilds, DDL view, ER diagram, query builder, schema compare, exports, dumps, CSV
    import (from a file on this computer), autocompletion, results past the row cap, editable console results.
  - Differences: *Stop* ends the remote `sqlite3` process (the only way to interrupt it), so an open transaction is
    rolled back and the temp tables, `ATTACH`es and `PRAGMA` settings of that console are reset (the result says so);
    a dropped SSH connection is reported once, and the next query reconnects. The shell's dot-commands (`.tables`,
    `.import`...) aren't available: use SQL. Text values containing a NUL character are cut at the NUL when read
    (the shell prints C strings; BLOBs are exact). Results from temp tables or attached databases aren't editable in
    place. There's no *Browse* button for a path on the server.
- **Docker detection**: lists running MySQL/MariaDB/Postgres containers and pre-fills port, user, password and database from their env vars
- **Connection folders** (one per project): drag connections between folders, rename / delete a folder (its
  connections stay). *Duplicate* a connection to reach the same server with another user or database.
- **English / French** interface (follows the system language, switch with the language button or the command palette)
- **Dark / light theme**: follows the system (live), or pick Dark or Light with the theme button next to the language button, or from the command palette
- Passwords stored in the **OS keychain** (Windows Credential Manager / macOS Keychain / Secret Service), never in plain text
- **Consoles** like DataGrip: one dedicated DB connection per session (`USE`, `SET`, transactions and temp tables persist), SQL kept across restarts
- **Interface state on disk**: open consoles and their SQL, the query history, favorite queries, theme, language and
  layout are saved in `ui-state.json` in the config folder, next to `connections.json`, so they survive a cleared
  WebView cache and are the same in every build of the app (dev or installed)
- `Ctrl+Enter` runs the statement under the cursor, `Ctrl+Shift+Enter` the whole script (one result tab per statement; if a statement fails, the results before it are kept)
- **Context-aware autocompletion** for the statement under the cursor: tables, views and schemas after `FROM` / `JOIN` /
  `UPDATE` / `INTO`; in expressions the columns of the tables in scope (aliases, CTEs and subqueries included, ambiguous
  names inserted as `u.id`), then the dialect's functions (with their signature), then the keywords valid there;
  `alias.` / `schema.table.` → columns, names quoted when needed; after `JOIN x ON` the join condition from the foreign keys;
  `SELECT *` expands to the column list (completion or `Ctrl+.`); nothing inside strings and comments
- **Virtualized grid**: 10k rows smooth, sorting, filtering, resizable columns, keyboard navigation, TSV/CSV copy
- **Large results**: a console result shows its first 10 000 rows, then *Load more* (next 10 000) or *Load all*
  (page by page, asks before going past 200 000 rows; Stop keeps the rest available). The query's row stream stays
  open on the console's connection, so the pages are the same result in the same order (nothing is re-run). In a
  script, the statements after that result run once its rows are all read; running another query on the connection
  skips the remaining rows and finishes the script first. Stop, closing the console or disconnecting releases it.
- **Edit console results in place**: a result that comes from one base table and includes its primary key (or a
  unique NOT NULL key) is editable like a table tab (cells, NULL, Delete rows, `Ctrl+S`), across its loaded pages; an
  *Editable: schema.table* badge says so, and a read-only result says why (join, view, no key column, aggregate...).
  The source comes from the driver's column metadata (table OID and column number on Postgres, original table and
  column names on MySQL/MariaDB, `sqlite3_column_table_name` / `origin_name` on SQLite), and the statement is checked
  to be a plain `SELECT ... FROM table`. Only columns of that table are editable, computed ones stay read-only. Changes
  are applied in one transaction on the key values as read (bound parameters): if a row changed or was deleted
  meanwhile (0 or several rows matched), nothing is saved. Re-running the query asks before dropping unsaved changes.
- Lazy-loaded schema tree (connections → schemas → tables/views → columns, PK, types)
- **Data editor**: clicking a table opens its data (500-row pages, server-side sorting, `WHERE` filter).
  Double-click / `Enter` / typing to edit a cell, `Ctrl+Alt+N` = NULL, `Ctrl+S` to submit.
  Changes are applied in **one transaction** via parameterized UPDATEs on the primary key; if a row no longer matches exactly, nothing is saved.
  `Alt+Insert` adds a row (unset cells = DEFAULT), `Delete` marks the selected rows for deletion (Shift/Ctrl+click for multi-select).
  Tables without a primary key: insert only.
- **Cell editors**: native date / datetime / timestamp / time pickers (with a "now" button); JSON cells
  (JSON columns or text that parses as JSON) open a full editor with highlighting, folding, Format / Minify and live validation.
  Right-click a cell for the context menu (editor, NULL, copy, add / delete rows).
- **Relations**: in the Structure tab, add a foreign key from a column (`link` button) or with *Add relation*
  (existing or new column, target table / column, ON DELETE / ON UPDATE, type checks); see which tables reference
  this one; add / drop indexes. In the data grid, foreign key values get an arrow to jump to the referenced row
  (`Ctrl+B`), and right-click on a key shows the rows pointing at it.
- **WHERE filter with autocompletion** (the table's columns first, then functions and SQL keywords).
- **Structure editor** (Data / Structure tab, or the icon on a table in the tree): add, drop, rename columns, change
  type / NOT NULL / DEFAULT, with a preview of the generated `ALTER TABLE` before applying. Postgres and SQLite apply it in a
  transaction. On SQLite, what `ALTER TABLE` can't do (type / NOT NULL / DEFAULT of an existing column, adding or
  dropping a foreign key or a UNIQUE constraint) rebuilds the table, following SQLite's 12-step procedure in one transaction:
  new table from the stored `CREATE TABLE` (AUTOINCREMENT and its counter, WITHOUT ROWID, STRICT, collations, generated
  columns, CHECK / UNIQUE kept), data copied, indexes and triggers recreated, `foreign_key_check` before committing (any
  violation rolls everything back); the preview shows the whole script.
- **DDL view** (DDL tab of a table or view): its creation SQL, read-only, with a Copy button. `SHOW CREATE TABLE / VIEW`
  and the table's triggers on MySQL/MariaDB, the stored SQL of the table, its indexes and triggers on SQLite; rebuilt from the catalogs on Postgres
  (columns, identity / generated columns with their sequence options, collations, constraints, indexes, triggers,
  comments, view definitions, PARTITION BY / PARTITION OF / INHERITS).
- **Tables**: create a table (columns, primary key, auto-increment, NOT NULL, defaults, live SQL preview), rename it
  (open tabs follow), empty or drop it, both confirmed by typing the table name.
- **ER diagram** (schema menu or the icon in the tree): auto layout, drag cards, pan, zoom, fit, keys-only mode, find table;
  positions are remembered per schema. Relations are drawn column to column; drag a column's handle onto another
  column to create a foreign key. Double-click a card to open its data.
- **Query cancellation**: Stop button with a live timer (`Ctrl+F2`): `KILL QUERY` on MySQL/MariaDB, `pg_cancel_backend`
  on Postgres, `sqlite3_interrupt` on SQLite. The console stays usable.
- **Query history** (`Ctrl+Shift+H`): every query with its connection, schema, duration, rows and status; search,
  filter to the current connection, put back in the console or run again. Passwords written in SQL
  (`CREATE USER ... IDENTIFIED BY`, `ALTER ROLE ... PASSWORD`, `SET PASSWORD`...) are stored as `'***'`.
- **Favorite queries**: save a console's query (or the selection) under a name with the star button or `Ctrl+Shift+S`;
  the *Favorites* panel (or the command palette) searches them, opens them in a new console on the connection they were
  saved from, runs, renames, updates them with the console's SQL, copies or deletes them.
- **Export / import**: export a table (honouring the `WHERE` filter) to CSV, JSON or SQL `INSERT`s, streamed by the
  backend; save console results as CSV / JSON. *CSV (safe for Excel)* puts a `'` before text cells starting with
  `=`, `+`, `-`, `@`, tab or carriage return, so a spreadsheet doesn't run them as formulas (numbers are left alone).
  Dump a schema to a `.sql` file, structure + data or structure only (in one transaction on restore on SQLite and
  Postgres; MySQL can't roll DDL back). Rows are written without their generated columns, which the restore
  computes again; views come after the tables (in dependency order), and triggers after the rows, so restoring
  doesn't fire them. MySQL / MariaDB views are written without their DEFINER (the user restoring becomes it) and
  without the database name, so the dump restores into any database. On Postgres the
  structure is rebuilt from the catalogs so the dump restores into an empty database: the extensions the schema uses,
  sequences (with their start / increment / bounds / cycle, identity options too), enums, composite types, domains,
  range types and functions / procedures in dependency order, then the tables (partitioned tables with their
  partitions, inheritance) and their rows (each row once, from the partitions), then foreign keys, indexes, views and
  materialized views in dependency order, triggers (after the data, so restoring doesn't fire them), comments,
  owners and grants (table, column, sequence, function, type and schema privileges, revoked defaults such as
  PUBLIC's EXECUTE included), then row-level security (`ENABLE` / `FORCE ROW LEVEL SECURITY` and the policies, after
  the data), the schema's default privileges (`ALTER DEFAULT PRIVILEGES ... IN SCHEMA`) and, on Postgres 15+, the
  publications whose tables are all in the schema (created, or set to the dumped tables, row filters, column lists
  and options when one of that name exists; a user without the right to gets a warning). Each statement naming a role only runs where that role exists (an owner also needs the restoring user
  to be a member of it), so the dump restores on a server without those roles and skips what it can't give; a
  policy keeps the roles that exist and is skipped when none do. The dump first drops what it recreates, so it can
  be restored again over itself. Not included: database-wide default privileges, publications `FOR ALL TABLES` or
  naming other schemas, who granted a privilege (the owner does, on restore), rules, aggregates, operators, foreign
  tables. CSV import with preview, delimiter / header
  detection and column mapping, in one transaction; open a `.sql` file in a new console.
- **Visual query builder** (schema menu, the icon on a schema in the tree, or the command palette): pick tables
  (click or drag them onto the canvas), they're joined through their foreign keys; drag a column onto another to join
  them yourself, click a join to make it LEFT / RIGHT / FULL. Tick the columns to show, then set aggregates (count,
  sum, average...), names and sort order in a grid; add conditions with plain operators (equal to, contains, between,
  in the list, empty...), joined with AND / OR. The SQL is written live (with GROUP BY and HAVING when needed),
  runs in the tab (`Ctrl+Enter`) or opens in a console to finish by hand. Saved with the tab.
- **Schema compare** (schema menu *Compare schema with…*, or the command palette): pick a source and a target schema
  of the same kind of database (connections of the same folder first, e.g. dev / staging / prod) to list what differs
  in the structure, table by table (tables, views, columns with type / NULL / DEFAULT, primary keys, unique constraints,
  indexes, foreign keys, checks; not the data), and get the SQL that brings the target to the source: drops first,
  then new tables, columns, constraints and indexes, foreign keys last. Destructive statements (DROP TABLE / COLUMN,
  narrowing type changes) are marked `-- DESTRUCTIVE` and left out unless *Include destructive changes* is ticked;
  on SQLite, what ALTER can't do is listed as "needs a table rebuild". Copy it, save it or open it in a console on the
  target: nothing runs by itself.
- **Command palette** (`Ctrl+K` / `Ctrl+P`): fuzzy search over tables of every connected database, open tabs,
  connections and actions.
- **Auto-update**: signed updates from GitHub releases (see [CI/CD](#cicd)).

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

UI only in a browser (mocked backend with demo data, no DB needed): `npm run dev` then http://localhost:1420

Tests:

```bash
npm test                      # frontend (Vitest)
cd src-tauri && cargo test    # backend
```

Postgres tests (DDL view, dumps restored into an empty database, results past the row cap, editable results, schema
compare round trip) also run against a real server when `RUSTGRIP_TEST_PG` names one, e.g.
`RUSTGRIP_TEST_PG=127.0.0.1:5432` (user `postgres`, password in `RUSTGRIP_TEST_PG_PASSWORD`). They create and drop
the schemas `rustgrip_test`, `rustgrip_edit_test`, `rustgrip_cmp_a`, `rustgrip_cmp_b` and the databases
`rustgrip_dump_src`, `rustgrip_dump_target`. The mutual TLS test needs a server set up for it: see
`postgres_client_certificates` in `src-tauri/src/pg_live_tests.rs` (`RUSTGRIP_TEST_PG_MTLS`, `RUSTGRIP_TEST_PG_MTLS_CERTS`).

MySQL / MariaDB tests (results past the row cap, DDL view, dump and restore with views, triggers and generated
columns, editable results, schema compare round trip) run on each server named by `RUSTGRIP_TEST_MYSQL` and
`RUSTGRIP_TEST_MARIADB`, e.g. `RUSTGRIP_TEST_MYSQL=127.0.0.1:3306` (user `root`, password in
`RUSTGRIP_TEST_MYSQL_PASSWORD` / `RUSTGRIP_TEST_MARIADB_PASSWORD`). They create and drop the databases
`rustgrip_test`, `rustgrip_edit_test`, `rustgrip_cmp_a` and `rustgrip_cmp_b`. The mutual TLS test also needs
`RUSTGRIP_TEST_MY_MTLS_CERTS`: see `mysql_client_certificates` in `src-tauri/src/my_live_tests.rs`.

SQLite over SSH tests (`src-tauri/src/sqlite_ssh_live_tests.rs`: connection checks and their messages, missing or
too old `sqlite3`, missing / read-only files and folders, hostile paths, every value type byte for byte against local
SQLite, empty results' columns, scripts failing midway, console state, data editor quoting, rebuilds, exports, dumps,
CSV import, Stop, reconnection, paging, busy timeout and WAL) run when `RUSTGRIP_TEST_SQLITE_SSH` names an SSH server
with `sh` and `sqlite3`, e.g. `RUSTGRIP_TEST_SQLITE_SSH=127.0.0.1:52222`, user in `RUSTGRIP_TEST_SQLITE_SSH_USER`
(default `rg`), password in `RUSTGRIP_TEST_SQLITE_SSH_PASSWORD`, and optionally a private key the server accepts in
`RUSTGRIP_TEST_SQLITE_SSH_KEY`. Each test works in its own folder under `~/rgtest/` and removes it. A container that
fits (add your public key to `/home/rg/.ssh/authorized_keys` for the key test):

```dockerfile
FROM alpine:3.20
RUN apk add --no-cache openssh sqlite && ssh-keygen -A \
 && adduser -D -s /bin/sh rg && echo 'rg:rgpass' | chpasswd \
 && sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config
CMD ["/usr/sbin/sshd", "-D", "-e"]
```

```bash
docker build -t rg-sqlssh . && docker run -d --name rg-sqlssh -p 127.0.0.1:52222:22 rg-sqlssh
```

## CI/CD

- **CI** (`.github/workflows/ci.yml`, every push / PR): TypeScript typecheck, Vitest, build, `npm audit`,
  `cargo fmt`, `clippy -D warnings` and tests on Windows / macOS / Linux, and `cargo-deny`
  (security advisories, licenses, crates.io only).
- **Releases** (`.github/workflows/release.yml`): [release-please](https://github.com/googleapis/release-please)
  keeps a *Release vX.Y.Z* pull request up to date from the conventional commits (`feat:` → minor, `fix:` → patch,
  `feat!:` → major) with the changelog and the version bumped everywhere (package.json, tauri.conf.json, Cargo.toml/lock).
  Merging it publishes the GitHub release and builds the signed Windows / macOS (universal) / Linux installers.
- **Auto-update**: the app checks `latest.json` on the latest GitHub release at startup and every 6 hours, verifies the
  minisign signature against the public key in `tauri.conf.json`, then offers *Install & restart*
  (also `Ctrl+K` → *Check for updates*). The installers are signed with `TAURI_SIGNING_PRIVATE_KEY` and
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, secrets of the `release` environment: only `master` can use it, and each
  release build waits for a maintainer's approval.
- **Dependabot** keeps Cargo, npm and the GitHub Actions up to date (weekly, grouped).

Supply-chain hygiene: every action is pinned to a commit SHA, workflows run with read-only tokens
(only the release job can write), checkouts don't keep credentials, `npm ci --ignore-scripts`,
the Rust cache is only written from `master`, and release builds don't use caches.

## Architecture

```
src-tauri/src/
  lib.rs      Tauri commands + state (sessions, store)
  config.rs   saved connections and folders (JSON) + keychain secrets + known_hosts
  ui_state.rs consoles, history, favorites and preferences on disk (ui-state.json)
  db.rs       sessions per backend, script execution, value → JSON conversion, introspection,
              data edits, cancellation
  paging.rs   console results past the row cap: the paused row stream and its pages
  result_source.rs  which table a console result comes from (to edit it in place)
  transfer.rs export (CSV / JSON / SQL), schema dumps, CSV import
  ddl.rs      creation SQL of a table / view (DDL view, Postgres dump structure)
  rebuild.rs  SQLite table rebuild (CREATE TABLE parser, 12-step procedure)
  snapshot.rs whole-schema structure in a few catalog queries (schema compare)
  pgdump.rs   Postgres schema dumps: types, functions, views, triggers, dependency order
  tunnel.rs   SSH connections (russh) and local port forwarding (direct-tcpip)
  sqlite_ssh.rs  SQLite over SSH: the remote sqlite3 processes (console / app), Stop, reconnection,
              result paging, editable results (schema replayed in a local in-memory SQLite)
  sqlite_cli.rs  its protocol with sqlite3: launcher, statement framing, `.mode quote` parsing,
              SQL literals and inlined parameters, error messages
  docker.rs   container detection (bollard)
src/
  App.tsx                 global state, consoles, shortcuts
  components/Sidebar      connection folders + schema tree
  components/Workspace    tabs, toolbar, editor/results split
  components/SqlEditor    Monaco (one model per console)
  components/ResultGrid   virtualized grid
  components/TableView    data editor (pages, filter, cell edits); DdlView: the DDL tab
  components/StructureEditor, RelationDialog, TableOps   columns, relations, indexes, tables
  components/ErDiagram    ER diagram
  components/QueryBuilder visual query builder (canvas, columns, conditions)
  schemaDiff.ts           schema compare: diff of two snapshots + migration script (SchemaCompare: picker and tab)
  components/CommandPalette, HistoryPanel, FavoritesPanel, ImportDialog, UpdateBanner
  components/ErrorBoundary   an error in a tab shows in that tab instead of blanking the window
  ddl.ts                  ALTER / CREATE TABLE generation per dialect; rebuild.ts: SQLite rebuild preview / apply
  sql.ts                  statement splitting
  sqlContext.ts, sqlCompletion.ts, sqlFunctions.ts   completion: cursor context, suggestions, functions per dialect
  history.ts, favorites.ts, redact.ts   query history, favorite queries, passwords masked before saving
  uiState.ts              the UI's storage loaded from / saved to disk (merged once with an older storage)
  paging.ts, csv.ts       loading more rows of a console result; CSV writing (formula-safe option)
  theme.ts                dark / light / system theme (CSS variables + Monaco theme)
  rowEdits.ts, resultEdit.ts   pending grid edits -> changes; when a console result is editable (ResultEditing)
  queryBuilder.ts         query builder model -> SQL (joins, WHERE / GROUP BY / HAVING)
  i18n.ts, i18n/fr/*.ts   UI language: English text is the key, French dictionaries per area
  dev/tauriMock.ts        mocked backend for `npm run dev` (demo shop schema, used for the screenshots)
  monaco.ts / monaco-core.ts   minimal Monaco (SQL only) + autocompletion
```

## Roadmap

- [x] Query cancellation (`KILL QUERY` / `pg_cancel_backend` / `sqlite3_interrupt`)
- [x] Create / rename / empty / drop tables
- [x] ER diagram, indexes, foreign keys
- [x] CSV / JSON / SQL export to file, schema dumps, CSV import
- [x] Query history
- [x] Connection folders, English / French UI
- [x] Favorite queries
- [x] DDL view
- [x] SQLite table rebuild (FK on existing columns, type / NULL / DEFAULT changes)
- [x] Postgres dump with structure: types, domains, functions, views, triggers, partitions, extensions
- [x] TLS modes with certificate verification, custom CA
- [x] SSH agent / ProxyJump
- [x] TLS client certificates
- [x] Pagination of large results (server-side cursor) instead of the 10k cap
- [x] SQLite over SSH (the server's `sqlite3`, no copy)
- [ ] Redis, MongoDB, ClickHouse

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md).

## Security

See [SECURITY.md](SECURITY.md) to report a vulnerability privately.

## License

Licensed under either of [Apache License 2.0](LICENSE-APACHE) or [MIT](LICENSE-MIT), at your option.

### Logos

Database marks are shown only to identify the database a connection uses, following each project's rules:

- **PostgreSQL**: the [official three-color logo](https://wiki.postgresql.org/wiki/Logo), unmodified. Postgres,
  PostgreSQL and the Slonik Logo are trademarks or registered trademarks of the PostgreSQL Community
  Association of Canada.
- **MariaDB**: the symbol of its [official logo](https://mariadb.com/about-us/logos/), in its own white (black on the light theme). MariaDB
  is a trademark of MariaDB plc.
- **SQLite**: the feather from [Simple Icons](https://simpleicons.org) (CC0).
- **MySQL** and **Docker**: neutral icons. Oracle reserves the MySQL logo to companies with a written agreement,
  and Docker's whale needs Docker's authorization; MySQL is a trademark of Oracle, Docker of Docker, Inc.
