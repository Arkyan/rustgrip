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
- **Redis** (and Valkey): host / port, optional ACL user, password in the keychain, database number, the same TLS
  modes, CA and client certificates as the SQL databases (no "if available" mode: a Redis port is plain or TLS), SSH
  tunnel and jump host, Docker detection. The connection tree lists the databases with their key counts. Tested
  with Redis 7.4 and Valkey 8.1.
  - **Key browser** (a tab per database): filter by text or glob pattern and by type; keys are read with `SCAN`, a
    thousand at a time with *Load more* (never `KEYS`), grouped by `:` in folders with the count of loaded keys, each
    with its type, TTL and memory size (`MEMORY USAGE` when the server allows it). Virtualized, so large key spaces
    stay smooth.
  - **Key view**: type, TTL, size, encoding and memory, then the value page by page: strings as text, pretty JSON or
    hex dump; hashes (`HSCAN`, with a field filter), lists (`LRANGE`), sets (`SSCAN`), sorted sets with their scores
    (`ZRANGE`), streams (`XRANGE`). Keys and values are carried byte for byte: binary data shows escaped
    (`\x00`, like redis-cli) or in hex, and stays read-only.
  - **Editing**: set a string (in the JSON-aware value editor), set / delete hash fields, set / push / remove list
    elements, add / remove set members, add / remove sorted set members and change scores, add / delete stream
    entries, set or remove the TTL, rename (refused when the new name exists), delete (after a confirmation),
    create a key of any type with its first value and an optional TTL. Each edit checks first that the key still
    has the type (and the list element the value) that was shown, in a `WATCH` / `MULTI` transaction, so a
    concurrent change makes it fail instead of writing over it.
  - **Console**: one command per line with redis-cli quoting, highlighting, completion of command names with their
    syntax, `Ctrl+Enter` runs the line under the cursor (or the selection), `Ctrl+Shift+Enter` every line. Replies
    read like redis-cli (nil, integers, nested arrays, RESP3 maps, binary strings escaped, errors in red) with their
    timing. The console has its own connection, so `SELECT`, `CLIENT SETNAME` and `MULTI` ... `EXEC` carry from
    one run to the next. `SUBSCRIBE`, `MONITOR` and blocking commands without a timeout are refused (they'd never
    return); `FLUSHALL`, `FLUSHDB`, `SHUTDOWN`, `DEBUG`, `CONFIG SET` / `REWRITE`, `SCRIPT` / `FUNCTION FLUSH`,
    cluster changes and the like ask first; `KEYS` warns that it blocks the server and points to the key browser.
    *Stop* drops the connection (it reconnects on the next command). Commands go to the query history with their
    secrets masked (`AUTH`, `HELLO ... AUTH`, `CONFIG SET requirepass` / `masterauth`, `ACL SETUSER >password`,
    `MIGRATE ... AUTH` / `AUTH2`).
  - SQL-only features (SQL consoles, tables, ER diagram, query builder, schema compare, dumps, CSV import / export,
    DDL view) aren't offered on Redis connections.
  - Not supported yet: Redis Cluster and Sentinel, Pub/Sub and `MONITOR`, a Lua script editor, import / export /
    dumps of keys, consumer group management, module types (RedisJSON, RediSearch...: listed with their type name,
    readable in the console).
