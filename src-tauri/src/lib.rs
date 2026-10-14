mod config;
mod db;
mod docker;
mod error;
mod tunnel;

use std::collections::HashMap;
use std::sync::Arc;

use serde::Serialize;
use tauri::{Manager, State};
use tokio::sync::{Mutex, RwLock};

use config::{ConnectionConfig, Secrets, Store};
use db::{ColumnInfo, SchemaGraph, ScriptResult, Session, TableChanges, TableInfo, TableMeta, TablePage, TableQuery};
use error::{Error, Result};

struct AppState {
    store: Mutex<Store>,
    sessions: RwLock<HashMap<String, Arc<Session>>>,
}

impl AppState {
    async fn session(&self, id: &str) -> Result<Arc<Session>> {
        self.sessions.read().await.get(id).cloned().ok_or_else(|| Error::msg("Not connected"))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectInfo {
    version: String,
    namespaces: Vec<String>,
    tunnel_port: Option<u16>,
}

/// Opens the SSH tunnel if configured, then the DB session.
async fn open_session(state: &AppState, cfg: &ConnectionConfig, secrets: &Secrets) -> Result<(Session, Option<u16>)> {
    let mut tunnel_port = None;
    let tunnel = match &cfg.ssh {
        Some(ssh) => {
            let key = format!("{}:{}", ssh.host, ssh.port);
            let known = state.store.lock().await.known_host(&key);
            let remote_port = if cfg.port == 0 { cfg.kind.default_port() } else { cfg.port };
            let (t, fingerprint) =
                tunnel::open(ssh, secrets.ssh_secret.as_deref(), known.clone(), &cfg.host, remote_port).await?;
            if known.is_none() && !fingerprint.is_empty() {
                state.store.lock().await.trust_host(key, fingerprint)?;
            }
            tunnel_port = Some(t.local_port);
            Some(t)
        }
        None => None,
    };
    let session = Session::open(cfg, secrets.password.as_deref(), tunnel).await?;
    Ok((session, tunnel_port))
}

fn secrets_for(cfg: &ConnectionConfig, given: Secrets) -> Secrets {
    if cfg.id.is_empty() { given } else { config::resolve_secrets(&cfg.id, given) }
}

#[tauri::command]
async fn list_connections(state: State<'_, AppState>) -> Result<Vec<ConnectionConfig>> {
    Ok(state.store.lock().await.list())
}

#[tauri::command]
async fn save_connection(
    state: State<'_, AppState>,
    config: ConnectionConfig,
    secrets: Secrets,
) -> Result<ConnectionConfig> {
    state.store.lock().await.upsert(config, &secrets)
}

#[tauri::command]
async fn delete_connection(state: State<'_, AppState>, id: String) -> Result<()> {
    if let Some(s) = state.sessions.write().await.remove(&id) {
        s.close().await;
    }
    state.store.lock().await.remove(&id)
}

#[tauri::command]
async fn test_connection(state: State<'_, AppState>, config: ConnectionConfig, secrets: Secrets) -> Result<String> {
    let secrets = secrets_for(&config, secrets);
    let (session, _) = open_session(&state, &config, &secrets).await?;
    let version = session.version.clone();
    session.close().await;
    Ok(version)
}

#[tauri::command]
async fn connect(state: State<'_, AppState>, id: String) -> Result<ConnectInfo> {
    if let Some(s) = state.sessions.read().await.get(&id).cloned() {
        return Ok(ConnectInfo { version: s.version.clone(), namespaces: s.namespaces().await?, tunnel_port: None });
    }
    let cfg = state.store.lock().await.get(&id).ok_or_else(|| Error::msg("Unknown connection"))?;
    let secrets = config::resolve_secrets(&id, Secrets::default());
    let (session, tunnel_port) = open_session(&state, &cfg, &secrets).await?;
    let session = Arc::new(session);
    let info = ConnectInfo { version: session.version.clone(), namespaces: session.namespaces().await?, tunnel_port };
    state.sessions.write().await.insert(id, session);
    Ok(info)
}

#[tauri::command]
async fn disconnect(state: State<'_, AppState>, id: String) -> Result<()> {
    if let Some(s) = state.sessions.write().await.remove(&id) {
        s.close().await;
    }
    Ok(())
}

#[tauri::command]
async fn list_namespaces(state: State<'_, AppState>, id: String) -> Result<Vec<String>> {
    state.session(&id).await?.namespaces().await
}

#[tauri::command]
async fn list_tables(state: State<'_, AppState>, id: String, namespace: String) -> Result<Vec<TableInfo>> {
    state.session(&id).await?.tables(&namespace).await
}

#[tauri::command]
async fn list_columns(
    state: State<'_, AppState>,
    id: String,
    namespace: String,
    table: String,
) -> Result<Vec<ColumnInfo>> {
    state.session(&id).await?.columns(&namespace, &table).await
}

#[tauri::command]
async fn execute(
    state: State<'_, AppState>,
    id: String,
    sql: String,
    namespace: Option<String>,
) -> Result<ScriptResult> {
    Ok(state.session(&id).await?.execute(sql, namespace).await)
}

#[tauri::command]
async fn fetch_table(state: State<'_, AppState>, id: String, query: TableQuery) -> Result<TablePage> {
    state.session(&id).await?.fetch_table(query).await
}

#[tauri::command]
async fn apply_changes(
    state: State<'_, AppState>,
    id: String,
    namespace: String,
    table: String,
    changes: TableChanges,
) -> Result<u64> {
    state.session(&id).await?.apply_changes(&namespace, &table, changes).await
}

#[tauri::command]
async fn schema_graph(state: State<'_, AppState>, id: String, namespace: String) -> Result<SchemaGraph> {
    state.session(&id).await?.schema_graph(&namespace).await
}

#[tauri::command]
async fn table_meta(state: State<'_, AppState>, id: String, namespace: String, table: String) -> Result<TableMeta> {
    state.session(&id).await?.table_meta(&namespace, &table).await
}

#[tauri::command]
async fn run_ddl(state: State<'_, AppState>, id: String, statements: Vec<String>) -> Result<()> {
    state.session(&id).await?.run_ddl(statements).await
}

#[tauri::command]
async fn cancel_query(state: State<'_, AppState>, id: String) -> Result<()> {
    state.session(&id).await?.cancel().await
}

#[tauri::command]
async fn export_table(state: State<'_, AppState>, id: String, request: db::transfer::ExportRequest) -> Result<u64> {
    state.session(&id).await?.export_table(request).await
}

#[tauri::command]
async fn dump_schema(
    state: State<'_, AppState>,
    id: String,
    namespace: String,
    path: String,
    include_data: bool,
) -> Result<u64> {
    state.session(&id).await?.dump_schema(&namespace, &path, include_data).await
}

#[tauri::command]
async fn preview_csv(path: String, delimiter: Option<String>) -> Result<db::transfer::CsvPreview> {
    tokio::task::spawn_blocking(move || db::transfer::preview_csv(&path, delimiter))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[tauri::command]
async fn import_csv(state: State<'_, AppState>, id: String, request: db::transfer::CsvImport) -> Result<u64> {
    state.session(&id).await?.import_csv(request).await
}

/// Reads a text file the user picked (e.g. a .sql script to open in a console).
#[tauri::command]
async fn read_text_file(path: String) -> Result<String> {
    const LIMIT: u64 = 50 * 1024 * 1024;
    if tokio::fs::metadata(&path).await?.len() > LIMIT {
        return Err(Error::msg("File is larger than 50 MB"));
    }
    let bytes = tokio::fs::read(&path).await?;
    String::from_utf8(bytes).map_err(|_| Error::msg("The file isn't UTF-8 text"))
}

/// Writes a file the user picked in a save dialog (exported query results).
#[tauri::command]
async fn save_text_file(path: String, contents: String) -> Result<()> {
    if !std::path::Path::new(&path).is_absolute() {
        return Err(Error::msg("Path must be absolute"));
    }
    tokio::fs::write(&path, contents).await?;
    Ok(())
}

#[tauri::command]
async fn docker_discover() -> Result<Vec<docker::DockerCandidate>> {
    docker::discover().await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            let dir = app.path().app_config_dir()?;
            let store = Store::load(dir)?;
            app.manage(AppState { store: Mutex::new(store), sessions: RwLock::new(HashMap::new()) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_connections,
            save_connection,
            delete_connection,
            test_connection,
            connect,
            disconnect,
            list_namespaces,
            list_tables,
            list_columns,
            execute,
            cancel_query,
            fetch_table,
            apply_changes,
            run_ddl,
            table_meta,
            schema_graph,
            export_table,
            dump_schema,
            preview_csv,
            import_csv,
            read_text_file,
            save_text_file,
            docker_discover,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Rustgrip");
}
