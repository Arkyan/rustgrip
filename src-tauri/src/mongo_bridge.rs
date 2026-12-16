//! TLS for MongoDB connections, done here rather than by the driver: the driver connects in plain
//! TCP to a SOCKS5 proxy on 127.0.0.1 that this module serves, and each connection it asks for
//! (one per server of a replica set) leaves with the TLS of tls.rs, the one Redis uses. So the
//! TLS modes, the CA file and the client certificate (key in its own file) behave as for the
//! other databases, rustls stays on ring, and the certificate is checked against the server's
//! real host name, also through an SSH tunnel.
//!
//! The proxy asks for a username and password (RFC 1929), random for each session and known only
//! to this session's driver: otherwise any local process could use it, while the session is open,
//! as a relay to any host, with the TLS identity (client certificate) of the connection.
//!
//! `route`: an SSH tunnel's local port. Every connection then goes through it (a tunnel forwards
//! one host and port, so the connection uses directConnection).

use std::sync::Arc;

use rustls::ClientConfig;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::error::{Error, Result};
use crate::tls::{server_name, tls_failure};

pub struct Bridge {
    pub port: u16,
    /// The SOCKS5 credentials the driver must give, random for this session.
    pub credentials: (String, String),
    /// Why the last connection failed (a TLS handshake error, a refused connection): the driver
    /// only sees the proxy refuse, this says why.
    last_error: watch::Sender<Option<String>>,
    task: JoinHandle<()>,
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Bridge {
    pub async fn start(tls: Arc<ClientConfig>, route: Option<u16>) -> Result<Bridge> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let (last_error, _) = watch::channel(None);
        let errors = last_error.clone();
        // Version 4 UUIDs come from the OS's secure random generator: 122 random bits each.
        let credentials = (uuid::Uuid::new_v4().simple().to_string(), uuid::Uuid::new_v4().simple().to_string());
        let expected = Arc::new(credentials.clone());
        let task = tokio::spawn(async move {
            while let Ok((client, _)) = listener.accept().await {
                let (tls, errors, expected) = (tls.clone(), errors.clone(), expected.clone());
                tokio::spawn(async move {
                    if let Err(e) = relay(client, tls, route, &expected).await {
                        errors.send_replace(Some(e.to_string()));
                    }
                });
            }
        });
        Ok(Bridge { port, credentials, last_error, task })
    }

    pub fn last_error(&self) -> Option<String> {
        self.last_error.borrow().clone()
    }

    /// Waits for a connection to fail, and says why: a refused TLS handshake won't get better
    /// by retrying until the driver's server selection gives up.
    pub async fn failure(&self) -> String {
        let mut rx = self.last_error.subscribe();
        loop {
            if let Some(e) = rx.borrow_and_update().clone() {
                return e;
            }
            if rx.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        }
    }
}

/// SOCKS5 replies: succeeded, general failure, connection refused, command not supported.
const OK: u8 = 0;
const FAILED: u8 = 1;
const REFUSED: u8 = 5;
const UNSUPPORTED: u8 = 7;

/// Authentication methods: username / password (RFC 1929), and "none acceptable".
const USER_PASSWORD: u8 = 2;
const NO_METHOD: u8 = 0xFF;

async fn reply<S: AsyncWrite + Unpin>(client: &mut S, code: u8) -> std::io::Result<()> {
    client.write_all(&[5, code, 0, 1, 0, 0, 0, 0, 0, 0]).await
}

/// Compares in a time that doesn't depend on where the strings differ.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The SOCKS5 handshake: username / password required and checked, CONNECT only. Gives the
/// destination asked for, or None once the client has been refused.
async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(
    client: &mut S,
    expected: &(String, String),
) -> Result<Option<(String, u16)>> {
    let mut head = [0u8; 2];
    client.read_exact(&mut head).await?;
    if head[0] != 5 {
        return Ok(None);
    }
    let mut methods = vec![0u8; head[1] as usize];
    client.read_exact(&mut methods).await?;
    if !methods.contains(&USER_PASSWORD) {
        client.write_all(&[5, NO_METHOD]).await?;
        return Ok(None);
    }
    client.write_all(&[5, USER_PASSWORD]).await?;
    let mut ver = [0u8; 2];
    client.read_exact(&mut ver).await?;
    let mut user = vec![0u8; ver[1] as usize];
    client.read_exact(&mut user).await?;
    let mut len = [0u8; 1];
    client.read_exact(&mut len).await?;
    let mut password = vec![0u8; len[0] as usize];
    client.read_exact(&mut password).await?;
    // Both compared, whatever the first gives, so the time says nothing about which one is wrong.
    let user_ok = same(&user, expected.0.as_bytes());
    let password_ok = same(&password, expected.1.as_bytes());
    if ver[0] != 1 || !(user_ok & password_ok) {
        client.write_all(&[1, 1]).await?;
        return Ok(None);
    }
    client.write_all(&[1, 0]).await?;

    let mut req = [0u8; 4];
    client.read_exact(&mut req).await?;
    if req[1] != 1 {
        reply(client, UNSUPPORTED).await?;
        return Ok(None);
    }
    let host = match req[3] {
        1 => {
            let mut ip = [0u8; 4];
            client.read_exact(&mut ip).await?;
            std::net::Ipv4Addr::from(ip).to_string()
        }
        3 => {
            let mut len = [0u8; 1];
            client.read_exact(&mut len).await?;
            let mut name = vec![0u8; len[0] as usize];
            client.read_exact(&mut name).await?;
            String::from_utf8_lossy(&name).into_owned()
        }
        4 => {
            let mut ip = [0u8; 16];
            client.read_exact(&mut ip).await?;
            std::net::Ipv6Addr::from(ip).to_string()
        }
        _ => {
            reply(client, UNSUPPORTED).await?;
            return Ok(None);
        }
    };
    let mut port = [0u8; 2];
    client.read_exact(&mut port).await?;
    Ok(Some((host, u16::from_be_bytes(port))))
}

