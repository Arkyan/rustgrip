//! Transactions of the console session: their state, read from the server, the console's
//! Manual mode, Commit / Rollback, and grid edits saved inside an open transaction.
//!
//! **The state** comes from the server, not from parsing the SQL, so a `BEGIN` or `COMMIT` typed
//! by hand, an error that aborts a Postgres transaction, a deadlock that rolls one back or a
//! cancelled query are all seen:
//! - Postgres: `pg_stat_activity.state` of the console's backend, read on the pool (`idle in
//!   transaction`, `idle in transaction (aborted)`). The backend reports it before it says it's
//!   ready for the next query, so it is current once the console's query returned. sqlx keeps
//!   the protocol's transaction status (ReadyForQuery) to itself, and
//!   `pg_current_xact_id_if_assigned()` misses read-only transactions. When the activity isn't
//!   tracked (`track_activities = off`), the console asks itself: `now() <> statement_timestamp()`,
//!   sent as a simple query, holds only inside a transaction block, as outside one the query starts
//!   its own transaction with the statement (not with the extended protocol, whose transaction
//!   starts at Parse, before the statement); an aborted transaction refuses it (25P02).
//! - MariaDB: `@@in_transaction`, on the console connection.
//! - MySQL (which has no `@@in_transaction`, in any version): the console thread's current
//!   transaction event in `performance_schema` (`events_transactions_current`, MySQL 8 default),
//!   read on the pool. When the performance schema is off, that event isn't recorded or the user
//!   can't read it (MySQL 5.7, restricted users), the session's own record stands in: while
//!   Manual mode keeps `autocommit` off, each statement opens a transaction, so one is taken to be
//!   open until Commit / Rollback; otherwise the state is unknown.
//! - SQLite: `sqlite3_get_autocommit` of the console connection.
//! - SQLite over SSH: see `Remote::console_in_transaction`.
//!
//! **Manual mode** opens a transaction before the console's statements when none is open:
//! - Postgres and SQLite: `BEGIN` (unless the script starts with a transaction statement, or one
//!   that can't run in a transaction such as `VACUUM`, `CREATE INDEX CONCURRENTLY` or `ATTACH`:
//!   see `opens_no_transaction`). A `COMMIT` typed in a script ends the transaction: the
//!   statements after it in the same run aren't in one.
//! - MySQL and MariaDB: `SET autocommit = 0`, rather than `START TRANSACTION`: the server then
//!   opens a new transaction by itself after any `COMMIT`, `ROLLBACK` or statement that commits
//!   implicitly (DDL), including in the middle of a script, so nothing escapes the mode; and it
//!   never commits an open transaction, as `START TRANSACTION` would. Commit / Rollback set
//!   `autocommit` back to 1 (the next Manual run turns it off again); back in Auto mode, so does
//!   the next run once no transaction is open (setting it would commit one).
//!
//! The console session is shared by the consoles of a connection: so is its transaction.

use std::sync::Mutex as SyncMutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use sqlx::{AssertSqlSafe, Executor, Row};

use super::{Backend, ConsoleHandle, ScriptResult, Session, TableChanges};
use crate::error::{Error, Result};

/// How long reading the state waits for the console connection (a query of another console).
const WAIT: Duration = Duration::from_secs(2);
const SAVEPOINT: &str = "rustgrip_edit";

/// Whether the console session is inside a transaction.
#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TxState {
    pub open: bool,
    /// Postgres: an error aborted it; only a rollback ends it.
    pub aborted: bool,
}

const CLOSED: TxState = TxState { open: false, aborted: false };
const OPEN: TxState = TxState { open: true, aborted: false };

/// A console run, with the transaction state after it (None: unknown).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Executed {
    #[serde(flatten)]
    pub result: ScriptResult,
    pub tx: Option<TxState>,
}

/// What a session remembers about its transactions.
#[derive(Default)]
pub struct TxSlot {
    /// MySQL: Manual mode set `autocommit = 0` (Auto mode sets it back).
    autocommit_off: AtomicBool,
    /// The last state read.
    last: SyncMutex<Option<TxState>>,
    /// Tests: the server can't say (MySQL without performance_schema, a Postgres console busy
    /// past the wait).
    #[cfg(test)]
    pub(crate) blind: AtomicBool,
}

