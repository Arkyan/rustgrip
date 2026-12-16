//! SSH local port forwarding: binds 127.0.0.1:<random> and pipes every
//! accepted socket through a direct-tcpip channel to the remote DB.
//! The SSH server may itself be reached through a jump host (ProxyJump): an SSH
//! session to the jump host, a direct-tcpip channel to the server, and the
//! second SSH session over that channel.

use std::future::Future;
use std::sync::{Arc, Mutex};

use russh::client;
use russh::keys::agent::AgentIdentity;
use russh::keys::agent::client::{AgentClient, AgentStream};
use russh::keys::{Error as KeyError, HashAlg, PrivateKey, PrivateKeyWithHashAlg, load_secret_key};
use russh::keys::{PublicKey, PublicKeyOrCertificate};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

use crate::config::{Secrets, SshAuth, SshConfig};
use crate::error::{Error, Result};

/// A connection to an SSH agent, whatever carries it (Unix socket, named pipe, Pageant).
pub type Agent = AgentClient<Box<dyn AgentStream + Send + Unpin>>;

/// Host key fingerprints (SHA256) of the SSH server and of its jump host.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HostKeys {
    pub server: Option<String>,
    pub jump: Option<String>,
}

/// known_hosts entries for the SSH server and its jump host. A host reached directly is
/// "host:port"; the server behind a jump host is resolved by the jump host, so its entry
/// names both ("10.0.0.5:22" behind two bastions are two different machines).
pub fn known_host_ids(ssh: &SshConfig) -> (String, Option<String>) {
    match &ssh.jump {
        None => (format!("{}:{}", ssh.host, ssh.port), None),
        Some(j) => {
            let jump = format!("{}:{}", j.host, j.port);
            (format!("{}:{} via {jump}", ssh.host, ssh.port), Some(jump))
        }
    }
}

pub struct Tunnel {
    pub local_port: u16,
    task: JoinHandle<()>,
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub(crate) struct HostKeyCheck {
    expected: Option<String>,
    seen: Arc<Mutex<Option<String>>>,
}

fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256).to_string()
}

impl client::Handler for HostKeyCheck {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> std::result::Result<bool, Self::Error> {
        let fp = match key {
            PublicKeyOrCertificate::PublicKey { key, .. } => fingerprint(key),
            PublicKeyOrCertificate::Certificate(cert) => cert.public_key().fingerprint(HashAlg::Sha256).to_string(),
        };
        let ok = self.expected.as_ref().is_none_or(|e| *e == fp);
        *self.seen.lock().unwrap() = Some(fp);
        Ok(ok)
    }
}

/// Opens the tunnel. Returns it with the host key fingerprints seen (SSH server, jump
/// host) so the caller can remember them (trust on first use).
pub async fn open(
    ssh: &SshConfig,
    secrets: &Secrets,
    known: HostKeys,
    remote_host: &str,
    remote_port: u16,
) -> Result<(Tunnel, HostKeys)> {
    open_with(ssh, secrets, known, remote_host, remote_port, system_agents).await
}

/// An authenticated SSH session to the server, reached through its jump host if it has one.
pub(crate) struct SshSession {
    pub handle: client::Handle<HostKeyCheck>,
    // The server session runs over a channel of the jump host's: kept open as long as it.
    _jump: Option<client::Handle<HostKeyCheck>>,
}

/// Connects and authenticates to the SSH server (through its jump host). Returns the session
/// with the host key fingerprints seen, for the caller to remember (trust on first use).
pub(crate) async fn connect(ssh: &SshConfig, secrets: &Secrets, known: HostKeys) -> Result<(SshSession, HostKeys)> {
    connect_with(ssh, secrets, known, system_agents).await
}