- **MongoDB**: host / port or a `mongodb://` / `mongodb+srv://` connection string (replica sets, options; a pasted
  password is moved to the keychain and taken out of the saved string), optional user, auth database (`authSource`),
  default database, the same TLS modes, CA and client certificates as the other databases, SSH tunnel and jump host,
  Docker detection (`MONGO_INITDB_ROOT_USERNAME` / `_PASSWORD`). *Test* shows the server version. Tested with
  MongoDB 8.3.
  - **Tree**: databases, then collections and views with their estimated document counts, then each collection's
    indexes.
  - **Collection tab**: filter, sort and projection in mongosh syntax (`{ status: 'paid', total: { $gt: 100 } }`,
    unquoted keys, `ObjectId('…')`, `ISODate('…')`), 50 documents at a time with *Load more*, shown as a grid of the
    top-level fields, as expandable trees or as Extended JSON; *Count* runs `countDocuments`. Insert, edit (in a JSON
    editor) and delete (after a confirmation) by `_id`. A save replaces the document only if it is still the one that
    was read (same fields, order and values): a change made meanwhile makes it fail with *changed meanwhile* and a
    *Reload* button instead of writing over it. Indexes are listed, created and dropped from the tab.
  - **BSON types survive the round trip**: documents travel as Extended JSON v2 (relaxed, except that 64-bit integers
    keep `$numberLong` and doubles always show a decimal point), read in order, so ObjectIds, dates (any year),
    Decimal128, Int32 / Int64 / Double, binary and UUIDs, regular expressions, timestamps, MinKey / MaxKey, code,
    symbols, DBPointers and `undefined` are saved back exactly as they were.
  - **Console**: mongosh-like statements, read by a parser (not evaluated as JavaScript): `db.coll.find(…)` with
    `.sort()`, `.limit()`, `.skip()`, `.projection()`..., `findOne`, `aggregate`, `countDocuments`, `distinct`,
    `insertOne` / `Many`, `updateOne` / `Many`, `replaceOne`, `deleteOne` / `Many`, the `findOneAnd…` methods,
    `createIndex`, `dropIndex`, `getIndexes`, `db.runCommand(…)` / `adminCommand`, `show dbs`, `show collections`,
    `use <db>`. Arguments accept relaxed JSON (unquoted keys, single quotes, trailing commas, comments, regex literals)
    and the shell's constructors (`ObjectId`, `ISODate`, `NumberLong`, `NumberDecimal`, `UUID`, `Timestamp`...).
    Results show with their timing, documents as trees 50 at a time; syntax errors point at their line and column.
    `drop`, `dropDatabase`, `deleteMany({})`, `updateMany({}, …)` and dangerous server commands (`shutdown`,
    `dropUser`, `replSetReconfig`...) ask first; `watch()` is refused. *Stop* kills the running operation on the
    server (`killOp`). Statements go to the query history with passwords masked (`pwd`, `db.auth`, connection strings).
  - Through an SSH tunnel, RustGrip talks to one server with `directConnection` (the host given, or the first host of
    the connection string); `mongodb+srv://` strings can't be tunneled.
  - SQL-only features aren't offered on MongoDB connections.
  - Out of scope: a real JavaScript shell (variables, loops, functions), a visual aggregation builder, dumps / import /
    export, sharding and cluster administration, GridFS browsing, change streams.
- **Docker detection**: lists running MySQL/MariaDB/Postgres/Redis/MongoDB containers and pre-fills port, user, password and database from their env vars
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

