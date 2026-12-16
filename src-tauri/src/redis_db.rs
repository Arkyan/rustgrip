//! Redis sessions, next to the SQL ones of db.rs rather than inside them: a key-value server
//! has no schemas, tables or SQL, so it gets its own browsing, editing and console.
//!
//! A session holds one multiplexed connection per database index for the key browser and the
//! key view (opened when first used), and one console connection of its own, so `SELECT`,
//! `MULTI` / `EXEC` and `CLIENT SETNAME` persist across console commands, like a SQL console.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use redis::aio::MultiplexedConnection;
use redis::{AsyncConnectionConfig, Cmd, Pipeline, ProtocolVersion, RedisConnectionInfo, RedisError, Value};
use rustls::client::WebPkiServerVerifier;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::{CertificateError, ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::{Mutex, watch};

use crate::config::{ConnectionConfig, SslMode};
use crate::db::{client_certificate_error, client_identity, ssl_ca};
use crate::error::{Error, Result};
use crate::redis_cmd::{
    Budget, Caution, Check, RBytes, Refusal, Reply, check_reply, check_score, classify, info_field, int_of, items_of,
    keyspace, server_error, split_line, text_of, to_reply, trim_partial_utf8,
};
use crate::tunnel::Tunnel;

#[cfg(test)]
#[path = "redis_live_tests.rs"]
mod redis_live_tests;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// The browser's commands are short (SCAN pages, reads of one page of a key): past this the
/// server is stuck or gone. The console has no limit, it can be stopped instead.
const BROWSE_TIMEOUT: Duration = Duration::from_secs(30);
/// How long one key browser request may keep scanning for keys that match a rare pattern.
const SCAN_BUDGET: Duration = Duration::from_millis(400);

/// Where and how to reach the server: kept to open the console's connection again.
struct Target {
    host: String,
    port: u16,
    tls: Option<(Arc<ClientConfig>, ServerName<'static>)>,
    info: RedisConnectionInfo,
}

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

impl Target {
    async fn connect(
        &self,
        db: i64,
        protocol: ProtocolVersion,
        timeout: Option<Duration>,
    ) -> Result<MultiplexedConnection> {
        let open = async {
            let tcp = TcpStream::connect((self.host.as_str(), self.port)).await?;
            let _ = tcp.set_nodelay(true);
            let stream: Box<dyn Io> = match &self.tls {
                Some((config, name)) => {
                    let tls = tokio_rustls::TlsConnector::from(config.clone())
                        .connect(name.clone(), tcp)
                        .await
                        .map_err(|e| tls_failure(&e.to_string()))?;
                    Box::new(tls)
                }
                None => Box::new(tcp),
            };
            let info = self.info.clone().set_db(db).set_protocol(protocol);
            let config = AsyncConnectionConfig::new().set_response_timeout(timeout).set_connection_timeout(None);
            let (con, driver) = MultiplexedConnection::new_with_config(&info, stream, config)
                .await
                .map_err(|e| tls_failure(&redis_error(e).to_string()))?;
            tokio::spawn(driver);
            Ok::<_, Error>(con)
        };
        tokio::time::timeout(CONNECT_TIMEOUT, open).await.map_err(|_| {
            Error::msg("Timed out connecting to Redis (a server that only accepts TLS does this when TLS is off)")
        })?
    }
}

/// A server error as redis-cli writes it (`WRONGTYPE Operation against...`), others as they come.
fn redis_error(e: RedisError) -> Error {
    match (e.code(), e.detail()) {
        (Some(code), Some(detail)) => Error::msg(format!("{code} {detail}")),
        (Some(code), None) => Error::msg(code.to_owned()),
        _ => Error::msg(e.to_string()),
    }
}

/// A client certificate refused during the handshake reads like for the SQL databases.
fn tls_failure(detail: &str) -> Error {
    client_certificate_error(detail).unwrap_or_else(|| Error::msg(detail.to_owned()))
}

fn lossy(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}

/// The database index of the connection settings (`database`), 0 when empty.
pub fn database_index(cfg: &ConnectionConfig) -> Result<i64> {
    match cfg.database.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        None => Ok(0),
        Some(d) => d
            .parse::<i64>()
            .ok()
            .filter(|n| *n >= 0)
            .ok_or_else(|| Error::msg("The Redis database is a number (0 to 15 on a default server)")),
    }
}

// ---- TLS -------------------------------------------------------------------

/// Redis has no TLS negotiation (a TLS port only speaks TLS): "off" and "if available" connect
/// without it, the other modes with it. The certificate is checked against the host name of the
/// settings even through an SSH tunnel (the server is the same), which the SQL drivers can't do.
fn tls_config(cfg: &ConnectionConfig) -> Result<Option<(Arc<ClientConfig>, ServerName<'static>)>> {
    let verify = match cfg.ssl_mode {
        SslMode::Disable | SslMode::Prefer => return Ok(None),
        SslMode::Require => None,
        SslMode::VerifyCa => Some(false),
        SslMode::VerifyFull => Some(true),
    };
    // ring, as for sqlx and russh (aws-lc-rs needs cmake / nasm to build on Windows). rustls
    // deprecates it for lacking post-quantum key exchange; the SQL connections share that limit.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|e| Error::msg(e.to_string()))?;
    let verifier: Arc<dyn ServerCertVerifier> = match verify {
        None => Arc::new(AnyCertificate(provider.clone())),
        Some(full) => {
            let webpki = WebPkiServerVerifier::builder_with_provider(Arc::new(roots(cfg)?), provider)
                .build()
                .map_err(|e| Error::msg(e.to_string()))?;
            if full { webpki } else { Arc::new(ChainOnly(webpki)) }
        }
    };
    let builder = builder.dangerous().with_custom_certificate_verifier(verifier);
    let config = match client_identity(cfg)? {
        Some(id) => {
            let certs = CertificateDer::pem_slice_iter(&id.cert)
                .collect::<std::result::Result<Vec<_>, _>>()
                .map_err(|e| Error::msg(format!("Can't read the client certificate: {e}")))?;
            let key = PrivateKeyDer::from_pem_slice(&id.key)
                .map_err(|_| Error::msg("The client key's type isn't supported (use RSA, ECDSA or Ed25519)"))?;
            builder.with_client_auth_cert(certs, key).map_err(|e| tls_failure(&format!("{e:?}")))?
        }
        None => builder.with_no_client_auth(),
    };
    let host = if cfg.host.trim().is_empty() { "127.0.0.1" } else { cfg.host.trim() };
    let name =
        ServerName::try_from(host.to_owned()).map_err(|_| Error::msg(format!("\"{host}\" isn't a valid host name")))?;
    Ok(Some((Arc::new(config), name)))
}

/// The CA file of the settings, or else the public roots (webpki-roots, as sqlx uses).
fn roots(cfg: &ConnectionConfig) -> Result<RootCertStore> {
    let mut store = RootCertStore::empty();
    match ssl_ca(cfg) {
        Some(path) => {
            let pem =
                std::fs::read(path).map_err(|e| Error::msg(format!("Can't read the CA certificate {path}: {e}")))?;
            let certs: Vec<_> = CertificateDer::pem_slice_iter(&pem).filter_map(|c| c.ok()).collect();
            if certs.is_empty() {
                return Err(Error::msg(format!("{path} isn't a PEM certificate (-----BEGIN CERTIFICATE-----)")));
            }
            for c in certs {
                store.add(c).map_err(|e| Error::msg(format!("Invalid CA certificate {path}: {e}")))?;
            }
        }
        None => store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned()),
    }
    Ok(store)
}

