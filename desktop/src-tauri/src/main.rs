#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use chrono::Local;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};

mod codex_log;
mod dsh_log;
mod harnesses;
mod history;
mod local_archive;
mod local_live;
mod native_export;
mod native_trash;
mod opencode_store;
mod report_cache;
mod search_index;
mod telemetry;
mod updater;
mod window_shell;

static OPERATING: AtomicBool = AtomicBool::new(false);
struct OperationGuard;
impl Drop for OperationGuard {
    fn drop(&mut self) {
        OPERATING.store(false, Ordering::SeqCst);
    }
}

struct AppRuntimeState {
    live: telemetry::SharedLiveState,
    live_series: Mutex<VecDeque<history::LiveTickPoint>>,
    sse_stop: Mutex<Option<Arc<AtomicBool>>>,
    settings: Mutex<RuntimeSettings>,
    settings_write: Mutex<()>,
    custom_homes: Mutex<HashMap<String, String>>,
    popover_pinned: AtomicBool,
}

struct RuntimeSettings {
    privacy: search_index::PrivacyAndSearchSettings,
    reports: Arc<Reports>,
}

struct Reports {
    files: Mutex<telemetry::FileSummaryCache>,
    history_files: Mutex<history::HistoryFileCache>,
    snapshot: report_cache::ReportCache<(), telemetry::TelemetrySnapshot>,
    history:
        report_cache::ReportCache<(chrono::NaiveDate, String, String), history::UsageHistoryReport>,
}

impl Default for Reports {
    fn default() -> Self {
        Self {
            files: Mutex::default(),
            history_files: Mutex::default(),
            snapshot: report_cache::ReportCache::new(1, Duration::from_secs(30)),
            history: report_cache::ReportCache::new(6, Duration::from_secs(60)),
        }
    }
}

impl AppRuntimeState {
    fn privacy(&self) -> Result<search_index::PrivacyAndSearchSettings, String> {
        Ok(self
            .settings
            .lock()
            .map_err(|_| "State lock poisoned")?
            .privacy
            .clone())
    }

