use chrono::{DateTime, TimeZone, Utc};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};
use walkdir::WalkDir;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessCapabilities {
    pub live_speed: bool,
    pub token_usage: bool,
    pub quota: bool,
    pub tool_trace: bool,
    pub preview: bool,
    pub backup_import: bool,
    pub delete_trash: bool,
    pub archive: bool,
    pub repair_recover: bool,
    pub mac_write_gated: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessDescriptor {
    pub id: String,
    pub display_name: String,
    pub short_name: String,
    pub category: String,
    pub brand_color: String,
    pub default_home: String,
    pub detected: bool,
    pub source_note: String,
    pub capabilities: HarnessCapabilities,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSession {
    pub id: String,
    pub title: String,
    pub path: String,
    pub archived: bool,
    pub subagent: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_title: Option<String>,
    pub updated: String,
    pub bytes: u64,
    pub source: String,
    pub compressed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeProject {
    pub id: String,
    pub title: String,
    pub path: String,
    pub sessions: Vec<NativeSession>,
    pub can_backup_files: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCatalog {
    pub provider: String,
    pub home: String,
    pub projects: Vec<NativeProject>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeMessage {
    pub role: String,
    pub time: String,
    pub text: String,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeNavItem {
    pub index: usize,
    pub number: usize,
    pub question: String,
    pub answer: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePreview {
    pub revision: String,
    pub navigation: Vec<NativeNavItem>,
    pub messages: Vec<NativeMessage>,
    pub total: usize,
    pub next_offset: usize,
    pub has_more: bool,
}

pub struct SqliteSnapshot {
    pub conn: Connection,
}

/// SQLite pins one consistent snapshot on the first read, including committed WAL pages.
pub fn open_sqlite_readonly_snapshot(db_path: &Path) -> Result<SqliteSnapshot, String> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|err| format!("{}: {err}", db_path.display()))?;
    conn.busy_timeout(std::time::Duration::from_millis(250))
        .map_err(|err| err.to_string())?;
    conn.execute_batch("PRAGMA query_only = ON; BEGIN DEFERRED;")
        .map_err(|err| err.to_string())?;
    Ok(SqliteSnapshot { conn })
}

pub fn user_home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn default_home_for(provider: &str) -> PathBuf {
    let home = user_home_dir();
    match provider {
        "codex" => std::env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".codex")),
        "claude-code" => std::env::var_os("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".claude")),
        "opencode" => {
            if let Some(env_path) = std::env::var_os("OPENCODE_DATA_DIR") {
                return PathBuf::from(env_path);
            }
            let xdg = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(||home.join(".local/share")).join("opencode");
            if xdg.exists() {
                return xdg;
            }
            if let Some(data_local) = dirs::data_local_dir() {
                let candidate = data_local.join("opencode");
                if candidate.exists() {
                    return candidate;
                }
            }
            xdg
        }
        "gemini-cli" => std::env::var_os("GEMINI_CLI_HOME")
            .map(PathBuf::from)
            .map(|path| {
                let nested = path.join(".gemini/tmp");
                if nested.is_dir() { nested } else { path }
            })
            .unwrap_or_else(|| home.join(".gemini").join("tmp")),
        "dsh" => std::env::var_os("DSH_MANAGER_HOME").or_else(|| std::env::var_os("DSH_HOME"))
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".dsh")),
        "antigravity" => std::env::var_os("ANTIGRAVITY_MANAGER_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".gemini").join("antigravity")),
        _ => home,
    }
}

pub fn is_valid_provider(provider: &str) -> bool {
    matches!(
        provider,
        "codex" | "claude-code" | "opencode" | "gemini-cli" | "dsh" | "antigravity"
    )
}

pub fn is_legacy_windows_provider(provider: &str) -> bool {
    matches!(provider, "codex" | "dsh" | "antigravity")
}

pub fn discover_harnesses(custom_homes: &HashMap<String, String>) -> Vec<HarnessDescriptor> {
    let is_win = cfg!(windows);
    let specs: [(&str, &str, &str, &str, &str, &str); 6] = [
        (
            "opencode",
            "OpenCode",
            "OpenCode",
            "cli",
            "#10B981",
            "SQLite 历史与官方 SSE 实时文本速度估算、首字延迟",
        ),
        (
            "antigravity",
            "Antigravity",
            "Antigravity",
            "desktop",
            "#6366F1",
            "独立识别桌面版与 agy CLI；从 transcript.jsonl 聚合全部模型响应",
        ),
        (
            "claude-code",
            "Claude Code",
            "Claude",
            "cli",
            "#D97757",
            "JSONL 精确 Token 与工具追踪；支持可选状态栏 5h/7d 额度（允许字段缺失）",
        ),
        (
            "codex",
            "OpenAI Codex",
            "Codex",
            "desktop",
            "#079875",
            "Rollout 精确 Token 统计与本地 rate_limits 订阅额度",
        ),
        (
            "gemini-cli",
            "Gemini CLI",
            "Gemini CLI",
            "cli",
            "#3B82F6",
            "历史读取与搜索；与 Antigravity / agy 严格区分以防重复计费",
        ),
        (
            "dsh",
            "DeepSeek Harness",
            "DSH",
            "desktop",
            "#4F46E5",
            "Workspace v2 / Session v4 归档与项目备份管理",
        ),
    ];

    specs
        .into_iter()
        .map(|(id, display_name, short_name, category, brand_color, source_note)| {
            let home_path = custom_homes
                .get(id)
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| default_home_for(id));
            let detected = home_path.is_dir();
            let win_legacy = is_win && is_legacy_windows_provider(id);
            let capabilities = match id {
                "opencode" => HarnessCapabilities {
                    live_speed: true,
                    token_usage: true,
                    quota: false,
                    tool_trace: true,
                    preview: true,
                    backup_import: true,
                    delete_trash: true,
                    archive: true,
                    repair_recover: false,
                    mac_write_gated: !is_win,
                },
                "claude-code" => HarnessCapabilities {
                    live_speed: true,
                    token_usage: true,
                    quota: true,
                    tool_trace: true,
                    preview: true,
                    backup_import: true,
                    delete_trash: true,
                    archive: true,
                    repair_recover: false,
                    mac_write_gated: !is_win,
                },
                "gemini-cli" => HarnessCapabilities {
                    live_speed: true,
                    token_usage: true,
                    quota: false,
                    tool_trace: true,
                    preview: true,
                    backup_import: true,
                    delete_trash: true,
                    archive: true,
                    repair_recover: false,
                    mac_write_gated: !is_win,
                },
                "codex" => HarnessCapabilities {
                    live_speed: true,
                    token_usage: true,
                    quota: true,
                    tool_trace: true,
                    preview: true,
                    backup_import: win_legacy,
                    delete_trash: win_legacy,
                    archive: true,
                    repair_recover: win_legacy,
                    mac_write_gated: !is_win,
                },
                "antigravity" => HarnessCapabilities {
                    live_speed: true,
                    token_usage: true,
                    quota: false,
                    tool_trace: true,
                    preview: true,
                    backup_import: win_legacy,
                    delete_trash: win_legacy,
                    archive: true,
                    repair_recover: win_legacy,
                    mac_write_gated: !is_win,
                },
                "dsh" => HarnessCapabilities {
                    live_speed: true,
                    token_usage: true,
                    quota: false,
                    tool_trace: false,
                    preview: true,
                    backup_import: win_legacy,
                    delete_trash: win_legacy,
                    archive: true,
                    repair_recover: win_legacy,
                    mac_write_gated: !is_win,
                },
                _ => HarnessCapabilities {
                    live_speed: false,
                    token_usage: false,
                    quota: false,
                    tool_trace: false,
                    preview: false,
                    backup_import: false,
                    delete_trash: false,
                    archive: false,
                    repair_recover: false,
                    mac_write_gated: !is_win,
                },
            };
            HarnessDescriptor {
                id: id.to_string(),
                display_name: display_name.to_string(),
                short_name: short_name.to_string(),
                category: category.to_string(),
                brand_color: brand_color.to_string(),
                default_home: home_path.to_string_lossy().to_string(),
                detected,
                source_note: source_note.to_string(),
                capabilities,
            }
        })
        .collect()
}

/// Public API list-price estimator (USD per 1M tokens: input, output, cache_read, cache_write).
/// Returns None for local/custom/unlisted models so we never fabricate misleading numbers.
pub fn estimate_api_cost_usd(
    model: &str,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
) -> Option<f64> {
    let m = model.trim().to_ascii_lowercase();
    if m.is_empty() || m.contains("local") || m.contains("ollama") || m.contains("ninfer") {
        return None;
    }
    let (in_per_m, out_per_m, cache_r_per_m, cache_w_per_m) = if m.contains("claude-opus") || m.contains("opus-4") {
        (15.0, 75.0, 1.5, 18.75)
    } else if m.contains("claude-sonnet") || m.contains("sonnet-4") || m.contains("sonnet-3") {
        (3.0, 15.0, 0.30, 3.75)
    } else if m.contains("claude-haiku") || m.contains("haiku") {
        (0.80, 4.0, 0.08, 1.0)
    } else if m.contains("gpt-5") || m.contains("codex") {
        (1.75, 14.0, 0.175, 1.75)
    } else if m.contains("o3-mini") || m.contains("o4-mini") {
        (1.10, 4.40, 0.275, 1.10)
    } else if m.contains("o3") || m.contains("o1") {
        (10.0, 40.0, 2.50, 10.0)
    } else if m.contains("gpt-4o-mini") {
        (0.15, 0.60, 0.075, 0.15)
    } else if m.contains("gpt-4o") || m.contains("gpt-4.1") {
        (2.50, 10.0, 1.25, 2.50)
    } else if m.contains("gemini-2.5-flash") || m.contains("gemini-3-flash") || m.contains("flash") {
        (0.30, 2.50, 0.075, 0.30)
    } else if m.contains("gemini-2.5-pro") || m.contains("gemini-3") || m.contains("gemini-4") || m.contains("gemini") {
        (1.25, 10.0, 0.3125, 1.25)
    } else if m.contains("deepseek-reasoner") || m.contains("deepseek-r1") {
        (0.55, 2.19, 0.14, 0.55)
    } else if m.contains("deepseek") {
        (0.27, 1.10, 0.07, 0.27)
    } else {
        return None;
    };

    // Uncached input tokens (avoid double-charging if provider's input_tokens already includes cache_read)
    let billable_input = input_tokens.saturating_sub(cache_read_tokens);
    let cost = (billable_input as f64 / 1_000_000.0) * in_per_m
        + (output_tokens as f64 / 1_000_000.0) * out_per_m
        + (cache_read_tokens as f64 / 1_000_000.0) * cache_r_per_m
        + (cache_write_tokens as f64 / 1_000_000.0) * cache_w_per_m;
    Some((cost * 1_000_000.0).round() / 1_000_000.0)
}

pub fn format_epoch_ms(ms: i64) -> String {
    let secs = ms / 1000;
    let nanos = ((ms % 1000).max(0) as u32) * 1_000_000;
    Utc.timestamp_opt(secs, nanos)
        .single()
        .map(|dt| dt.format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_else(|| ms.to_string())
}

pub fn format_iso_short(iso: &str) -> String {
    if let Ok(dt) = DateTime::parse_from_rfc3339(iso) {
        return dt.with_timezone(&Utc).format("%Y-%m-%d %H:%M").to_string();
    }
    iso.chars().take(16).collect()
}

pub fn project_title_from_path(path: &str) -> String {
    let trimmed = path.trim().trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return "Unassigned".to_string();
    }
    Path::new(trimmed)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| trimmed.to_string())
}

/// Native Rust catalog reader for OpenCode, Claude Code, Gemini CLI, and cross-platform fallbacks.
pub fn read_native_catalog(
    provider: &str,
    home_override: Option<&str>,
    _language: &str,
) -> Result<NativeCatalog, String> {
    let home = home_override
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| default_home_for(provider));
    if !home.is_dir() {
        return Ok(NativeCatalog {
            provider: provider.to_string(),
            home: home.to_string_lossy().to_string(),
            projects: Vec::new(),
            warnings: vec![format!("Data folder not found: {}", home.display())],
        });
    }
    match provider {
        "opencode" => read_opencode_catalog(&home),
        "claude-code" => read_claude_code_catalog(&home),
        "gemini-cli" => read_gemini_cli_catalog(&home),
        "antigravity" => read_antigravity_native_catalog(&home),
        "codex" => read_codex_native_catalog(&home),
        "dsh" => read_dsh_native_catalog(&home),
        _ => Err(format!("Unsupported provider: {provider}")),
    }
}

