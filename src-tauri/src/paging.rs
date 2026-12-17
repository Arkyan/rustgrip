//! Console results past `MAX_ROWS`. Instead of draining the rest, the script pauses on that
//! result: its row stream stays open on the console connection (in a task that owns the
//! connection's lock) and further pages are pulled from it, so they are the same result,
//! in the same order. The statements after it run once its rows are all read.
//!
//! The paused result is released when its rows are all read, when the session runs another
//! query (the rest is drained first, so the script still runs to the end, as before),
//! on cancel, when its console is closed and when the connection closes.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, MutexGuard};
use std::time::Instant;

use futures_util::TryStreamExt;
use futures_util::stream::BoxStream;
use serde::Serialize;
use serde_json::Value;
use sqlx::{AssertSqlSafe, Column, Database, Either, Executor, IntoArguments, Row, TypeInfo};
use tokio::sync::{Mutex, mpsc, oneshot};

use super::params::{BindValues, BoundStatement, Prepare};
use super::{ColumnMeta, MAX_ROWS, ScriptResult, StatementResult};
use crate::error::{Error, Result};

/// Most rows one page may carry.
pub const MAX_PAGE: usize = 10_000;

const GONE: &str = "This result is no longer open: run the query again to get more rows";
const CANCELLED: &str = "Query cancelled";

/// The next rows of a paused result.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResultPage {
    pub rows: Vec<Vec<Value>>,
    /// More rows can be fetched; otherwise the result is complete and released.
    pub more: bool,
    /// Results of the statements after the paged one, run once its rows are all read.
    pub rest: Vec<StatementResult>,
    /// The query failed while reading this page (or a statement after it failed).
    pub error: Option<String>,
}

enum Command {
    Fetch(usize, oneshot::Sender<ResultPage>),
    /// Skip the remaining rows, run the rest of the script, reply with its error if any.
    Drain(oneshot::Sender<Option<String>>),
}

struct Open {
    id: u64,
    tx: mpsc::Sender<Command>,
}

#[derive(Default)]
struct Slot {
    open: Option<Open>,
    /// Queries waiting for the console connection: a result that pauses meanwhile isn't kept open.
    waiting: usize,
}

/// The paused result of a session (at most one: there is one console connection).
#[derive(Default, Clone)]
pub struct Cursors {
    slot: Arc<std::sync::Mutex<Slot>>,
    next_id: Arc<AtomicU64>,
    cancels: Arc<AtomicU64>,
}

/// A query waiting for the console connection; dropped once it has it.
pub struct Waiting<'a>(&'a Cursors);

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.0.lock().waiting -= 1;
    }
}

impl Cursors {
    fn lock(&self) -> MutexGuard<'_, Slot> {
        self.slot.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A result is paused on the console connection (its task holds the connection).
    pub fn is_paused(&self) -> bool {
        self.lock().open.is_some()
    }

    pub fn wait(&self) -> Waiting<'_> {
        self.lock().waiting += 1;
        Waiting(self)
    }

    /// Drops the paused result (`id`: only if it is that one). Its task ends after the page
    /// it may be reading, which releases the console connection.
    pub fn release(&self, id: Option<u64>) {
        let mut slot = self.lock();
        if id.is_none() || slot.open.as_ref().is_some_and(|o| Some(o.id) == id) {
            slot.open = None;
        }
    }

    /// Stop: drops the paused result; a query waiting for it to drain doesn't run.
    pub fn cancel(&self) {
        self.cancels.fetch_add(1, Ordering::SeqCst);
        self.release(None);
    }

    /// Before another query: the paused result's remaining rows are skipped and the rest of
    /// its script runs, as it did before results could be paged. Err if Stop was pressed meanwhile.
    pub async fn release_for_query(&self) -> std::result::Result<(), String> {
        let Some(open) = self.lock().open.take() else { return Ok(()) };
        let cancels = self.cancels.load(Ordering::SeqCst);
        let (reply, done) = oneshot::channel();
        let error = match open.tx.send(Command::Drain(reply)).await {
            Ok(()) => done.await.ok().flatten(),
            Err(_) => None,
        };
        if self.cancels.load(Ordering::SeqCst) != cancels {
            return Err(error.unwrap_or_else(|| CANCELLED.to_owned()));
        }
        Ok(())
    }

    pub async fn fetch(&self, id: u64, max: usize) -> Result<ResultPage> {
        let tx = match &self.lock().open {
            Some(o) if o.id == id => o.tx.clone(),
            _ => return Err(Error::msg(GONE)),
        };
        let (reply, page) = oneshot::channel();
        tx.send(Command::Fetch(max.clamp(1, MAX_PAGE), reply)).await.map_err(|_| Error::msg(GONE))?;
        page.await.map_err(|_| Error::msg(GONE))
    }
}