Redis tests (`src-tauri/src/redis_live_tests.rs`: databases, SCAN pages, reading each type by pages, every edit,
binary values byte for byte, the console's session, refusals and confirmations, Stop) run when `RUSTGRIP_TEST_REDIS`
names a server without a password, e.g. `RUSTGRIP_TEST_REDIS=127.0.0.1:6379`. They only touch keys under
`rustgrip_test:` in databases 0 and 15, and delete them. The TLS test (modes, CA, wrong password, client
certificates) needs a TLS-only server with a password: `RUSTGRIP_TEST_REDIS_TLS=127.0.0.1:6380`,
`RUSTGRIP_TEST_REDIS_TLS_PASSWORD` and `RUSTGRIP_TEST_REDIS_CA` (the CA file; a `client.crt` / `client.key` signed by
it, and optionally a `rogue.crt` / `rogue.key` signed by another CA, are used from the same folder for the client
certificate checks).

MongoDB tests (`src-tauri/src/mongo_live_tests.rs`: databases, collections, pages, every BSON type round trip, the
*changed meanwhile* guard, the console's statements, confirmations and refusals, Stop, connection strings and
credentials) run when `RUSTGRIP_TEST_MONGO` names a server, e.g. `RUSTGRIP_TEST_MONGO=127.0.0.1:27017`, with
`RUSTGRIP_TEST_MONGO_USER` / `RUSTGRIP_TEST_MONGO_PASSWORD` when it requires authentication (root user, auth database
`admin`). They only touch the database `rustgrip_test`, and drop the collections they create. The TLS test (modes, CA, client certificates)
needs a server started with `--tlsMode requireTLS` and `--tlsAllowConnectionsWithoutCertificates`:
`RUSTGRIP_TEST_MONGO_TLS=127.0.0.1:27018` and `RUSTGRIP_TEST_MONGO_CA` (the CA file; a `client.crt` / `client.key`
signed by it, and optionally a `rogue.crt` / `rogue.key` signed by another CA, are used from the same folder).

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
  tunnel.rs   SSH local port forwarding (russh, direct-tcpip)
  docker.rs   container detection (bollard)
  redis_db.rs Redis sessions: connection (TLS, tunnel), SCAN, reads by page, guarded edits, the console
  redis_cmd.rs  Redis console lines (redis-cli quoting), refused / confirmed commands, replies for the UI
  tls.rs      rustls / ring client setup shared by Redis and MongoDB (modes, CA, client certificates)
  mongo_db.rs MongoDB sessions (official driver): connection, browsing, find pages, guarded edits, console, Stop
  mongo_shell.rs  mongosh-like statements and relaxed JSON parser, Extended JSON writer, confirmations
  mongo_bridge.rs in-process SOCKS5 proxy that does the TLS (tls.rs) and the SSH routing for the driver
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
  components/RedisBrowser, RedisKeyView, RedisConsole   Redis key browser, key view and edits, console
  redis.ts                Redis API, byte-safe values (text or base64), formatting, key tree by ":"
  redisCommands.ts, redisConsole.ts   Redis command table (completion), line splitting; console log
  components/MongoCollection, MongoConsole, MongoValue   MongoDB collection tab, console, values / trees / editor
  mongo.ts                MongoDB API, ordered Extended JSON reading, mongosh-style display, statement splitting
  dev/tauriMock.ts        mocked backend for `npm run dev` (demo shop schema, used for the screenshots;
                          dev/redisMock.ts: a demo Redis; dev/mongoMock.ts: a demo MongoDB)
  monaco.ts / monaco-core.ts   minimal Monaco (SQL, Redis, MongoDB) + autocompletion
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
- [x] Redis (key browser, editing, console)
- [x] MongoDB (collections, guarded document edits, console)
- [ ] ClickHouse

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
- **Redis**: a neutral icon. Redis Ltd.'s [trademark policy](https://redis.io/legal/trademark-policy/) lets open
  source clients use the Redis name without a separate license; it doesn't explicitly approve its logos for that use
  and asks not to imitate its visual identity, so RustGrip shows the name only.
  RustGrip is not endorsed by or affiliated with Redis Ltd.; it is tested with Redis® 7.4.
  Redis is a registered trademark of Redis Ltd. Any rights therein are reserved to Redis Ltd.
- **MongoDB**: a neutral icon (braces, not the leaf). MongoDB, Inc.'s
  [trademark standards](https://www.mongodb.com/legal/trademark-usage-guidelines) say "You may use the MongoDB
  trademarks only to identify and distinguish MongoDB products and services", that you may not "edit, change,
  distort, recolor, or reconfigure our marks (including our leaf logo)", and that describing "services for MongoDB" is
  fine "as long as it's true". They don't say whether a client may show the leaf to label its connections, and point
  to trademark@mongodb.com for uses they don't cover, so RustGrip uses the name only. RustGrip is not endorsed by or
  affiliated with MongoDB, Inc. MongoDB® is a registered trademark of MongoDB, Inc.
- **MySQL** and **Docker**: neutral icons. Oracle reserves the MySQL logo to companies with a written agreement,
  and Docker's whale needs Docker's authorization; MySQL is a trademark of Oracle, Docker of Docker, Inc.
