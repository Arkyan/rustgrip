//! TLS for MongoDB connections, done here rather than by the driver: the driver connects in plain
//! TCP to a SOCKS5 proxy on 127.0.0.1 that this module serves, and each connection it asks for
//! (one per server of a replica set) leaves with the TLS of tls.rs, the one Redis uses. So the
//! TLS modes, the CA file and the client certificate (key in its own file) behave as for the
//! other databases, rustls stays on ring, and the certificate is checked against the server's
//! real host name, also through an SSH tunnel.
//!
//! `route`: an SSH tunnel's local port. Every connection then goes through it (a tunnel forwards
//! one host and port, so the connection uses directConnection).

use std::sync::Arc;

use rustls::ClientConfig;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::error::{Error, Result};
use crate::tls::{server_name, tls_failure};

pub struct Bridge {
    pub port: u16,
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
        let task = tokio::spawn(async move {
            while let Ok((client, _)) = listener.accept().await {
                let (tls, errors) = (tls.clone(), errors.clone());
                tokio::spawn(async move {
                    if let Err(e) = relay(client, tls, route).await {
                        errors.send_replace(Some(e.to_string()));
                    }
                });
            }
        });
        Ok(Bridge { port, last_error, task })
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

async fn reply(client: &mut TcpStream, code: u8) -> std::io::Result<()> {
    client.write_all(&[5, code, 0, 1, 0, 0, 0, 0, 0, 0]).await
}

/// One connection of the driver: the SOCKS5 handshake (no authentication, CONNECT only), then
/// TCP to the server (or the tunnel), TLS, and bytes copied both ways until either side closes.
async fn relay(mut client: TcpStream, tls: Arc<ClientConfig>, route: Option<u16>) -> Result<()> {
    let _ = client.set_nodelay(true);
    let mut head = [0u8; 2];
    client.read_exact(&mut head).await?;
    if head[0] != 5 {
        return Ok(());
    }
    let mut methods = vec![0u8; head[1] as usize];
    client.read_exact(&mut methods).await?;
    client.write_all(&[5, 0]).await?;
    let mut req = [0u8; 4];
    client.read_exact(&mut req).await?;
    if req[1] != 1 {
        reply(&mut client, UNSUPPORTED).await?;
        return Ok(());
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
            reply(&mut client, UNSUPPORTED).await?;
            return Ok(());
        }
    };
    let mut port = [0u8; 2];
    client.read_exact(&mut port).await?;
    let port = u16::from_be_bytes(port);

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
