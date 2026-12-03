use crate::harnesses::{read_native_catalog, read_native_messages};
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};

static INDEX_WRITER: Mutex<()> = Mutex::new(());
static INDEX_GENERATION: AtomicU64 = AtomicU64::new(0);
static SETTINGS_WRITER: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyAndSearchSettings {
    pub telemetry_enabled: bool,
    pub content_index_enabled: bool, // Strictly opt-in (default: false) and independent from telemetry!
    pub offline_mode: bool,
    pub excluded_projects: Vec<String>,
    pub opencode_sse_url: String,
    pub opencode_sse_enabled: bool,
    pub claude_statusline_path: String,
    #[serde(default = "default_true")]
    pub orb_enabled: bool,
    #[serde(default = "default_true")]
    pub taskbar_enabled: bool,
    #[serde(default)]
    pub taskbar_offset_x: i32,
    #[serde(default)]
    pub frameless_titlebar: bool,
    #[serde(default)]
    pub popover_pinned: bool,
}

fn default_true() -> bool {
    true
}

impl Default for PrivacyAndSearchSettings {
    fn default() -> Self {
        Self {
            telemetry_enabled: true,
            content_index_enabled: false,
            offline_mode: false,
            excluded_projects: Vec::new(),
            opencode_sse_url: "http://127.0.0.1:4096".to_string(),
            opencode_sse_enabled: false,
            claude_statusline_path: String::new(),
            orb_enabled: true,
            taskbar_enabled: true,
            taskbar_offset_x: 0,
            frameless_titlebar: false,
            popover_pinned: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub provider: String,
    pub session_id: String,
    pub title: String,
    pub project_title: String,
    pub project_path: String,
    pub session_path: String,
    pub snippet: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchIndexStatus {
    pub enabled: bool,
    pub indexed_sessions: usize,
    pub db_bytes: u64,
    pub excluded_projects: Vec<String>,
}

pub fn app_data_root() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| std::env::temp_dir())
        .join("PrismDeck")
}

pub fn settings_file_path() -> PathBuf {
    app_data_root().join("privacy-settings.json")
}

pub fn index_db_path() -> PathBuf {
    app_data_root().join("content-index-v1.db")
}

pub fn load_settings() -> PrivacyAndSearchSettings {
    let p = settings_file_path();
    fs::read_to_string(p)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save_settings(settings: &PrivacyAndSearchSettings) -> Result<(), String> {
    let root = app_data_root();
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    let _settings_writer = SETTINGS_WRITER.lock().map_err(|e| e.to_string())?;
    let previous = load_settings();
    let policy_changed = previous.content_index_enabled != settings.content_index_enabled
        || previous.excluded_projects != settings.excluded_projects;
    let db = index_db_path();
    let update_index = policy_changed || (!settings.content_index_enabled && db.is_file());
    let _index_writer = if update_index {
        INDEX_GENERATION.fetch_add(1, Ordering::SeqCst);
        let writer = INDEX_WRITER.lock().map_err(|e| e.to_string())?;
        if !settings.content_index_enabled {
            clear_existing_index(&db)?;
        } else if db.is_file() {
            purge_excluded_projects(&db, &settings.excluded_projects)?;
        }
        Some(writer)
    } else {
        None
    };
    let path = settings_file_path();
    let pending = path.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&pending, json).map_err(|e| e.to_string())?;
    fs::rename(&pending, path).map_err(|e| e.to_string())
}

pub fn open_index_db(db_path: &Path) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS sessions_fts USING fts5(
            provider UNINDEXED,
            session_id UNINDEXED,
            project_title UNINDEXED,
            project_path UNINDEXED,
            session_path UNINDEXED,
            title,
            body
        );
        PRAGMA secure_delete = ON;
        INSERT INTO sessions_fts(sessions_fts, rank) VALUES('secure-delete', 1);",
    )
    .map_err(|e| e.to_string())?;
    Ok(conn)
}

pub fn is_project_excluded(project_path: &str, excluded: &[String]) -> bool {
    let norm = normalize_path_cmp(project_path);
    if norm.is_empty() {
        return false;
    }
    excluded.iter().any(|ex| {
        let ex_norm = normalize_path_cmp(ex);
        !ex_norm.is_empty()
            && (norm == ex_norm
                || (ex_norm == "/" && norm.starts_with('/'))
                || norm
                    .strip_prefix(&ex_norm)
                    .is_some_and(|tail| tail.starts_with('/')))
    })
}

fn normalize_path_cmp(p: &str) -> String {
    let path = p.trim().replace('\\', "/");
    let unified = if path == "/" {
        path
    } else {
        path.trim_end_matches('/').to_owned()
    };
    #[cfg(windows)]
    {
        unified.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        // Preserve case sensitivity on macOS/Linux volumes!
        unified
    }
}