/// [`connect`], with the way to reach the SSH agent given (tests use an in-process agent).
pub(crate) async fn connect_with<A, F>(
    ssh: &SshConfig,
    secrets: &Secrets,
    known: HostKeys,
    agents: A,
) -> Result<(SshSession, HostKeys)>
where
    A: Fn() -> F,
    F: Future<Output = Result<Vec<Agent>>>,
{
    let config = Arc::new(client::Config {
        nodelay: true,
        keepalive_interval: Some(std::time::Duration::from_secs(30)),
        ..Default::default()
    });
    let (server_id, jump_id) = known_host_ids(ssh);
    let mut seen = HostKeys::default();

    let jump = match (&ssh.jump, jump_id) {
        (Some(j), Some(id)) => {
            let (mut session, fp) = handshake(config.clone(), None, &j.host, j.port, &id, known.jump).await?;
            seen.jump = fp;
            let secret = secrets.jump_secret.as_deref();
            authenticate(&mut session, &j.user, &j.host, &j.auth, secret, &agents).await?;
            Some(session)
        }
        _ => None,
    };
    let (mut session, fp) = handshake(config, jump.as_ref(), &ssh.host, ssh.port, &server_id, known.server).await?;
    seen.server = fp;
    authenticate(&mut session, &ssh.user, &ssh.host, &ssh.auth, secrets.ssh_secret.as_deref(), &agents).await?;
    Ok((SshSession { handle: session, _jump: jump }, seen))
}

/// [`open`], with the way to reach the SSH agent given (tests use an in-process agent).
async fn open_with<A, F>(
    ssh: &SshConfig,
    secrets: &Secrets,
    known: HostKeys,
    remote_host: &str,
    remote_port: u16,
    agents: A,
) -> Result<(Tunnel, HostKeys)>
where
    A: Fn() -> F,
    F: Future<Output = Result<Vec<Agent>>>,
{
    let (ssh_session, seen) = connect_with(ssh, secrets, known, agents).await?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let local_port = listener.local_addr()?.port();
    let session = Arc::new(ssh_session);
    let remote_host = if remote_host.is_empty() { "127.0.0.1".to_owned() } else { remote_host.to_owned() };

    let task = tokio::spawn(async move {
        while let Ok((mut socket, peer)) = listener.accept().await {
            let session = session.clone();
            let remote_host = remote_host.clone();
            tokio::spawn(async move {
                let channel = match session
                    .handle
                    .channel_open_direct_tcpip(
                        remote_host,
                        remote_port as u32,
                        peer.ip().to_string(),
                        peer.port() as u32,
                    )
                    .await
                {
                    Ok(c) => c,
                    Err(e) => {
                        eprintln!("ssh tunnel: cannot open channel: {e}");
                        return;
                    }
                };
                let mut stream = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut socket, &mut stream).await;
            });
        }
    });

    Ok((Tunnel { local_port, task }, seen))
}

/// SSH handshake with `host:port`, directly or through a direct-tcpip channel of `via`
/// (the jump host's session). The host key is checked against `known`; `id` is its
/// known_hosts entry. Returns the session and the fingerprint seen.
async fn handshake(
    config: Arc<client::Config>,
    via: Option<&client::Handle<HostKeyCheck>>,
    host: &str,
    port: u16,
    id: &str,
    known: Option<String>,
) -> Result<(client::Handle<HostKeyCheck>, Option<String>)> {
    let seen = Arc::new(Mutex::new(None));
    let handler = HostKeyCheck { expected: known.clone(), seen: seen.clone() };
    let connected = match via {
        None => client::connect(config, (host, port), handler).await,
        Some(jump) => {
            let channel = jump
                .channel_open_direct_tcpip(host, port as u32, "127.0.0.1", 0)
                .await
                .map_err(|e| Error::msg(format!("The jump host can't reach the SSH server {host}:{port} ({e})")))?;
            client::connect_stream(config, channel.into_stream(), handler).await
        }
    };
    let seen = seen.lock().unwrap().clone();
    match connected {
        Ok(session) => Ok((session, seen)),
        Err(e) => Err(match (known, seen) {
            (Some(known), Some(seen)) if known != seen => Error::msg(format!(
                "SSH host key for {id} has CHANGED (expected {known}, got {seen}). \
                 Refusing to connect: this could be a man-in-the-middle attack."
            )),
            _ => e.into(),
        }),
    }
}