fn read_opencode_catalog(home: &Path) -> Result<NativeCatalog, String> {
    let db_path = home.join("opencode.db");
    let mut warnings = Vec::new();
    let mut projects_map: BTreeMap<String, NativeProject> = BTreeMap::new();
    if !db_path.is_file() {
        warnings.push("未找到 opencode.db".to_string());
        return Ok(NativeCatalog {
            provider: "opencode".into(),
            home: home.to_string_lossy().into(),
            projects: Vec::new(),
            warnings,
        });
    }
    let snap = open_sqlite_readonly_snapshot(&db_path)?;
    let mut project_dirs: HashMap<String, (String, String)> = HashMap::new();
    if let Ok(mut stmt) = snap
        .conn
        .prepare("SELECT id, COALESCE(worktree, ''), COALESCE(name, '') FROM project")
    {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        }) {
            for row in rows.flatten() {
                project_dirs.insert(row.0, (row.1, row.2));
            }
        }
    }

    let mut stmt = snap
        .conn
        .prepare(
            "SELECT id, COALESCE(project_id, ''), parent_id, COALESCE(directory, ''), COALESCE(title, ''), \
             COALESCE(time_updated, time_created, 0), time_archived \
             FROM session ORDER BY COALESCE(time_updated, time_created, 0) DESC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, Option<i64>>(6)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    let db_size = fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
    let mut session_count = 0usize;
    let mut all_sessions = Vec::new();
    for r in rows.flatten() {
        session_count += 1;
        all_sessions.push(r);
    }
    let approx_bytes = if session_count > 0 {
        db_size / session_count as u64
    } else {
        0
    };

    for (id, proj_id, parent_id, dir, title, updated_ms, archived_at) in all_sessions {
        let (proj_path, proj_name) = if !dir.is_empty() {
            (dir.clone(), project_title_from_path(&dir))
        } else if let Some((wt, nm)) = project_dirs.get(&proj_id) {
            (
                wt.clone(),
                if nm.is_empty() {
                    project_title_from_path(wt)
                } else {
                    nm.clone()
                },
            )
        } else {
            (String::new(), "OpenCode".to_string())
        };
        let key = if !proj_id.is_empty() {
            proj_id.clone()
        } else if !proj_path.is_empty() {
            proj_path.clone()
        } else {
            "opencode-default".to_string()
        };
        let entry = projects_map.entry(key.clone()).or_insert_with(|| NativeProject {
            id: key,
            title: proj_name,
            path: proj_path.clone(),
            sessions: Vec::new(),
            can_backup_files: false,
        });
        entry.sessions.push(NativeSession {
            id: id.clone(),
            title: if title.trim().is_empty() {
                id.clone()
            } else {
                title
            },
            path: db_path.to_string_lossy().to_string(),
            archived: archived_at.is_some(),
            subagent: parent_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
            parent_id,
            parent_title: None,
            updated: format_epoch_ms(updated_ms),
            bytes: approx_bytes,
            source: "OpenCode".to_string(),
            compressed: false,
        });
    }

    Ok(NativeCatalog {
        provider: "opencode".to_string(),
        home: home.to_string_lossy().to_string(),
        projects: projects_map.into_values().collect(),
        warnings,
    })
}

