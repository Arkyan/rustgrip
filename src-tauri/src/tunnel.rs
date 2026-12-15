//! SSH local port forwarding: binds 127.0.0.1:<random> and pipes every
//! accepted socket through a direct-tcpip channel to the remote DB.

use std::sync::{Arc, Mutex};

use russh::client;
use russh::keys::{Error as KeyError, HashAlg, PrivateKey, PrivateKeyWithHashAlg, load_secret_key};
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
            let key = load_key(path, secret)?;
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
}