/// MySQL's state when the server can't say: while Manual mode keeps `autocommit` off, every
/// statement opens a transaction (kept until Commit / Rollback, which turn `autocommit` on
/// again), so one is taken to be open; otherwise unknown.
pub(crate) fn assumed(read: Option<TxState>, autocommit_off: bool) -> Option<TxState> {
    read.or(autocommit_off.then_some(OPEN))
}

/// Where grid edits of a console result are saved.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum EditTx {
    /// In the open transaction.
    Inside,
    /// On their own, on the pool (Auto mode, no transaction or unknown).
    OnPool,
    /// In a transaction opened for them (Manual mode); `known_closed`: none was open.
    Open { known_closed: bool },
}

pub(crate) fn edit_tx(state: Option<TxState>, manual: bool) -> Result<EditTx> {
    Ok(match state {
        Some(s) if s.aborted => {
            return Err(Error::msg(
                "The console's transaction failed (an error aborted it): roll it back before saving",
            ));
        }
        Some(s) if s.open => EditTx::Inside,
        _ if !manual => EditTx::OnPool,
        s => EditTx::Open { known_closed: s.is_some() },
    })
}

/// The first words of a script, upper case: blanks and comments are skipped (before and between
/// the words), and so is a parenthesized option list (`REINDEX (VERBOSE) ...`). Stops at the first
/// thing that isn't a word (a quoted name, `;`), or after `n` words. Also returns what's left.
pub(crate) fn leading_words(sql: &str, n: usize) -> (Vec<String>, &str) {
    let mut s = sql;
    let mut words = Vec::new();
    while words.len() < n {
        s = s.trim_start();
        if let Some(rest) = s.strip_prefix("--") {
            s = rest.find('\n').map_or("", |i| &rest[i..]);
        } else if let Some(rest) = s.strip_prefix("/*") {
            s = rest.find("*/").map_or("", |i| &rest[i + 2..]);
        } else if let Some(rest) = s.strip_prefix('(').filter(|_| !words.is_empty()) {
            s = rest.find(')').map_or("", |i| &rest[i + 1..]);
        } else {
            let len = s.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(s.len());
            if len == 0 {
                break;
            }
            words.push(s[..len].to_ascii_uppercase());
            s = &s[len..];
        }
    }
    (words, s)
}

/// Manual mode leaves the script alone: its first statement handles the transaction itself, or
/// can't run in one (Postgres refuses it in a transaction block, SQLite inside a transaction).
/// The dialects' statements don't overlap, so one list serves both. `CALL` stays in the
/// transaction: a procedure that commits fails there ("invalid transaction termination") and
/// nothing is committed, whereas left alone, any other procedure would commit at once, unseen.
pub(crate) fn opens_no_transaction(sql: &str) -> bool {
    let (w, rest) = leading_words(sql, 5);
    let at = |i: usize| w.get(i).map_or("", String::as_str);
    match at(0) {
        // Nothing to run (only blanks and comments).
        "" => rest.is_empty(),
        // Transaction statements; VACUUM (both); SQLite's ATTACH / DETACH.
        "BEGIN" | "START" | "COMMIT" | "END" | "ROLLBACK" | "ABORT" | "VACUUM" | "ATTACH" | "DETACH" => true,
        // Postgres from here on.
        "CREATE" | "DROP" => match at(1) {
            "DATABASE" | "TABLESPACE" | "SUBSCRIPTION" => true,
            "INDEX" => at(2) == "CONCURRENTLY",
            "UNIQUE" => at(2) == "INDEX" && at(3) == "CONCURRENTLY",
            _ => false,
        },
        "ALTER" => at(1) == "SYSTEM",
        // REINDEX [(options)] {INDEX | TABLE | SCHEMA | DATABASE | SYSTEM} [CONCURRENTLY] name
        "REINDEX" => matches!(at(1), "SCHEMA" | "DATABASE" | "SYSTEM") || at(2) == "CONCURRENTLY",
        // CLUSTER without a table goes through every table, one transaction each.
        "CLUSTER" => w.len() == 1 || (at(1) == "VERBOSE" && w.len() == 2),
        _ => false,
    }
}