type Rows<'c, DB> =
    BoxStream<'c, std::result::Result<Either<<DB as Database>::QueryResult, <DB as Database>::Row>, sqlx::Error>>;

/// What a script's results are read as: column descriptions, rows, and the end of each result set.
pub enum Item {
    /// The columns of the current result set (comes before its first row; a source that knows
    /// them may send them for a result without rows too).
    Columns(Vec<ColumnMeta>, Vec<super::result_source::Origin>),
    Row(Vec<Value>),
    /// The result set ended (rows affected).
    Done(u64),
}

/// Where the items of a running script come from: a sqlx stream, or a remote sqlite3 shell.
pub trait Source: Send {
    /// The next item; `None` once the script ended, `Some(Err)` when it failed.
    fn next(&mut self) -> impl std::future::Future<Output = Option<std::result::Result<Item, String>>> + Send;
}

/// A sqlx row stream as a [`Source`].
struct SqlxSource<'c, DB: Database> {
    stream: Rows<'c, DB>,
    cell: fn(&DB::Row, usize) -> Value,
    affected: fn(&DB::QueryResult) -> u64,
    /// A row whose columns were just sent.
    pending: Option<Vec<Value>>,
    described: bool,
}

impl<DB: Database> Source for SqlxSource<'_, DB> {
    async fn next(&mut self) -> Option<std::result::Result<Item, String>> {
        if let Some(row) = self.pending.take() {
            return Some(Ok(Item::Row(row)));
        }
        match self.stream.try_next().await {
            Ok(Some(Either::Right(row))) => {
                let values: Vec<Value> = (0..row.len()).map(|i| (self.cell)(&row, i)).collect();
                if self.described {
                    return Some(Ok(Item::Row(values)));
                }
                self.described = true;
                self.pending = Some(values);
                let columns = row
                    .columns()
                    .iter()
                    .map(|c| ColumnMeta { name: c.name().to_owned(), type_name: c.type_info().name().to_owned() })
                    .collect();
                let origins = row.columns().iter().map(super::result_source::origin).collect();
                Some(Ok(Item::Columns(columns, origins)))
            }
            Ok(Some(Either::Left(done))) => {
                self.described = false;
                Some(Ok(Item::Done((self.affected)(&done))))
            }
            Ok(None) => None,
            Err(e) => Some(Err(e.to_string())),
        }
    }
}

/// How reading a result set stopped.
enum Step {
    /// `limit` rows are in and there is at least one more: here it is.
    More(Vec<Value>),
    /// The result set ended (rows affected).
    Done(u64),
    /// The script ended.
    End,
    Failed(String),
}

/// Reads rows of the current result set into `set` up to `limit` rows. Past it, `pause`
/// stops on the next row; otherwise the remaining rows are skipped and `set` marked truncated.
async fn rows<S: Source>(src: &mut S, set: &mut StatementResult, limit: usize, pause: bool) -> Step {
    loop {
        match src.next().await {
            Some(Ok(Item::Columns(columns, origins))) => {
                if set.columns.is_empty() {
                    set.columns = columns;
                    set.origins = origins;
                }
            }
            Some(Ok(Item::Row(row))) => {
                if set.rows.len() < limit {
                    set.rows.push(row);
                } else if pause {
                    return Step::More(row);
                } else {
                    set.truncated = true;
                }
            }
            Some(Ok(Item::Done(affected))) => return Step::Done(affected),
            None => return Step::End,
            Some(Err(e)) => return Step::Failed(e),
        }
    }
}

/// Reads the script's next result sets into `out`. With `pause`, stops on a set with more
/// than `MAX_ROWS` rows (the last of `out.results`) and returns its next row.
async fn script<S: Source>(src: &mut S, out: &mut ScriptResult, pause: bool) -> Option<Vec<Value>> {
    loop {
        let lap = Instant::now();
        let mut set = StatementResult::default();
        let step = rows(src, &mut set, MAX_ROWS, pause).await;
        set.elapsed_ms = lap.elapsed().as_secs_f64() * 1000.0;
        match step {
            Step::More(next) => {
                out.results.push(set);
                return Some(next);
            }
            Step::Done(affected) => {
                set.rows_affected = affected;
                out.results.push(set);
            }
            Step::End | Step::Failed(_) => {
                if !set.columns.is_empty() {
                    out.results.push(set);
                }
                if let Step::Failed(e) = step {
                    out.error = Some(e);
                }
                return None;
            }
        }
    }
}