async fn authenticate<A, F>(
    session: &mut client::Handle<HostKeyCheck>,
    user: &str,
    host: &str,
    auth: &SshAuth,
    secret: Option<&str>,
    agents: &A,
) -> Result<()>
where
    A: Fn() -> F,
    F: Future<Output = Result<Vec<Agent>>>,
{
    let accepted = match auth {
        SshAuth::Password => session.authenticate_password(user, secret.unwrap_or_default()).await?.success(),
        SshAuth::Key { path } => {
            let key = load_key(path, secret)?;
            let hash = session.best_supported_rsa_hash().await?.flatten();
            session.authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash)).await?.success()
        }
        SshAuth::Agent => return agent_auth(session, user, host, agents().await?).await,
    };
    if accepted { Ok(()) } else { Err(Error::msg(format!("SSH authentication failed for {user}@{host}"))) }
}

/// Offers each key of each agent until the server accepts one.
async fn agent_auth(
    session: &mut client::Handle<HostKeyCheck>,
    user: &str,
    host: &str,
    agents: Vec<Agent>,
) -> Result<()> {
    let rsa_hash = session.best_supported_rsa_hash().await?.flatten();
    let (mut reachable, mut offered) = (false, 0);
    for mut agent in agents {
        // Pageant "connects" even when it isn't running: the first request tells.
        let Ok(identities) = agent.request_identities().await else { continue };
        reachable = true;
        for identity in identities {
            offered += 1;
            let hash = if identity.public_key().algorithm().is_rsa() { rsa_hash } else { None };
            let result = match identity {
                AgentIdentity::PublicKey { key, .. } => {
                    session.authenticate_publickey_with(user, key, hash, &mut agent).await
                }
                AgentIdentity::Certificate { certificate, .. } => {
                    session.authenticate_certificate_with(user, certificate, hash, &mut agent).await
                }
            };
            // An error is the agent declining to sign (a confirmation refused...): next key.
            if result.is_ok_and(|r| r.success()) {
                return Ok(());
            }
        }
    }
    Err(agent_failure(reachable, offered, user, host))
}

fn agent_failure(reachable: bool, offered: usize, user: &str, host: &str) -> Error {
    match (reachable, offered) {
        (false, _) => Error::msg(NO_AGENT),
        (true, 0) => Error::msg("The SSH agent holds no keys: add one with ssh-add"),
        _ => Error::msg(format!("None of the SSH agent's keys was accepted for {user}@{host}")),
    }
}

#[cfg(windows)]
const NO_AGENT: &str = "No SSH agent is running: start the OpenSSH Authentication Agent service or Pageant";
#[cfg(not(windows))]
const NO_AGENT: &str = "No SSH agent is running: SSH_AUTH_SOCK doesn't lead to one";

#[cfg(windows)]
const OPENSSH_AGENT_PIPE: &str = r"\\.\pipe\openssh-ssh-agent";

/// The agents of this machine: Windows' OpenSSH agent, then Pageant.
#[cfg(windows)]
async fn system_agents() -> Result<Vec<Agent>> {
    let mut agents = Vec::new();
    if let Ok(agent) = AgentClient::connect_named_pipe(OPENSSH_AGENT_PIPE).await {
        agents.push(agent.dynamic());
    }
    if let Ok(agent) = AgentClient::connect_pageant().await {
        agents.push(agent.dynamic());
    }
    Ok(agents)
}

/// The agent `SSH_AUTH_SOCK` points to.
#[cfg(unix)]
async fn system_agents() -> Result<Vec<Agent>> {
    match AgentClient::connect_env().await {
        Ok(agent) => Ok(vec![agent.dynamic()]),
        Err(KeyError::EnvVar(_)) => Err(Error::msg("No SSH agent found: SSH_AUTH_SOCK isn't set")),
        Err(_) => Ok(Vec::new()),
    }
}

