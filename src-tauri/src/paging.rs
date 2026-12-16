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
use sqlx::{AssertSqlSafe, Column, Database, Either, Executor, Row, TypeInfo};
use tokio::sync::{Mutex, mpsc, oneshot};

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

struct Reader<DB: Database> {
    cell: fn(&DB::Row, usize) -> Value,
    affected: fn(&DB::QueryResult) -> u64,
}

impl<DB: Database> Reader<DB> {
    /// Reads rows of the current result set into `set` up to `limit` rows. Past it, `pause`
    /// stops on the next row; otherwise the remaining rows are skipped and `set` marked truncated.
    async fn rows(&self, stream: &mut Rows<'_, DB>, set: &mut StatementResult, limit: usize, pause: bool) -> Step {
        loop {
            match stream.try_next().await {
                Ok(Some(Either::Right(row))) => {
                    if set.columns.is_empty() {
                        set.columns = row
                            .columns()
                            .iter()
                            .map(|c| ColumnMeta {
                                name: c.name().to_owned(),
                                type_name: c.type_info().name().to_owned(),
                            })
                            .collect();
                        set.origins = row.columns().iter().map(super::result_source::origin).collect();
                    }
                    if set.rows.len() < limit {
                        set.rows.push(self.row(&row));
                    } else if pause {
                        return Step::More(self.row(&row));
                    } else {
                        set.truncated = true;
                    }
                }
                Ok(Some(Either::Left(done))) => return Step::Done((self.affected)(&done)),
                Ok(None) => return Step::End,
                Err(e) => return Step::Failed(e.to_string()),
            }
        }
    }

    fn row(&self, row: &DB::Row) -> Vec<Value> {
        (0..row.len()).map(|i| (self.cell)(row, i)).collect()
    }

    /// Reads the script's next result sets into `out`. With `pause`, stops on a set with more
    /// than `MAX_ROWS` rows (the last of `out.results`) and returns its next row.
    async fn script(&self, stream: &mut Rows<'_, DB>, out: &mut ScriptResult, pause: bool) -> Option<Vec<Value>> {
        loop {
            let lap = Instant::now();
            let mut set = StatementResult::default();
            let step = self.rows(stream, &mut set, MAX_ROWS, pause).await;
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
    async fn finish(&self, stream: &mut Rows<'_, DB>, set: Option<&mut StatementResult>, out: &mut ScriptResult) {
        let mut scratch = StatementResult::default();
        let set = set.unwrap_or(&mut scratch);
        match self.rows(stream, set, 0, false).await {
            Step::Done(affected) => {
                set.rows_affected = affected;
                self.script(stream, out, false).await;
            }
            Step::Failed(e) => out.error = Some(e),
            Step::End | Step::More(_) => {}
        }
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
    let id = cursors.next_id.fetch_add(1, Ordering::SeqCst) + 1;
    let cursors = cursors.clone();
    let (first_tx, first_rx) = oneshot::channel();

    tokio::spawn(async move {
        let reader = Reader::<DB> { cell, affected };
        let mut stream: Rows<'_, DB> = sqlx::raw_sql(AssertSqlSafe(sql)).fetch_many(&mut *guard);
        let mut out = ScriptResult { results: vec![], error: None, elapsed_ms: 0.0 };
        let paused = reader.script(&mut stream, &mut out, true).await;
        let finish = |mut out: ScriptResult| {
            out.elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
            let _ = first_tx.send(out);
        };
        let Some(mut next) = paused else { return finish(out) };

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
            reader.finish(&mut stream, out.results.last_mut(), &mut rest).await;
            out.results.append(&mut rest.results);
            out.error = rest.error;
            return finish(out);
        }
        if let Some(last) = out.results.last_mut() {
            last.cursor = Some(id);
        }
        finish(out);

        while let Some(command) = rx.recv().await {
            match command {
                Command::Fetch(max, reply) => {
                    let mut set = StatementResult { rows: vec![std::mem::take(&mut next)], ..Default::default() };
                    let mut page = ResultPage::default();
                    match reader.rows(&mut stream, &mut set, max, true).await {
                        Step::More(row) => {
                            next = row;
                            page.more = true;
                        }
                        Step::Done(_) => {
                            let mut rest = ScriptResult { results: vec![], error: None, elapsed_ms: 0.0 };
                            reader.script(&mut stream, &mut rest, false).await;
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
                    reader.finish(&mut stream, None, &mut rest).await;
                    let _ = reply.send(rest.error);
                    break;
                }
            }
        }
        // Done with it: the stream and the connection's lock go with the task.
        cursors.release(Some(id));
    });

    first_rx.await.unwrap_or_else(|_| ScriptResult {
        results: vec![],
        error: Some("The query stopped unexpectedly".to_owned()),
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
    })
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