    fn check_reports(&self, reports: &Arc<Reports>) -> Result<(), String> {
        let state = self.settings.lock().map_err(|_| "State lock poisoned")?;
        if Arc::ptr_eq(reports, &state.reports) {
            Ok(())
        } else {
            Err("数据源已更新，请重新刷新。".into())
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Operation {
    Backup,
    PackageInfo,
    Inspect,
    Import,
    Trash,
    Restore,
    Purge,
    PlanTrashProject,
    TrashProject,
    PlanDelete,
    Delete,
    Archive,
    Unarchive,
    Recover,
    PlanRepair,
    Repair,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OperationRequest {
    action: Operation,
    provider: Provider,
    home: Option<String>,
    language: String,
    id: Option<String>,
    ids: Option<Vec<String>>,
    project_ids: Option<Vec<String>>,
    output: Option<String>,
    package: Option<String>,
    target: Option<String>,
    mode: Option<String>,
    conflict: Option<String>,
    token: Option<String>,
    project_mode: Option<String>,
    #[serde(default)]
    include_files: bool,
    #[serde(default)]
    map: bool,
    #[serde(default)]
    restore_files: bool,
    #[serde(default)]
    permanent: bool,
    #[serde(default)]
    batch: bool,
    project_confirmation: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum Provider {
    Codex,
    Dsh,
    Antigravity,
    Opencode,
    ClaudeCode,
    GeminiCli,
}

impl Provider {
    fn as_str(&self) -> &'static str {
        match self {
            Provider::Codex => "codex",
            Provider::Dsh => "dsh",
            Provider::Antigravity => "antigravity",
            Provider::Opencode => "opencode",
            Provider::ClaudeCode => "claude-code",
            Provider::GeminiCli => "gemini-cli",
        }
    }

    fn uses_legacy_windows_bridge(&self) -> bool {
        cfg!(windows)
            && matches!(
                self,
                Provider::Codex | Provider::Dsh | Provider::Antigravity
            )
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    List,
    Preview,
    Storage,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReadRequest {
    action: Action,
    provider: Provider,
    home: Option<String>,
    language: String,
    project_id: Option<String>,
    id: Option<String>,
    offset: Option<u32>,
    session_path: Option<String>,
}

impl ReadRequest {
    fn validate(&self) -> Result<(), String> {
        if self.language != "zh" && self.language != "en" {
            return Err("Unsupported language".into());
        }
        if let Some(home) = &self.home {
            if home.len() > 4096 || (!home.is_empty() && !PathBuf::from(home).is_absolute()) {
                return Err("Data folder must be an absolute path".into());
            }
        }
        if matches!(self.action, Action::Preview)
            && (self.id.as_deref().unwrap_or("").is_empty()
                || self.project_id.as_deref().unwrap_or("").is_empty())
        {
            return Err("Select a conversation first".into());
        }
        if matches!(self.action, Action::Storage)
            && self.project_id.as_deref().unwrap_or("").is_empty()
        {
            return Err("Select a project first".into());
        }
        Ok(())
    }
}

fn engine_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let packaged = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("engine/CodexConversationManager.exe");
    if packaged.is_file() {
        return Ok(packaged);
    }
    #[cfg(debug_assertions)]
    {
        let development =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("engine/CodexConversationManager.exe");
        if development.is_file() {
            return Ok(development);
        }
    }
    Err(
        "Missing compatibility engine. Run npm run prepare:engine, then rebuild the desktop app."
            .into(),
    )
}

fn execute(engine: PathBuf, request: ReadRequest) -> Result<serde_json::Value, String> {
    request.validate()?;
    let payload = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
    if payload.len() > 16384 {
        return Err("Request too large".into());
    }
    execute_payload(engine, payload, false)
}

fn execute_payload(
    engine: PathBuf,
    payload: Vec<u8>,
    operation: bool,
) -> Result<serde_json::Value, String> {
    let mut command = Command::new(&engine);
    command
        .arg(if operation {
            "--desktop-operation"
        } else {
            "--desktop-read"
        })
        .current_dir(engine.parent().ok_or("Invalid engine location")?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("Cannot start compatibility engine: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("Missing engine input")?;
    if let Err(e) = stdin.write_all(&payload) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(e.to_string());
    }
    drop(stdin);
    let stdout = child.stdout.take().ok_or("Missing engine output")?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout
            .take(32 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if operation || start.elapsed() < Duration::from_secs(90) => {
                std::thread::sleep(Duration::from_millis(30))
            }
            status => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return Err(match status {
                    Err(e) => e.to_string(),
                    _ => "Reading timed out. Narrow the data folder and retry.".into(),
                });
            }
        }
    }
    let bytes = reader
        .join()
        .map_err(|_| "Engine output reader failed")?
        .map_err(|e| e.to_string())?;
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("Catalog is too large for this preview".into());
    }
    let response: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid engine response: {e}"))?;
    if response["ok"] != true {
        return Err(response["error"]
            .as_str()
            .unwrap_or("Engine read failed")
            .to_owned());
    }
    Ok(response["result"].clone())
}

#[tauri::command]
async fn run_operation(
    app: tauri::AppHandle,
    request: OperationRequest,
) -> Result<serde_json::Value, String> {
    ReadRequest {
        action: Action::List,
        provider: request.provider.clone(),
        home: request.home.clone(),
        language: request.language.clone(),
        project_id: None,
        id: None,
        session_path: None,
        offset: None,
    }
    .validate()?;
    let native_files = matches!(request.provider, Provider::ClaudeCode | Provider::GeminiCli | Provider::Opencode);
    let export = (native_files || request.provider == Provider::Opencode)
        && matches!(request.action, Operation::Backup);
    let import = native_files
        && matches!(
            request.action,
            Operation::Inspect | Operation::Import | Operation::PackageInfo
        );
    let trash = native_files
        && matches!(
            request.action,
            Operation::PlanDelete
                | Operation::Delete
                | Operation::Trash
                | Operation::Restore
                | Operation::Purge
        );
    let archive = (!request.provider.uses_legacy_windows_bridge()
        || request.provider == Provider::Codex)
        && matches!(request.action, Operation::Archive | Operation::Unarchive);
    if export || import || trash || archive {
        let db = app
            .path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("vault.sqlite");
        if OPERATING.swap(true, Ordering::SeqCst) {
            return Err("Another operation is running".into());
        }
        let guard = OperationGuard;
        let changed = matches!(
            request.action,
            Operation::Import | Operation::Delete | Operation::Restore | Operation::Purge
        );
        let result = tauri::async_runtime::spawn_blocking(move || {
            let _guard = guard;
            let provider = request.provider.as_str();
            let result = if export {
                native_export::export(&request).map_err(|e| e.to_string())?
            } else if import {
                native_export::import(&request).map_err(|e| e.to_string())?
            } else if trash {
                if request.provider == Provider::Opencode { opencode_store::operate(&request) } else { native_trash::operate(&request) }.map_err(|e| e.to_string())?
            } else {
                let home = request
                    .home
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| {
                        harnesses::default_home_for(provider)
                            .to_string_lossy()
                            .into_owned()
                    });
                let ids = request.ids.as_deref().unwrap_or_default();
                local_archive::set(
                    &db,
                    provider,
                    &home,
                    ids,
                    matches!(request.action, Operation::Archive),
                )?;
                serde_json::json!({"count":ids.len()})
            };
            if matches!(request.action, Operation::Delete) {
                let ids: Vec<String> = serde_json::from_value(result["affectedIds"].clone())
                    .map_err(|e| e.to_string())?;
                search_index::purge_sessions(&search_index::index_db_path(), provider, &ids)?;
            }
            Ok::<_, String>(result)
        })
        .await
        .map_err(|e| e.to_string())??;
        if changed {
            if let Ok(mut config) = app.state::<AppRuntimeState>().settings.lock() {
                config.reports = Arc::default();
            }
        }
        return Ok(result);
    }
    if !request.provider.uses_legacy_windows_bridge() {
        return Err(format!("{} 尚未接入此操作", request.provider.as_str()));
    }
    let purge_target = matches!(request.action, Operation::Delete | Operation::Purge).then(|| {
        let mut ids = request.ids.clone().unwrap_or_default();
        if let Some(single) = &request.id {
            if !single.is_empty() && !ids.contains(single) {
                ids.push(single.clone());
            }
        }
        (request.provider.as_str().to_string(), ids)
    });
    let changes_sessions = matches!(
        request.action,
        Operation::Import
            | Operation::Trash
            | Operation::Restore
            | Operation::Purge
            | Operation::TrashProject
            | Operation::Delete
            | Operation::Archive
            | Operation::Unarchive
            | Operation::Recover
            | Operation::Repair
    );
    let payload = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
    if payload.len() > 262144 {
        return Err("Request too large".into());
    }
    let engine = engine_path(&app)?;
    if OPERATING.swap(true, Ordering::SeqCst) {
        return Err("Another operation is running".into());
    }
    let guard = OperationGuard;
    let res = tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let result = execute_payload(engine, payload, true)?;
        if let Some((provider_id, ids)) = purge_target {
            let _ =
                search_index::purge_sessions(&search_index::index_db_path(), &provider_id, &ids);
        }
        Ok::<_, String>(result)
    })
    .await
    .map_err(|e| e.to_string())??;

