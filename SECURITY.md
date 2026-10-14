# Security policy

Rustgrip handles database credentials, SSH keys and production data, so security reports are taken seriously.

## Reporting a vulnerability

**Please do not open a public issue.** Use GitHub's private reporting instead:
**Security** tab → **Report a vulnerability**. You'll get an answer within a few days.

Include what you can: affected version, steps to reproduce, impact.

## Supported versions

Only the latest release receives security fixes.

## How Rustgrip handles secrets

- Database passwords and SSH passwords / key passphrases are stored in the OS keychain
  (Windows Credential Manager, macOS Keychain, Secret Service on Linux), never in the
  connections file.
- `connections.json` (in the app config directory) holds only non-secret settings and the
  SSH host key fingerprints (trust on first use; a changed key blocks the connection).
- Cell edits and inserts are sent as bound parameters, never concatenated into SQL.
- The WHERE filter and the SQL console execute what you type, by design: only connect with
  an account whose privileges match what you intend to do.