/// SQLite's error for a `BEGIN` inside a transaction.
fn already_open(e: &str) -> bool {
    e.contains("within a transaction")
}

impl Session {
    /// The console session's transaction state, read from the server. None: unknown (a result is
    /// paused on the connection, another console's query holds it, or the server can't say).
    pub async fn tx_state(&self) -> Option<TxState> {
        if self.cursors.is_paused() {
            return None;
        }
        let mut state = self.read_tx_state().await;
        if matches!(self.backend, Backend::MySql { .. }) {
            state = assumed(state, self.tx.autocommit_off.load(Ordering::SeqCst));
        }
        if let Some(s) = state {
            self.remember(s).await;
        }
        state
    }

    /// The state as the server tells it.
    async fn read_tx_state(&self) -> Option<TxState> {
        #[cfg(test)]
        if self.tx.blind.load(Ordering::SeqCst) {
            return None;
        }
        match &self.backend {
            Backend::Postgres { pool, console } => {
                let ConsoleHandle::Postgres(pid) = self.console_handle else { return None };
                let activity: Option<Option<String>> =
                    sqlx::query_scalar("SELECT state FROM pg_stat_activity WHERE pid = $1")
                        .bind(pid)
                        .fetch_optional(pool)
                        .await
                        .ok()?;
                match activity.flatten().as_deref() {
                    Some("idle") => Some(CLOSED),
                    Some("idle in transaction") => Some(OPEN),
                    Some("idle in transaction (aborted)") => Some(TxState { open: true, aborted: true }),
                    // Not tracked, or busy (another console's query): ask the console itself.
                    _ => {
                        let mut c = tokio::time::timeout(WAIT, console.lock()).await.ok()?;
                        // A simple query (one message): outside a transaction block, the one it
                        // starts begins with the statement. (With the extended protocol, as
                        // `sqlx::query` sends it, it begins at Parse, before the statement.)
                        let in_block = c.fetch_one(sqlx::raw_sql("SELECT now() <> statement_timestamp()")).await;
                        match in_block.and_then(|row| row.try_get::<bool, _>(0)) {
                            Ok(open) => Some(TxState { open, aborted: false }),
                            // 25P02 in_failed_sql_transaction
                            Err(sqlx::Error::Database(e)) if e.code().as_deref() == Some("25P02") => {
                                Some(TxState { open: true, aborted: true })
                            }
                            Err(_) => None,
                        }
                    }
                }
            }
            Backend::MySql { pool, console } if self.version.contains("MariaDB") => {
                let _ = pool;
                let mut c = tokio::time::timeout(WAIT, console.lock()).await.ok()?;
                let open: i64 =
                    sqlx::query_scalar("SELECT CAST(@@in_transaction AS SIGNED)").fetch_one(&mut *c).await.ok()?;
                Some(TxState { open: open != 0, aborted: false })
            }
            Backend::MySql { pool, .. } => {
                let ConsoleHandle::MySql(id) = self.console_handle else { return None };
                let row: (i64, Option<String>, Option<String>, Option<String>) = sqlx::query_as(
                    "SELECT @@performance_schema, \
                       (SELECT ENABLED FROM performance_schema.setup_consumers WHERE NAME = 'events_transactions_current'), \
                       (SELECT ENABLED FROM performance_schema.setup_instruments WHERE NAME = 'transaction'), \
                       (SELECT t.STATE FROM performance_schema.events_transactions_current t \
                          JOIN performance_schema.threads th ON th.THREAD_ID = t.THREAD_ID \
                          WHERE th.PROCESSLIST_ID = ?)",
                )
                .bind(id)
                .fetch_one(pool)
                .await
                .ok()?;
                match row {
                    (1, Some(c), Some(i), state) if c == "YES" && i == "YES" => {
                        Some(TxState { open: state.as_deref() == Some("ACTIVE"), aborted: false })
                    }
                    _ => None,
                }
            }
            Backend::Sqlite { console, .. } => {
                let ConsoleHandle::Sqlite(raw) = self.console_handle else { return None };
                // Holding the connection: nothing runs on it meanwhile.
                let _c = tokio::time::timeout(WAIT, console.lock()).await.ok()?;
                // SAFETY: the pointer belongs to the console connection, which lives as long as
                // `self`, and is idle while its lock is held.
                let auto = unsafe { libsqlite3_sys::sqlite3_get_autocommit(raw as *mut libsqlite3_sys::sqlite3) };
                Some(TxState { open: auto == 0, aborted: false })
            }
            Backend::SqliteSsh(remote) => {
                remote.console_in_transaction().await.map(|open| TxState { open, aborted: false })
            }
        }
    }

