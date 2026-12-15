//! SSH local port forwarding: binds 127.0.0.1:<random> and pipes every
//! accepted socket through a direct-tcpip channel to the remote DB.

use std::sync::{Arc, Mutex};

use russh::client;
use russh::keys::{HashAlg, PrivateKeyWithHashAlg, load_secret_key};
use russh::keys::{PublicKey, PublicKeyOrCertificate};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

use crate::config::{SshAuth, SshConfig};
use crate::error::{Error, Result};

pub struct Tunnel {
    pub local_port: u16,
    task: JoinHandle<()>,
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct HostKeyCheck {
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

/// Opens the tunnel. Returns it with the server's host key fingerprint so the
/// caller can remember it (trust on first use).
pub async fn open(
    ssh: &SshConfig,
    secret: Option<&str>,
    known_fingerprint: Option<String>,
    remote_host: &str,
    remote_port: u16,
) -> Result<(Tunnel, String)> {
    let config = Arc::new(client::Config {
        nodelay: true,
        keepalive_interval: Some(std::time::Duration::from_secs(30)),
        ..Default::default()
    });
    let seen = Arc::new(Mutex::new(None));
    let handler = HostKeyCheck { expected: known_fingerprint.clone(), seen: seen.clone() };

    let mut session = match client::connect(config, (ssh.host.as_str(), ssh.port), handler).await {
        Ok(s) => s,
        Err(e) => {
            let seen = seen.lock().unwrap().clone();
            return Err(match (known_fingerprint, seen) {
                (Some(known), Some(seen)) if known != seen => Error::msg(format!(
                    "SSH host key for {}:{} has CHANGED (expected {known}, got {seen}). \
                     Refusing to connect: this could be a man-in-the-middle attack.",
                    ssh.host, ssh.port
                )),
                _ => e.into(),
            });
        }
    };
    let fingerprint = seen.lock().unwrap().clone().unwrap_or_default();

    let auth = match &ssh.auth {
        SshAuth::Password => session.authenticate_password(&ssh.user, secret.unwrap_or_default()).await?,
        SshAuth::Key { path } => {
            let path = expand_home(path);
            let key = load_secret_key(&path, secret.filter(|s| !s.is_empty()))?;
            let hash = session.best_supported_rsa_hash().await?.flatten();
            session.authenticate_publickey(&ssh.user, PrivateKeyWithHashAlg::new(Arc::new(key), hash)).await?
        }
    };
    if !auth.success() {
        return Err(Error::msg(format!("SSH authentication failed for {}@{}", ssh.user, ssh.host)));
    }

    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let local_port = listener.local_addr()?.port();
    let session = Arc::new(session);
    let remote_host = if remote_host.is_empty() { "127.0.0.1".to_owned() } else { remote_host.to_owned() };

    let task = tokio::spawn(async move {
        while let Ok((mut socket, peer)) = listener.accept().await {
            let session = session.clone();
            let remote_host = remote_host.clone();
            tokio::spawn(async move {
                let channel = match session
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

    Ok((Tunnel { local_port, task }, fingerprint))
}

fn expand_home(path: &str) -> std::path::PathBuf {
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
}