    if changes_sessions {
        if let Ok(mut config) = app.state::<AppRuntimeState>().settings.lock() {
            config.reports = Arc::default();
        }
    }
    Ok(res)
}

#[tauri::command]
async fn read_catalog(
    app: tauri::AppHandle,
    request: ReadRequest,
) -> Result<serde_json::Value, String> {
    request.validate()?;
    if matches!(request.action, Action::List) {
        let state = app.state::<AppRuntimeState>();
        let provider = request.provider.as_str();
        let selected = request.home.as_deref().filter(|s| !s.trim().is_empty());
        let changed = {
            let mut homes = state
                .custom_homes
                .lock()
                .map_err(|_| "State lock poisoned")?;
            if homes.get(provider).map(String::as_str) == selected {
                false
            } else {
                if let Some(path) = selected {
                    homes.insert(provider.to_owned(), path.to_owned());
                } else {
                    homes.remove(provider);
                }
                true
            }
        };
        if changed {
            let _edit = state
                .settings_write
                .lock()
                .map_err(|_| "State lock poisoned")?;
            let settings = {
                let mut config = state.settings.lock().map_err(|_| "State lock poisoned")?;
                config.reports = Arc::default();
                config.privacy.clone()
            };
            restart_live_monitor(&app, &state, &settings);
        }
    }
    let archive_db = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("vault.sqlite");
    if !request.provider.uses_legacy_windows_bridge() {
        return tauri::async_runtime::spawn_blocking(move || {
            let p = request.provider.as_str();
            let home = request.home.as_deref();
            match request.action {
                Action::List => {
                    let cat = harnesses::read_native_catalog(p, home, &request.language)?;
                    let mut catalog = serde_json::to_value(cat).map_err(|e| e.to_string())?;
                    local_archive::apply(&archive_db, p, &mut catalog)?;
                    Ok(catalog)
                }
                Action::Preview => {
                    let sid = request.id.as_deref().unwrap_or("");
                    let prev = harnesses::read_native_preview(
                        p,
                        home,
                        sid,
                        request.session_path.as_deref(),
                        request.offset.unwrap_or(0) as usize,
                    )?;
                    serde_json::to_value(prev).map_err(|e| e.to_string())
                }
                Action::Storage => Ok(serde_json::json!({
                    "bytes": 0,
                    "files": 0,
                    "directories": 0,
                    "skipped": 0,
                    "error": "只读观测数据源不扫描项目目录磁盘文件。"
                })),
            }
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    let engine = engine_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let overlay = request.provider == Provider::Codex && matches!(request.action, Action::List);
        let mut result = execute(engine, request)?;
        if overlay {
            local_archive::apply(&archive_db, "codex", &mut result)?;
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_telemetry_snapshot(
    state: tauri::State<'_, AppRuntimeState>,
    force_refresh: Option<bool>,
) -> Result<telemetry::TelemetrySnapshot, String> {
    let requested_at = Instant::now();
    let (settings, reports) = {
        let config = state.settings.lock().map_err(|_| "State lock poisoned")?;
        (config.privacy.clone(), config.reports.clone())
    };
    let custom_homes = state
        .custom_homes
        .lock()
        .map_err(|_| "State lock poisoned")?
        .clone();
    let worker_reports = reports.clone();
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        worker_reports.snapshot.get_or_build(
            (),
            requested_at,
            force_refresh.unwrap_or(false),
            || {
                let mut files = worker_reports
                    .files
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                telemetry::build_cached_telemetry_snapshot(
                    &custom_homes,
                    Some(&settings.claude_statusline_path),
                    telemetry::LiveSpeedState::default(),
                    settings.telemetry_enabled,
                    &mut files,
                )
            },
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    state.check_reports(&reports)?;
    let mut snapshot = (*snapshot).clone();
    snapshot.live = get_live_state(state).await?;
    Ok(snapshot)
}

#[tauri::command]
async fn get_live_state(
    state: tauri::State<'_, AppRuntimeState>,
) -> Result<telemetry::LiveSpeedState, String> {
    Ok(state
        .live
        .lock()
        .map_err(|_| "State lock poisoned")?
        .clone())
}

#[tauri::command]
async fn get_usage_history(
    state: tauri::State<'_, AppRuntimeState>,
    range_key: Option<String>,
    provider_filter: Option<String>,
) -> Result<history::UsageHistoryReport, String> {
    let requested_at = Instant::now();
    let reports = {
        let config = state.settings.lock().map_err(|_| "State lock poisoned")?;
        if !config.privacy.telemetry_enabled {
            return Err("本地用量监控已暂停。".into());
        }
        config.reports.clone()
    };
    let custom_homes = state
        .custom_homes
        .lock()
        .map_err(|_| "State lock poisoned")?
        .clone();
    let rk = range_key.unwrap_or_else(|| "30d".to_string());
    let pf = provider_filter.unwrap_or_else(|| "all".to_string());
    if !matches!(
        rk.as_str(),
        "today" | "yesterday" | "7d" | "30d" | "90d" | "year" | "all"
    ) || (pf != "all" && !harnesses::is_valid_provider(&pf))
    {
        return Err("Unsupported history filter".into());
    }
    let worker_reports = reports.clone();
    let report = tauri::async_runtime::spawn_blocking(move || {
        let key = (Local::now().date_naive(), rk.clone(), pf.clone());
        worker_reports
            .history
            .get_or_build(key, requested_at, false, || {
                let snap = worker_reports.snapshot.latest();
                let sessions = snap.as_ref().map_or(&[][..], |s| s.sessions.as_slice());
                let mut files = worker_reports
                    .history_files
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                history::build_usage_history(&custom_homes, &rk, &pf, sessions, &mut files)
            })
    })
    .await
    .map_err(|e| e.to_string())??;
    state.check_reports(&reports)?;
    Ok((*report).clone())
}

#[tauri::command]
async fn get_live_series(
    state: tauri::State<'_, AppRuntimeState>,
) -> Result<Vec<history::LiveTickPoint>, String> {
    let earliest = telemetry::now_ms() - 320_000;
    Ok(state
        .live_series
        .lock()
        .map_err(|_| "State lock poisoned")?
        .iter()
        .filter(|p| p.timestamp_ms >= earliest)
        .cloned()
        .collect())
}

#[tauri::command]
async fn get_session_telemetry(
    state: tauri::State<'_, AppRuntimeState>,
    provider: String,
    session_id: String,
    session_path: Option<String>,
) -> Result<telemetry::SessionTelemetryDetail, String> {
    if !harnesses::is_valid_provider(&provider) {
        return Err("Unsupported provider".into());
    }
    let reports = {
        let config = state.settings.lock().map_err(|_| "State lock poisoned")?;
        if !config.privacy.telemetry_enabled {
            return Err("本地用量监控已暂停。".into());
        }
        config.reports.clone()
    };
    let custom_homes = state
        .custom_homes
        .lock()
        .map_err(|_| "State lock poisoned")?
        .clone();
    let detail = tauri::async_runtime::spawn_blocking(move || {
        telemetry::get_session_telemetry_detail(
            &provider,
            &session_id,
            session_path.as_deref(),
            &custom_homes,
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    state.check_reports(&reports)?;
    Ok(detail)
}

#[tauri::command]
async fn get_privacy_settings(
    state: tauri::State<'_, AppRuntimeState>,
) -> Result<search_index::PrivacyAndSearchSettings, String> {
    state.privacy()
}

#[tauri::command]
async fn save_privacy_settings(
    app: tauri::AppHandle,
    settings: search_index::PrivacyAndSearchSettings,
) -> Result<search_index::SearchIndexStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntimeState>();
        let _edit = state
            .settings_write
            .lock()
            .map_err(|_| "State lock poisoned")?;
        search_index::save_settings(&settings)?;
        let previous = {
            let mut config = state.settings.lock().map_err(|_| "State lock poisoned")?;
            let previous = std::mem::replace(&mut config.privacy, settings.clone());
            if previous.telemetry_enabled != settings.telemetry_enabled
                || previous.claude_statusline_path != settings.claude_statusline_path
            {
                config.reports = Arc::default();
            }
            previous
        };
        if previous.telemetry_enabled != settings.telemetry_enabled
            || previous.offline_mode != settings.offline_mode
            || previous.opencode_sse_enabled != settings.opencode_sse_enabled
            || previous.opencode_sse_url != settings.opencode_sse_url
        {
            restart_live_monitor(&app, &state, &settings);
        }
        if previous.orb_enabled != settings.orb_enabled {
            let _ = window_shell::ensure_orb_window(&app, settings.orb_enabled);
        }
        if previous.taskbar_enabled != settings.taskbar_enabled
            || previous.taskbar_offset_x != settings.taskbar_offset_x
        {
            let _ = window_shell::ensure_taskbar_window(
                &app,
                settings.taskbar_enabled,
                settings.taskbar_offset_x,
            );
        }
        if previous.frameless_titlebar != settings.frameless_titlebar {
            let _ = window_shell::set_frameless_titlebar(&app, settings.frameless_titlebar);
        }
        if previous.popover_pinned != settings.popover_pinned {
            state
                .popover_pinned
                .store(settings.popover_pinned, Ordering::SeqCst);
            let _ = app.emit("prism://popover-pin-changed", settings.popover_pinned);
        }
        Ok(search_index::index_status(
            &search_index::index_db_path(),
            &settings,
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_search_status(
    state: tauri::State<'_, AppRuntimeState>,
) -> Result<search_index::SearchIndexStatus, String> {
    let settings = state.privacy()?;
    tauri::async_runtime::spawn_blocking(move || {
        search_index::index_status(&search_index::index_db_path(), &settings)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn rebuild_search_index(
    state: tauri::State<'_, AppRuntimeState>,
) -> Result<search_index::SearchIndexStatus, String> {
    let settings = state.privacy()?;
    let custom_homes = state
        .custom_homes
        .lock()
        .map_err(|_| "State lock poisoned")?
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        search_index::rebuild_index(&search_index::index_db_path(), &settings, &custom_homes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn clear_search_index(
    state: tauri::State<'_, AppRuntimeState>,
) -> Result<search_index::SearchIndexStatus, String> {
    let settings = state.privacy()?;
    tauri::async_runtime::spawn_blocking(move || {
        search_index::clear_index(&search_index::index_db_path())?;
        Ok(search_index::index_status(
            &search_index::index_db_path(),
            &settings,
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn search_conversations(
    state: tauri::State<'_, AppRuntimeState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<search_index::SearchHit>, String> {
    let settings = state.privacy()?;
    tauri::async_runtime::spawn_blocking(move || {
        search_index::search_index(
            &search_index::index_db_path(),
            &settings,
            &query,
            limit.unwrap_or(30),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_window_appearance(
    app: tauri::AppHandle,
    glass_mode: String,
    dark: Option<bool>,
) -> Result<(), String> {
    if let Some(main) = app.get_webview_window("main") {
        window_shell::apply_window_material(&main, &glass_mode, dark);
    }
    if let Some(pop) = app.get_webview_window("popover") {
        window_shell::apply_window_material(&pop, &glass_mode, dark);
    }
    let _ = app.emit(
        "prism://appearance-changed",
        serde_json::json!({ "glassMode": glass_mode, "dark": dark }),
    );
    Ok(())
}

#[tauri::command]
async fn toggle_hud(app: tauri::AppHandle) -> Result<bool, String> {
    window_shell::toggle_orb_window(&app)
}

#[tauri::command]
async fn toggle_orb(app: tauri::AppHandle) -> Result<bool, String> {
    window_shell::toggle_orb_window(&app)
}

#[tauri::command]
async fn toggle_popover(app: tauri::AppHandle) -> Result<bool, String> {
    window_shell::toggle_popover_window(&app)
}

#[tauri::command]
async fn get_popover_pinned(state: tauri::State<'_, AppRuntimeState>) -> Result<bool, String> {
    Ok(state.popover_pinned.load(Ordering::SeqCst))
}

#[tauri::command]
async fn set_popover_pinned(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppRuntimeState>,
    pinned: bool,
) -> Result<bool, String> {
    state.popover_pinned.store(pinned, Ordering::SeqCst);
    let _ = app.emit("prism://popover-pin-changed", pinned);
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntimeState>();
        let _write_lock = state
            .settings_write
            .lock()
            .map_err(|_| "State lock poisoned")?;
        let mut next = state.privacy()?;
        next.popover_pinned = pinned;
        search_index::save_settings(&next)?;
        let mut guard = state.settings.lock().map_err(|_| "State lock poisoned")?;
        guard.privacy.popover_pinned = pinned;
        Ok::<bool, String>(pinned)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_frameless_titlebar(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    window_shell::set_frameless_titlebar(&app, enabled)
}

#[tauri::command]
async fn toggle_taskbar(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppRuntimeState>,
) -> Result<bool, String> {
    let offset = state
        .settings
        .lock()
        .map(|s| s.privacy.taskbar_offset_x)
        .unwrap_or(0);
    window_shell::toggle_taskbar_window(&app, offset)
}

#[tauri::command]
async fn open_page(app: tauri::AppHandle, page: String) -> Result<(), String> {
    window_shell::open_page_in_main(&app, &page);
    Ok(())
}

#[tauri::command]
async fn focus_session(
    app: tauri::AppHandle,
    provider: String,
    session_id: String,
    session_path: Option<String>,
) -> Result<(), String> {
    if !harnesses::is_valid_provider(&provider) {
        return Err("Unsupported provider".into());
    }
    window_shell::focus_session_in_main(&app, provider, session_id, session_path)
}

fn restart_live_monitor(
    app: &tauri::AppHandle,
    state: &AppRuntimeState,
    settings: &search_index::PrivacyAndSearchSettings,
) {
    if let Ok(mut stop_guard) = state.sse_stop.lock() {
        if let Some(prev) = stop_guard.take() {
            prev.store(true, Ordering::SeqCst);
        }
        let enabled = settings.telemetry_enabled
            && settings.opencode_sse_enabled
            && !settings.offline_mode
            && !settings.opencode_sse_url.trim().is_empty();
        let reset = telemetry::LiveSpeedState {
            sse_url: settings.opencode_sse_url.clone(),
            note: if !settings.telemetry_enabled {
                "本地用量监控已暂停"
            } else {
                "等待本地会话活动"
            }
            .into(),
            ..Default::default()
        };
        if let Ok(mut live) = state.live.lock() {
            *live = reset.clone();
        }
        if !settings.telemetry_enabled {
            if let Ok(mut series) = state.live_series.lock() {
                series.clear();
            }
            let _ = app.emit("prism://live-series-cleared", ());
        }
        publish_live(app, state, &reset);
        if settings.telemetry_enabled {
            let stop = Arc::new(AtomicBool::new(false));
            *stop_guard = Some(stop.clone());
            let app_handle = app.clone();
            let current = stop.clone();
            let local_app = app.clone();
            let inputs = Arc::new(Mutex::new(LiveInputs {
                local: None,
                sse: reset.clone(),
            }));
            let local_inputs = inputs.clone();
            let homes = state
                .custom_homes
                .lock()
                .map(|h| h.clone())
                .unwrap_or_default();
            local_live::spawn(stop.clone(), homes, move |sample| {
                apply_live_sample(&local_app, &current, &local_inputs, sample, false);
            });
            if !enabled {
                return;
            }
            telemetry::spawn_opencode_sse_listener(
                settings.opencode_sse_url.clone(),
                Arc::new(Mutex::new(reset)),
                stop.clone(),
                move |sample| apply_live_sample(&app_handle, &stop, &inputs, sample, true),
            );
        }
    }
}

struct LiveInputs {
    local: Option<telemetry::LiveSpeedState>,
    sse: telemetry::LiveSpeedState,
}

impl LiveInputs {
    fn update(
        &mut self,
        sample: telemetry::LiveSpeedState,
        from_sse: bool,
    ) -> telemetry::LiveSpeedState {
        if from_sse {
            self.sse = sample;
        } else {
            self.local = Some(sample);
        }
        let local = self.local.as_ref().filter(|s| s.active);
        let mut current = match local {
            Some(s)
                if !self.sse.active
                    || (s.provider != "opencode" && s.updated_at_ms > self.sse.updated_at_ms) =>
            {
                s.clone()
            }
            _ => self.sse.clone(),
        };
        current.sse_url.clone_from(&self.sse.sse_url);
        current.sse_connected = self.sse.sse_connected;
        current
    }
}

fn apply_live_sample(
    app: &tauri::AppHandle,
    generation: &Arc<AtomicBool>,
    inputs: &Mutex<LiveInputs>,
    sample: telemetry::LiveSpeedState,
    from_sse: bool,
) {
    let state = app.state::<AppRuntimeState>();
    let Ok(guard) = state.sse_stop.lock() else {
        return;
    };
    if !guard.as_ref().is_some_and(|s| Arc::ptr_eq(s, generation)) {
        return;
    }
    let Ok(mut inputs) = inputs.lock() else {
        return;
    };
    let sample = inputs.update(sample, from_sse);
    if let Ok(mut live) = state.live.lock() {
        *live = sample.clone();
    }
    publish_live(app, &state, &sample);
}

fn record_live_sample(
    series: &mut VecDeque<history::LiveTickPoint>,
    live: &telemetry::LiveSpeedState,
    now: chrono::DateTime<Local>,
) -> Option<history::LiveTickPoint> {
    let at = now.timestamp_millis();
    let generating = usize::from(live.active && live.active_tool.is_none());
    let tooling = usize::from(live.active && live.active_tool.is_some());
    let speed = if generating > 0 {
        live.output_tok_per_sec
    } else {
        None
    };
    match series.back() {
        None if !live.active => return None,
        Some(last)
            if generating == last.generating_count
                && tooling == last.tool_count
                && speed.is_some() == last.tok_per_sec.is_some()
                && (!live.active || (0..2000).contains(&(at - last.timestamp_ms))) =>
        {
            return None
        }
        _ => {}
    }
    let sample = history::LiveTickPoint {
        timestamp_ms: at,
        label: now.format("%H:%M:%S").to_string(),
        tok_per_sec: speed,
        generating_count: generating,
        tool_count: tooling,
    };
    if series.len() == 160 {
        series.pop_front();
    }
    series.push_back(sample.clone());
    Some(sample)
}

fn publish_live(app: &tauri::AppHandle, state: &AppRuntimeState, live: &telemetry::LiveSpeedState) {
    window_shell::update_tray_live_status(app, live);
    let _ = app.emit("prism://live-update", live);
    let point = state
        .live_series
        .lock()
        .ok()
        .and_then(|mut series| record_live_sample(&mut series, live, Local::now()));
    if let Some(point) = point {
        let _ = app.emit("prism://live-tick", point);
    }
}

fn main() {
    if updater::run_helper() {
        return;
    }
    let initial_settings = search_index::load_settings();

    let runtime = AppRuntimeState {
        live: Arc::new(Mutex::new(telemetry::LiveSpeedState {
            sse_url: initial_settings.opencode_sse_url.clone(),
            ..Default::default()
        })),
        live_series: Mutex::default(),
        sse_stop: Mutex::new(None),
        settings: Mutex::new(RuntimeSettings {
            privacy: initial_settings.clone(),
            reports: Arc::default(),
        }),
        settings_write: Mutex::new(()),
        custom_homes: Mutex::new(HashMap::new()),
        popover_pinned: AtomicBool::new(initial_settings.popover_pinned),
    };

    tauri::Builder::default()
        .manage(runtime)
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            if let Some(main_win) = app.get_webview_window("main") {
                window_shell::apply_window_material(&main_win, "liquid", None);
            }
            if initial_settings.frameless_titlebar {
                let _ = window_shell::set_frameless_titlebar(app.handle(), true);
            }
            let _ = window_shell::setup_tray(app.handle());
            let state = app.state::<AppRuntimeState>();
            restart_live_monitor(app.handle(), &state, &initial_settings);

            // Auto-spawn Circular Liquid Glass Orb & Windows Taskbar Embedded Pill when enabled!
            if initial_settings.orb_enabled {
                let _ = window_shell::ensure_orb_window(app.handle(), true);
            }
            if initial_settings.taskbar_enabled {
                let _ = window_shell::ensure_taskbar_window(
                    app.handle(),
                    true,
                    initial_settings.taskbar_offset_x,
                );
            }
            let app_for_keeper = app.handle().clone();
            window_shell::spawn_taskbar_zorder_keeper(app_for_keeper.clone(), move || {
                app_for_keeper
                    .try_state::<AppRuntimeState>()
                    .and_then(|s| s.settings.lock().ok().map(|g| g.privacy.taskbar_offset_x))
                    .unwrap_or(0)
            });
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if OPERATING.load(Ordering::SeqCst) {
                    api.prevent_close();
                } else if window.label() == "main"
                    && window.app_handle().tray_by_id("prism-tray").is_some()
                {
                    if window.hide().is_ok() {
                        api.prevent_close();
                        let _ = window.emit_to("main", "prism://window-visible", false);
                    }
                }
            }
            tauri::WindowEvent::Focused(false) if window.label() == "popover" => {
                let pinned = window
                    .app_handle()
                    .try_state::<AppRuntimeState>()
                    .map(|s| s.popover_pinned.load(Ordering::SeqCst))
                    .unwrap_or(false);
                if !pinned {
                    window_shell::hide_popover_on_blur(window.app_handle());
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            read_catalog,
            run_operation,
            get_telemetry_snapshot,
            get_live_state,
            get_usage_history,
            get_live_series,
            get_session_telemetry,
            get_privacy_settings,
            save_privacy_settings,
            get_search_status,
            rebuild_search_index,
            clear_search_index,
            search_conversations,
            set_window_appearance,
            set_frameless_titlebar,
            toggle_hud,
            toggle_orb,
            toggle_popover,
            get_popover_pinned,
            set_popover_pinned,
            toggle_taskbar,
            open_page,
            focus_session,
            updater::check_update,
            updater::install_update
        ])
        .run(tauri::generate_context!())
        .expect("Unable to start PrismDeck");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn live_chart_records_missing_data_and_stops_at_idle() {
        let mut series = VecDeque::new();
        let mut live = telemetry::LiveSpeedState::default();
        let at = Local::now();
        let sample_at = |ms| at + chrono::Duration::milliseconds(ms);
        assert!(record_live_sample(&mut series, &live, at).is_none());
        live.active = true;
        assert_eq!(
            record_live_sample(&mut series, &live, at)
                .unwrap()
                .tok_per_sec,
            None
        );
        live.output_tok_per_sec = Some(18.0);
        assert_eq!(
            record_live_sample(&mut series, &live, sample_at(200))
                .unwrap()
                .tok_per_sec,
            Some(18.0)
        );
        assert!(record_live_sample(&mut series, &live, sample_at(400)).is_none());
        assert!(record_live_sample(&mut series, &live, sample_at(2200)).is_some());
        live.active_tool = Some("read".into());
        assert_eq!(
            record_live_sample(&mut series, &live, sample_at(2300))
                .unwrap()
                .tok_per_sec,
            None
        );
        live.active = false;
        assert_eq!(
            record_live_sample(&mut series, &live, sample_at(2400))
                .unwrap()
                .generating_count,
            0
        );
        assert!(record_live_sample(&mut series, &live, sample_at(60_000)).is_none());
    }
    #[test]
    fn write_actions_and_arbitrary_arguments_are_rejected() {
        for payload in [
            r#"{"action":"delete","provider":"codex","language":"zh"}"#,
            r#"{"action":"list","provider":"other","language":"zh"}"#,
            r#"{"action":"list","provider":"codex","language":"zh","executable":"other.exe"}"#,
        ] {
            assert!(serde_json::from_str::<ReadRequest>(payload).is_err());
        }
    }
    #[test]
    fn preview_requires_identity_and_absolute_home() {
        let mut request: ReadRequest =
            serde_json::from_str(r#"{"action":"preview","provider":"dsh","language":"zh"}"#)
                .unwrap();
        assert!(request.validate().is_err());
        request.id = Some("test".into());
        request.project_id = Some("project".into());
        assert!(request.validate().is_ok());
        request.home = Some("../private".into());
        assert!(request.validate().is_err());
    }
    #[test]
    fn new_harnesses_deserialize_cleanly() {
        for p in ["opencode", "claude-code", "gemini-cli"] {
            let payload = format!(r#"{{"action":"list","provider":"{p}","language":"zh"}}"#);
            let req: ReadRequest = serde_json::from_str(&payload).unwrap();
            assert!(req.validate().is_ok());
        }
    }
}