/// One connection of the driver: the SOCKS5 handshake, then TCP to the server (or the tunnel),
/// TLS, and bytes copied both ways until either side closes.
async fn relay(
    mut client: TcpStream,
    tls: Arc<ClientConfig>,
    route: Option<u16>,
    expected: &(String, String),
) -> Result<()> {
    let _ = client.set_nodelay(true);
    let Some((host, port)) = handshake(&mut client, expected).await? else {
        return Ok(());
    };

    let tcp = match route {
        Some(local) => TcpStream::connect(("127.0.0.1", local)).await,
        None => TcpStream::connect((host.as_str(), port)).await,
    };
    let tcp = match tcp {
        Ok(t) => t,
        Err(e) => {
            reply(&mut client, REFUSED).await?;
            return Err(Error::msg(format!("Can't connect to {host}:{port}: {e}")));
        }
    };
    let _ = tcp.set_nodelay(true);
    let name = match server_name(&host) {
        Ok(n) => n,
        Err(e) => {
            reply(&mut client, FAILED).await?;
            return Err(e);
        }
    };
    let mut server = match tokio_rustls::TlsConnector::from(tls).connect(name, tcp).await {
        Ok(s) => s,
        Err(e) => {
            reply(&mut client, FAILED).await?;
            return Err(tls_failure(&e.to_string()));
        }
    };
    reply(&mut client, OK).await?;
    let _ = tokio::io::copy_bidirectional(&mut client, &mut server).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::duplex;

    fn creds() -> (String, String) {
        ("u".repeat(32), "p".repeat(32))
    }

    /// Runs the handshake against what a client sends, and gives its result and the replies.
    async fn run(sent: Vec<u8>) -> (Option<(String, u16)>, Vec<u8>) {
        let (mut ours, mut theirs) = duplex(1024);
        theirs.write_all(&sent).await.unwrap();
        let got = handshake(&mut ours, &creds()).await.unwrap();
        drop(ours);
        let mut replies = Vec::new();
        theirs.read_to_end(&mut replies).await.unwrap();
        (got, replies)
    }

    fn auth(user: &str, password: &str) -> Vec<u8> {
        let mut v = vec![1, user.len() as u8];
        v.extend(user.as_bytes());
        v.push(password.len() as u8);
        v.extend(password.as_bytes());
        v
    }

    fn connect(host: &str, port: u16) -> Vec<u8> {
        let mut v = vec![5, 1, 0, 3, host.len() as u8];
        v.extend(host.as_bytes());
        v.extend(port.to_be_bytes());
        v
    }

    #[tokio::test]
    async fn refuses_a_client_without_credentials() {
        let (got, replies) = run(vec![5, 1, 0]).await;
        assert_eq!(got, None);
        assert_eq!(replies, [5, NO_METHOD]);
    }

    #[tokio::test]
    async fn refuses_wrong_credentials() {
        let (u, p) = creds();
        for (user, password) in [(u.as_str(), "x"), ("x", p.as_str()), ("", ""), (&u[..31], p.as_str())] {
            let mut sent = vec![5, 2, 0, USER_PASSWORD];
            sent.extend(auth(user, password));
            sent.extend(connect("example.com", 27017));
            let (got, replies) = run(sent).await;
            assert_eq!(got, None, "{user} / {password}");
            assert_eq!(replies, [5, USER_PASSWORD, 1, 1]);
        }
    }

    #[tokio::test]
    async fn accepts_the_session_credentials() {
        let (u, p) = creds();
        let mut sent = vec![5, 1, USER_PASSWORD];
        sent.extend(auth(&u, &p));
        sent.extend(connect("db.example.com", 27018));
        let (got, replies) = run(sent).await;
        assert_eq!(got, Some(("db.example.com".to_string(), 27018)));
        assert_eq!(replies, [5, USER_PASSWORD, 1, 0]);
    }

    #[test]
    fn compares_whole_strings() {
        assert!(same(b"abc", b"abc"));
        assert!(!same(b"abc", b"abd"));
        assert!(!same(b"abc", b"ab"));
        assert!(!same(b"", b"a"));
    }
}