fn read_claude_code_catalog(home: &Path) -> Result<NativeCatalog, String> {
    let projects_root = home.join("projects");
    let mut warnings = Vec::new();
    let mut projects_map: BTreeMap<String, NativeProject> = BTreeMap::new();
    if !projects_root.is_dir() {
        warnings.push("未找到 ~/.claude/projects 目录".to_string());
        return Ok(NativeCatalog {
            provider: "claude-code".into(),
            home: home.to_string_lossy().into(),
            projects: Vec::new(),
            warnings,
        });
    }

    for entry in WalkDir::new(&projects_root)
        .max_depth(4)
        .into_iter()
        .flatten()
    {
        let p = entry.path();
        if !p.is_file() || p.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        let Ok(meta) = fs::metadata(p) else { continue };
        let Ok(file) = fs::File::open(p) else { continue };
        let reader = BufReader::new(file);

        let mut session_id = p
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let mut cwd = String::new();
        let mut title = String::new();
        let mut updated = String::new();
        let mut is_sidechain = p.to_string_lossy().contains("subagents");
        let mut parent_id: Option<String> = None;

        for line in reader.lines().take(120).flatten() {
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(sid) = v.get("sessionId").and_then(|s| s.as_str()) {
                if !sid.is_empty() {
                    session_id = sid.to_string();
                }
            }
            if cwd.is_empty() {
                if let Some(c) = v.get("cwd").and_then(|s| s.as_str()) {
                    cwd = c.to_string();
                }
            }
            if v.get("isSidechain").and_then(|b| b.as_bool()) == Some(true) {
                is_sidechain = true;
            }
            if parent_id.is_none() {
                if let Some(pid) = v.get("parentUuid").and_then(|s| s.as_str()) {
                    if is_sidechain && !pid.is_empty() {
                        parent_id = Some(pid.to_string());
                    }
                }
            }
            if let Some(ts) = v.get("timestamp").and_then(|s| s.as_str()) {
                updated = format_iso_short(ts);
            }
            if title.is_empty() && v.get("type").and_then(|s| s.as_str()) == Some("user") {
                if let Some(content) = v.pointer("/message/content") {
                    let text = extract_text_from_value(content);
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        title = trimmed.chars().take(80).collect();
                    }
                }
            }
        }

        if updated.is_empty() {
            if let Ok(mtime) = meta.modified() {
                let dt: DateTime<Utc> = mtime.into();
                updated = dt.format("%Y-%m-%d %H:%M").to_string();
            }
        }
        let proj_key = if !cwd.is_empty() {
            cwd.clone()
        } else {
            p.parent()
                .and_then(|d| d.file_name())
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "claude-code".to_string())
        };
        let proj = projects_map
            .entry(proj_key.clone())
            .or_insert_with(|| NativeProject {
                id: proj_key.clone(),
                title: project_title_from_path(&proj_key),
                path: cwd.clone(),
                sessions: Vec::new(),
                can_backup_files: false,
            });
        proj.sessions.push(NativeSession {
            id: session_id.clone(),
            title: if title.is_empty() { session_id } else { title },
            path: p.to_string_lossy().to_string(),
            archived: false,
            subagent: is_sidechain,
            parent_id,
            parent_title: None,
            updated,
            bytes: meta.len(),
            source: "Claude Code".to_string(),
            compressed: false,
        });
    }

    for proj in projects_map.values_mut() {
        proj.sessions.sort_by(|a, b| b.updated.cmp(&a.updated));
    }

    Ok(NativeCatalog {
        provider: "claude-code".to_string(),
        home: home.to_string_lossy().to_string(),
        projects: projects_map.into_values().collect(),
        warnings,
    })
}