/// Skips the rest of the current result set (marking `set` truncated), then runs the rest of the script.
async fn finish<S: Source>(src: &mut S, set: Option<&mut StatementResult>, out: &mut ScriptResult) {
    let mut scratch = StatementResult::default();
    let set = set.unwrap_or(&mut scratch);
    match rows(src, set, 0, false).await {
        Step::Done(affected) => {
            set.rows_affected = affected;
            script(src, out, false).await;
        }
        Step::Failed(e) => out.error = Some(e),
        Step::End | Step::More(_) => {}
    }
}

/// Runs a script on the console connection `conn` (once `waiting` gets it) in its own task.
/// If a result set has more than `MAX_ROWS` rows, the script pauses there and the task keeps
/// the stream (and the connection) for `Cursors::fetch`, unless another query already waits.
pub async fn run<C, DB>(
    cursors: &Cursors,
    waiting: Waiting<'_>,
    conn: &Arc<Mutex<C>>,
    sql: String,
    cell: fn(&DB::Row, usize) -> Value,
    affected: fn(&DB::QueryResult) -> u64,
) -> ScriptResult
where
    C: Send + 'static,
    DB: Database,
    for<'c> &'c mut C: Executor<'c, Database = DB>,
{
    let mut guard = conn.clone().lock_owned().await;
    drop(waiting);
    let start = Instant::now();
    let (id, cursors) = (cursors.next(), cursors.clone());
    let (first_tx, first_rx) = oneshot::channel();
    tokio::spawn(async move {
        let stream: Rows<'_, DB> = sqlx::raw_sql(AssertSqlSafe(sql)).fetch_many(&mut *guard);
        let mut src = SqlxSource::<DB> { stream, cell, affected, pending: None, described: false };
        drive(&mut src, &cursors, id, start, first_tx).await;
    });
    first(first_rx, start).await
}

/// The items of a script read by another task, one at a time (the channel holds one item, so
/// rows past a pause aren't read ahead).
struct ChannelSource {
    rx: mpsc::Receiver<std::result::Result<Item, String>>,
}

impl Source for ChannelSource {
    async fn next(&mut self) -> Option<std::result::Result<Item, String>> {
        self.rx.recv().await
    }
}

/// Like [`run`], for statements with query parameters: each runs on its own, with its values
/// bound or written in (see params.rs; statements without parameters run as they are). Pausing
/// past the row cap works the same. Stops at the first statement that fails.
pub async fn run_bound<C, DB>(
    cursors: &Cursors,
    waiting: Waiting<'_>,
    conn: &Arc<Mutex<C>>,
    statements: Vec<BoundStatement>,
    cell: fn(&DB::Row, usize) -> Value,
    affected: fn(&DB::QueryResult) -> u64,
) -> ScriptResult
where
    C: Prepare + Send + 'static,
    DB: BindValues,
    for<'c> &'c mut C: Executor<'c, Database = DB>,
    DB::Arguments: IntoArguments<DB>,
{
    let mut guard = conn.clone().lock_owned().await;
    drop(waiting);
    let start = Instant::now();
    let (id, cursors) = (cursors.next(), cursors.clone());
    let (first_tx, first_rx) = oneshot::channel();
    tokio::spawn(async move {
        let (tx, rx) = mpsc::channel(1);
        // Reads the statements one after the other on the connection, into the channel...
        let producer = async move {
            for stmt in statements {
                let prepared = match stmt.check() {
                    Ok(()) if stmt.has_params() => guard.bind_sql(&stmt).await,
                    Ok(()) => Ok((stmt.parts.concat(), vec![])),
                    Err(e) => Err(e),
                };
                let bound = prepared.and_then(|(sql, values)| {
                    if values.is_empty() { Ok((sql, None)) } else { DB::arguments(&values).map(|a| (sql, Some(a))) }
                });
                let (sql, args) = match bound {
                    Ok(p) => p,
                    Err(e) => {
                        let _ = tx.send(Err(e)).await;
                        return;
                    }
                };
                // Values to bind: a prepared statement, not kept (a cached one would go stale
                // after an ALTER TABLE). None (no parameters, or Postgres, which has them
                // written in): the simple protocol, as without parameters.
                let stream: Rows<'_, DB> = match args {
                    Some(args) => {
                        (&mut *guard).fetch_many(sqlx::query_with::<DB, _>(AssertSqlSafe(sql), args).persistent(false))
                    }
                    None => sqlx::raw_sql(AssertSqlSafe(sql)).fetch_many(&mut *guard),
                };
                let mut src = SqlxSource::<DB> { stream, cell, affected, pending: None, described: false };
                while let Some(item) = src.next().await {
                    let failed = item.is_err();
                    if tx.send(item).await.is_err() || failed {
                        return;
                    }
                }
            }
        };
        // ...while the results are read from it as from one script. Once they're no longer
        // wanted the channel closes, which ends the producer and releases the connection.
        let consumer = async move {
            let mut src = ChannelSource { rx };
            drive(&mut src, &cursors, id, start, first_tx).await;
        };
        tokio::join!(producer, consumer);
    });
    first(first_rx, start).await
}