    /// Keeps the state read; when a transaction ended, Postgres' `search_path`, set inside it,
    /// may have been rolled back with it: the next query sets it again.
    async fn remember(&self, state: TxState) {
        let was_open = self.tx.last.lock().unwrap_or_else(|e| e.into_inner()).replace(state).is_some_and(|s| s.open);
        if was_open && !state.open && matches!(self.backend, Backend::Postgres { .. }) {
            *self.current_ns.lock().await = None;
        }
    }

    /// Runs a console script (see `execute`); in Manual mode, inside a transaction.
    pub async fn execute_in(
        &self,
        sql: String,
        bound: Option<Vec<super::params::BoundStatement>>,
        namespace: Option<String>,
        manual: bool,
    ) -> Executed {
        let fail = |e: String| Executed {
            result: ScriptResult { results: vec![], error: Some(e), elapsed_ms: 0.0 },
            tx: None,
        };
        // Like `execute`: a result left open holds the connection. The schema is set before
        // BEGIN, so a rollback doesn't undo it.
        {
            let _waiting = self.cursors.wait();
            if let Err(e) = self.cursors.release_for_query().await {
                return fail(e);
            }
        }
        if let Err(e) = self.use_namespace(namespace.clone()).await {
            return fail(e.to_string());
        }
        let began = if manual { self.begin_manual(&sql).await } else { self.leave_manual().await.map(|()| false) };
        let began = match began {
            Ok(b) => b,
            Err(e) => {
                let tx = self.tx_state().await;
                return Executed { tx, ..fail(e.to_string()) };
            }
        };
        let result = self.execute_with(sql, bound, namespace).await;
        let mut tx = self.tx_state().await;
        // A result paused past the row cap holds the connection: the transaction just opened
        // is still open (nothing failed).
        if tx.is_none() && began && result.error.is_none() {
            tx = Some(OPEN);
        }
        Executed { result, tx }
    }

    /// Manual mode: opens a transaction if none is. True when it opened (or may have opened) one.
    async fn begin_manual(&self, sql: &str) -> Result<bool> {
        match &self.backend {
            Backend::MySql { console, .. } => {
                console.lock().await.execute(sqlx::raw_sql("SET autocommit = 0")).await?;
                self.tx.autocommit_off.store(true, Ordering::SeqCst);
                Ok(true)
            }
            _ if opens_no_transaction(sql) => Ok(false),
            _ => self.begin().await.map(|()| true),
        }
    }

    /// `BEGIN` on the console connection (Postgres, SQLite), unless a transaction is open already.
    async fn begin(&self) -> Result<()> {
        match &self.backend {
            Backend::MySql { console, .. } => {
                console.lock().await.execute(sqlx::raw_sql("START TRANSACTION")).await?;
                Ok(())
            }
            // BEGIN inside a transaction only warns; in an aborted one, it fails as the
            // script would.
            Backend::Postgres { console, .. } => {
                console.lock().await.execute(sqlx::raw_sql("BEGIN")).await?;
                Ok(())
            }
            Backend::Sqlite { console, .. } => match console.lock().await.execute(sqlx::raw_sql("BEGIN")).await {
                Ok(_) => Ok(()),
                Err(e) if already_open(&e.to_string()) => Ok(()),
                Err(e) => Err(e.into()),
            },
            Backend::SqliteSsh(remote) => match remote.console_exec("BEGIN;").await {
                Err(e) if already_open(&e.to_string()) => Ok(()),
                other => other,
            },
        }
    }