fn read_gemini_cli_catalog(home: &Path) -> Result<NativeCatalog, String> {
    let mut warnings = Vec::new();
    let mut projects_map: BTreeMap<String, NativeProject> = BTreeMap::new();

    // Load optional ~/.gemini/projects.json mapping if parent has it
    let mut hash_to_path: HashMap<String, String> = HashMap::new();
    if let Some(gemini_root) = home.parent() {
        let proj_json = gemini_root.join("projects.json");
        if let Ok(raw) = fs::read_to_string(&proj_json) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                if let Some(obj) = val.get("projects").and_then(|v| v.as_object()) {
                    for (path_key, alias_val) in obj {
                        if let Some(alias) = alias_val.as_str() {
                            hash_to_path.insert(alias.to_string(), path_key.clone());
                        }
                    }
                }
            }
        }
    }

    for entry in WalkDir::new(home).max_depth(3).into_iter().flatten() {
        let p = entry.path();
        if !p.is_file() || p.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if p.parent().and_then(|d| d.file_name()).and_then(|n| n.to_str()) != Some("chats") {
            continue;
        }
        let Ok(meta) = fs::metadata(p) else { continue };
        let Ok(raw) = fs::read_to_string(p) else { continue };
        let Ok(val) = serde_json::from_str::<Value>(&raw) else {
            warnings.push(format!("无法解析 Gemini CLI 会话: {}", p.display()));
            continue;
        };
        let session_id = val
            .get("sessionId")
            .and_then(|s| s.as_str())
            .map(String::from)
            .unwrap_or_else(|| {
                p.file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default()
            });
        let folder_key = p
            .parent()
            .and_then(|d| d.parent())
            .and_then(|d| d.file_name())
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "gemini-cli".to_string());
        let project_path = hash_to_path
            .get(&folder_key)
            .cloned()
            .unwrap_or_default();
        let messages = val
            .get("messages")
            .and_then(|m| m.as_array())
            .cloned()
            .unwrap_or_default();
        let title = messages
            .iter()
            .find(|m| m.get("type").and_then(|t| t.as_str()) == Some("user"))
            .map(|m| extract_text_from_value(m.get("content").unwrap_or(&Value::Null)))
            .map(|s| s.trim().chars().take(80).collect::<String>())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| session_id.clone());
        let updated = val
            .get("lastUpdated")
            .or_else(|| val.get("startTime"))
            .and_then(|s| s.as_str())
            .map(format_iso_short)
            .unwrap_or_else(|| {
                meta.modified()
                    .ok()
                    .map(|t| DateTime::<Utc>::from(t).format("%Y-%m-%d %H:%M").to_string())
                    .unwrap_or_default()
            });

        let proj = projects_map
            .entry(folder_key.clone())
            .or_insert_with(|| NativeProject {
                id: folder_key.clone(),
                title: if project_path.is_empty() {
                    folder_key.clone()
                } else {
                    project_title_from_path(&project_path)
                },
                path: project_path.clone(),
                sessions: Vec::new(),
                can_backup_files: false,
            });
        proj.sessions.push(NativeSession {
            id: session_id,
            title,
            path: p.to_string_lossy().to_string(),
            archived: false,
            subagent: false,
            parent_id: None,
            parent_title: None,
            updated,
            bytes: meta.len(),
            source: "Gemini CLI".to_string(),
            compressed: false,
        });
    }

    for proj in projects_map.values_mut() {
        proj.sessions.sort_by(|a, b| b.updated.cmp(&a.updated));
    }

    Ok(NativeCatalog {
        provider: "gemini-cli".to_string(),
        home: home.to_string_lossy().to_string(),
        projects: projects_map.into_values().collect(),
        warnings,
    })
}

pub fn antigravity_transcript(session_dir: &Path) -> PathBuf {
    let logs = session_dir.join(".system_generated").join("logs");
    let compact = logs.join("transcript.jsonl");
    if compact.is_file() {
        compact
    } else {
        logs.join("transcript_full.jsonl")
    }
}

fn read_antigravity_native_catalog(home: &Path) -> Result<NativeCatalog, String> {
    let summaries_db = home.join("conversation_summaries.db");
    let mut warnings = Vec::new();
    let mut projects_map: BTreeMap<String, NativeProject> = BTreeMap::new();
    let mut meta_by_id: HashMap<String, (String, String, String, Option<String>)> = HashMap::new();

    if summaries_db.is_file() {
        if let Ok(snap) = open_sqlite_readonly_snapshot(&summaries_db) {
            if let Ok(mut stmt) = snap.conn.prepare(
                "SELECT conversation_id, COALESCE(title, ''), COALESCE(last_modified_time, ''), \
                 COALESCE(workspace_uris, ''), parent_conversation_id FROM conversation_summaries",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(4)?,
                    ))
                }) {
                    for (id, title, lmt, uris, parent) in rows.flatten() {
                        let local_ws = first_local_workspace_from_uris(&uris);
                        meta_by_id.insert(id, (title, format_iso_short(&lmt), local_ws, parent));
                    }
                }
            }
        }
    }

    let brain_dir = home.join("brain");
    let conv_dir = home.join("conversations");
    let mut seen_ids = std::collections::HashSet::new();

    if brain_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&brain_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let id = entry.file_name().to_string_lossy().to_string();
                let transcript = antigravity_transcript(&p);
                if !transcript.is_file() {
                    continue;
                }
                seen_ids.insert(id.clone());
                let bytes = fs::metadata(&transcript).map(|m| m.len()).unwrap_or(0);
                let (title, updated, ws, parent_id) = meta_by_id.get(&id).cloned().unwrap_or_else(|| {
                    let mtime = fs::metadata(&transcript)
                        .and_then(|m| m.modified())
                        .ok()
                        .map(|t| DateTime::<Utc>::from(t).format("%Y-%m-%d %H:%M").to_string())
                        .unwrap_or_default();
                    (id.clone(), mtime, String::new(), None)
                });
                let proj_key = if ws.is_empty() { "antigravity-unassigned".to_string() } else { ws.clone() };
                let proj = projects_map.entry(proj_key.clone()).or_insert_with(|| NativeProject {
                    id: proj_key.clone(),
                    title: if ws.is_empty() { "Antigravity".to_string() } else { project_title_from_path(&ws) },
                    path: ws.clone(),
                    sessions: Vec::new(),
                    can_backup_files: false,
                });
                proj.sessions.push(NativeSession {
                    id: id.clone(),
                    title: if title.trim().is_empty() { id } else { title },
                    path: transcript.to_string_lossy().to_string(),
                    archived: false,
                    subagent: parent_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
                    parent_id,
                    parent_title: None,
                    updated,
                    bytes,
                    source: "Antigravity".to_string(),
                    compressed: false,
                });
            }
        }
    }

    if conv_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&conv_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_file() {
                    continue;
                }
                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
                if ext != "db" && ext != "pb" {
                    continue;
                }
                let id = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                if seen_ids.contains(&id) {
                    continue;
                }
                seen_ids.insert(id.clone());
                let bytes = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                let (title, updated, ws, parent_id) = meta_by_id.get(&id).cloned().unwrap_or_else(|| {
                    let mtime = fs::metadata(&p)
                        .and_then(|m| m.modified())
                        .ok()
                        .map(|t| DateTime::<Utc>::from(t).format("%Y-%m-%d %H:%M").to_string())
                        .unwrap_or_default();
                    (id.clone(), mtime, String::new(), None)
                });
                let proj_key = if ws.is_empty() { "antigravity-unassigned".to_string() } else { ws.clone() };
                let proj = projects_map.entry(proj_key.clone()).or_insert_with(|| NativeProject {
                    id: proj_key.clone(),
                    title: if ws.is_empty() { "Antigravity".to_string() } else { project_title_from_path(&ws) },
                    path: ws.clone(),
                    sessions: Vec::new(),
                    can_backup_files: false,
                });
                proj.sessions.push(NativeSession {
                    id: id.clone(),
                    title: if title.trim().is_empty() { id } else { title },
                    path: p.to_string_lossy().to_string(),
                    archived: false,
                    subagent: parent_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
                    parent_id,
                    parent_title: None,
                    updated,
                    bytes,
                    source: "Antigravity".to_string(),
                    compressed: false,
                });
            }
        }
    }

    if projects_map.is_empty() {
        warnings.push("未发现 Antigravity 本地会话文件".to_string());
    }
    for proj in projects_map.values_mut() {
        proj.sessions.sort_by(|a, b| b.updated.cmp(&a.updated));
    }

    Ok(NativeCatalog {
        provider: "antigravity".to_string(),
        home: home.to_string_lossy().to_string(),
        projects: projects_map.into_values().collect(),
        warnings,
    })
}

