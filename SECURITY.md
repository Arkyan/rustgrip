# Security policy

RustGrip handles database credentials, SSH keys and production data, so security reports are taken seriously.

## Reporting a vulnerability

**Please do not open a public issue.** Use GitHub's private reporting instead:
**Security** tab → **Report a vulnerability**. You'll get an answer within a few days.

Include what you can: affected version, steps to reproduce, impact.

## Supported versions

Only the latest release receives security fixes.

## How RustGrip handles secrets

- Database passwords and SSH passwords / key passphrases are stored in the OS keychain
  (Windows Credential Manager, macOS Keychain, Secret Service on Linux), never in the
  connections file.
  The jump host's password / passphrase too. With SSH agent authentication, the private keys
  stay in the agent: RustGrip only asks it to sign.
- `connections.json` (in the app config directory) holds only non-secret settings and the
  SSH host key fingerprints (trust on first use; a changed key blocks the connection). A jump
  host's key is checked the same way, and the server behind it is remembered per jump host.
- The query history (local storage of the WebView) never keeps passwords written in SQL:
  `CREATE USER / ALTER USER ... IDENTIFIED BY`, `SET PASSWORD`, `GRANT ... IDENTIFIED BY`,
  Postgres `CREATE / ALTER ROLE | USER ... PASSWORD`, user mappings and `CREATE SERVER` options,
  replication credentials and `password=` in a subscription's connection string are stored as
  `'***'`. Redis console commands are masked too: the password of `AUTH`, `HELLO ... AUTH`,
  `MIGRATE ... AUTH` / `AUTH2`, the values of `CONFIG SET requirepass` / `masterauth`, and the
  `>password` / `#hash` rules of `ACL SETUSER` become `***`. The console keeps the text you typed;
  running such a query again from the history needs the password retyped.
- Redis: TLS has no "if available" mode (a Redis port speaks plain text or TLS, nothing is
  negotiated), so a connection is either unencrypted or uses one of the required modes. The
  key browser edits keys inside `WATCH` / `MULTI` after checking their type, so it never writes
  over a key another client changed meanwhile; the console refuses commands that would never
  return and asks before those that delete data in bulk or change the server.
- Cell edits and inserts are sent as bound parameters, never concatenated into SQL.
- The WHERE filter and the SQL console execute what you type, by design: only connect with
  an account whose privileges match what you intend to do. Values the app writes into SQL
  itself (foreign key navigation, the query builder) are escaped per dialect.
- TLS: each connection picks a mode. The default, *if available*, encrypts without checking
  the server's certificate (like libpq and the MySQL client); it doesn't stop a man in the
  middle, and the connection dialog says so for remote hosts. Use *verify certificate*
  (optionally with your own CA file), or an SSH tunnel, for servers reached over a network.
  A client certificate and key are kept as file paths in `connections.json` (never their
  contents) and read only when connecting; the key must be unencrypted, so protect that file.
  The backend accepts only files picked in its file dialog (or already used by a saved connection),
  for the CA file and SSH keys as well; an SSH key may also be typed when it's in `~/.ssh`.
- File access: the WebView can't name files itself. Open / save dialogs are shown by the
  backend, and the file commands (export, dumps, CSV import, opening a `.sql` file) only
  read or write paths the user picked there.
- The WebView runs under a strict Content Security Policy (no remote scripts, no inline
  scripts, no plugins or frames) with only the Tauri permissions it uses.
- Dependencies are checked in CI: `npm audit` and `cargo-deny` (RustSec advisories, licenses,
  crates.io only).