    /// Auto mode on MySQL: `autocommit` back to 1 if Manual mode turned it off and no
    /// transaction is open (setting it would commit that one: it stays until Commit / Rollback).
    /// When the server can't say, one is taken to be open (see `assumed`): Commit / Rollback
    /// turn `autocommit` on again.
    async fn leave_manual(&self) -> Result<()> {
        let Backend::MySql { console, .. } = &self.backend else { return Ok(()) };
        if !self.tx.autocommit_off.load(Ordering::SeqCst) || self.tx_state().await != Some(CLOSED) {
            return Ok(());
        }
        Self::autocommit_on(&mut *console.lock().await, &self.tx).await
    }

    /// MySQL: `autocommit` back to 1, outside a transaction (else it would commit it).
    async fn autocommit_on(c: &mut sqlx::MySqlConnection, slot: &TxSlot) -> Result<()> {
        c.execute(sqlx::raw_sql("SET autocommit = 1")).await?;
        slot.autocommit_off.store(false, Ordering::SeqCst);
        Ok(())
    }

    /// Commit (or roll back) the console's transaction. A result paused on the connection is
    /// finished first, as before another query. Committing an aborted Postgres transaction rolls
    /// it back, and says so.
    pub async fn end_transaction(&self, commit: bool) -> Result<Option<TxState>> {
        {
            let _waiting = self.cursors.wait();
            self.cursors.release_for_query().await.map_err(Error::msg)?;
        }
        let before = self.tx_state().await;
        let mut aborted = before.is_some_and(|s| s.aborted);
        let sql = if commit && !aborted { "COMMIT" } else { "ROLLBACK" };
        let done: Result<()> = match &self.backend {
            // Postgres answers COMMIT on an aborted transaction with a ROLLBACK and no error: when
            // the state read above couldn't tell (the console was busy), ask again under the lock
            // the COMMIT runs in. An aborted transaction refuses any statement (25P02).
            Backend::Postgres { console, .. } => {
                let mut c = console.lock().await;
                let probe = if sql == "COMMIT" && before.is_none() {
                    match c.execute(sqlx::raw_sql("SELECT 1")).await {
                        Err(sqlx::Error::Database(e)) if e.code().as_deref() == Some("25P02") => {
                            aborted = true;
                            Ok("ROLLBACK")
                        }
                        Err(e) => Err(Error::from(e)),
                        Ok(_) => Ok(sql),
                    }
                } else {
                    Ok(sql)
                };
                match probe {
                    Ok(sql) => c.execute(sqlx::raw_sql(sql)).await.map(|_| ()).map_err(Error::from),
                    Err(e) => Err(e),
                }
            }
            // Nothing is open after it: `autocommit` goes back on (Manual mode's next run turns it
            // off again), so Auto mode never runs in a transaction it can't see.
            Backend::MySql { console, .. } => {
                let mut c = console.lock().await;
                match c.execute(sqlx::raw_sql(sql)).await {
                    Ok(_) if self.tx.autocommit_off.load(Ordering::SeqCst) => {
                        Self::autocommit_on(&mut c, &self.tx).await
                    }
                    Ok(_) => Ok(()),
                    Err(e) => Err(e.into()),
                }
            }
            Backend::Sqlite { console, .. } => match console.lock().await.execute(sqlx::raw_sql(sql)).await {
                Ok(_) => Ok(()),
                // Nothing was open (it ended meanwhile): nothing to do.
                Err(e) if e.to_string().contains("no transaction is active") => Ok(()),
                Err(e) => Err(e.into()),
            },
            Backend::SqliteSsh(remote) => match remote.console_exec(&format!("{sql};")).await {
                Err(e) if e.to_string().contains("no transaction is active") => Ok(()),
                other => other,
            },
        };
        let state = self.tx_state().await;
        done?;
        if commit && aborted {
            return Err(Error::msg(
                "The transaction had failed (an error aborted it), so it was rolled back: nothing was committed",
            ));
        }
        Ok(state)
    }