fn read_codex_native_catalog(home: &Path) -> Result<NativeCatalog, String> {
    let mut warnings = Vec::new();
    let mut projects_map: BTreeMap<String, NativeProject> = BTreeMap::new();
    let roots = [
        (home.join("sessions"), false),
        (home.join("archived_sessions"), true),
    ];

    for (root, archived) in roots {
        if !root.is_dir() {
            continue;
        }
        for entry in WalkDir::new(&root).max_depth(6).into_iter().flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            if !crate::codex_log::accepts(p) {
                continue;
            }
            let Ok(meta) = fs::metadata(p) else { continue };
            let Ok(file) = crate::codex_log::open(p) else { continue };
            let reader = BufReader::new(file);

            let mut id = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            let mut cwd = String::new();
            let mut title = String::new();
            let mut subagent = false;

            let mut saw_meta = false;
            for line in reader.lines().take(60).map_while(Result::ok) {
                let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                let typ = v.get("type").and_then(|s| s.as_str()).unwrap_or("");
                if typ == "session_meta" {
                    if let Some(pl) = v.get("payload") {
                        saw_meta = true;
                        if let Some(sid) = pl.get("id").and_then(|s| s.as_str()) {
                            id = sid.to_string();
                        }
                        if let Some(c) = pl.get("cwd").and_then(|s| s.as_str()) {
                            cwd = c.to_string();
                        }
                        if pl.get("source").and_then(|s| s.get("subagent")).is_some() {
                            subagent = true;
                        }
                    }
                } else if title.is_empty() && typ == "response_item" {
                    if let Some(pl) = v.get("payload") {
                        if pl.get("type").and_then(|s| s.as_str()) == Some("message")
                            && pl.get("role").and_then(|s| s.as_str()) == Some("user")
                        {
                            let t = extract_text_from_value(pl.get("content").unwrap_or(&Value::Null));
                            let trimmed = t.trim();
                            if !trimmed.is_empty() {
                                title = trimmed.chars().take(80).collect();
                            }
                        }
                    }
                }
                if saw_meta && !title.is_empty() { break; }
            }
            let updated = meta
                .modified()
                .ok()
                .map(|t| DateTime::<Utc>::from(t).format("%Y-%m-%d %H:%M").to_string())
                .unwrap_or_default();
            let key = if cwd.is_empty() { "codex-default".to_string() } else { cwd.clone() };
            let proj = projects_map.entry(key.clone()).or_insert_with(|| NativeProject {
                id: key.clone(),
                title: if cwd.is_empty() { "Codex".to_string() } else { project_title_from_path(&cwd) },
                path: cwd.clone(),
                sessions: Vec::new(),
                can_backup_files: false,
            });
            proj.sessions.push(NativeSession {
                id: id.clone(),
                title: if title.is_empty() { id } else { title },
                path: p.to_string_lossy().to_string(),
                archived,
                subagent,
                parent_id: None,
                parent_title: None,
                updated,
                bytes: meta.len(),
                source: "Codex".to_string(),
                compressed: name.ends_with(".zst"),
            });
        }
    }

    if projects_map.is_empty() {
        warnings.push("未发现 Codex 未压缩会话文件".to_string());
    }
    for proj in projects_map.values_mut() {
        proj.sessions.sort_by(|a, b| b.updated.cmp(&a.updated));
    }

    Ok(NativeCatalog {
        provider: "codex".to_string(),
        home: home.to_string_lossy().to_string(),
        projects: projects_map.into_values().collect(),
        warnings,
    })
}