/// "Required (certificate not checked)": encrypts, accepts any certificate. The handshake's
/// signatures are still checked, so the server must hold the key of the certificate it sent.
#[derive(Debug)]
struct AnyCertificate(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyCertificate {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

/// "Verify certificate": the chain must lead to a trusted CA; the host name isn't checked.
#[derive(Debug)]
struct ChainOnly(Arc<WebPkiServerVerifier>);

impl ServerCertVerifier for ChainOnly {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        match self.0.verify_server_cert(end_entity, intermediates, server_name, ocsp, now) {
            Err(rustls::Error::InvalidCertificate(
                CertificateError::NotValidForName | CertificateError::NotValidForNameContext { .. },
            )) => Ok(ServerCertVerified::assertion()),
            other => other,
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        self.0.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        self.0.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.supported_verify_schemes()
    }
}

// ---- types crossing to the frontend -----------------------------------------

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DbInfo {
    pub index: i64,
    pub keys: i64,
    pub expires: i64,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScanRequest {
    pub db: i64,
    /// "0" to start; the cursor of the previous page to go on.
    pub cursor: String,
    /// SCAN MATCH pattern; empty = every key.
    #[serde(default)]
    pub pattern: String,
    /// About how many keys to return.
    pub count: u32,
    /// SCAN TYPE (string, hash...), if only one type is wanted.
    #[serde(default)]
    pub kind: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScanPage {
    /// "0" when the whole database has been walked.
    pub cursor: String,
    pub keys: Vec<KeyEntry>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KeyEntry {
    pub key: RBytes,
    /// TYPE: string, hash, list, set, zset, stream, or a module's type name (ReJSON-RL...).
    pub kind: String,
    /// PTTL: -1 without expiry, -2 when the key is gone.
    pub ttl_ms: i64,
    /// MEMORY USAGE in bytes, when the server allows it.
    pub memory: Option<i64>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KeyMeta {
    pub exists: bool,
    pub kind: String,
    pub ttl_ms: i64,
    /// STRLEN / HLEN / LLEN / SCARD / ZCARD / XLEN.
    pub length: Option<i64>,
    /// OBJECT ENCODING (listpack, hashtable, embstr...).
    pub encoding: Option<String>,
    pub memory: Option<i64>,
}

#[derive(Deserialize, Debug)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ReadRequest {
    String {
        max_bytes: u64,
    },
    Hash {
        cursor: String,
        pattern: String,
        count: u32,
    },
    List {
        start: i64,
        count: i64,
    },
    Set {
        cursor: String,
        pattern: String,
        count: u32,
    },
    Zset {
        start: i64,
        count: i64,
    },
    /// Entries after `after` (exclusive), from the start when `None`.
    Stream {
        after: Option<String>,
        count: u32,
    },
}

#[derive(Serialize, Debug)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ReadPage {
    /// `truncated`: only the first `max_bytes` are in `value` (the string is `size` bytes).
    String {
        value: RBytes,
        size: i64,
        truncated: bool,
    },
    Hash {
        cursor: String,
        entries: Vec<(RBytes, RBytes)>,
    },
    List {
        start: i64,
        items: Vec<RBytes>,
    },
    Set {
        cursor: String,
        members: Vec<RBytes>,
    },
    /// Members by rank from `start`, with their scores (as the server writes them).
    Zset {
        start: i64,
        entries: Vec<(RBytes, String)>,
    },
    Stream {
        entries: Vec<StreamEntry>,
    },
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StreamEntry {
    pub id: String,
    pub fields: Vec<(RBytes, RBytes)>,
}

/// A change to one key. Values come as `RBytes`: typed text, or the bytes read before
/// (a binary member to remove goes back exactly as it was read).
#[derive(Deserialize, Debug)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Edit {
    SetString {
        value: RBytes,
    },
    HashSet {
        field: RBytes,
        value: RBytes,
    },
    HashDelete {
        field: RBytes,
    },
    /// `expected`: the value shown at `index`; nothing changes if the list moved meanwhile.
    ListSet {
        index: i64,
        value: RBytes,
        expected: RBytes,
    },
    ListPush {
        value: RBytes,
        head: bool,
    },
    ListRemove {
        index: i64,
        expected: RBytes,
    },
    SetAdd {
        member: RBytes,
    },
    SetRemove {
        member: RBytes,
    },
    /// Adds the member, or changes its score.
    ZsetAdd {
        member: RBytes,
        score: String,
    },
    ZsetRemove {
        member: RBytes,
    },
    StreamAdd {
        id: Option<String>,
        fields: Vec<(RBytes, RBytes)>,
    },
    StreamDelete {
        id: String,
    },
    /// `None`: no expiry (PERSIST).
    Expire {
        ttl_ms: Option<i64>,
    },
    /// RENAMENX: never overwrites another key.
    Rename {
        to: RBytes,
    },
    Delete,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NewKey {
    pub key: RBytes,
    /// string, hash, list, set, zset, stream.
    pub kind: String,
    /// The hash field / stream field of the first value.
    #[serde(default)]
    pub field: Option<RBytes>,
    /// The string, first hash / stream value, list element, set or sorted set member.
    pub value: RBytes,
    #[serde(default)]
    pub score: Option<String>,
    #[serde(default)]
    pub ttl_ms: Option<i64>,
}

/// One console line and what came of it.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleEntry {
    pub command: String,
    pub reply: Option<Reply>,
    /// Not sent: refused by the console.
    pub refused: Option<Refusal>,
    /// Not sent: needs a confirmation that wasn't given.
    pub unconfirmed: Option<Caution>,
    /// The line couldn't be read, or the connection failed.
    pub error: Option<String>,
    pub elapsed_ms: f64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleRun {
    pub entries: Vec<ConsoleEntry>,
    /// The console connection's database after the run (a SELECT changes it).
    pub db: i64,
    /// Inside MULTI: the next commands are queued until EXEC / DISCARD.
    pub multi: bool,
    pub cancelled: bool,
}

/// What the console will do with each line, before running them.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LineCheck {
    pub line: String,
    pub check: Option<Check>,
    /// The line can't be read (unbalanced quotes).
    pub error: Option<String>,
}

pub fn check_lines(lines: &[String]) -> Vec<LineCheck> {
    lines
        .iter()
        .filter_map(|line| match split_line(line) {
            Ok(args) if args.is_empty() => None,
            Ok(args) => Some(LineCheck { line: line.trim().to_owned(), check: Some(classify(&args)), error: None }),
            Err(e) => Some(LineCheck { line: line.trim().to_owned(), check: None, error: Some(e.to_string()) }),
        })
        .collect()
}

struct Console {
    con: Option<MultiplexedConnection>,
    db: i64,
    multi: bool,
}

pub struct RedisSession {
    target: Target,
    pub version: String,
    /// Key browser / key view connections, per database index.
    browse: Mutex<HashMap<i64, MultiplexedConnection>>,
    /// Edits WATCH the key on the shared connection: one at a time.
    edits: Mutex<()>,
    console: Mutex<Console>,
    /// Bumped by Stop: the running console command is dropped with its connection.
    cancel: watch::Sender<u64>,
    /// MEMORY USAGE is allowed (ACLs may forbid it).
    memory: AtomicBool,
    databases: Mutex<Option<i64>>,
    // Kept alive for as long as the session; dropping it closes the tunnel.
    _tunnel: Option<Tunnel>,
}

impl RedisSession {
    pub async fn open(cfg: &ConnectionConfig, password: Option<&str>, tunnel: Option<Tunnel>) -> Result<Self> {
        let (host, port) = match &tunnel {
            Some(t) => ("127.0.0.1".to_owned(), t.local_port),
            None => (
                if cfg.host.trim().is_empty() { "127.0.0.1".to_owned() } else { cfg.host.trim().to_owned() },
                if cfg.port == 0 { cfg.kind.default_port() } else { cfg.port },
            ),
        };
        let db = database_index(cfg)?;
        let mut info = RedisConnectionInfo::default().set_lib_name("rustgrip", env!("CARGO_PKG_VERSION"));
        if !cfg.user.trim().is_empty() {
            info = info.set_username(cfg.user.trim());
        }
        if let Some(p) = password.filter(|p| !p.is_empty()) {
            info = info.set_password(p);
        }
        let target = Target { host, port, tls: tls_config(cfg)?, info };
        let mut first = target.connect(db, ProtocolVersion::RESP2, Some(BROWSE_TIMEOUT)).await?;
        let server = first.send_packed_command(redis::cmd("INFO").arg("server")).await.map_err(redis_error)?;
        let server = text_of(check_reply(server)?).unwrap_or_default();
        let probe = first.send_packed_command(redis::cmd("MEMORY").arg("USAGE").arg("rustgrip:probe")).await;
        let memory = matches!(probe, Ok(Value::Nil | Value::Int(_)));
        let (cancel, _) = watch::channel(0);
        Ok(RedisSession {
            target,
            version: version(&server),
            browse: Mutex::new(HashMap::from([(db, first)])),
            edits: Mutex::new(()),
            console: Mutex::new(Console { con: None, db, multi: false }),
            cancel,
            memory: AtomicBool::new(memory),
            databases: Mutex::new(None),
            _tunnel: tunnel,
        })
    }

    pub async fn close(&self) {
        self.cancel.send_modify(|g| *g += 1);
        self.browse.lock().await.clear();
        self.console.lock().await.con = None;
    }

    async fn conn(&self, db: i64) -> Result<MultiplexedConnection> {
        let mut map = self.browse.lock().await;
        if let Some(c) = map.get(&db) {
            return Ok(c.clone());
        }
        let c = self.target.connect(db, ProtocolVersion::RESP2, Some(BROWSE_TIMEOUT)).await?;
        map.insert(db, c.clone());
        Ok(c)
    }

    /// A connection that failed is opened again next time.
    async fn failed(&self, db: i64, e: RedisError) -> Error {
        if e.is_io_error() || e.is_connection_dropped() || e.is_unrecoverable_error() || e.is_timeout() {
            self.browse.lock().await.remove(&db);
        }
        redis_error(e)
    }

    /// One command; a server error is an `Err`.
    async fn query(&self, db: i64, cmd: &Cmd) -> Result<Value> {
        let mut con = self.conn(db).await?;
        match con.send_packed_command(cmd).await {
            Ok(v) => check_reply(v),
            Err(e) => Err(self.failed(db, e).await),
        }
    }

    /// Several commands in one round trip; each reply as it came (server errors included).
    async fn pipeline(&self, db: i64, p: &Pipeline) -> Result<Vec<Value>> {
        let n = p.cmd_iter().count();
        if n == 0 {
            return Ok(Vec::new());
        }
        let mut con = self.conn(db).await?;
        match con.send_packed_commands(p, 0, n).await {
            Ok(v) => Ok(v),
            Err(e) => Err(self.failed(db, e).await),
        }
    }

    // ---- browsing -----------------------------------------------------------

    /// Every database with its key count. `CONFIG GET databases` gives how many there are; when
    /// it's forbidden (ACLs, managed services), the default 16.
    pub async fn databases(&self) -> Result<Vec<DbInfo>> {
        let count = {
            let mut known = self.databases.lock().await;
            match *known {
                Some(n) => n,
                None => {
                    let reply = self.query(0, redis::cmd("CONFIG").arg("GET").arg("databases")).await;
                    let n =
                        reply.ok().and_then(|v| items_of(v).get(1).and_then(int_of)).filter(|n| *n > 0).unwrap_or(16);
                    *known = Some(n);
                    n
                }
            }
        };
        let info = text_of(self.query(0, redis::cmd("INFO").arg("keyspace")).await?).unwrap_or_default();
        let used: HashMap<i64, (i64, i64)> = keyspace(&info).into_iter().map(|(db, k, e)| (db, (k, e))).collect();
        // A server with thousands of databases: the first 16 and those holding keys.
        Ok((0..count)
            .filter(|i| *i < 16 || used.contains_key(i))
            .map(|index| {
                let (keys, expires) = used.get(&index).copied().unwrap_or((0, 0));
                DbInfo { index, keys, expires }
            })
            .collect())
    }

    /// Keys of one database with SCAN (never KEYS, which blocks the server), with their type,
    /// TTL and memory in one pipeline. Goes on scanning while a rare pattern matches nothing,
    /// for at most `SCAN_BUDGET`.
    pub async fn scan(&self, req: ScanRequest) -> Result<ScanPage> {
        let started = Instant::now();
        let mut cursor = if req.cursor.is_empty() { "0".to_owned() } else { req.cursor.clone() };
        let wanted = req.count.clamp(1, 10_000) as usize;
        let mut keys: Vec<Vec<u8>> = Vec::new();
        let mut seen = HashSet::new();
        loop {
            let mut cmd = redis::cmd("SCAN");
            cmd.arg(&cursor);
            if !req.pattern.is_empty() && req.pattern != "*" {
                cmd.arg("MATCH").arg(&req.pattern);
            }
            cmd.arg("COUNT").arg(wanted.max(500));
            if let Some(kind) = req.kind.as_deref().filter(|k| !k.is_empty()) {
                cmd.arg("TYPE").arg(kind);
            }
            let mut reply = items_of(self.query(req.db, &cmd).await?).into_iter();
            cursor = reply.next().and_then(text_of).unwrap_or_else(|| "0".into());
            for k in reply.next().map(items_of).unwrap_or_default() {
                if let Some(k) = crate::redis_cmd::bytes_of(k)
                    && seen.insert(k.clone())
                {
                    keys.push(k);
                }
            }
            if cursor == "0" || keys.len() >= wanted || started.elapsed() > SCAN_BUDGET {
                break;
            }
        }
        let memory = self.memory.load(Ordering::Relaxed);
        let mut p = redis::pipe();
        for k in &keys {
            p.cmd("TYPE").arg(k);
            p.cmd("PTTL").arg(k);
            if memory {
                p.cmd("MEMORY").arg("USAGE").arg(k);
            }
        }
        let mut replies = self.pipeline(req.db, &p).await?.into_iter();
        let keys = keys
            .into_iter()
            .map(|k| {
                let kind = replies.next().and_then(text_of).unwrap_or_else(|| "none".into());
                let ttl_ms = replies.next().as_ref().and_then(int_of).unwrap_or(-1);
                let memory = if memory { replies.next().as_ref().and_then(int_of) } else { None };
                KeyEntry { key: RBytes::new(k), kind, ttl_ms, memory }
            })
            .collect();
        Ok(ScanPage { cursor, keys })
    }

    pub async fn key_meta(&self, db: i64, key: &RBytes) -> Result<KeyMeta> {
        let key = key.to_bytes()?;
        let memory = self.memory.load(Ordering::Relaxed);
        let mut p = redis::pipe();
        p.cmd("TYPE").arg(&key).cmd("PTTL").arg(&key).cmd("OBJECT").arg("ENCODING").arg(&key);
        if memory {
            p.cmd("MEMORY").arg("USAGE").arg(&key);
        }
        let mut r = self.pipeline(db, &p).await?.into_iter();
        let kind = r.next().map(check_reply).transpose()?.and_then(text_of).unwrap_or_else(|| "none".into());
        let ttl_ms = r.next().as_ref().and_then(int_of).unwrap_or(-2);
        let encoding = r.next().and_then(text_of);
        let memory = if memory { r.next().as_ref().and_then(int_of) } else { None };
        let len_cmd = match kind.as_str() {
            "string" => Some("STRLEN"),
            "hash" => Some("HLEN"),
            "list" => Some("LLEN"),
            "set" => Some("SCARD"),
            "zset" => Some("ZCARD"),
            "stream" => Some("XLEN"),
            _ => None,
        };
        let length = match len_cmd {
            Some(c) => self.query(db, redis::cmd(c).arg(&key)).await.ok().as_ref().and_then(int_of),
            None => None,
        };
        Ok(KeyMeta { exists: kind != "none", kind, ttl_ms, length, encoding, memory })
    }

    /// One page of a key's value. SCAN-like reads (HSCAN, SSCAN) go on until `count` items or
    /// the end; ranges (LRANGE, ZRANGE, XRANGE) read exactly one page.
    pub async fn read(&self, db: i64, key: &RBytes, req: ReadRequest) -> Result<ReadPage> {
        let key = key.to_bytes()?;
        Ok(match req {
            ReadRequest::String { max_bytes } => {
                let max = max_bytes.clamp(1, 64 << 20) as i64;
                let mut p = redis::pipe();
                p.cmd("STRLEN").arg(&key).cmd("GETRANGE").arg(&key).arg(0).arg(max - 1);
                let mut r = self.pipeline(db, &p).await?.into_iter();
                let size = int_of(&check_reply(r.next().unwrap_or_default())?).unwrap_or(0);
                let mut value =
                    r.next().map(check_reply).transpose()?.and_then(crate::redis_cmd::bytes_of).unwrap_or_default();
                let truncated = size > value.len() as i64;
                if truncated {
                    trim_partial_utf8(&mut value);
                }
                ReadPage::String { value: RBytes::new(value), size, truncated }
            }
            ReadRequest::Hash { cursor, pattern, count } => {
                let (cursor, items) = self.scan_key(db, "HSCAN", &key, cursor, &pattern, count as usize * 2).await?;
                let entries = pairs(items).map(|(f, v)| (RBytes::new(f), RBytes::new(v))).collect();
                ReadPage::Hash { cursor, entries }
            }
            ReadRequest::Set { cursor, pattern, count } => {
                let (cursor, items) = self.scan_key(db, "SSCAN", &key, cursor, &pattern, count as usize).await?;
                ReadPage::Set { cursor, members: items.into_iter().map(RBytes::new).collect() }
            }
            ReadRequest::List { start, count } => {
                let stop = start + count.clamp(1, 10_000) - 1;
                let items = items_of(self.query(db, redis::cmd("LRANGE").arg(&key).arg(start).arg(stop)).await?);
                ReadPage::List {
                    start,
                    items: items.into_iter().filter_map(crate::redis_cmd::bytes_of).map(RBytes::new).collect(),
                }
            }
            ReadRequest::Zset { start, count } => {
                let stop = start + count.clamp(1, 10_000) - 1;
                let cmd = redis::cmd("ZRANGE").arg(&key).arg(start).arg(stop).arg("WITHSCORES").to_owned();
                let items: Vec<Vec<u8>> =
                    items_of(self.query(db, &cmd).await?).into_iter().filter_map(crate::redis_cmd::bytes_of).collect();
                let entries = pairs(items).map(|(m, s)| (RBytes::new(m), lossy(&s))).collect();
                ReadPage::Zset { start, entries }
            }
            ReadRequest::Stream { after, count } => {
                // "(id" (exclusive start) needs Redis 6.2: the next possible id works everywhere.
                let start = match after.as_deref() {
                    Some(id) => next_stream_id(id)?,
                    None => "-".to_owned(),
                };
                let cmd = redis::cmd("XRANGE")
                    .arg(&key)
                    .arg(start)
                    .arg("+")
                    .arg("COUNT")
                    .arg(count.clamp(1, 10_000))
                    .to_owned();
                let entries = items_of(self.query(db, &cmd).await?)
                    .into_iter()
                    .filter_map(|e| {
                        let mut parts = items_of(e).into_iter();
                        let id = parts.next().and_then(text_of)?;
                        let fields: Vec<Vec<u8>> = parts
                            .next()
                            .map(items_of)
                            .unwrap_or_default()
                            .into_iter()
                            .filter_map(crate::redis_cmd::bytes_of)
                            .collect();
                        Some(StreamEntry {
                            id,
                            fields: pairs(fields).map(|(f, v)| (RBytes::new(f), RBytes::new(v))).collect(),
                        })
                    })
                    .collect();
                ReadPage::Stream { entries }
            }
        })
    }

    /// HSCAN / SSCAN until `want` elements (fields and values count separately for HSCAN).
    async fn scan_key(
        &self,
        db: i64,
        scan: &str,
        key: &[u8],
        cursor: String,
        pattern: &str,
        want: usize,
    ) -> Result<(String, Vec<Vec<u8>>)> {
        let started = Instant::now();
        let mut cursor = if cursor.is_empty() { "0".to_owned() } else { cursor };
        let want = want.clamp(1, 20_000);
        let mut out = Vec::new();
        loop {
            let mut cmd = redis::cmd(scan);
            cmd.arg(key).arg(&cursor);
            if !pattern.is_empty() && pattern != "*" {
                cmd.arg("MATCH").arg(pattern);
            }
            cmd.arg("COUNT").arg(want.max(100));
            let mut reply = items_of(self.query(db, &cmd).await?).into_iter();
            cursor = reply.next().and_then(text_of).unwrap_or_else(|| "0".into());
            out.extend(
                reply.next().map(items_of).unwrap_or_default().into_iter().filter_map(crate::redis_cmd::bytes_of),
            );
            if cursor == "0" || out.len() >= want || started.elapsed() > SCAN_BUDGET {
                return Ok((cursor, out));
            }
        }
    }

    // ---- editing ------------------------------------------------------------

    pub async fn edit(&self, db: i64, key: &RBytes, edit: Edit) -> Result<()> {
        let k = key.to_bytes()?;
        let cmd = |name: &str| {
            let mut c = redis::cmd(name);
            c.arg(&k);
            c
        };
        let _one = self.edits.lock().await;
        match edit {
            Edit::SetString { value } => {
                self.guarded(db, &k, "string", None, vec![cmd("SET").arg(value.to_bytes()?).arg("KEEPTTL").to_owned()])
                    .await
            }
            Edit::HashSet { field, value } => {
                self.guarded(
                    db,
                    &k,
                    "hash",
                    None,
                    vec![cmd("HSET").arg(field.to_bytes()?).arg(value.to_bytes()?).to_owned()],
                )
                .await
            }
            Edit::HashDelete { field } => {
                self.guarded(db, &k, "hash", None, vec![cmd("HDEL").arg(field.to_bytes()?).to_owned()]).await
            }
            Edit::ListSet { index, value, expected } => {
                let check = (index, expected.to_bytes()?);
                self.guarded(
                    db,
                    &k,
                    "list",
                    Some(check),
                    vec![cmd("LSET").arg(index).arg(value.to_bytes()?).to_owned()],
                )
                .await
            }
            Edit::ListPush { value, head } => {
                let push = if head { "LPUSH" } else { "RPUSH" };
                self.guarded(db, &k, "list", None, vec![cmd(push).arg(value.to_bytes()?).to_owned()]).await
            }
            Edit::ListRemove { index, expected } => {
                // LREM removes by value: mark the element first so only that one goes.
                let mark = format!("rustgrip:removed:{}", uuid::Uuid::new_v4());
                let check = (index, expected.to_bytes()?);
                let cmds = vec![cmd("LSET").arg(index).arg(&mark).to_owned(), cmd("LREM").arg(1).arg(&mark).to_owned()];
                self.guarded(db, &k, "list", Some(check), cmds).await
            }
            Edit::SetAdd { member } => {
                self.guarded(db, &k, "set", None, vec![cmd("SADD").arg(member.to_bytes()?).to_owned()]).await
            }
            Edit::SetRemove { member } => {
                self.guarded(db, &k, "set", None, vec![cmd("SREM").arg(member.to_bytes()?).to_owned()]).await
            }
            Edit::ZsetAdd { member, score } => {
                let score = check_score(&score)?;
                self.guarded(db, &k, "zset", None, vec![cmd("ZADD").arg(score).arg(member.to_bytes()?).to_owned()])
                    .await
            }
            Edit::ZsetRemove { member } => {
                self.guarded(db, &k, "zset", None, vec![cmd("ZREM").arg(member.to_bytes()?).to_owned()]).await
            }
            Edit::StreamAdd { id, fields } => {
                let add = xadd(&k, id.as_deref(), &fields)?;
                self.guarded(db, &k, "stream", None, vec![add]).await
            }
            Edit::StreamDelete { id } => {
                self.guarded(db, &k, "stream", None, vec![cmd("XDEL").arg(id.trim()).to_owned()]).await
            }
            Edit::Expire { ttl_ms } => {
                let c = match ttl_ms {
                    Some(ms) if ms > 0 => cmd("PEXPIRE").arg(ms).to_owned(),
                    Some(_) => return Err(Error::msg("The time to live must be more than 0")),
                    None => cmd("PERSIST"),
                };
                let done = self.query(db, &c).await?;
                // PEXPIRE answers 0 when the key is gone; PERSIST also when there was no TTL.
                if ttl_ms.is_some() && int_of(&done) == Some(0) {
                    return Err(Error::msg("The key no longer exists"));
                }
                Ok(())
            }
            Edit::Rename { to } => {
                let to = to.to_bytes()?;
                if to.is_empty() {
                    return Err(Error::msg("The key name can't be empty"));
                }
                let done = self.query(db, cmd("RENAMENX").arg(&to)).await?;
                if int_of(&done) == Some(0) {
                    return Err(Error::msg(format!("A key named \"{}\" already exists", lossy(&to))));
                }
                Ok(())
            }
            Edit::Delete => {
                // UNLINK frees a large value in the background; DEL before Redis 4.
                match self.query(db, &cmd("UNLINK")).await {
                    Err(e) if e.to_string().contains("unknown command") => {
                        self.query(db, &cmd("DEL")).await.map(|_| ())
                    }
                    other => other.map(|_| ()),
                }
            }
        }
    }

    /// Runs `cmds` in MULTI / EXEC under WATCH, once the key is checked to still be of type
    /// `expect` (and, for a list, to hold `check.1` at index `check.0`): a key deleted, replaced
    /// or changed meanwhile isn't touched.
    async fn guarded(
        &self,
        db: i64,
        key: &[u8],
        expect: &str,
        check: Option<(i64, Vec<u8>)>,
        cmds: Vec<Cmd>,
    ) -> Result<()> {
        let mut p = redis::pipe();
        p.cmd("WATCH").arg(key).cmd("TYPE").arg(key);
        if let Some((index, _)) = &check {
            p.cmd("LINDEX").arg(key).arg(*index);
        }
        let mut r = self.pipeline(db, &p).await?.into_iter().skip(1);
        let kind = r.next().map(check_reply).transpose()?.and_then(text_of).unwrap_or_default();
        let current = r.next();
        let problem = if kind == "none" {
            Some(Error::msg("The key no longer exists"))
        } else if kind != expect {
            Some(Error::msg(format!("The key is now a {kind}, not a {expect}")))
        } else if let Some((_, expected)) = &check
            && current.and_then(crate::redis_cmd::bytes_of).as_ref() != Some(expected)
        {
            Some(Error::msg("The list changed meanwhile: refresh it and try again"))
        } else {
            None
        };
        if let Some(e) = problem {
            let _ = self.query(db, &redis::cmd("UNWATCH")).await;
            return Err(e);
        }
        self.transaction(db, cmds).await
    }

    /// MULTI, `cmds`, EXEC in one write (nothing from another request can land in between).
    async fn transaction(&self, db: i64, cmds: Vec<Cmd>) -> Result<()> {
        let mut p = redis::pipe();
        p.cmd("MULTI");
        for c in cmds {
            p.add_command(c);
        }
        p.cmd("EXEC");
        let replies = self.pipeline(db, &p).await?;
        // A command the server refused to queue (wrong arguments) fails the whole EXEC.
        for r in &replies[..replies.len() - 1] {
            if let Value::ServerError(e) = r {
                return Err(Error::msg(server_error(e)));
            }
        }
        match replies.into_iter().last() {
            Some(Value::Nil) => Err(Error::msg("The key changed meanwhile: refresh it and try again")),
            Some(Value::ServerError(e)) => Err(Error::msg(server_error(&e))),
            Some(done) => {
                for r in items_of(done) {
                    check_reply(r)?;
                }
                Ok(())
            }
            None => Ok(()),
        }
    }

    /// Creates a key with its first value; refuses when the name is taken.
    pub async fn create(&self, db: i64, new: NewKey) -> Result<()> {
        let key = new.key.to_bytes()?;
        if key.is_empty() {
            return Err(Error::msg("The key name can't be empty"));
        }
        let value = new.value.to_bytes()?;
        let field = || new.field.as_ref().map(RBytes::to_bytes).transpose().map(Option::unwrap_or_default);
        let mut first = redis::cmd(match new.kind.as_str() {
            "string" => "SET",
            "hash" => "HSET",
            "list" => "RPUSH",
            "set" => "SADD",
            "zset" => "ZADD",
            "stream" => "XADD",
            other => return Err(Error::msg(format!("Unknown key type: {other}"))),
        });
        first.arg(&key);
        match new.kind.as_str() {
            "hash" => {
                first.arg(field()?).arg(&value);
            }
            "zset" => {
                first.arg(check_score(new.score.as_deref().unwrap_or("0"))?).arg(&value);
            }
            "stream" => first = xadd(&key, None, &[(RBytes::new(field()?), RBytes::new(value))])?,
            _ => {
                first.arg(&value);
            }
        }
        let mut cmds = vec![first];
        match new.ttl_ms {
            Some(ms) if ms > 0 => cmds.push(redis::cmd("PEXPIRE").arg(&key).arg(ms).to_owned()),
            Some(_) => return Err(Error::msg("The time to live must be more than 0")),
            None => {}
        }
        let _one = self.edits.lock().await;
        let mut p = redis::pipe();
        p.cmd("WATCH").arg(&key).cmd("EXISTS").arg(&key);
        let exists = self.pipeline(db, &p).await?.get(1).and_then(int_of).unwrap_or(0) > 0;
        if exists {
            let _ = self.query(db, &redis::cmd("UNWATCH")).await;
            return Err(Error::msg(format!("A key named \"{}\" already exists", lossy(&key))));
        }
        self.transaction(db, cmds).await
    }

    // ---- console ------------------------------------------------------------

    /// Stops the running console command: its connection is dropped (Redis has no other way to
    /// interrupt a command), and the console reconnects on the next one.
    pub fn cancel(&self) {
        self.cancel.send_modify(|g| *g += 1);
    }

    async fn console_connection(&self, db: i64) -> Result<MultiplexedConnection> {
        // RESP3 shows maps and sets as such; servers before Redis 6 only speak RESP2.
        match self.target.connect(db, ProtocolVersion::RESP3, None).await {
            Ok(c) => Ok(c),
            Err(e) if e.to_string().to_ascii_lowercase().contains("hello") => {
                self.target.connect(db, ProtocolVersion::RESP2, None).await
            }
            Err(e) => Err(e),
        }
    }

    /// Runs console lines one after the other on the console connection, in database `db`
    /// (unless a MULTI is open). Refused lines and dangerous ones without `confirmed` aren't sent.
    pub async fn run_console(&self, db: i64, lines: Vec<String>, confirmed: bool) -> ConsoleRun {
        let mut stop = self.cancel.subscribe();
        let mut st = self.console.lock().await;
        let mut entries = Vec::new();
        let mut cancelled = false;
        let mut selected = false;
        for line in lines {
            let started = Instant::now();
            let command = line.trim().to_owned();
            let mut entry =
                ConsoleEntry { command, reply: None, refused: None, unconfirmed: None, error: None, elapsed_ms: 0.0 };
            let args = match split_line(&line) {
                Ok(a) if a.is_empty() => continue,
                Ok(a) => a,
                Err(e) => {
                    entry.error = Some(e.to_string());
                    entries.push(entry);
                    continue;
                }
            };
            match classify(&args) {
                Check::Refuse { reason } => {
                    entry.refused = Some(reason);
                    entries.push(entry);
                    continue;
                }
                Check::Confirm { reason } if !confirmed => {
                    entry.unconfirmed = Some(reason);
                    entries.push(entry);
                    continue;
                }
                _ => {}
            }
            if stop.has_changed().unwrap_or(true) {
                cancelled = true;
                break;
            }
            if st.con.is_none() {
                match self.console_connection(db).await {
                    Ok(c) => {
                        st.con = Some(c);
                        st.db = db;
                        st.multi = false;
                        selected = true;
                    }
                    Err(e) => {
                        entry.error = Some(e.to_string());
                        entries.push(entry);
                        break;
                    }
                }
            }
            let mut con = st.con.clone().expect("connected above");
            // The tab's database, once per run; a SELECT typed in the console then wins.
            if !selected {
                selected = true;
                if st.db != db && !st.multi {
                    match con.send_packed_command(redis::cmd("SELECT").arg(db)).await {
                        Ok(Value::ServerError(e)) => {
                            entry.error = Some(server_error(&e));
                            entries.push(entry);
                            break;
                        }
                        Ok(_) => st.db = db,
                        Err(e) => {
                            st.con = None;
                            entry.error = Some(lost(e));
                            entries.push(entry);
                            break;
                        }
                    }
                }
            }
            let mut cmd = Cmd::new();
            for a in &args {
                cmd.arg(a);
            }
            let reply = tokio::select! {
                r = con.send_packed_command(&cmd) => Some(r),
                _ = stop.changed() => None,
            };
            entry.elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
            let (name, sub) = (lossy(&args[0]).to_ascii_uppercase(), args.get(1).map(|a| lossy(a)));
            match reply {
                None => {
                    drop(con);
                    st.con = None;
                    st.multi = false;
                    cancelled = true;
                    entry.error =
                        Some("Stopped: the console's connection was closed (it reconnects on the next command)".into());
                    entries.push(entry);
                    break;
                }
                Some(Err(e)) => {
                    let gone = e.is_io_error() || e.is_connection_dropped() || e.is_unrecoverable_error();
                    if gone {
                        st.con = None;
                        st.multi = false;
                        entry.error = Some(lost(e));
                    } else {
                        entry.reply = Some(Reply::Error { message: redis_error(e).to_string() });
                    }
                }
                Some(Ok(v)) => {
                    let failed = matches!(v, Value::ServerError(_));
                    if !failed {
                        match name.as_str() {
                            "SELECT" if !st.multi => {
                                if let Some(n) = sub.and_then(|s| s.trim().parse().ok()) {
                                    st.db = n;
                                }
                            }
                            "MULTI" => st.multi = true,
                            "EXEC" | "DISCARD" => st.multi = false,
                            "RESET" => {
                                st.db = 0;
                                st.multi = false;
                            }
                            "QUIT" => st.con = None,
                            _ => {}
                        }
                    } else if name == "EXEC" {
                        st.multi = false;
                    }
                    entry.reply = Some(to_reply(v, &mut Budget::default()));
                }
            }
            entries.push(entry);
        }
        ConsoleRun { entries, db: st.db, multi: st.multi, cancelled }
    }
}

fn lost(e: RedisError) -> String {
    format!(
        "Connection lost: {}. The console reconnects on the next command (SELECT, MULTI and the other session state start over).",
        redis_error(e)
    )
}

/// "Redis 7.4.1", "Valkey 8.0.1"; the mode when it isn't a standalone server.
fn version(info: &str) -> String {
    let (name, version) = match info_field(info, "valkey_version") {
        Some(v) => ("Valkey", v),
        None => ("Redis", info_field(info, "redis_version").unwrap_or("?")),
    };
    match info_field(info, "redis_mode").filter(|m| *m != "standalone") {
        Some(mode) => format!("{name} {version} ({mode})"),
        None => format!("{name} {version}"),
    }
}

/// Consecutive pairs: HSCAN / ZRANGE WITHSCORES / stream fields come flat.
fn pairs(items: Vec<Vec<u8>>) -> impl Iterator<Item = (Vec<u8>, Vec<u8>)> {
    let mut it = items.into_iter();
    std::iter::from_fn(move || Some((it.next()?, it.next()?)))
}

/// The smallest stream id after `id` ("1700000000000-5" → "1700000000000-6").
fn next_stream_id(id: &str) -> Result<String> {
    let bad = || Error::msg(format!("Invalid stream id: {id}"));
    let (ms, seq) = id.trim().split_once('-').ok_or_else(bad)?;
    let (ms, seq): (u64, u64) = (ms.parse().map_err(|_| bad())?, seq.parse().map_err(|_| bad())?);
    Ok(match seq.checked_add(1) {
        Some(seq) => format!("{ms}-{seq}"),
        None => format!("{}-0", ms.checked_add(1).ok_or_else(bad)?),
    })
}

fn xadd(key: &[u8], id: Option<&str>, fields: &[(RBytes, RBytes)]) -> Result<Cmd> {
    if fields.is_empty() {
        return Err(Error::msg("A stream entry needs at least one field"));
    }
    let mut c = redis::cmd("XADD");
    c.arg(key).arg(id.map(str::trim).filter(|i| !i.is_empty()).unwrap_or("*"));
    for (f, v) in fields {
        c.arg(f.to_bytes()?).arg(v.to_bytes()?);
    }
    Ok(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_ids_and_versions() {
        assert_eq!(next_stream_id("1700000000000-5").unwrap(), "1700000000000-6");
        assert_eq!(next_stream_id(&format!("7-{}", u64::MAX)).unwrap(), "8-0");
        assert!(next_stream_id("abc").is_err());
        assert_eq!(version("redis_version:7.4.1\r\nredis_mode:standalone\r\n"), "Redis 7.4.1");
        assert_eq!(version("redis_version:7.2.4\r\nserver_name:valkey\r\nvalkey_version:8.0.1\r\n"), "Valkey 8.0.1");
        assert_eq!(version("redis_version:7.0.0\r\nredis_mode:cluster\r\n"), "Redis 7.0.0 (cluster)");
    }

    #[test]
    fn database_index_from_the_settings() {
        let mut cfg: ConnectionConfig = serde_json::from_str(r#"{"name":"c","kind":"redis"}"#).unwrap();
        assert_eq!(database_index(&cfg).unwrap(), 0);
        cfg.database = Some(" 15 ".into());
        assert_eq!(database_index(&cfg).unwrap(), 15);
        cfg.database = Some("app".into());
        assert!(database_index(&cfg).is_err());
        cfg.database = Some("-1".into());
        assert!(database_index(&cfg).is_err());
    }

    #[test]
    fn requests_from_the_frontend() {
        let r: ReadRequest = serde_json::from_str(r#"{"type":"string","maxBytes":1024}"#).unwrap();
        assert!(matches!(r, ReadRequest::String { max_bytes: 1024 }));
        let r: ReadRequest = serde_json::from_str(r#"{"type":"stream","after":null,"count":50}"#).unwrap();
        assert!(matches!(r, ReadRequest::Stream { after: None, count: 50 }));
        let e: Edit = serde_json::from_str(r#"{"op":"listRemove","index":3,"expected":{"base64":"AA=="}}"#).unwrap();
        assert!(matches!(e, Edit::ListRemove { index: 3, expected: RBytes::Base64(_) }));
        let e: Edit = serde_json::from_str(r#"{"op":"expire","ttlMs":null}"#).unwrap();
        assert!(matches!(e, Edit::Expire { ttl_ms: None }));
        let page = ReadPage::Zset { start: 0, entries: vec![(RBytes::Text("m".into()), "1.5".into())] };
        assert_eq!(
            serde_json::to_value(page).unwrap(),
            serde_json::json!({"type": "zset", "start": 0, "entries": [[{"text": "m"}, "1.5"]]})
        );
        let checks = check_lines(&["".into(), "  # note".into(), "FLUSHDB".into(), "GET \"k".into()]);
        assert_eq!(checks.len(), 2, "blank lines and comments are left out");
        assert_eq!(
            serde_json::to_value(&checks[0]).unwrap(),
            serde_json::json!({"line": "FLUSHDB", "check": {"action": "confirm", "reason": "dangerous"}, "error": null})
        );
        assert!(checks[1].error.is_some());
    }
}