    /// Saves grid edits of a console result inside the console's transaction, in a savepoint:
    /// if a row changed meanwhile or a statement fails, the edits are undone and the transaction
    /// goes on. In Manual mode a transaction is opened first if none is; in Auto mode without an
    /// open transaction, the edits are saved on their own, as `apply_changes` does.
    pub async fn apply_in_console(&self, ns: &str, table: &str, changes: TableChanges, manual: bool) -> Result<u64> {
        let statements = self.change_statements(ns, table, changes).await?;
        if statements.is_empty() {
            return Ok(0);
        }
        // Grid edits come from a finished result: whatever is paused on the connection ends.
        {
            let _waiting = self.cursors.wait();
            self.cursors.release_for_query().await.map_err(Error::msg)?;
        }
        match edit_tx(self.tx_state().await, manual)? {
            EditTx::Inside => {}
            EditTx::OnPool => return self.apply_on_pool(statements).await,
            // MySQL: autocommit = 0, as Manual mode runs; then START TRANSACTION only when none is
            // open (it would commit one). Unknown: the savepoint below opens the transaction (with
            // autocommit off, the session is in one from its first statement).
            EditTx::Open { known_closed } if matches!(self.backend, Backend::MySql { .. }) => {
                self.begin_manual("").await?;
                if known_closed {
                    self.begin().await?;
                }
            }
            // Postgres, SQLite: BEGIN in an open transaction only warns, or is skipped.
            EditTx::Open { .. } => self.begin().await?,
        }

        macro_rules! apply {
            ($console:expr) => {{
                let mut c = $console.lock().await;
                c.execute(sqlx::raw_sql(AssertSqlSafe(format!("SAVEPOINT {SAVEPOINT}")))).await?;
                let mut total = 0;
                let mut failed = None;
                for (label, sql, binds, exactly_one) in statements {
                    let mut q = sqlx::query(AssertSqlSafe(sql));
                    for b in binds {
                        q = q.bind(b);
                    }
                    match q.execute(&mut *c).await {
                        Ok(r) if exactly_one && r.rows_affected() != 1 => {
                            failed = Some(format!(
                                "A row {label} matched {} rows instead of 1 (row changed or deleted meanwhile?). Nothing was saved.",
                                r.rows_affected()
                            ));
                            break;
                        }
                        Ok(r) => total += r.rows_affected(),
                        Err(e) => {
                            failed = Some(format!("Row {label} failed: {e}. Nothing was saved."));
                            break;
                        }
                    }
                }
                let end = match failed {
                    None => format!("RELEASE SAVEPOINT {SAVEPOINT}"),
                    Some(_) => format!("ROLLBACK TO SAVEPOINT {SAVEPOINT}; RELEASE SAVEPOINT {SAVEPOINT}"),
                };
                c.execute(sqlx::raw_sql(AssertSqlSafe(end))).await?;
                match failed {
                    Some(e) => return Err(Error::msg(e)),
                    None => total,
                }
            }};
        }
        let total = match &self.backend {
            Backend::Sqlite { console, .. } => apply!(console),
            Backend::MySql { console, .. } => apply!(console),
            Backend::Postgres { console, .. } => apply!(console),
            Backend::SqliteSsh(remote) => {
                let mut sqls = Vec::with_capacity(statements.len());
                for (_, sql, binds, _) in &statements {
                    sqls.push(super::sqlite_cli::inline_binds(sql, binds).map_err(Error::msg)?);
                }
                let checks: Vec<(&str, bool)> = statements.iter().map(|(l, _, _, one)| (*l, *one)).collect();
                remote
                    .console_savepoint(&sqls, |i, affected| {
                        let (label, exactly_one) = checks[i];
                        if exactly_one && affected != 1 {
                            Err(format!(
                                "A row {label} matched {affected} rows instead of 1 (row changed or deleted meanwhile?). Nothing was saved."
                            ))
                        } else {
                            Ok(())
                        }
                    })
                    .await
                    .map_err(|(i, e)| match i {
                        _ if e.ends_with("Nothing was saved.") => Error::msg(e),
                        Some(i) => Error::msg(format!("Row {} failed: {e}. Nothing was saved.", checks[i].0)),
                        None => Error::msg(format!("{e}. Nothing was saved.")),
                    })?
            }
        };
        self.tx_state().await;
        Ok(total)
    }
}

#[cfg(test)]
#[path = "tx_tests.rs"]
mod tests;