fn read_dsh_native_catalog(home: &Path) -> Result<NativeCatalog, String> {
    let ws_file = home.join("storages").join("workspace.json");
    let mut warnings = Vec::new();
    let mut projects_map: BTreeMap<String, NativeProject> = BTreeMap::new();
    if !ws_file.is_file() {
        warnings.push("未找到 DSH workspace.json".to_string());
        return Ok(NativeCatalog {
            provider: "dsh".into(),
            home: home.to_string_lossy().into(),
            projects: Vec::new(),
            warnings,
        });
    }
    let raw = fs::read_to_string(&ws_file).map_err(|e| e.to_string())?;
    let ws: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).map_err(|e| e.to_string())?;
    let archived: std::collections::HashSet<String> = ws
        .pointer("/global/archivedSessionIds")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();

    let mut membership = HashMap::new();
    if let Some(workspaces) = ws.pointer("/tables/workspaces").and_then(Value::as_object) {
        for (key,w) in workspaces {
            let path=w["path"].as_str().unwrap_or("").to_owned();
            let title=w["title"].as_str().map(String::from).unwrap_or_else(||project_title_from_path(&path));
            for id in w["sessionIds"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                membership.insert(id.to_owned(),key.clone());
            }
            projects_map.insert(key.clone(),NativeProject {id:key.clone(),title,path,sessions:Vec::new(),can_backup_files:false});
        }
    }
    for log in crate::history::history_paths("dsh",home) {
        let Ok(header)=crate::dsh_log::header(&log) else {continue};
        let id=header["id"].as_str().unwrap_or_default();
        let cwd=header["cwd"].as_str().unwrap_or("");
        let key=membership.get(id).cloned().or_else(||projects_map.values().find(|p|p.path==cwd).map(|p|p.id.clone()))
            .unwrap_or_else(||format!("cwd:{cwd}"));
        let project=projects_map.entry(key.clone()).or_insert_with(||NativeProject {
            id:key,title:project_title_from_path(cwd),path:cwd.into(),sessions:Vec::new(),can_backup_files:false });
        let meta=fs::metadata(&log).ok();
        let updated=meta.as_ref().and_then(|m|m.modified().ok()).map(|t|DateTime::<Utc>::from(t).to_rfc3339()).unwrap_or_default();
        let parent_id=header["parentSession"].as_str().map(String::from);
        project.sessions.push(NativeSession {id:id.into(),title:id.into(),path:log.to_string_lossy().into_owned(),
            archived:archived.contains(id), subagent:parent_id.is_some() || header["origin"]=="subagent",parent_id,
            parent_title:None,updated,bytes:meta.map(|m|m.len()).unwrap_or(0),source:"DSH".into(),
            compressed:log.extension().is_some_and(|e|e=="zstd") });
    }
    Ok(NativeCatalog {
        provider: "dsh".to_string(),
        home: home.to_string_lossy().to_string(),
        projects: projects_map.into_values().collect(),
        warnings,
    })
}

pub fn first_local_workspace_from_uris(uris_json: &str) -> String {
    let Ok(arr) = serde_json::from_str::<Vec<String>>(uris_json) else {
        return String::new();
    };
    for uri in arr {
        if let Some(rest) = uri.strip_prefix("file:///") {
            let decoded = percent_decode(rest);
            #[cfg(windows)]
            {
                return decoded.replace('/', "\\");
            }
            #[cfg(not(windows))]
            {
                return format!("/{decoded}");
            }
        }
    }
    String::new()
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

pub fn extract_text_from_value(v: &Value) -> String {
    if let Some(s) = v.as_str() {
        return s.to_string();
    }
    if let Some(arr) = v.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(s) = item.as_str() {
                parts.push(s.to_string());
            } else if let Some(t) = item.get("text").and_then(|x| x.as_str()) {
                parts.push(t.to_string());
            } else if let Some(t) = item.get("content").and_then(|x| x.as_str()) {
                parts.push(t.to_string());
            }
        }
        return parts.join("\n");
    }
    if let Some(obj) = v.as_object() {
        if let Some(t) = obj.get("text").and_then(|x| x.as_str()) {
            return t.to_string();
        }
    }
    String::new()
}

pub fn read_native_messages(
    provider: &str,
    home_override: Option<&str>,
    session_id: &str,
    session_path: Option<&str>,
) -> Result<Vec<NativeMessage>, String> {
    let home = home_override
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| default_home_for(provider));

    match provider {
        "opencode" => load_opencode_messages(&home, session_id),
        "claude-code" => load_claude_code_messages(&home, session_id, session_path),
        "gemini-cli" => load_gemini_cli_messages(&home, session_id, session_path),
        "antigravity" => load_antigravity_transcript_messages(&home, session_id, session_path),
        "dsh" => load_dsh_messages(&home, session_id, session_path),
        "codex" => load_codex_messages(&home, session_id, session_path),
        _ => Err(format!("Native preview not supported for provider: {provider}")),
    }
}

/// Native Rust preview reader supporting OpenCode, Claude Code, Gemini CLI, Antigravity transcript, and Codex JSONL.
pub fn read_native_preview(
    provider: &str,
    home_override: Option<&str>,
    session_id: &str,
    session_path: Option<&str>,
    offset: usize,
) -> Result<NativePreview, String> {
    let all_messages = read_native_messages(provider, home_override, session_id, session_path)?;
    let total = all_messages.len();
    let page_size = 20usize;
    let slice: Vec<NativeMessage> = all_messages
        .iter()
        .skip(offset)
        .take(page_size)
        .cloned()
        .collect();
    let next_offset = (offset + slice.len()).min(total);
    let has_more = next_offset < total;

    let mut navigation = Vec::new();
    let mut user_num = 0usize;
    for (idx, msg) in all_messages.iter().enumerate() {
        if msg.role == "user" {
            user_num += 1;
            let answer = all_messages
                .iter()
                .skip(idx + 1)
                .find(|m| m.role == "assistant" && !m.text.trim().is_empty())
                .map(|m| m.text.chars().take(240).collect::<String>())
                .unwrap_or_default();
            navigation.push(NativeNavItem {
                index: idx,
                number: user_num,
                question: msg.text.chars().take(160).collect(),
                answer,
            });
        }
    }

    Ok(NativePreview {
        revision: format!("{provider}:{session_id}:{total}"),
        navigation,
        messages: slice,
        total,
        next_offset,
        has_more,
    })
}

fn cap_message(text: String) -> (String, bool) {
    const MAX_CHARS: usize = 100_000;
    if text.chars().count() > MAX_CHARS {
        (text.chars().take(MAX_CHARS).collect(), true)
    } else {
        (text, false)
    }
}

fn load_dsh_messages(home: &Path, session_id: &str, session_path: Option<&str>) -> Result<Vec<NativeMessage>, String> {
    let root = home.join("sessions").canonicalize().map_err(|e|e.to_string())?;
    let path = Path::new(session_path.ok_or("Missing DSH session path")?).canonicalize().map_err(|e|e.to_string())?;
    if !path.starts_with(root) || !matches!(path.file_name().and_then(|s|s.to_str()), Some("session.v4.jsonl" | "session.v4.jsonl.zstd")) {
        return Err("Invalid DSH session path".into());
    }
    let mut messages = Vec::new();
    let mut matches = false;
    crate::dsh_log::read_records(&path, |v| {
        if v["type"] == "session" {
            matches = v["id"] == session_id && v["version"] == 4;
            return;
        }
        if !matches {return;}
        let data = v.pointer("/data/message").unwrap_or(&v["data"]);
        let role = match v["type"].as_str() {
            Some("user/message") if data.pointer("/source/kind").and_then(Value::as_str).is_none_or(|k|k=="user") => "user",
            Some("assistant/message") => "assistant",
            _ => return,
        };
        let (text,truncated) = cap_message(extract_text_from_value(&data["content"]));
        if text.is_empty() {return;}
        messages.push(NativeMessage { role: role.into(), text, truncated,
            time: v["time"].as_i64().and_then(chrono::DateTime::from_timestamp_millis).map(|d|d.to_rfc3339()).unwrap_or_default(),
            model: data.pointer("/source/model").and_then(Value::as_str).map(String::from), thinking: None, tool_calls: None });
    }).map_err(|e|e.to_string())?;
    if !matches {return Err("DSH session header mismatch".into());}
    Ok(messages)
}