pub fn index_status(db_path: &Path, settings: &PrivacyAndSearchSettings) -> SearchIndexStatus {
    let count = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .ok()
        .and_then(|c| {
            c.query_row("SELECT COUNT(*) FROM sessions_fts", [], |r| {
                r.get::<_, usize>(0)
            })
            .ok()
        })
        .unwrap_or(0);
    let db_bytes = fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
    SearchIndexStatus {
        enabled: settings.content_index_enabled,
        indexed_sessions: count,
        db_bytes,
        excluded_projects: settings.excluded_projects.clone(),
    }
}

pub fn clear_index(db_path: &Path) -> Result<(), String> {
    INDEX_GENERATION.fetch_add(1, Ordering::SeqCst);
    let _writer = INDEX_WRITER.lock().map_err(|e| e.to_string())?;
    clear_existing_index(db_path)
}

fn clear_existing_index(db_path: &Path) -> Result<(), String> {
    if db_path.is_file() {
        fs::remove_file(db_path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn purge_excluded_projects(db_path: &Path, exclusions: &[String]) -> Result<(), String> {
    if exclusions.is_empty() {
        return Ok(());
    }
    let mut conn = open_index_db(db_path)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut excluded = Vec::new();
    {
        let mut stmt = tx
            .prepare("SELECT rowid, project_path FROM sessions_fts")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let path: String = row.get(1).map_err(|e| e.to_string())?;
            if is_project_excluded(&path, exclusions) {
                excluded.push(row.get::<_, i64>(0).map_err(|e| e.to_string())?);
            }
        }
    }
    if !excluded.is_empty() {
        for rowid in excluded {
            tx.execute("DELETE FROM sessions_fts WHERE rowid=?1", [rowid])
                .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

/// Immediately removes deleted sessions from FTS5 so deleted conversations never linger in search results.
pub fn purge_sessions(
    db_path: &Path,
    provider: &str,
    session_ids: &[String],
) -> Result<usize, String> {
    if session_ids.is_empty() {
        return Ok(0);
    }
    INDEX_GENERATION.fetch_add(1, Ordering::SeqCst);
    let _writer = INDEX_WRITER.lock().map_err(|e| e.to_string())?;
    if !db_path.is_file() {
        return Ok(0);
    }
    let mut conn = open_index_db(db_path)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut removed = 0usize;
    for id in session_ids {
        removed += tx
            .execute(
                "DELETE FROM sessions_fts WHERE provider = ?1 AND session_id = ?2",
                params![provider, id],
            )
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(removed)
}

fn insert_session_document(
    conn: &Connection,
    provider: &str,
    session_id: &str,
    project_title: &str,
    project_path: &str,
    session_path: &str,
    title: &str,
    body: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO sessions_fts (provider, session_id, project_title, project_path, session_path, title, body)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![provider, session_id, project_title, project_path, session_path, title, body],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn rebuild_index(
    db_path: &Path,
    settings: &PrivacyAndSearchSettings,
    custom_homes: &HashMap<String, String>,
) -> Result<SearchIndexStatus, String> {
    let generation = INDEX_GENERATION.load(Ordering::SeqCst);
    let _writer = INDEX_WRITER.lock().map_err(|e| e.to_string())?;
    let check_generation = || {
        if INDEX_GENERATION.load(Ordering::SeqCst) != generation {
            Err("Index rebuild cancelled because the index changed".to_string())
        } else {
            Ok(())
        }
    };
    check_generation()?;
    if db_path == index_db_path() {
        let current = load_settings();
        if current.content_index_enabled != settings.content_index_enabled
            || current.excluded_projects != settings.excluded_projects
        {
            return Err("Search settings changed before indexing started".into());
        }
    }
    if !settings.content_index_enabled {
        return Ok(index_status(db_path, settings));
    }
    let mut conn = open_index_db(db_path)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM sessions_fts", [])
        .map_err(|e| e.to_string())?;

    let providers = [
        "dsh",
        "opencode",
        "antigravity",
        "claude-code",
        "codex",
        "gemini-cli",
    ];
    for provider in providers {
        check_generation()?;
        let home = custom_homes.get(provider).map(|s| s.as_str());
        let catalog = read_native_catalog(provider, home, "zh")?;
        let mut seen = HashSet::new();
        for project in catalog.projects {
            if is_project_excluded(&project.path, &settings.excluded_projects) {
                continue;
            }
            for session in project.sessions {
                check_generation()?;
                if !seen.insert(session.id.clone()) {
                    continue;
                }
                let body = read_native_messages(provider, home, &session.id, Some(&session.path))
                    .map(|messages| {
                        messages
                            .into_iter()
                            .map(|m| m.text)
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .unwrap_or_default();
                insert_session_document(
                    &tx,
                    provider,
                    &session.id,
                    &project.title,
                    &project.path,
                    &session.path,
                    &session.title,
                    &body,
                )?;
            }
        }
    }
    check_generation()?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(index_status(db_path, settings))
}

pub fn search_index(
    db_path: &Path,
    settings: &PrivacyAndSearchSettings,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchHit>, String> {
    if !settings.content_index_enabled {
        return Ok(Vec::new());
    }
    let trimmed = query.trim();
    if trimmed.is_empty() || limit == 0 || !db_path.is_file() {
        return Ok(Vec::new());
    }
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    // Escape FTS5 syntax cleanly using phrase quoting per token
    let fts_query = trimmed
        .split_whitespace()
        .map(|w| format!("\"{}\"", w.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" AND ");

    let mut stmt = conn
        .prepare(
            "SELECT provider, session_id, title, project_title, project_path, session_path,
                    snippet(sessions_fts, 6, '[', ']', '…', 20)
             FROM sessions_fts
             WHERE sessions_fts MATCH ?1
             ORDER BY rank",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([fts_query], |r| {
            Ok(SearchHit {
                provider: r.get(0)?,
                session_id: r.get(1)?,
                title: r.get(2)?,
                project_title: r.get(3)?,
                project_path: r.get(4)?,
                session_path: r.get(5)?,
                snippet: r.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut hits = Vec::new();
    for row in rows {
        let hit = row.map_err(|e| e.to_string())?;
        if !is_project_excluded(&hit.project_path, &settings.excluded_projects) {
            hits.push(hit);
            if hits.len() >= limit {
                break;
            }
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telemetry::now_ms;

    #[test]
    fn opt_in_search_respects_exclusions_and_purges_deleted_sessions() {
        let dir = std::env::temp_dir().join(format!("prism-fts-test-{}", now_ms()));
        let db = dir.join("fts.db");
        assert_eq!(
            index_status(&db, &PrivacyAndSearchSettings::default()).indexed_sessions,
            0
        );
        assert!(!db.exists());
        let conn = open_index_db(&db).unwrap();
        insert_session_document(
            &conn,
            "antigravity",
            "s-keep",
            "KeepProj",
            "/work/keep",
            "/tmp/keep.jsonl",
            "Liquid Glass Spec",
            "We tested opencode live token throughput here.",
        )
        .unwrap();
        insert_session_document(
            &conn,
            "antigravity",
            "s-secret",
            "SecretProj",
            "/work/secret",
            "/tmp/secret.jsonl",
            "Private Notes",
            "We tested opencode token keys in secret repo.",
        )
        .unwrap();
        drop(conn);

        // Disabled by default -> zero hits
        let disabled = PrivacyAndSearchSettings::default();
        assert!(!disabled.content_index_enabled);
        assert!(search_index(&db, &disabled, "opencode", 10)
            .unwrap()
            .is_empty());

        // Enabled + exclude /work/secret -> only s-keep returned
        let enabled = PrivacyAndSearchSettings {
            content_index_enabled: true,
            excluded_projects: vec!["/work/secret".to_string()],
            ..Default::default()
        };
        let hits = search_index(&db, &enabled, "opencode", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].session_id, "s-keep");
        assert_eq!(
            search_index(&db, &enabled, "opencode", 1).unwrap()[0].session_id,
            "s-keep"
        );
        purge_excluded_projects(&db, &enabled.excluded_projects).unwrap();
        let all = PrivacyAndSearchSettings {
            content_index_enabled: true,
            ..Default::default()
        };
        assert_eq!(search_index(&db, &all, "opencode", 10).unwrap().len(), 1);

        // Deleting s-keep immediately purges it from FTS5 search results
        let removed = purge_sessions(&db, "antigravity", &["s-keep".to_string()]).unwrap();
        assert_eq!(removed, 1);
        assert!(search_index(&db, &enabled, "opencode", 10)
            .unwrap()
            .is_empty());

        // Clearing wipes everything
        clear_index(&db).unwrap();
        assert_eq!(index_status(&db, &enabled).indexed_sessions, 0);
        assert!(!db.exists());
        assert!(search_index(&db, &enabled, "opencode", 10)
            .unwrap()
            .is_empty());
        assert!(!db.exists());

        let homes: HashMap<_, _> = [
            "dsh",
            "opencode",
            "antigravity",
            "claude-code",
            "codex",
            "gemini-cli",
        ]
        .into_iter()
        .map(|id| (id.to_owned(), dir.join(id).to_string_lossy().into_owned()))
        .collect();
        let chats = dir.join("gemini-cli/test/chats");
        fs::create_dir_all(&chats).unwrap();
        for idx in 0..26 {
            let mut messages =
                vec![serde_json::json!({"type":"user", "content":"old content"}); 24];
            messages.push(serde_json::json!({"type":"gemini", "content":"lastpagekeyword"}));
            let data = serde_json::json!({"sessionId":format!("test-{idx}"), "messages":messages});
            fs::write(chats.join(format!("{idx}.json")), data.to_string()).unwrap();
        }
        for _ in 0..2 {
            assert_eq!(
                rebuild_index(&db, &all, &homes).unwrap().indexed_sessions,
                26
            );
            assert_eq!(
                search_index(&db, &all, "lastpagekeyword", 30)
                    .unwrap()
                    .len(),
                26
            );
        }
        let _ = fs::remove_dir_all(&dir);
    }
}