/// Reads a private key (OpenSSH, PEM, PKCS#8 or PuTTY), decrypting it with `passphrase`.
/// Errors say what to do: the raw ones ("The key is encrypted") don't.
fn load_key(path: &str, passphrase: Option<&str>) -> Result<PrivateKey> {
    let full = expand_home(path);
    let passphrase = passphrase.filter(|s| !s.is_empty());
    load_secret_key(&full, passphrase).map_err(|e| match e {
        KeyError::KeyIsEncrypted => {
            Error::msg(format!("The SSH key {path} is protected by a passphrase: enter it in \"Key passphrase\""))
        }
        KeyError::IO(io) => Error::msg(format!("Can't read the SSH key {path}: {io}")),
        e if passphrase.is_some() => Error::msg(format!("Can't decrypt the SSH key {path}: wrong passphrase? ({e})")),
        e => e.into(),
    })
}

pub(crate) fn expand_home(path: &str) -> std::path::PathBuf {
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\"))
        && let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
    {
        return std::path::PathBuf::from(home).join(rest);
    }
    path.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn home_is_expanded_in_key_paths() {
        assert_eq!(expand_home("/etc/key"), std::path::PathBuf::from("/etc/key"));
        assert_eq!(expand_home("~user/key"), std::path::PathBuf::from("~user/key"), "only ~/ is the home");
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).unwrap();
        assert_eq!(expand_home("~/.ssh/id_ed25519"), std::path::PathBuf::from(&home).join(".ssh/id_ed25519"));
        assert_eq!(expand_home(r"~\.ssh\id"), std::path::PathBuf::from(&home).join(r".ssh\id"));
    }

    /// Deterministic RNG: encrypting a test key needs one, its quality doesn't matter here.
    struct Counter(u8);
    impl russh::keys::ssh_key::rand_core::TryRng for Counter {
        type Error = std::convert::Infallible;
        fn try_next_u32(&mut self) -> std::result::Result<u32, Self::Error> {
            self.0 = self.0.wrapping_add(1);
            Ok(u32::from(self.0))
        }
        fn try_next_u64(&mut self) -> std::result::Result<u64, Self::Error> {
            self.0 = self.0.wrapping_add(1);
            Ok(u64::from(self.0))
        }
        fn try_fill_bytes(&mut self, dst: &mut [u8]) -> std::result::Result<(), Self::Error> {
            for b in dst {
                self.0 = self.0.wrapping_add(1);
                *b = self.0;
            }
            Ok(())
        }
    }
    impl russh::keys::ssh_key::rand_core::TryCryptoRng for Counter {}

    #[test]
    fn passphrase_protected_keys() {
        use russh::keys::ssh_key::{LineEnding, private::Ed25519Keypair};
        let key = PrivateKey::from(Ed25519Keypair::from_seed(&[7; 32]));
        let encrypted = key.encrypt(&mut Counter(0), "s3cret").unwrap();
        let dir = std::env::temp_dir().join(format!("rustgrip-key-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("id_ed25519");
        std::fs::write(&path, encrypted.to_openssh(LineEnding::LF).unwrap()).unwrap();
        let path = path.to_str().unwrap();

        let loaded = load_key(path, Some("s3cret")).expect("decrypted with the passphrase");
        assert_eq!(loaded.public_key(), key.public_key());

        let missing = load_key(path, None).unwrap_err().to_string();
        assert!(missing.contains("protected by a passphrase"), "{missing}");
        assert!(load_key(path, Some("")).unwrap_err().to_string().contains("protected by a passphrase"));
        let wrong = load_key(path, Some("nope")).unwrap_err().to_string();
        assert!(wrong.contains("wrong passphrase"), "{wrong}");
        let absent = load_key(&format!("{path}.missing"), None).unwrap_err().to_string();
        assert!(absent.starts_with("Can't read the SSH key"), "{absent}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn known_hosts_entries_of_the_server_and_the_jump_host() {
        let mut ssh =
            SshConfig { host: "10.0.0.5".into(), port: 22, user: "u".into(), auth: SshAuth::Agent, jump: None };
        assert_eq!(known_host_ids(&ssh), ("10.0.0.5:22".to_owned(), None), "unchanged without a jump host");
        ssh.jump = Some(crate::config::JumpHost {
            host: "bastion".into(),
            port: 2222,
            user: "j".into(),
            auth: SshAuth::Password,
        });
        let (server, jump) = known_host_ids(&ssh);
        assert_eq!(server, "10.0.0.5:22 via bastion:2222", "the server's name is resolved by the jump host");
        assert_eq!(jump.as_deref(), Some("bastion:2222"), "the jump host is keyed as if reached directly");
    }

    #[test]
    fn agent_errors_say_what_is_wrong() {
        assert_eq!(agent_failure(false, 0, "u", "h").to_string(), NO_AGENT);
        assert_eq!(agent_failure(true, 0, "u", "h").to_string(), "The SSH agent holds no keys: add one with ssh-add");
        assert_eq!(agent_failure(true, 2, "u", "h").to_string(), "None of the SSH agent's keys was accepted for u@h");
    }

    // ---- in-process SSH servers and agent ------------------------------------------------

    use russh::keys::ssh_key::private::Ed25519Keypair;
    use russh::server::{Auth, ChannelOpenHandle, Msg, Session, VerifiedPublicKey};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    fn ed25519(seed: u8) -> PrivateKey {
        PrivateKey::from(Ed25519Keypair::from_seed(&[seed; 32]))
    }

    /// Accepts one password or one public key, and forwards direct-tcpip channels.
    #[derive(Clone)]
    struct TestServer {
        password: Option<&'static str>,
        key: Option<PublicKey>,
    }

    impl russh::server::Handler for TestServer {
        type Error = russh::Error;

        async fn auth_password(&mut self, _: &str, password: &str) -> std::result::Result<Auth, Self::Error> {
            Ok(if self.password == Some(password) { Auth::Accept } else { Auth::reject() })
        }

        async fn auth_publickey(
            &mut self,
            _: &str,
            key: VerifiedPublicKey<'_>,
        ) -> std::result::Result<Auth, Self::Error> {
            let ok = self.key.as_ref().is_some_and(|k| k.key_data() == key.public_key.key_data());
            Ok(if ok { Auth::Accept } else { Auth::reject() })
        }

        async fn channel_open_direct_tcpip(
            &mut self,
            channel: russh::Channel<Msg>,
            host: &str,
            port: u32,
            _: &str,
            _: u32,
            reply: ChannelOpenHandle,
            _: &mut Session,
        ) -> std::result::Result<(), Self::Error> {
            let Ok(mut socket) = TcpStream::connect((host, port as u16)).await else {
                reply.reject(russh::ChannelOpenFailure::ConnectFailed).await;
                return Ok(());
            };
            reply.accept().await;
            tokio::spawn(async move {
                let mut stream = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut socket, &mut stream).await;
            });
            Ok(())
        }
    }

    async fn ssh_server(handler: TestServer, host_key_seed: u8) -> u16 {
        let config = Arc::new(russh::server::Config {
            keys: vec![ed25519(host_key_seed)],
            auth_rejection_time: std::time::Duration::ZERO,
            auth_rejection_time_initial: Some(std::time::Duration::ZERO),
            ..Default::default()
        });
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let (config, handler) = (config.clone(), handler.clone());
                tokio::spawn(async move {
                    if let Ok(running) = russh::server::run_stream(config, socket, handler).await {
                        let _ = running.await;
                    }
                });
            }
        });
        port
    }

    async fn echo_server() -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let (mut r, mut w) = socket.split();
                    let _ = tokio::io::copy(&mut r, &mut w).await;
                });
            }
        });
        port
    }

    /// An SSH agent holding `keys`, served in-process over a pipe.
    async fn agent_holding(keys: Vec<PrivateKey>) -> Result<Vec<Agent>> {
        let (client, server) = tokio::io::duplex(64 * 1024);
        let connections = futures_util::stream::iter([Ok::<_, std::io::Error>(server)]);
        tokio::spawn(russh::keys::agent::server::serve(connections, ()));
        let mut agent = AgentClient::connect(client);
        for key in &keys {
            agent.add_identity(key, &[]).await?;
        }
        Ok(vec![agent.dynamic()])
    }

    #[tokio::test]
    async fn agent_auth_through_a_jump_host() {
        let user_key = ed25519(1);
        let other_key = ed25519(2);
        let server_port = ssh_server(TestServer { password: None, key: Some(user_key.public_key().clone()) }, 11).await;
        let jump_port = ssh_server(TestServer { password: Some("jump-pw"), key: None }, 12).await;
        let db_port = echo_server().await;

        let ssh = SshConfig {
            host: "127.0.0.1".into(),
            port: server_port,
            user: "deploy".into(),
            auth: SshAuth::Agent,
            jump: Some(crate::config::JumpHost {
                host: "127.0.0.1".into(),
                port: jump_port,
                user: "me".into(),
                auth: SshAuth::Password,
            }),
        };
        let secrets = Secrets { jump_secret: Some("jump-pw".into()), ..Default::default() };
        // The agent's first key isn't the server's: the next one is tried.
        let agent = || agent_holding(vec![ed25519(2), ed25519(1)]);

        let (tunnel, seen) =
            open_with(&ssh, &secrets, HostKeys::default(), "127.0.0.1", db_port, agent).await.expect("tunnel");
        let mut socket = TcpStream::connect(("127.0.0.1", tunnel.local_port)).await.unwrap();
        socket.write_all(b"ping").await.unwrap();
        let mut buf = [0; 4];
        socket.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"ping", "the tunnel reaches the database through both hops");
        assert_eq!(seen.server.as_deref(), Some(fingerprint(ed25519(11).public_key()).as_str()));
        assert_eq!(seen.jump.as_deref(), Some(fingerprint(ed25519(12).public_key()).as_str()));
        drop(tunnel);

        // Known keys: accepted. A changed one, of either host, blocks the connection.
        let (_again, _) = open_with(&ssh, &secrets, seen.clone(), "", db_port, agent).await.expect("known keys");
        let changed = HostKeys { jump: Some("SHA256:other".into()), ..seen.clone() };
        let err = open_with(&ssh, &secrets, changed, "", db_port, agent).await.err().unwrap().to_string();
        assert!(err.starts_with(&format!("SSH host key for 127.0.0.1:{jump_port} has CHANGED")), "{err}");
        let changed = HostKeys { server: Some("SHA256:other".into()), ..seen.clone() };
        let err = open_with(&ssh, &secrets, changed, "", db_port, agent).await.err().unwrap().to_string();
        let server_id = format!("127.0.0.1:{server_port} via 127.0.0.1:{jump_port}");
        assert!(err.starts_with(&format!("SSH host key for {server_id} has CHANGED")), "{err}");

        // Authentication errors, per hop.
        let wrong = Secrets { jump_secret: Some("nope".into()), ..Default::default() };
        let err = open_with(&ssh, &wrong, seen.clone(), "", db_port, agent).await.err().unwrap().to_string();
        assert_eq!(err, "SSH authentication failed for me@127.0.0.1");
        let only_other = || agent_holding(vec![other_key.clone()]);
        let err = open_with(&ssh, &secrets, seen.clone(), "", db_port, only_other).await.err().unwrap().to_string();
        assert_eq!(err, "None of the SSH agent's keys was accepted for deploy@127.0.0.1");
        let empty = || agent_holding(Vec::new());
        let err = open_with(&ssh, &secrets, seen.clone(), "", db_port, empty).await.err().unwrap().to_string();
        assert_eq!(err, "The SSH agent holds no keys: add one with ssh-add");
        let none = || async { Ok(Vec::new()) };
        let err = open_with(&ssh, &secrets, seen, "", db_port, none).await.err().unwrap().to_string();
        assert_eq!(err, NO_AGENT);

        // The jump host can't reach the SSH server.
        let closed = TcpListener::bind(("127.0.0.1", 0)).await.unwrap().local_addr().unwrap().port();
        let unreachable = SshConfig { port: closed, ..ssh };
        let err = open_with(&unreachable, &secrets, HostKeys::default(), "", db_port, agent).await.err().unwrap();
        let err = err.to_string();
        assert!(err.starts_with(&format!("The jump host can't reach the SSH server 127.0.0.1:{closed} (")), "{err}");
    }
}