fn load_opencode_messages(home: &Path, session_id: &str) -> Result<Vec<NativeMessage>, String> {
    let db_path = home.join("opencode.db");
    let snap = open_sqlite_readonly_snapshot(&db_path)?;

    let mut parts_by_msg: HashMap<String, Vec<Value>> = HashMap::new();
    if let Ok(mut stmt) = snap.conn.prepare(
        "SELECT message_id, data FROM part WHERE session_id = ?1 ORDER BY time_created ASC",
    ) {
        if let Ok(rows) = stmt.query_map([session_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        }) {
            for (msg_id, raw) in rows.flatten() {
                if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                    parts_by_msg.entry(msg_id).or_default().push(v);
                }
            }
        }
    }

    let mut stmt = snap
        .conn
        .prepare("SELECT id, time_created, data FROM message WHERE session_id = ?1 ORDER BY time_created ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([session_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    for (msg_id, created_ms, raw) in rows.flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let role = match v.get("role").and_then(|s| s.as_str()) {
            Some("user") => "user",
            Some("assistant") => "assistant",
            _ => "notice",
        };
        let model = v
            .get("modelID")
            .and_then(|s| s.as_str())
            .map(String::from);
        let mut text_parts = Vec::new();
        let mut thinking_parts = Vec::new();
        let mut tool_calls = Vec::new();

        if let Some(parts) = parts_by_msg.get(&msg_id) {
            for p in parts {
                match p.get("type").and_then(|s| s.as_str()).unwrap_or("") {
                    "text" => {
                        if let Some(t) = p.get("text").and_then(|s| s.as_str()) {
                            if !t.trim().is_empty() {
                                text_parts.push(t.to_string());
                            }
                        }
                    }
                    "reasoning" => {
                        if let Some(t) = p.get("text").and_then(|s| s.as_str()) {
                            if !t.trim().is_empty() {
                                thinking_parts.push(t.to_string());
                            }
                        }
                    }
                    "tool" => {
                        let name = p.get("tool").and_then(|s| s.as_str()).unwrap_or("tool");
                        let status = p
                            .pointer("/state/status")
                            .and_then(|s| s.as_str())
                            .unwrap_or("unknown");
                        let start = p.pointer("/state/time/start").and_then(|n| n.as_i64());
                        let end = p.pointer("/state/time/end").and_then(|n| n.as_i64());
                        let duration_ms = match (start, end) {
                            (Some(s), Some(e)) if e >= s => Some(e - s),
                            _ => None,
                        };
                        tool_calls.push(json!({
                            "name": name,
                            "status": status,
                            "durationMs": duration_ms,
                        }));
                    }
                    _ => {}
                }
            }
        }
        let combined = text_parts.join("\n\n");
        if combined.is_empty() && tool_calls.is_empty() && thinking_parts.is_empty() {
            continue;
        }
        let (text, truncated) = cap_message(if combined.is_empty() {
            format!("[调用了 {} 个工具]", tool_calls.len())
        } else {
            combined
        });
        out.push(NativeMessage {
            role: role.to_string(),
            time: format_epoch_ms(created_ms),
            text,
            truncated,
            thinking: if thinking_parts.is_empty() {
                None
            } else {
                Some(thinking_parts.join("\n\n"))
            },
            tool_calls: if tool_calls.is_empty() {
                None
            } else {
                Some(tool_calls)
            },
            model,
        });
    }
    Ok(out)
}

fn load_claude_code_messages(
    home: &Path,
    session_id: &str,
    session_path: Option<&str>,
) -> Result<Vec<NativeMessage>, String> {
    let path = session_path
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .or_else(|| find_file_containing_id(&home.join("projects"), session_id, "jsonl"))
        .ok_or_else(|| format!("Claude Code session file not found: {session_id}"))?;

    let file = fs::File::open(&path).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for line in BufReader::new(file).lines().flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let typ = v.get("type").and_then(|s| s.as_str()).unwrap_or("");
        if typ != "user" && typ != "assistant" {
            continue;
        }
        let time = v
            .get("timestamp")
            .and_then(|s| s.as_str())
            .map(format_iso_short)
            .unwrap_or_default();
        let model = v
            .pointer("/message/model")
            .and_then(|s| s.as_str())
            .map(String::from);
        let content = v.pointer("/message/content").unwrap_or(&Value::Null);

        let mut texts = Vec::new();
        let mut thoughts = Vec::new();
        let mut tools = Vec::new();

        if let Some(s) = content.as_str() {
            if !s.trim().is_empty() {
                texts.push(s.to_string());
            }
        } else if let Some(arr) = content.as_array() {
            for block in arr {
                match block.get("type").and_then(|s| s.as_str()).unwrap_or("") {
                    "text" => {
                        if let Some(t) = block.get("text").and_then(|s| s.as_str()) {
                            if !t.trim().is_empty() {
                                texts.push(t.to_string());
                            }
                        }
                    }
                    "thinking" => {
                        if let Some(t) = block.get("thinking").and_then(|s| s.as_str()) {
                            if !t.trim().is_empty() {
                                thoughts.push(t.to_string());
                            }
                        }
                    }
                    "tool_use" => {
                        let name = block.get("name").and_then(|s| s.as_str()).unwrap_or("tool");
                        tools.push(json!({ "name": name, "status": "called" }));
                    }
                    _ => {}
                }
            }
        }

        if texts.is_empty() && tools.is_empty() && thoughts.is_empty() {
            continue;
        }
        let (text, truncated) = cap_message(if texts.is_empty() {
            format!("[调用了 {} 个工具]", tools.len())
        } else {
            texts.join("\n\n")
        });
        out.push(NativeMessage {
            role: typ.to_string(),
            time,
            text,
            truncated,
            thinking: if thoughts.is_empty() {
                None
            } else {
                Some(thoughts.join("\n\n"))
            },
            tool_calls: if tools.is_empty() { None } else { Some(tools) },
            model,
        });
    }
    Ok(out)
}