impl Cursors {
    /// A new result id.
    pub(crate) fn next(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::SeqCst) + 1
    }
}

/// The first reply of a script's task.
pub(crate) async fn first(rx: oneshot::Receiver<ScriptResult>, start: Instant) -> ScriptResult {
    rx.await.unwrap_or_else(|_| ScriptResult {
        results: vec![],
        error: Some("The query stopped unexpectedly".to_owned()),
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Reads a script from `src` (inside the task that owns the console connection): sends what
/// comes before a pause (or everything) on `first_tx`, then serves `Cursors::fetch` while paused.
pub(crate) async fn drive<S: Source>(
    src: &mut S,
    cursors: &Cursors,
    id: u64,
    start: Instant,
    first_tx: oneshot::Sender<ScriptResult>,
) {
    let mut out = ScriptResult { results: vec![], error: None, elapsed_ms: 0.0 };
    let paused = script(src, &mut out, true).await;
    let finish_with = |mut out: ScriptResult| {
        out.elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
        let _ = first_tx.send(out);
    };
    let Some(mut next) = paused else { return finish_with(out) };

    let (tx, mut rx) = mpsc::channel(1);
    let keep = {
        let mut slot = cursors.lock();
        let keep = slot.waiting == 0;
        if keep {
            slot.open = Some(Open { id, tx });
        }
        keep
    };
    if !keep {
        // Another query waits for the connection: cap this result as before.
        let mut rest = ScriptResult { results: vec![], error: None, elapsed_ms: 0.0 };
        finish(src, out.results.last_mut(), &mut rest).await;
        out.results.append(&mut rest.results);
        out.error = rest.error;
        return finish_with(out);
    }
    if let Some(last) = out.results.last_mut() {
        last.cursor = Some(id);
    }
    finish_with(out);

    while let Some(command) = rx.recv().await {
        match command {
            Command::Fetch(max, reply) => {
                let mut set = StatementResult { rows: vec![std::mem::take(&mut next)], ..Default::default() };
                let mut page = ResultPage::default();
                match rows(src, &mut set, max, true).await {
                    Step::More(row) => {
                        next = row;
                        page.more = true;
                    }
                    Step::Done(_) => {
                        let mut rest = ScriptResult { results: vec![], error: None, elapsed_ms: 0.0 };
                        script(src, &mut rest, false).await;
                        page.rest = rest.results;
                        page.error = rest.error;
                    }
                    Step::End => {}
                    Step::Failed(e) => page.error = Some(e),
                }
                page.rows = set.rows;
                let more = page.more;
                let _ = reply.send(page);
                if !more {
                    break;
                }
            }
            Command::Drain(reply) => {
                let mut rest = ScriptResult { results: vec![], error: None, elapsed_ms: 0.0 };
                finish(src, None, &mut rest).await;
                let _ = reply.send(rest.error);
                break;
            }
        }
    }
    // Done with it: the source (and the connection's lock) go with the task.
    cursors.release(Some(id));
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::super::{Session, tests::sqlite_cfg};
    use super::*;

    const N: i64 = 25_001;

    fn big(n: i64) -> String {
        format!(
            "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < {n}) SELECT x, 'r' || x AS label FROM c"
        )
    }

    async fn open() -> (Session, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("rustgrip-paging-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        (Session::open(&sqlite_cfg(&dir.join("t.db")), None, None).await.unwrap(), dir)
    }

    async fn within<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::time::timeout(Duration::from_secs(20), f).await.expect("no hang")
    }

    fn ids(rows: &[Vec<Value>]) -> Vec<i64> {
        rows.iter().map(|r| r[0].as_i64().unwrap()).collect()
    }

    #[tokio::test]
    async fn large_result_comes_whole_and_in_order_across_pages() {
        let (s, dir) = open().await;
        let r = within(s.execute(format!("{}; SELECT 'after' AS tail;", big(N)), None)).await;
        assert_eq!(r.error, None);
        assert_eq!(r.results.len(), 1, "the script pauses on the large result");
        let first = &r.results[0];
        assert_eq!(first.rows.len(), MAX_ROWS);
        assert!(!first.truncated);
        assert_eq!(first.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["x", "label"]);
        let cursor = first.cursor.expect("more rows to fetch");

        let mut all = ids(&first.rows);
        let mut pages = 0;
        let last = loop {
            let page = within(s.fetch_rows(cursor, 7_000)).await.unwrap();
            assert!(page.rows.len() <= 7_000);
            all.extend(ids(&page.rows));
            pages += 1;
            if !page.more {
                break page;
            }
        };
        assert_eq!(pages, 3);
        assert_eq!(all, (1..=N).collect::<Vec<_>>(), "every row, once, in order");
        assert_eq!(last.error, None);
        assert_eq!(last.rest.len(), 1, "the statement after it ran once its rows were read");
        assert_eq!(last.rest[0].rows[0][0], Value::from("after"));

        // Fully read: released, and the console is free.
        assert!(s.fetch_rows(cursor, 10).await.is_err());
        assert_eq!(within(s.execute("SELECT 1".into(), None)).await.error, None);

        // Exactly the cap: nothing more to fetch.
        let exact = within(s.execute(big(MAX_ROWS as i64), None)).await;
        assert_eq!(exact.results[0].rows.len(), MAX_ROWS);
        assert_eq!(exact.results[0].cursor, None);
        s.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn new_query_releases_the_paused_result() {
        let (s, dir) = open().await;
        let r = within(s.execute(format!("{}; CREATE TABLE after_t (x INTEGER);", big(N)), None)).await;
        let cursor = r.results[0].cursor.unwrap();
        within(s.fetch_rows(cursor, 100)).await.unwrap();

        let next = within(s.execute("SELECT 42".into(), None)).await;
        assert_eq!(next.error, None);
        assert_eq!(next.results[0].rows[0][0], Value::from(42));
        let gone = s.fetch_rows(cursor, 100).await.err().expect("released");
        assert_eq!(gone.to_string(), GONE);
        // The rest of the first script still ran.
        assert_eq!(s.tables("main").await.unwrap().iter().filter(|t| t.name == "after_t").count(), 1);

        // Its console closed: released, the connection is free again.
        let r = within(s.execute(big(N), None)).await;
        let cursor = r.results[0].cursor.unwrap();
        s.release_rows(cursor + 1); // another result: ignored
        within(s.fetch_rows(cursor, 10)).await.unwrap();
        s.release_rows(cursor);
        assert!(s.fetch_rows(cursor, 10).await.is_err());
        assert_eq!(within(s.execute("SELECT 1".into(), None)).await.error, None);

        // Two queries at once on the session: neither waits forever on the other.
        let s = Arc::new(s);
        let (a, b) = (s.clone(), s.clone());
        let big_one = tokio::spawn(async move { a.execute(big(N), None).await });
        let small = tokio::spawn(async move { b.execute("SELECT 2".into(), None).await });
        let (big_one, small) = within(async { (big_one.await.unwrap(), small.await.unwrap()) }).await;
        assert_eq!(small.error, None);
        assert_eq!(big_one.error, None);
        assert_eq!(within(s.execute("SELECT 3".into(), None)).await.error, None);
        s.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn cancel_and_close_release_the_paused_result() {
        let (s, dir) = open().await;
        let r = within(s.execute(format!("{}; CREATE TABLE after_t (x INTEGER);", big(N)), None)).await;
        let cursor = r.results[0].cursor.unwrap();
        s.cancel().await.unwrap();
        assert!(s.fetch_rows(cursor, 10).await.is_err());
        // The console stays usable, and Stop skipped the rest of the script.
        let next = within(s.execute("SELECT 1".into(), None)).await;
        assert_eq!(next.error, None);
        assert!(s.tables("main").await.unwrap().is_empty());

        let r = within(s.execute(big(N), None)).await;
        let cursor = r.results[0].cursor.unwrap();
        s.close().await;
        assert!(s.fetch_rows(cursor, 10).await.is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}
