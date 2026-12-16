//! The UI's own state (consoles and their SQL, history, favorite queries, theme, language,
//! layout), kept in `ui-state.json` next to `connections.json` rather than only in the
//! WebView's storage: it survives a cleared WebView cache and is shared by every build of the
//! app (dev and release use different WebView origins, hence different storages).
//!
//! The file is one JSON object of string values (the WebView's `rustgrip.*` storage keys);
//! the frontend decides what goes in it (src/uiState.ts).

use std::path::PathBuf;

use tokio::sync::Mutex;

use crate::error::{Error, Result};

/// Far above what the history (capped at 2000 queries) and the consoles take.
const MAX_BYTES: usize = 64 * 1024 * 1024;

pub struct UiState {
    path: PathBuf,
    /// One write at a time (they go through the same temporary file).
    lock: Mutex<()>,
}

impl UiState {
    pub fn new(dir: PathBuf) -> Self {
        Self { path: dir.join("ui-state.json"), lock: Mutex::new(()) }
    }

    /// The saved state, or None before the first save.
    pub async fn load(&self) -> Result<Option<String>> {
        let _guard = self.lock.lock().await;
        match tokio::fs::read_to_string(&self.path).await {
            Ok(text) => Ok(Some(text)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    /// Replaces the saved state, atomically: a crash leaves the old file or the new one.
    pub async fn save(&self, state: &str) -> Result<()> {
        if state.len() > MAX_BYTES {
            return Err(Error::msg("The interface state is too large to be saved"));
        }
        let value: serde_json::Value =
            serde_json::from_str(state).map_err(|_| Error::msg("The interface state isn't valid JSON"))?;
        if !value.as_object().is_some_and(|o| o.values().all(|v| v.is_string())) {
            return Err(Error::msg("The interface state must be an object of strings"));
        }
        let _guard = self.lock.lock().await;
        if let Some(dir) = self.path.parent() {
            tokio::fs::create_dir_all(dir).await?;
        }
        let tmp = self.path.with_extension("json.tmp");
        tokio::fs::write(&tmp, state).await?;
        tokio::fs::rename(&tmp, &self.path).await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn saves_and_loads_an_object_of_strings() {
        let dir = std::env::temp_dir().join(format!("rustgrip-ui-{}", uuid::Uuid::new_v4()));
        let ui = UiState::new(dir.clone());
        assert_eq!(ui.load().await.unwrap(), None, "nothing saved yet");

        let state = r#"{"rustgrip.theme":"dark","rustgrip.history.v1":"[{\"sql\":\"SELECT 1\"}]"}"#;
        ui.save(state).await.unwrap();
        assert_eq!(ui.load().await.unwrap().as_deref(), Some(state));
        assert!(!dir.join("ui-state.json.tmp").exists(), "written atomically");

        for bad in ["not json", "[1]", r#"{"k": 1}"#, r#"{"k": null}"#] {
            assert!(ui.save(bad).await.is_err(), "{bad}");
        }
        assert_eq!(ui.load().await.unwrap().as_deref(), Some(state), "a rejected save changes nothing");
        let _ = std::fs::remove_dir_all(dir);
    }
}