fn load_gemini_cli_messages(
    home: &Path,
    session_id: &str,
    session_path: Option<&str>,
) -> Result<Vec<NativeMessage>, String> {
    let path = session_path
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .or_else(|| find_file_containing_id(home, session_id, "json"))
        .ok_or_else(|| format!("Gemini CLI session file not found: {session_id}"))?;

    let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let val: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(msgs) = val.get("messages").and_then(|m| m.as_array()) {
        for m in msgs {
            let role = match m.get("type").and_then(|s| s.as_str()) {
                Some("user") => "user",
                Some("gemini") => "assistant",
                _ => "notice",
            };
            let time = m
                .get("timestamp")
                .and_then(|s| s.as_str())
                .map(format_iso_short)
                .unwrap_or_default();
            let model = m.get("model").and_then(|s| s.as_str()).map(String::from);
            let raw_text = extract_text_from_value(m.get("content").unwrap_or(&Value::Null));
            let thoughts: Vec<String> = m
                .get("thoughts")
                .and_then(|t| t.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| {
                            x.get("description")
                                .or_else(|| x.get("subject"))
                                .and_then(|s| s.as_str())
                                .map(String::from)
                        })
                        .collect()
                })
                .unwrap_or_default();
            let tools: Vec<Value> = m
                .get("toolCalls")
                .and_then(|t| t.as_array())
                .map(|arr| {
                    arr.iter()
                        .map(|tc| {
                            json!({
                                "name": tc.get("name").and_then(|s| s.as_str()).unwrap_or("tool"),
                                "status": tc.get("status").and_then(|s| s.as_str()).unwrap_or("unknown"),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let (text, truncated) = cap_message(if raw_text.trim().is_empty() && !tools.is_empty() {
                format!("[调用了 {} 个工具]", tools.len())
            } else {
                raw_text
            });
            out.push(NativeMessage {
                role: role.to_string(),
                time,
                text,
                truncated,
                thinking: if thoughts.is_empty() {
                    None
                } else {
                    Some(thoughts.join("\n"))
                },
                tool_calls: if tools.is_empty() { None } else { Some(tools) },
                model,
            });
        }
    }
    Ok(out)
}

fn load_antigravity_transcript_messages(
    home: &Path,
    session_id: &str,
    session_path: Option<&str>,
) -> Result<Vec<NativeMessage>, String> {
    let transcript = antigravity_transcript(&home.join("brain").join(session_id));
    let path = if transcript.is_file() {
        transcript
    } else if let Some(sp) = session_path {
        let p = PathBuf::from(sp);
        if p.is_file() && p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            p
        } else {
            return Err("未找到该 Antigravity 会话的 transcript.jsonl 文件".to_string());
        }
    } else {
        return Err("未找到该 Antigravity 会话的 transcript.jsonl 文件".to_string());
    };

    let file = fs::File::open(&path).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for line in BufReader::new(file).lines().flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let typ = v.get("type").and_then(|s| s.as_str()).unwrap_or("");
        let time = v
            .get("created_at")
            .and_then(|s| s.as_str())
            .map(format_iso_short)
            .unwrap_or_default();
        if typ == "USER_INPUT" {
            let content = v
                .get("content")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string();
            if !content.trim().is_empty() {
                let (text, truncated) = cap_message(content);
                out.push(NativeMessage {
                    role: "user".to_string(),
                    time,
                    text,
                    truncated,
                    thinking: None,
                    tool_calls: None,
                    model: None,
                });
            }
        } else if typ == "PLANNER_RESPONSE" {
            let content = v
                .get("content")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string();
            let thinking = v
                .get("thinking")
                .and_then(|s| s.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(String::from);
            let model = v.get("model").and_then(|s| s.as_str()).map(String::from);
            let tool_calls: Vec<Value> = v
                .get("tool_calls")
                .and_then(|tc| tc.as_array())
                .map(|arr| {
                    arr.iter()
                        .map(|c| {
                            json!({
                                "name": c.get("name").and_then(|s| s.as_str()).unwrap_or("tool"),
                                "status": "completed",
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            if content.trim().is_empty() && tool_calls.is_empty() && thinking.is_none() {
                continue;
            }
            let (text, truncated) = cap_message(if content.trim().is_empty() {
                format!(
                    "[模型中间推理步 · 调用了 {} 个工具]",
                    tool_calls.len()
                )
            } else {
                content
            });
            out.push(NativeMessage {
                role: "assistant".to_string(),
                time,
                text,
                truncated,
                thinking,
                tool_calls: if tool_calls.is_empty() {
                    None
                } else {
                    Some(tool_calls)
                },
                model,
            });
        }
    }
    Ok(out)
}

fn load_codex_messages(
    home: &Path,
    session_id: &str,
    session_path: Option<&str>,
) -> Result<Vec<NativeMessage>, String> {
    let path = session_path
        .map(PathBuf::from)
        .filter(|p| p.is_file() && crate::codex_log::accepts(p))
        .or_else(|| find_file_containing_id(&home.join("sessions"), session_id, "jsonl"))
        .ok_or_else(|| format!("Codex JSONL session not found: {session_id}"))?;

    let file = crate::codex_log::open(&path).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for line in BufReader::new(file).lines().flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if v.get("type").and_then(|s| s.as_str()) != Some("response_item") {
            continue;
        }
        let Some(pl) = v.get("payload") else { continue };
        let time = v
            .get("timestamp")
            .and_then(|s| s.as_str())
            .map(format_iso_short)
            .unwrap_or_default();
        if pl.get("type").and_then(|s| s.as_str()) == Some("message") {
            let role = match pl.get("role").and_then(|s| s.as_str()) {
                Some("user") => "user",
                Some("assistant") => "assistant",
                _ => continue,
            };
            let raw = extract_text_from_value(pl.get("content").unwrap_or(&Value::Null));
            if raw.trim().is_empty() {
                continue;
            }
            let (text, truncated) = cap_message(raw);
            out.push(NativeMessage {
                role: role.to_string(),
                time,
                text,
                truncated,
                thinking: None,
                tool_calls: None,
                model: None,
            });
        }
    }
    Ok(out)
}

fn find_file_containing_id(root: &Path, session_id: &str, ext: &str) -> Option<PathBuf> {
    if !root.is_dir() {
        return None;
    }
    for entry in WalkDir::new(root).max_depth(6).into_iter().flatten() {
        let p = entry.path();
        if p.is_file()
            && p.extension().and_then(|e| e.to_str()) == Some(ext)
            && p.to_string_lossy().contains(session_id)
        {
            return Some(p.to_path_buf());
        }
    }
    None
}
