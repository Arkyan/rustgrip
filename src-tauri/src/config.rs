//! Saved connections, persisted as JSON in the app config dir.
//! Secrets never touch that file: they live in the OS keychain.

use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::error::Result;

const KEYRING_SERVICE: &str = "rustgrip";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DbKind {
    Sqlite,
    Mysql,
    Mariadb,
    Postgres,
}

impl DbKind {
    pub fn default_port(self) -> u16 {
        match self {
            DbKind::Sqlite => 0,
            DbKind::Mysql | DbKind::Mariadb => 3306,
            DbKind::Postgres => 5432,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum SshAuth {
    Password,
    Key { path: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfig {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: SshAuth,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionConfig {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub kind: DbKind,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub database: Option<String>,
    /// SQLite only.
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default)]
    pub ssh: Option<SshConfig>,
    #[serde(default)]
    pub color: Option<String>,
    /// Set when the connection was created from a detected Docker container.
    #[serde(default)]
    pub docker_container: Option<String>,
    /// TLS to the server (MySQL / MariaDB / Postgres).
    #[serde(default)]
    pub ssl_mode: SslMode,
    /// CA certificate (PEM) to check the server against, instead of the system roots.
    #[serde(default)]
    pub ssl_ca: Option<String>,
}

/// How hard to insist on TLS. `Prefer` (the default, as in libpq and the MySQL client)
/// encrypts when the server offers it but accepts any certificate: it doesn't stop a
/// man in the middle. `VerifyCa` checks the certificate chain, `VerifyFull` the host name too.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SslMode {
    Disable,
    #[default]
    Prefer,
    Require,
    VerifyCa,
    VerifyFull,
}

/// Secrets supplied alongside a config. `None` means "keep what is stored".
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Secrets {
    pub password: Option<String>,
    /// SSH password, or passphrase of the SSH key.
    pub ssh_secret: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct StoreFile {
    connections: Vec<ConnectionConfig>,
    /// "host:port" -> SHA256 fingerprint, trust-on-first-use.
    #[serde(default)]
    known_hosts: HashMap<String, String>,
}

pub struct Store {
    path: PathBuf,
    data: StoreFile,
}

impl Store {
    pub fn load(dir: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&dir)?;
        let path = dir.join("connections.json");
        let data = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => StoreFile::default(),
            Err(e) => return Err(e.into()),
        };
        Ok(Self { path, data })
    }

    fn flush(&self) -> Result<()> {
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(&self.data)?)?;
        std::fs::rename(tmp, &self.path)?;
        Ok(())
    }

    pub fn list(&self) -> Vec<ConnectionConfig> {
        self.data.connections.clone()
    }

    pub fn get(&self, id: &str) -> Option<ConnectionConfig> {
        self.data.connections.iter().find(|c| c.id == id).cloned()
    }

    pub fn upsert(&mut self, mut cfg: ConnectionConfig, secrets: &Secrets) -> Result<ConnectionConfig> {
        if cfg.id.is_empty() {
            cfg.id = uuid::Uuid::new_v4().to_string();
        }
        save_secrets(&cfg.id, secrets)?;
        match self.data.connections.iter_mut().find(|c| c.id == cfg.id) {
            Some(existing) => *existing = cfg.clone(),
            None => self.data.connections.push(cfg.clone()),
        }
        self.flush()?;
        Ok(cfg)
    }

    pub fn remove(&mut self, id: &str) -> Result<()> {
        self.data.connections.retain(|c| c.id != id);
        for slot in ["db", "ssh"] {
            if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, &format!("{id}:{slot}")) {
                let _ = entry.delete_credential();
            }
        }
        self.flush()
    }

    pub fn known_host(&self, host_port: &str) -> Option<String> {
        self.data.known_hosts.get(host_port).cloned()
    }

    pub fn trust_host(&mut self, host_port: String, fingerprint: String) -> Result<()> {
        self.data.known_hosts.insert(host_port, fingerprint);
        self.flush()
    }
}

fn save_secrets(id: &str, secrets: &Secrets) -> Result<()> {
    for (slot, value) in [("db", &secrets.password), ("ssh", &secrets.ssh_secret)] {
        let Some(value) = value else { continue };
        let entry = keyring::Entry::new(KEYRING_SERVICE, &format!("{id}:{slot}"))?;
        if value.is_empty() {
            let _ = entry.delete_credential();
        } else {
            entry.set_password(value)?;
        }
    }
    Ok(())
}

/// Fills missing secrets from the keychain.
pub fn resolve_secrets(id: &str, given: Secrets) -> Secrets {
    let read =
        |slot: &str| keyring::Entry::new(KEYRING_SERVICE, &format!("{id}:{slot}")).and_then(|e| e.get_password()).ok();
    Secrets { password: given.password.or_else(|| read("db")), ssh_secret: given.ssh_secret.or_else(|| read("ssh")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(name: &str) -> ConnectionConfig {
        ConnectionConfig {
            id: String::new(),
            name: name.into(),
            kind: DbKind::Postgres,
            host: "localhost".into(),
            port: 5432,
            user: "me".into(),
            database: Some("app".into()),
            file_path: None,
            ssh: None,
            color: None,
            docker_container: None,
            ssl_mode: Default::default(),
            ssl_ca: None,
        }
    }

    #[test]
    fn store_persists_connections_and_known_hosts() {
        let dir = std::env::temp_dir().join(format!("rustgrip-store-{}", uuid::Uuid::new_v4()));
        let mut store = Store::load(dir.clone()).unwrap();
        assert!(store.list().is_empty(), "a missing file is an empty store");

        // No secrets given: the keychain isn't touched.
        let saved = store.upsert(cfg("dev"), &Secrets::default()).unwrap();
        assert!(!saved.id.is_empty(), "new connections get an id");
        let mut renamed = saved.clone();
        renamed.name = "dev db".into();
        store.upsert(renamed, &Secrets::default()).unwrap();
        store.upsert(cfg("prod"), &Secrets::default()).unwrap();
        store.trust_host("bastion:22".into(), "SHA256:abc".into()).unwrap();

        let store = Store::load(dir.clone()).unwrap();
        let names: Vec<_> = store.list().into_iter().map(|c| c.name).collect();
        assert_eq!(names, ["dev db", "prod"], "updated in place, order kept");
        assert_eq!(store.get(&saved.id).unwrap().database.as_deref(), Some("app"));
        assert_eq!(store.known_host("bastion:22").as_deref(), Some("SHA256:abc"));
        assert_eq!(store.known_host("other:22"), None);
        assert!(!dir.join("connections.json.tmp").exists(), "written atomically");

        let raw = std::fs::read_to_string(dir.join("connections.json")).unwrap();
        assert!(!raw.to_lowercase().contains("password"), "no secrets in the file");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn config_json_defaults() {
        let c: ConnectionConfig =
            serde_json::from_str(r#"{"name":"local","kind":"sqlite","filePath":"/tmp/a.db"}"#).unwrap();
        assert_eq!(c.id, "");
        assert_eq!(c.port, 0);
        assert!(c.ssh.is_none());
        let ssh: SshConfig =
            serde_json::from_str(r#"{"host":"h","port":22,"user":"u","auth":{"type":"key","path":"~/.ssh/id"}}"#)
                .unwrap();
        assert!(matches!(ssh.auth, SshAuth::Key { ref path } if path == "~/.ssh/id"));
        assert_eq!(DbKind::Mariadb.default_port(), 3306);
        assert_eq!(DbKind::Postgres.default_port(), 5432);
    }
}
