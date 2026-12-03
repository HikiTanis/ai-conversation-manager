use crate::harnesses::{
    antigravity_transcript, default_home_for, discover_harnesses, estimate_api_cost_usd, first_local_workspace_from_uris,
    format_epoch_ms, format_iso_short, open_sqlite_readonly_snapshot, project_title_from_path,
    HarnessDescriptor,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use walkdir::WalkDir;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MetricProvenance {
    Measured,
    Estimated,
    Unavailable,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveSpeedState {
    pub active: bool,
    pub provider: String,
    pub session_id: Option<String>,
    pub session_title: Option<String>,
    pub model: Option<String>,
    pub output_tok_per_sec: Option<f64>,
    pub speed_provenance: MetricProvenance,
    pub ttft_ms: Option<u64>,
    pub ttft_provenance: MetricProvenance,
    pub active_tool: Option<String>,
    pub sse_connected: bool,
    pub sse_url: String,
    pub updated_at_ms: i64,
    pub note: String,
}

impl Default for LiveSpeedState {
    fn default() -> Self {
        Self {
            active: false,
            provider: "opencode".to_string(),
            session_id: None,
            session_title: None,
            model: None,
            output_tok_per_sec: None,
            speed_provenance: MetricProvenance::Unavailable,
            ttft_ms: None,
            ttft_provenance: MetricProvenance::Unavailable,
            active_tool: None,
            sse_connected: false,
            sse_url: "http://127.0.0.1:4096".to_string(),
            updated_at_ms: now_ms(),
            note: "等待 OpenCode SSE 实时事件".to_string(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionQuota {
    #[serde(default)]
    pub observed_ms:i64,
    pub provider: String,
    pub source_label: String,
    pub plan_type: Option<String>,
    pub window_label: String,
    pub used_percent: Option<f64>,
    pub resets_at: Option<String>,
    pub provenance: MetricProvenance,
    pub note: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTelemetrySummary {
    pub provider: String,
    pub source_origin: String, // e.g. "antigravity-desktop", "opencode-db", "gemini-cli", "claude-code", "codex-rollout"
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    pub title: String,
    pub project_title: String,
    pub project_path: String,
    pub session_path: String,
    pub updated_at: String,
    pub updated_ms: i64,
    pub active_recently: bool,
    pub model: Option<String>,
    pub model_calls: usize,
    pub visible_replies: usize,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub reasoning_tokens: u64,
    pub token_provenance: MetricProvenance,
    pub api_estimated_usd: Option<f64>,
    pub cost_provenance: MetricProvenance,
    pub avg_tok_per_sec: Option<f64>,
    pub speed_provenance: MetricProvenance,
    pub ttft_ms: Option<u64>,
    pub ttft_provenance: MetricProvenance,
    pub tool_call_count: usize,
    pub tool_error_count: usize,
    pub notes: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCallRecord {
    pub index: usize,
    pub timestamp: String,
    pub model: Option<String>,
    pub has_visible_reply: bool,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub reasoning_tokens: u64,
    pub duration_ms: Option<u64>,
    pub tok_per_sec: Option<f64>,
    pub speed_provenance: MetricProvenance,
    pub ttft_ms: Option<u64>,
    pub ttft_provenance: MetricProvenance,
    pub api_estimated_usd: Option<f64>,
    pub tool_names: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallRecord {
    pub index: usize,
    pub name: String,
    pub status: String,
    pub timestamp: String,
    pub duration_ms: Option<u64>,
    pub summary: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTelemetryDetail {
    pub summary: SessionTelemetrySummary,
    pub model_calls: Vec<ModelCallRecord>,
    pub tool_calls: Vec<ToolCallRecord>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCostAttribution {
    pub project_title: String,
    pub project_path: String,
    pub providers: Vec<String>,
    pub provider_tokens: BTreeMap<String, u64>,
    pub session_count: usize,
    pub model_calls: usize,
    pub total_tokens: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub api_estimated_usd: Option<f64>,
    pub cost_provenance: MetricProvenance,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRollup {
    pub provider: String,
    pub session_count: usize,
    pub model_calls: usize,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub api_estimated_usd: Option<f64>,
    pub tool_call_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySnapshot {
    pub generated_at_ms: i64,
    pub telemetry_enabled: bool,
    pub harnesses: Vec<HarnessDescriptor>,
    pub live: LiveSpeedState,
    pub total_input_tokens: u64,
    pub total_output_tokens: u64,
    pub total_cache_read_tokens: u64,
    pub total_model_calls: usize,
    pub total_tool_calls: usize,
    pub total_api_estimated_usd: Option<f64>,
    pub cost_provenance: MetricProvenance,
    pub subscription_quotas: Vec<SubscriptionQuota>,
    pub provider_rollups: Vec<ProviderRollup>,
    pub project_attributions: Vec<ProjectCostAttribution>,
    pub sessions: Vec<SessionTelemetrySummary>,
    pub deduplication_notes: Vec<String>,
    pub scanned_sessions: usize,
    pub scan_scope_note: String,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn parse_iso_ms(iso: &str) -> i64 {
    DateTime::parse_from_rfc3339(iso)
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0)
}

#[path = "opencode_live.rs"]
mod opencode_live;

pub use opencode_live::spawn_opencode_sse_listener;
pub type SharedLiveState = Arc<Mutex<LiveSpeedState>>;

/// Parses an Antigravity `transcript.jsonl` accurately:
/// Aggregates EVERY `PLANNER_RESPONSE` record (even intermediate tool-calling steps without visible text)
/// and honestly marks TTFT / static speed as Unavailable when only `created_at` exists.
pub fn parse_antigravity_transcript_detail(
    transcript_path: &Path,
    session_id: &str,
    parent_id: Option<String>,
    title: &str,
    project_title: &str,
    project_path: &str,
) -> Result<SessionTelemetryDetail, String> {
    let file = fs::File::open(transcript_path).map_err(|e| e.to_string())?;
    let mut model_calls = Vec::new();
    let mut tool_calls = Vec::new();
    let mut input_sum = 0u64;
    let mut output_sum = 0u64;
    let mut cache_read_sum = 0u64;
    let mut visible_replies = 0usize;
    let mut last_model: Option<String> = None;
    let mut last_ts = String::new();
    let mut last_ms = 0i64;
    let mut total_cost = 0.0f64;
    let mut any_cost = false;

    for line in BufReader::new(file).lines().flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if let Some(ts) = v.get("created_at").and_then(|s| s.as_str()) {
            let ms = parse_iso_ms(ts);
            if ms >= last_ms {
                last_ms = ms;
                last_ts = format_iso_short(ts);
            }
        }
        if v.get("type").and_then(|s| s.as_str()) != Some("PLANNER_RESPONSE") {
            continue;
        }
        let uncached_in = v.get("input_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
        let out_tok = v.get("output_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
        let cache_r = v
            .get("cache_read_tokens")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        // Antigravity transcript records `input_tokens` as uncached prompt tokens separate from `cache_read_tokens`.
        let in_tok = uncached_in + cache_r;
        let model = v.get("model").and_then(|s| s.as_str()).map(String::from);
        if model.is_some() {
            last_model = model.clone();
        }
        let has_visible = v
            .get("content")
            .and_then(|s| s.as_str())
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        if has_visible {
            visible_replies += 1;
        }
        let ts_str = v
            .get("created_at")
            .and_then(|s| s.as_str())
            .map(format_iso_short)
            .unwrap_or_default();

        let mut call_tool_names = Vec::new();
        if let Some(arr) = v.get("tool_calls").and_then(|t| t.as_array()) {
            for tc in arr {
                let name = tc
                    .get("name")
                    .and_then(|s| s.as_str())
                    .unwrap_or("tool")
                    .to_string();
                let summary = tc
                    .get("args")
                    .or_else(|| tc.get("arguments"))
                    .map(|a| {
                        let s = a.to_string();
                        s.chars().take(120).collect::<String>()
                    })
                    .unwrap_or_default();
                call_tool_names.push(name.clone());
                tool_calls.push(ToolCallRecord {
                    index: tool_calls.len() + 1,
                    name,
                    status: "completed".to_string(),
                    timestamp: ts_str.clone(),
                    duration_ms: None,
                    summary,
                });
            }
        }

        let est = model
            .as_deref()
            .and_then(|m| estimate_api_cost_usd(m, in_tok, out_tok, cache_r, 0));
        if let Some(c) = est {
            total_cost += c;
            any_cost = true;
        }
        input_sum += in_tok;
        output_sum += out_tok;
        cache_read_sum += cache_r;

        model_calls.push(ModelCallRecord {
            index: model_calls.len() + 1,
            timestamp: ts_str,
            model,
            has_visible_reply: has_visible,
            input_tokens: in_tok,
            output_tokens: out_tok,
            cache_read_tokens: cache_r,
            cache_write_tokens: 0,
            reasoning_tokens: 0,
            duration_ms: None,
            tok_per_sec: None,
            speed_provenance: MetricProvenance::Unavailable,
            ttft_ms: None,
            ttft_provenance: MetricProvenance::Unavailable,
            api_estimated_usd: est,
            tool_names: call_tool_names,
        });
    }

    if last_ms == 0 {
        if let Ok(meta) = fs::metadata(transcript_path).and_then(|m| m.modified()) {
            let dt: DateTime<Utc> = meta.into();
            last_ms = dt.timestamp_millis();
            last_ts = dt.format("%Y-%m-%d %H:%M").to_string();
        }
    }

    let active_recently = now_ms().saturating_sub(last_ms) < 5 * 60 * 1000;
    let summary = SessionTelemetrySummary {
        provider: "antigravity".to_string(),
        source_origin: "antigravity-desktop".to_string(),
        session_id: session_id.to_string(),
        parent_id,
        title: if title.trim().is_empty() {
            session_id.to_string()
        } else {
            title.to_string()
        },
        project_title: project_title.to_string(),
        project_path: project_path.to_string(),
        session_path: transcript_path.to_string_lossy().to_string(),
        updated_at: last_ts,
        updated_ms: last_ms,
        active_recently,
        model: last_model,
        model_calls: model_calls.len(),
        visible_replies,
        input_tokens: input_sum,
        output_tokens: output_sum,
        cache_read_tokens: cache_read_sum,
        cache_write_tokens: 0,
        reasoning_tokens: 0,
        token_provenance: if !model_calls.is_empty() {
            MetricProvenance::Measured
        } else {
            MetricProvenance::Unavailable
        },
        api_estimated_usd: if any_cost {
            Some((total_cost * 1_000_000.0).round() / 1_000_000.0)
        } else {
            None
        },
        cost_provenance: if any_cost {
            MetricProvenance::Estimated
        } else {
            MetricProvenance::Unavailable
        },
        avg_tok_per_sec: None,
        speed_provenance: MetricProvenance::Unavailable,
        ttft_ms: None,
        ttft_provenance: MetricProvenance::Unavailable,
        tool_call_count: tool_calls.len(),
        tool_error_count: 0,
        notes: vec![
            format!(
                "已完整聚合 {} 条模型响应（其中 {} 条含可见回复正文，避免漏计工具调用轮次）",
                model_calls.len(),
                visible_replies
            ),
            "日志仅记录 created_at，不含首 token 时间戳，故首字延迟标为「暂无数据」".to_string(),
        ],
    };

    Ok(SessionTelemetryDetail {
        summary,
        model_calls,
        tool_calls,
    })
}

#[derive(Default)]
pub struct FileSummaryCache {
    entries: HashMap<PathBuf, CachedFileSummary>,
}

struct CachedFileSummary {
    revision: (u64, SystemTime),
    summary: SessionTelemetrySummary,
    quotas: Vec<SubscriptionQuota>,
    seen: bool,
}

impl FileSummaryCache {
    fn summary(
        &mut self,
        path: &Path,
        provider: &str,
        read: impl FnOnce() -> Result<(SessionTelemetryDetail, Vec<SubscriptionQuota>), String>,
    ) -> Result<(SessionTelemetrySummary, Vec<SubscriptionQuota>), String> {
        let revision = || {
            let meta = fs::metadata(path).ok()?;
            Some((meta.len(), meta.modified().ok()?))
        };
        let before = revision();
        if let Some(hit) = self.entries.get_mut(path) {
            if before == Some(hit.revision) && hit.summary.provider == provider {
                hit.seen = true;
                let mut current = hit.summary.clone();
                current.active_recently = now_ms().saturating_sub(current.updated_ms) < 300_000;
                return Ok((current, hit.quotas.clone()));
            }
        }
        let (detail, quotas) = read()?;
        if let Some(stable) = before.filter(|_| before == revision()) {
            self.entries.insert(path.to_owned(), CachedFileSummary {
                revision: stable, summary: detail.summary.clone(), quotas: quotas.clone(), seen: true,
            });
        }
        Ok((detail.summary, quotas))
    }
}

fn scan_antigravity_telemetry(home: &Path, cache: &mut FileSummaryCache) -> Vec<SessionTelemetrySummary> {
    let mut out = Vec::new();
    let brain_dir = home.join("brain");
    if !brain_dir.is_dir() {
        return out;
    }

    let mut meta_by_id: HashMap<String, (String, String, Option<String>)> = HashMap::new();
    let summaries_db = home.join("conversation_summaries.db");
    if summaries_db.is_file() {
        if let Ok(snap) = open_sqlite_readonly_snapshot(&summaries_db) {
            if let Ok(mut stmt) = snap.conn.prepare(
                "SELECT conversation_id, COALESCE(title, ''), COALESCE(workspace_uris, ''), COALESCE(parent_conversation_id, '') FROM conversation_summaries",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                }) {
                    for (id, title, uris, pid) in rows.flatten() {
                        let parent = (!pid.trim().is_empty()).then_some(pid);
                        meta_by_id.insert(id, (title, first_local_workspace_from_uris(&uris), parent));
                    }
                }
            } else if let Ok(mut stmt) = snap.conn.prepare(
                "SELECT conversation_id, COALESCE(title, ''), COALESCE(workspace_uris, '') FROM conversation_summaries",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                }) {
                    for (id, title, uris) in rows.flatten() {
                        meta_by_id.insert(id, (title, first_local_workspace_from_uris(&uris), None));
                    }
                }
            }
        }
    }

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
            let (title, ws, parent_id) = meta_by_id
                .get(&id)
                .cloned()
                .unwrap_or_else(|| (id.clone(), String::new(), None));
            let proj_title = if ws.is_empty() {
                "Antigravity".to_string()
            } else {
                project_title_from_path(&ws)
            };
            if let Ok((mut summary, _)) = cache.summary(&transcript, "antigravity", || {
                parse_antigravity_transcript_detail(&transcript, &id, parent_id.clone(), &title, &proj_title, &ws)
                    .map(|detail| (detail, Vec::new()))
            }) {
                summary.title = title;
                summary.project_title = proj_title;
                summary.project_path = ws;
                summary.parent_id = parent_id;
                out.push(summary);
            }
        }
    }
    out
}

pub fn parse_opencode_session_detail(
    home: &Path,
    session_id: &str,
) -> Result<SessionTelemetryDetail, String> {
    let db_path = home.join("opencode.db");
    let snap = open_sqlite_readonly_snapshot(&db_path)?;
    let meta = snap
        .conn
        .query_row(
            "SELECT COALESCE(title, id), COALESCE(directory, ''), COALESCE(time_updated, time_created, 0), COALESCE(parent_id, '') FROM session WHERE id = ?1",
            [session_id],
            |r| {
                let pid: String = r.get(3)?;
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, (!pid.trim().is_empty()).then_some(pid)))
            },
        )
        .or_else(|_| {
            snap.conn.query_row(
                "SELECT COALESCE(title, id), COALESCE(directory, ''), COALESCE(time_updated, time_created, 0) FROM session WHERE id = ?1",
                [session_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, None)),
            )
        })
        .map_err(|e| e.to_string())?;
    read_opencode_session(&snap.conn, &db_path, session_id, meta)
}

fn read_opencode_session(
    conn: &rusqlite::Connection,
    db_path: &Path,
    session_id: &str,
    (title, dir, updated_ms, parent_id): (String, String, i64, Option<String>),
) -> Result<SessionTelemetryDetail, String> {
    let mut parts_by_msg: HashMap<String, Vec<Value>> = HashMap::new();
    if let Ok(mut stmt) = conn
        .prepare("SELECT message_id, data FROM part WHERE session_id = ?1 ORDER BY time_created ASC")
    {
        if let Ok(rows) = stmt.query_map([session_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        }) {
            for (mid, raw) in rows.flatten() {
                if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                    parts_by_msg.entry(mid).or_default().push(v);
                }
            }
        }
    }

    let mut stmt = conn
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

    let mut model_calls = Vec::new();
    let mut tool_calls = Vec::new();
    let mut in_sum = 0u64;
    let mut out_sum = 0u64;
    let mut cache_r_sum = 0u64;
    let mut cache_w_sum = 0u64;
    let mut reasoning_sum = 0u64;
    let mut visible_replies = 0usize;
    let mut last_model: Option<String> = None;
    let mut recorded_cost_sum = 0.0f64;
    let mut any_recorded_cost = false;
    let mut est_cost_sum = 0.0f64;
    let mut any_est_cost = false;
    let mut total_out_for_speed = 0u64;
    let mut total_dur_ms_for_speed = 0u64;
    let mut tool_error_count = 0usize;

    for (msg_id, created_ms, raw) in rows.flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if v.get("role").and_then(|s| s.as_str()) != Some("assistant") {
            continue;
        }
        let model = v.get("modelID").and_then(|s| s.as_str()).map(String::from);
        if model.is_some() {
            last_model = model.clone();
        }
        let uncached_in = v.pointer("/tokens/input").and_then(|n| n.as_u64()).unwrap_or(0);
        let out_tok = v.pointer("/tokens/output").and_then(|n| n.as_u64()).unwrap_or(0);
        let reason_tok = v.pointer("/tokens/reasoning").and_then(|n| n.as_u64()).unwrap_or(0);
        let cache_r = v.pointer("/tokens/cache/read").and_then(|n| n.as_u64()).unwrap_or(0);
        let cache_w = v.pointer("/tokens/cache/write").and_then(|n| n.as_u64()).unwrap_or(0);
        // OpenCode stores `tokens.input` as uncached input separate from `tokens.cache.read`.
        let in_tok = uncached_in + cache_r;
        let rec_cost = v.get("cost").and_then(|n| n.as_f64()).unwrap_or(0.0);
        if rec_cost > 0.0 {
            recorded_cost_sum += rec_cost;
            any_recorded_cost = true;
        }
        let est = if rec_cost > 0.0 {
            Some(rec_cost)
        } else {
            model
                .as_deref()
                .and_then(|m| estimate_api_cost_usd(m, in_tok, out_tok, cache_r, cache_w))
        };
        if let Some(c) = est {
            est_cost_sum += c;
            any_est_cost = true;
        }

        let t_created = v.pointer("/time/created").and_then(|n| n.as_i64()).unwrap_or(created_ms);
        let t_completed = v.pointer("/time/completed").and_then(|n| n.as_i64());
        let dur_ms = t_completed.and_then(|e| if e > t_created { Some((e - t_created) as u64) } else { None });
        let step_tps = dur_ms.and_then(|d| {
            if out_tok > 0 && d >= 100 {
                total_out_for_speed += out_tok;
                total_dur_ms_for_speed += d;
                Some(((out_tok as f64 / (d as f64 / 1000.0)) * 10.0).round() / 10.0)
            } else {
                None
            }
        });

        let mut has_text = false;
        let mut call_tool_names = Vec::new();
        if let Some(parts) = parts_by_msg.get(&msg_id) {
            for p in parts {
                match p.get("type").and_then(|s| s.as_str()).unwrap_or("") {
                    "text" => {
                        if p.get("text").and_then(|s| s.as_str()).map(|s| !s.trim().is_empty()).unwrap_or(false) {
                            has_text = true;
                        }
                    }
                    "tool" => {
                        let name = p.get("tool").and_then(|s| s.as_str()).unwrap_or("tool").to_string();
                        let status = p.pointer("/state/status").and_then(|s| s.as_str()).unwrap_or("unknown").to_string();
                        if status == "error" || status == "failed" {
                            tool_error_count += 1;
                        }
                        let st = p.pointer("/state/time/start").and_then(|n| n.as_i64());
                        let en = p.pointer("/state/time/end").and_then(|n| n.as_i64());
                        let tdur = match (st, en) {
                            (Some(s), Some(e)) if e >= s => Some((e - s) as u64),
                            _ => None,
                        };
                        let summary = p
                            .pointer("/state/title")
                            .and_then(|s| s.as_str())
                            .map(String::from)
                            .or_else(|| {
                                p.pointer("/state/input")
                                    .map(|i| i.to_string().chars().take(120).collect())
                            })
                            .unwrap_or_default();
                        call_tool_names.push(name.clone());
                        tool_calls.push(ToolCallRecord {
                            index: tool_calls.len() + 1,
                            name,
                            status,
                            timestamp: format_epoch_ms(st.unwrap_or(t_created)),
                            duration_ms: tdur,
                            summary,
                        });
                    }
                    _ => {}
                }
            }
        }
        if has_text {
            visible_replies += 1;
        }

        in_sum += in_tok;
        out_sum += out_tok;
        cache_r_sum += cache_r;
        cache_w_sum += cache_w;
        reasoning_sum += reason_tok;

        model_calls.push(ModelCallRecord {
            index: model_calls.len() + 1,
            timestamp: format_epoch_ms(t_created),
            model,
            has_visible_reply: has_text,
            input_tokens: in_tok,
            output_tokens: out_tok,
            cache_read_tokens: cache_r,
            cache_write_tokens: cache_w,
            reasoning_tokens: reason_tok,
            duration_ms: dur_ms,
            tok_per_sec: step_tps,
            speed_provenance: if step_tps.is_some() {
                MetricProvenance::Estimated
            } else {
                MetricProvenance::Unavailable
            },
            ttft_ms: None,
            ttft_provenance: MetricProvenance::Unavailable,
            api_estimated_usd: est,
            tool_names: call_tool_names,
        });
    }

    let avg_tps = if total_dur_ms_for_speed >= 200 && total_out_for_speed > 0 {
        Some(((total_out_for_speed as f64 / (total_dur_ms_for_speed as f64 / 1000.0)) * 10.0).round() / 10.0)
    } else {
        None
    };

    let (cost_val, cost_prov) = if any_recorded_cost {
        (Some((recorded_cost_sum * 1_000_000.0).round() / 1_000_000.0), MetricProvenance::Measured)
    } else if any_est_cost {
        (Some((est_cost_sum * 1_000_000.0).round() / 1_000_000.0), MetricProvenance::Estimated)
    } else {
        (None, MetricProvenance::Unavailable)
    };

    let active_recently = now_ms().saturating_sub(updated_ms) < 5 * 60 * 1000;
    let summary = SessionTelemetrySummary {
        provider: "opencode".to_string(),
        source_origin: "opencode-sqlite".to_string(),
        session_id: session_id.to_string(),
        parent_id,
        title,
        project_title: if dir.is_empty() {
            "OpenCode".to_string()
        } else {
            project_title_from_path(&dir)
        },
        project_path: dir,
        session_path: db_path.to_string_lossy().to_string(),
        updated_at: format_epoch_ms(updated_ms),
        updated_ms,
        active_recently,
        model: last_model,
        model_calls: model_calls.len(),
        visible_replies,
        input_tokens: in_sum,
        output_tokens: out_sum,
        cache_read_tokens: cache_r_sum,
        cache_write_tokens: cache_w_sum,
        reasoning_tokens: reasoning_sum,
        token_provenance: if !model_calls.is_empty() {
            MetricProvenance::Measured
        } else {
            MetricProvenance::Unavailable
        },
        api_estimated_usd: cost_val,
        cost_provenance: cost_prov,
        avg_tok_per_sec: avg_tps,
        speed_provenance: if avg_tps.is_some() {
            MetricProvenance::Estimated
        } else {
            MetricProvenance::Unavailable
        },
        ttft_ms: None,
        ttft_provenance: MetricProvenance::Unavailable,
        tool_call_count: tool_calls.len(),
        tool_error_count,
        notes: vec![
            "历史步均速包含排队和工具耗时。实时流速根据 OpenCode SSE 文本增量估算。".to_string(),
        ],
    };

    Ok(SessionTelemetryDetail {
        summary,
        model_calls,
        tool_calls,
    })
}

fn scan_opencode_telemetry(home: &Path) -> Vec<SessionTelemetrySummary> {
    let db_path = home.join("opencode.db");
    if !db_path.is_file() {
        return Vec::new();
    }
    let Ok(snap) = open_sqlite_readonly_snapshot(&db_path) else {
        return Vec::new();
    };
    let rows_vec: Vec<(String, (String, String, i64, Option<String>))> = if let Ok(mut stmt) = snap.conn.prepare(
        "SELECT id, COALESCE(title, id), COALESCE(directory, ''), COALESCE(time_updated, time_created, 0), COALESCE(parent_id, '')
         FROM session ORDER BY 4 DESC LIMIT 40",
    ) {
        stmt.query_map([], |r| {
            let pid: String = r.get(4)?;
            Ok((
                r.get::<_, String>(0)?,
                (r.get(1)?, r.get(2)?, r.get(3)?, (!pid.trim().is_empty()).then_some(pid)),
            ))
        })
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default()
    } else if let Ok(mut stmt) = snap.conn.prepare(
        "SELECT id, COALESCE(title, id), COALESCE(directory, ''), COALESCE(time_updated, time_created, 0)
         FROM session ORDER BY 4 DESC LIMIT 40",
    ) {
        stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?, r.get(3)?, None)))
        })
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default()
    } else {
        return Vec::new();
    };
    rows_vec
        .into_iter()
        .filter_map(|(id, meta)| {
            read_opencode_session(&snap.conn, &db_path, &id, meta)
                .ok()
                .map(|d| d.summary)
        })
        .collect()
}

pub fn parse_claude_code_session_detail(
    path: &Path,
) -> Result<SessionTelemetryDetail, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut session_id = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut cwd = String::new();
    let mut title = String::new();
    let mut parent_id: Option<String> = None;
    let mut last_ts = String::new();
    let mut last_ms = 0i64;
    let mut last_model: Option<String> = None;
    let mut model_calls = Vec::new();
    let mut tool_calls = Vec::new();
    let mut in_sum = 0u64;
    let mut out_sum = 0u64;
    let mut cache_r_sum = 0u64;
    let mut cache_w_sum = 0u64;
    let mut visible_replies = 0usize;
    let mut est_cost_sum = 0.0f64;
    let mut any_cost = false;

    for line in BufReader::new(file).lines().flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if let Some(sid) = v.get("sessionId").and_then(|s| s.as_str()) {
            if !sid.is_empty() {
                session_id = sid.to_string();
            }
        }
        if parent_id.is_none() && v.get("isSidechain").and_then(|b| b.as_bool()) == Some(true) {
            if let Some(p) = v
                .get("parentSessionId")
                .or_else(|| v.get("parentUuid"))
                .and_then(|s| s.as_str())
                .filter(|s| !s.trim().is_empty())
            {
                parent_id = Some(p.to_string());
            }
        }
        if cwd.is_empty() {
            if let Some(c) = v.get("cwd").and_then(|s| s.as_str()) {
                cwd = c.to_string();
            }
        }
        if let Some(ts) = v.get("timestamp").and_then(|s| s.as_str()) {
            let ms = parse_iso_ms(ts);
            if ms >= last_ms {
                last_ms = ms;
                last_ts = format_iso_short(ts);
            }
        }
        let typ = v.get("type").and_then(|s| s.as_str()).unwrap_or("");
        if typ == "user" && title.is_empty() {
            let t = crate::harnesses::extract_text_from_value(
                v.pointer("/message/content").unwrap_or(&Value::Null),
            );
            let trimmed = t.trim();
            if !trimmed.is_empty() {
                title = trimmed.chars().take(80).collect();
            }
        }
        if typ != "assistant" {
            continue;
        }
        let Some(usage) = v.pointer("/message/usage") else {
            continue;
        };
        let in_tok = usage.get("input_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
        let out_tok = usage.get("output_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
        let cache_r = usage
            .get("cache_read_input_tokens")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let cache_w = usage
            .get("cache_creation_input_tokens")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let model = v
            .pointer("/message/model")
            .and_then(|s| s.as_str())
            .map(String::from);
        if model.is_some() {
            last_model = model.clone();
        }
        let ts_str = v
            .get("timestamp")
            .and_then(|s| s.as_str())
            .map(format_iso_short)
            .unwrap_or_default();

        let mut has_visible = false;
        let mut call_tool_names = Vec::new();
        if let Some(arr) = v.pointer("/message/content").and_then(|c| c.as_array()) {
            for b in arr {
                match b.get("type").and_then(|s| s.as_str()).unwrap_or("") {
                    "text" => {
                        if b.get("text").and_then(|s| s.as_str()).map(|s| !s.trim().is_empty()).unwrap_or(false) {
                            has_visible = true;
                        }
                    }
                    "tool_use" => {
                        let name = b.get("name").and_then(|s| s.as_str()).unwrap_or("tool").to_string();
                        let summary = b
                            .get("input")
                            .map(|i| i.to_string().chars().take(120).collect())
                            .unwrap_or_default();
                        call_tool_names.push(name.clone());
                        tool_calls.push(ToolCallRecord {
                            index: tool_calls.len() + 1,
                            name,
                            status: "called".to_string(),
                            timestamp: ts_str.clone(),
                            duration_ms: None,
                            summary,
                        });
                    }
                    _ => {}
                }
            }
        }
        if has_visible {
            visible_replies += 1;
        }
        let est = model
            .as_deref()
            .and_then(|m| estimate_api_cost_usd(m, in_tok + cache_r, out_tok, cache_r, cache_w));
        if let Some(c) = est {
            est_cost_sum += c;
            any_cost = true;
        }
        in_sum += in_tok + cache_r;
        out_sum += out_tok;
        cache_r_sum += cache_r;
        cache_w_sum += cache_w;

        model_calls.push(ModelCallRecord {
            index: model_calls.len() + 1,
            timestamp: ts_str,
            model,
            has_visible_reply: has_visible,
            input_tokens: in_tok + cache_r,
            output_tokens: out_tok,
            cache_read_tokens: cache_r,
            cache_write_tokens: cache_w,
            reasoning_tokens: 0,
            duration_ms: None,
            tok_per_sec: None,
            speed_provenance: MetricProvenance::Unavailable,
            ttft_ms: None,
            ttft_provenance: MetricProvenance::Unavailable,
            api_estimated_usd: est,
            tool_names: call_tool_names,
        });
    }

    let proj_title = if cwd.is_empty() {
        "Claude Code".to_string()
    } else {
        project_title_from_path(&cwd)
    };
    let summary = SessionTelemetrySummary {
        provider: "claude-code".to_string(),
        source_origin: "claude-code-jsonl".to_string(),
        session_id: session_id.clone(),
        parent_id,
        title: if title.is_empty() { session_id } else { title },
        project_title: proj_title,
        project_path: cwd,
        session_path: path.to_string_lossy().to_string(),
        updated_at: last_ts,
        updated_ms: last_ms,
        active_recently: now_ms().saturating_sub(last_ms) < 5 * 60 * 1000,
        model: last_model,
        model_calls: model_calls.len(),
        visible_replies,
        input_tokens: in_sum,
        output_tokens: out_sum,
        cache_read_tokens: cache_r_sum,
        cache_write_tokens: cache_w_sum,
        reasoning_tokens: 0,
        token_provenance: if !model_calls.is_empty() {
            MetricProvenance::Measured
        } else {
            MetricProvenance::Unavailable
        },
        api_estimated_usd: if any_cost {
            Some((est_cost_sum * 1_000_000.0).round() / 1_000_000.0)
        } else {
            None
        },
        cost_provenance: if any_cost {
            MetricProvenance::Estimated
        } else {
            MetricProvenance::Unavailable
        },
        avg_tok_per_sec: None,
        speed_provenance: MetricProvenance::Unavailable,
        ttft_ms: None,
        ttft_provenance: MetricProvenance::Unavailable,
        tool_call_count: tool_calls.len(),
        tool_error_count: 0,
        notes: vec!["费用为按公开 API 单价的估算值；订阅额度需在状态栏钩子启用后单独读取".to_string()],
    };
    Ok(SessionTelemetryDetail {
        summary,
        model_calls,
        tool_calls,
    })
}

/// Parses optional Claude Code statusline JSON (allowing missing 5h / 7d fields cleanly).
pub fn parse_claude_statusline_quotas(statusline_path: &Path) -> Vec<SubscriptionQuota> {
    let Ok(raw) = fs::read_to_string(statusline_path) else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let mut quotas = Vec::new();
    let rl = v.get("rate_limits").unwrap_or(&v);
    let plan = v
        .pointer("/plan/name")
        .or_else(|| v.get("plan_type"))
        .and_then(|s| s.as_str())
        .map(String::from);

    for (key, label) in [("five_hour", "5 小时滚动窗口"), ("seven_day", "7 天滚动窗口")] {
        if let Some(bucket) = rl.get(key) {
            let pct = bucket
                .get("used_percentage")
                .or_else(|| bucket.get("used_percent"))
                .and_then(|n| n.as_f64());
            let reset = bucket
                .get("resets_at")
                .and_then(|r| {
                    r.as_str()
                        .map(format_iso_short)
                        .or_else(|| r.as_i64().map(|s| format_epoch_ms(s * 1000)))
                });
            quotas.push(SubscriptionQuota {
                observed_ms: 0, provider: "claude-code".to_string(),
                source_label: "Claude Code 状态栏".to_string(),
                plan_type: plan.clone(),
                window_label: label.to_string(),
                used_percent: pct,
                resets_at: reset,
                provenance: if pct.is_some() {
                    MetricProvenance::Measured
                } else {
                    MetricProvenance::Unavailable
                },
                note: if pct.is_some() {
                    "来自本地状态栏输出（未读取登录凭据）".to_string()
                } else {
                    "当前套餐或状态栏未返回该窗口字段".to_string()
                },
            });
        }
    }
    quotas
}

fn scan_claude_code_telemetry(
    home: &Path,
    cache: &mut FileSummaryCache,
    statusline_override: Option<&str>,
) -> (Vec<SessionTelemetrySummary>, Vec<SubscriptionQuota>) {
    let mut sessions = Vec::new();
    let projects_dir = home.join("projects");
    if projects_dir.is_dir() {
        let mut files: Vec<(PathBuf, i64)> = WalkDir::new(&projects_dir)
            .max_depth(4)
            .into_iter()
            .flatten()
            .filter(|e| {
                e.path().is_file()
                    && e.path().extension().and_then(|s| s.to_str()) == Some("jsonl")
            })
            .map(|e| {
                let mt = e
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .map(|t| DateTime::<Utc>::from(t).timestamp_millis())
                    .unwrap_or(0);
                (e.path().to_path_buf(), mt)
            })
            .collect();
        files.sort_by(|a, b| b.1.cmp(&a.1));
        for (p, _) in files.into_iter().take(30) {
            if let Ok((summary, _)) = cache.summary(&p, "claude-code", || {
                parse_claude_code_session_detail(&p).map(|detail| (detail, Vec::new()))
            }) {
                sessions.push(summary);
            }
        }
    }
    let statusline_path = statusline_override
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join("prismdeck-statusline.json"));
    let quotas = parse_claude_statusline_quotas(&statusline_path);
    (sessions, quotas)
}

pub fn parse_codex_session_detail(
    path: &Path,
) -> Result<(SessionTelemetryDetail, Vec<SubscriptionQuota>), String> {
    let file = crate::codex_log::open(path).map_err(|e| e.to_string())?;
    let mut session_id = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut cwd = String::new();
    let mut title = String::new();
    let mut parent_id: Option<String> = None;
    let mut model: Option<String> = None;
    let mut last_ts = String::new();
    let mut last_ms = 0i64;
    let mut last_total_in = 0u64;
    let mut last_total_out = 0u64;
    let mut last_total_cache = 0u64;
    let mut last_total_reason = 0u64;
    let mut last_total_cache_w = 0u64;
    let mut model_calls = Vec::new();
    let mut tool_calls = Vec::new();
    let mut visible_replies = 0usize;
    let mut quotas = Vec::new();
    let mut usage = crate::codex_log::Usage::default();

    for line in BufReader::new(file).lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if let Some(ts) = v.get("timestamp").and_then(|s| s.as_str()) {
            let ms = parse_iso_ms(ts);
            if ms >= last_ms {
                last_ms = ms;
                last_ts = format_iso_short(ts);
            }
        }
        let typ = v.get("type").and_then(|s| s.as_str()).unwrap_or("");
        let Some(pl) = v.get("payload") else { continue };
        match typ {
            "session_meta" => {
                if let Some(id) = pl.get("id").and_then(|s| s.as_str()) {
                    session_id = id.to_string();
                }
                if let Some(c) = pl.get("cwd").and_then(|s| s.as_str()) {
                    cwd = c.to_string();
                }
                if let Some(pid) = pl
                    .pointer("/source/subagent/thread_spawn/parent_thread_id")
                    .or_else(|| pl.get("parent_id"))
                    .and_then(|s| s.as_str())
                    .filter(|s| !s.trim().is_empty())
                {
                    parent_id = Some(pid.to_string());
                }
            }
            "turn_context" => {
                if let Some(m) = pl.get("model").and_then(|s| s.as_str()) {
                    model = Some(m.to_string());
                }
            }
            "response_item" => {
                let ptype = pl.get("type").and_then(|s| s.as_str()).unwrap_or("");
                if ptype == "message" {
                    let role = pl.get("role").and_then(|s| s.as_str()).unwrap_or("");
                    if role == "user" && title.is_empty() {
                        let t = crate::harnesses::extract_text_from_value(
                            pl.get("content").unwrap_or(&Value::Null),
                        );
                        let trimmed = t.trim();
                        if !trimmed.is_empty() {
                            title = trimmed.chars().take(80).collect();
                        }
                    } else if role == "assistant" {
                        visible_replies += 1;
                    }
                } else if ptype == "function_call" || ptype == "custom_tool_call" {
                    let name = pl
                        .get("name")
                        .and_then(|s| s.as_str())
                        .unwrap_or("tool")
                        .to_string();
                    let summary = pl
                        .get("arguments")
                        .or_else(|| pl.get("input"))
                        .map(|a| a.to_string().chars().take(120).collect())
                        .unwrap_or_default();
                    tool_calls.push(ToolCallRecord {
                        index: tool_calls.len() + 1,
                        name,
                        status: "called".to_string(),
                        timestamp: last_ts.clone(),
                        duration_ms: None,
                        summary,
                    });
                }
            }
            "token_usage_record" | "event_msg" if typ=="token_usage_record" || pl["type"]=="token_count" => {
                if let Some(last_u)=usage.event(&v,Some(&session_id)){
                            let li = last_u.get("input_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
                            let lo = last_u.get("output_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
                            let lc = last_u.get("cached_input_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
                            let lr = last_u.get("reasoning_output_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
                            last_total_in+=li;last_total_out+=lo;last_total_cache+=lc;last_total_reason+=lr;
                            last_total_cache_w+=last_u["cache_write_input_tokens"].as_u64().unwrap_or(0);
                            let est = estimate_api_cost_usd(
                                model.as_deref().unwrap_or("gpt-5-codex"),
                                li,
                                lo,
                                lc,
                                0,
                            );
                            model_calls.push(ModelCallRecord {
                                index: model_calls.len() + 1,
                                timestamp: last_ts.clone(),
                                model: model.clone(),
                                has_visible_reply: false,
                                input_tokens: li,
                                output_tokens: lo,
                                cache_read_tokens: lc,
                                cache_write_tokens: 0,
                                reasoning_tokens: lr,
                                duration_ms: None,
                                tok_per_sec: None,
                                speed_provenance: MetricProvenance::Unavailable,
                                ttft_ms: None,
                                ttft_provenance: MetricProvenance::Unavailable,
                                api_estimated_usd: est,
                                tool_names: Vec::new(),
                            });
                }
                if let Some(rl) = pl.get("rate_limits").filter(|r| r["limit_id"].as_str().is_none_or(|id| id.eq_ignore_ascii_case("codex"))) {
                    let plan = rl.get("plan_type").and_then(|s| s.as_str()).map(String::from);
                    let mut current_q = Vec::new();
                    for (slot, fallback_label) in [("primary", "主窗口额度"), ("secondary", "次窗口额度")] {
                        if let Some(b) = rl.get(slot).filter(|x| !x.is_null()) {
                            let pct = b.get("used_percent").and_then(|n| n.as_f64());
                            let mins = b.get("window_minutes").and_then(|n| n.as_u64());
                            let win_label = match mins {
                                Some(m) if m >= 1440 => format!("{} 天窗口", m / 1440),
                                Some(m) if m >= 60 => format!("{} 小时窗口", m / 60),
                                Some(m) => format!("{m} 分钟窗口"),
                                None => fallback_label.to_string(),
                            };
                            let resets_at = b
                                .get("resets_at")
                                .and_then(|n| n.as_i64())
                                .map(|s| format_epoch_ms(s * 1000));
                            current_q.push(SubscriptionQuota {
                                observed_ms: v["timestamp"].as_str().map(parse_iso_ms).unwrap_or(0), provider: "codex".to_string(),
                                source_label: "Codex 本地 Rollout".to_string(),
                                plan_type: plan.clone(),
                                window_label: win_label,
                                used_percent: pct,
                                resets_at,
                                provenance: if pct.is_some() {
                                    MetricProvenance::Measured
                                } else {
                                    MetricProvenance::Unavailable
                                },
                                note: "直接解析自 Codex 对话记录中的 rate_limits（零联网）".to_string(),
                            });
                        }
                    }
                    if !current_q.is_empty() && (quotas.is_empty() || current_q[0].observed_ms >= quotas.last().map(|q:&SubscriptionQuota|q.observed_ms).unwrap_or(0)) {
                        quotas = current_q;
                    }
                }
            }
            _ => {}
        }
    }

    let est_total = estimate_api_cost_usd(
        model.as_deref().unwrap_or("gpt-5-codex"),
        last_total_in,
        last_total_out,
        last_total_cache,
        last_total_cache_w,
    );
    let summary = SessionTelemetrySummary {
        provider: "codex".to_string(),
        source_origin: "codex-rollout".to_string(),
        session_id: session_id.clone(),
        parent_id,
        title: if title.is_empty() { session_id } else { title },
        project_title: if cwd.is_empty() {
            "Codex".to_string()
        } else {
            project_title_from_path(&cwd)
        },
        project_path: cwd,
        session_path: path.to_string_lossy().to_string(),
        updated_at: last_ts,
        updated_ms: last_ms,
        active_recently: now_ms().saturating_sub(last_ms) < 5 * 60 * 1000,
        model: model.or_else(|| Some("codex".to_string())),
        model_calls: model_calls.len(),
        visible_replies,
        input_tokens: last_total_in,
        output_tokens: last_total_out,
        cache_read_tokens: last_total_cache,
        cache_write_tokens: last_total_cache_w,
        reasoning_tokens: last_total_reason,
        token_provenance: if last_total_in + last_total_out > 0 {
            MetricProvenance::Measured
        } else {
            MetricProvenance::Unavailable
        },
        api_estimated_usd: est_total,
        cost_provenance: if est_total.is_some() {
            MetricProvenance::Estimated
        } else {
            MetricProvenance::Unavailable
        },
        avg_tok_per_sec: None,
        speed_provenance: MetricProvenance::Unavailable,
        ttft_ms: None,
        ttft_provenance: MetricProvenance::Unavailable,
        tool_call_count: tool_calls.len(),
        tool_error_count: 0,
        notes: vec!["订阅额度来自 Codex 本地 rate_limits；API 金额仅为按公开单价折算的参考值".to_string()],
    };

    Ok((
        SessionTelemetryDetail {
            summary,
            model_calls,
            tool_calls,
        },
        quotas,
    ))
}

fn scan_codex_telemetry(home: &Path, cache: &mut FileSummaryCache) -> (Vec<SessionTelemetrySummary>, Vec<SubscriptionQuota>) {
    let sessions_dir = home.join("sessions");
    if !sessions_dir.is_dir() {
        return (Vec::new(), Vec::new());
    }
    let mut files: Vec<(PathBuf, i64)> = WalkDir::new(&sessions_dir)
        .max_depth(6)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file() && crate::codex_log::accepts(e.path()))
        .map(|e| {
            let mt = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .map(|t| DateTime::<Utc>::from(t).timestamp_millis())
                .unwrap_or(0);
            (e.path().to_path_buf(), mt)
        })
        .collect();
    files.sort_by(|a, b| b.1.cmp(&a.1));

    let mut out = Vec::new();
    let mut latest_quotas:Vec<SubscriptionQuota> = Vec::new();
    for (p, _) in files.into_iter().take(20) {
        if let Ok((summary, quotas)) = cache.summary(&p, "codex", || parse_codex_session_detail(&p)) {
            if !quotas.is_empty() && (latest_quotas.is_empty() || quotas[0].observed_ms > latest_quotas[0].observed_ms) {
                latest_quotas = quotas;
            }
            out.push(summary);
        }
    }
    (out, latest_quotas)
}

pub fn parse_gemini_cli_session_detail(path: &Path) -> Result<SessionTelemetryDetail, String> {
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let val: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let session_id = val
        .get("sessionId")
        .and_then(|s| s.as_str())
        .map(String::from)
        .unwrap_or_else(|| {
            path.file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default()
        });
    let folder = path
        .parent()
        .and_then(|d| d.parent())
        .and_then(|d| d.file_name())
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Gemini CLI".to_string());

    let mut title = String::new();
    let mut last_ts = String::new();
    let mut last_ms = 0i64;
    let mut last_model: Option<String> = None;
    let mut in_sum = 0u64;
    let mut out_sum = 0u64;
    let mut cache_r_sum = 0u64;
    let mut reason_sum = 0u64;
    let mut visible_replies = 0usize;
    let mut est_cost_sum = 0.0f64;
    let mut any_cost = false;
    let mut model_calls = Vec::new();
    let mut tool_calls = Vec::new();

    if let Some(msgs) = val.get("messages").and_then(|m| m.as_array()) {
        for m in msgs {
            let mtype = m.get("type").and_then(|s| s.as_str()).unwrap_or("");
            if let Some(ts) = m.get("timestamp").and_then(|s| s.as_str()) {
                let ms = parse_iso_ms(ts);
                if ms >= last_ms {
                    last_ms = ms;
                    last_ts = format_iso_short(ts);
                }
            }
            if mtype == "user" && title.is_empty() {
                let t = crate::harnesses::extract_text_from_value(
                    m.get("content").unwrap_or(&Value::Null),
                );
                let trimmed = t.trim();
                if !trimmed.is_empty() {
                    title = trimmed.chars().take(80).collect();
                }
            }
            if mtype != "gemini" {
                continue;
            }
            let model = m.get("model").and_then(|s| s.as_str()).map(String::from);
            if model.is_some() {
                last_model = model.clone();
            }
            let toks = m.get("tokens");
            let in_tok = toks.and_then(|t| t.get("input")).and_then(|n| n.as_u64()).unwrap_or(0);
            let out_tok = toks.and_then(|t| t.get("output")).and_then(|n| n.as_u64()).unwrap_or(0);
            let cache_r = toks.and_then(|t| t.get("cached")).and_then(|n| n.as_u64()).unwrap_or(0);
            let thoughts = toks.and_then(|t| t.get("thoughts")).and_then(|n| n.as_u64()).unwrap_or(0);
            let has_visible = !crate::harnesses::extract_text_from_value(
                m.get("content").unwrap_or(&Value::Null),
            )
            .trim()
            .is_empty();
            if has_visible {
                visible_replies += 1;
            }
            let ts_str = m
                .get("timestamp")
                .and_then(|s| s.as_str())
                .map(format_iso_short)
                .unwrap_or_default();
            let mut call_tool_names = Vec::new();
            if let Some(tcs) = m.get("toolCalls").and_then(|t| t.as_array()) {
                for tc in tcs {
                    let name = tc.get("name").and_then(|s| s.as_str()).unwrap_or("tool").to_string();
                    let status = tc.get("status").and_then(|s| s.as_str()).unwrap_or("unknown").to_string();
                    call_tool_names.push(name.clone());
                    tool_calls.push(ToolCallRecord {
                        index: tool_calls.len() + 1,
                        name,
                        status,
                        timestamp: ts_str.clone(),
                        duration_ms: None,
                        summary: String::new(),
                    });
                }
            }
            let est = model
                .as_deref()
                .and_then(|md| estimate_api_cost_usd(md, in_tok, out_tok + thoughts, cache_r, 0));
            if let Some(c) = est {
                est_cost_sum += c;
                any_cost = true;
            }
            in_sum += in_tok;
            out_sum += out_tok;
            cache_r_sum += cache_r;
            reason_sum += thoughts;
            model_calls.push(ModelCallRecord {
                index: model_calls.len() + 1,
                timestamp: ts_str,
                model,
                has_visible_reply: has_visible,
                input_tokens: in_tok,
                output_tokens: out_tok,
                cache_read_tokens: cache_r,
                cache_write_tokens: 0,
                reasoning_tokens: thoughts,
                duration_ms: None,
                tok_per_sec: None,
                speed_provenance: MetricProvenance::Unavailable,
                ttft_ms: None,
                ttft_provenance: MetricProvenance::Unavailable,
                api_estimated_usd: est,
                tool_names: call_tool_names,
            });
        }
    }

    let summary = SessionTelemetrySummary {
        provider: "gemini-cli".to_string(),
        source_origin: "gemini-cli".to_string(),
        session_id: session_id.clone(),
        parent_id: None,
        title: if title.is_empty() { session_id } else { title },
        project_title: folder,
        project_path: String::new(),
        session_path: path.to_string_lossy().to_string(),
        updated_at: last_ts,
        updated_ms: last_ms,
        active_recently: now_ms().saturating_sub(last_ms) < 5 * 60 * 1000,
        model: last_model,
        model_calls: model_calls.len(),
        visible_replies,
        input_tokens: in_sum,
        output_tokens: out_sum,
        cache_read_tokens: cache_r_sum,
        cache_write_tokens: 0,
        reasoning_tokens: reason_sum,
        token_provenance: if in_sum + out_sum > 0 {
            MetricProvenance::Measured
        } else {
            MetricProvenance::Unavailable
        },
        api_estimated_usd: if any_cost {
            Some((est_cost_sum * 1_000_000.0).round() / 1_000_000.0)
        } else {
            None
        },
        cost_provenance: if any_cost {
            MetricProvenance::Estimated
        } else {
            MetricProvenance::Unavailable
        },
        avg_tok_per_sec: None,
        speed_provenance: MetricProvenance::Unavailable,
        ttft_ms: None,
        ttft_provenance: MetricProvenance::Unavailable,
        tool_call_count: tool_calls.len(),
        tool_error_count: 0,
        notes: vec![
            "独立识别为 Gemini CLI 历史记录，已与 Antigravity 桌面版及 agy CLI 区分以防重复统计".to_string(),
        ],
    };
    Ok(SessionTelemetryDetail {
        summary,
        model_calls,
        tool_calls,
    })
}

fn scan_gemini_cli_telemetry(home: &Path, cache: &mut FileSummaryCache) -> Vec<SessionTelemetrySummary> {
    if !home.is_dir() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for entry in WalkDir::new(home).max_depth(3).into_iter().flatten() {
        let p = entry.path();
        if p.is_file()
            && p.extension().and_then(|e| e.to_str()) == Some("json")
            && p.parent().and_then(|d| d.file_name()).and_then(|n| n.to_str()) == Some("chats")
        {
            if let Ok((summary, _)) = cache.summary(p, "gemini-cli", || {
                parse_gemini_cli_session_detail(p).map(|detail| (detail, Vec::new()))
            }) {
                out.push(summary);
            }
        }
    }
    out
}

pub fn build_cached_telemetry_snapshot(
    custom_homes: &HashMap<String, String>,
    claude_statusline_path: Option<&str>,
    live_state: LiveSpeedState,
    telemetry_enabled: bool,
    cache: &mut FileSummaryCache,
) -> TelemetrySnapshot {
    let harnesses = discover_harnesses(custom_homes);
    if !telemetry_enabled {
        cache.entries.clear();
        return TelemetrySnapshot {
            generated_at_ms: now_ms(),
            telemetry_enabled: false,
            harnesses,
            live: LiveSpeedState {
                sse_url: live_state.sse_url,
                note: "本地用量监控已关闭".to_string(),
                ..Default::default()
            },
            total_input_tokens: 0,
            total_output_tokens: 0,
            total_cache_read_tokens: 0,
            total_model_calls: 0,
            total_tool_calls: 0,
            total_api_estimated_usd: None,
            cost_provenance: MetricProvenance::Unavailable,
            subscription_quotas: Vec::new(),
            provider_rollups: Vec::new(),
            project_attributions: Vec::new(),
            sessions: Vec::new(),
            deduplication_notes: vec!["本地用量监控已暂停，未扫描本地会话统计".to_string()],
            scanned_sessions: 0,
            scan_scope_note: "本地用量监控已关闭".to_string(),
        };
    }

    let home_for = |id: &str| {
        custom_homes
            .get(id)
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| default_home_for(id))
    };

    let mut all_sessions = Vec::new();
    let mut quotas = Vec::new();
    let mut dedup_notes = Vec::new();

    for entry in cache.entries.values_mut() { entry.seen = false; }
    let ag_sessions = scan_antigravity_telemetry(&home_for("antigravity"), cache);
    let oc_sessions = scan_opencode_telemetry(&home_for("opencode"));
    let (cc_sessions, cc_quotas) =
        scan_claude_code_telemetry(&home_for("claude-code"), cache, claude_statusline_path);
    let (cx_sessions, cx_quotas) = scan_codex_telemetry(&home_for("codex"), cache);
    let gm_sessions = scan_gemini_cli_telemetry(&home_for("gemini-cli"), cache);
    let mut dsh_logs = crate::history::history_paths("dsh", &home_for("dsh"));
    dsh_logs.sort_by_cached_key(|p| std::cmp::Reverse(fs::metadata(p).and_then(|m| m.modified()).ok()));
    for path in dsh_logs.into_iter().take(30) {
        if let Ok((summary,_)) = cache.summary(&path,"dsh",||crate::dsh_log::parse_detail(&path).map(|d|(d,Vec::new()))) {
            all_sessions.push(summary);
        }
    }
    cache.entries.retain(|_, entry| entry.seen);

    // Guard against double-counting between Antigravity desktop / agy CLI and Gemini CLI
    let ag_ids: HashSet<String> = ag_sessions.iter().map(|s| s.session_id.clone()).collect();
    let mut skipped_dupes = 0usize;

    all_sessions.extend(ag_sessions);
    all_sessions.extend(oc_sessions);
    all_sessions.extend(cc_sessions);
    all_sessions.extend(cx_sessions);
    for s in gm_sessions {
        if ag_ids.contains(&s.session_id) {
            skipped_dupes += 1;
        } else {
            all_sessions.push(s);
        }
    }
    if skipped_dupes > 0 {
        dedup_notes.push(format!(
            "已对 Gemini CLI 与 Antigravity 之间去重 {skipped_dupes} 条同 ID 会话，避免重复计费"
        ));
    } else {
        dedup_notes.push(
            "Gemini CLI (~/.gemini/tmp) 与 Antigravity (~/.gemini/antigravity) 已分源识别并启用 ID 去重保护"
                .to_string(),
        );
    }

    quotas.extend(cx_quotas);
    if cc_quotas.is_empty() {
        quotas.push(SubscriptionQuota {
            observed_ms: 0, provider: "claude-code".to_string(),
            source_label: "Claude Code 状态栏".to_string(),
            plan_type: None,
            window_label: "5h / 7d 订阅额度".to_string(),
            used_percent: None,
            resets_at: None,
            provenance: MetricProvenance::Unavailable,
            note: "未检测到状态栏额度字段（需启用 Claude Code 状态栏钩子；允许字段缺失）".to_string(),
        });
    } else {
        quotas.extend(cc_quotas);
    }

    all_sessions.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms));

    let mut total_in = 0u64;
    let mut total_out = 0u64;
    let mut total_cache_r = 0u64;
    let mut total_calls = 0usize;
    let mut total_tools = 0usize;
    let mut total_cost = 0.0f64;
    let mut any_cost = false;

    let mut by_provider: BTreeMap<String, ProviderRollup> = BTreeMap::new();
    let mut by_project: BTreeMap<String, ProjectCostAttribution> = BTreeMap::new();

    for s in &all_sessions {
        total_in += s.input_tokens;
        total_out += s.output_tokens;
        total_cache_r += s.cache_read_tokens;
        total_calls += s.model_calls;
        total_tools += s.tool_call_count;
        if let Some(c) = s.api_estimated_usd {
            total_cost += c;
            any_cost = true;
        }

        let pr = by_provider
            .entry(s.provider.clone())
            .or_insert_with(|| ProviderRollup {
                provider: s.provider.clone(),
                session_count: 0,
                model_calls: 0,
                input_tokens: 0,
                output_tokens: 0,
                cache_read_tokens: 0,
                api_estimated_usd: None,
                tool_call_count: 0,
            });
        pr.session_count += 1;
        pr.model_calls += s.model_calls;
        pr.input_tokens += s.input_tokens;
        pr.output_tokens += s.output_tokens;
        pr.cache_read_tokens += s.cache_read_tokens;
        pr.tool_call_count += s.tool_call_count;
        if let Some(c) = s.api_estimated_usd {
            pr.api_estimated_usd = Some((pr.api_estimated_usd.unwrap_or(0.0) + c * 1.0).max(0.0));
        }

        let proj_key = if !s.project_path.trim().is_empty() {
            let norm = s.project_path.trim().replace('\\', "/");
            let trimmed = if norm == "/" { norm } else { norm.trim_end_matches('/').to_string() };
            #[cfg(windows)]
            {
                format!("path:{}", trimmed.to_ascii_lowercase())
            }
            #[cfg(not(windows))]
            {
                format!("path:{trimmed}")
            }
        } else {
            "unlinked".to_string()
        };
        let pa = by_project
            .entry(proj_key)
            .or_insert_with(|| ProjectCostAttribution {
                project_title: if s.project_path.trim().is_empty() {
                    "未关联项目".to_string()
                } else {
                    s.project_title.clone()
                },
                project_path: s.project_path.clone(),
                providers: Vec::new(),
                provider_tokens: BTreeMap::new(),
                session_count: 0,
                model_calls: 0,
                total_tokens: 0,
                input_tokens: 0,
                output_tokens: 0,
                cache_read_tokens: 0,
                api_estimated_usd: None,
                cost_provenance: MetricProvenance::Unavailable,
            });
        if !pa.providers.contains(&s.provider) {
            pa.providers.push(s.provider.clone());
        }
        let session_total_toks = s.input_tokens + s.output_tokens;
        *pa.provider_tokens.entry(s.provider.clone()).or_insert(0) += session_total_toks;
        pa.session_count += 1;
        pa.model_calls += s.model_calls;
        pa.input_tokens += s.input_tokens;
        pa.output_tokens += s.output_tokens;
        pa.cache_read_tokens += s.cache_read_tokens;
        pa.total_tokens += session_total_toks;
        if let Some(c) = s.api_estimated_usd {
            pa.api_estimated_usd = Some(((pa.api_estimated_usd.unwrap_or(0.0) + c) * 1_000_000.0).round() / 1_000_000.0);
            pa.cost_provenance = MetricProvenance::Estimated;
        }
    }

    let mut project_attributions: Vec<ProjectCostAttribution> = by_project.into_values().collect();
    project_attributions.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens));
    let scanned_sessions = all_sessions.len();
    let scan_scope_note = format!(
        "基于近期扫描的 {scanned_sessions} 条会话汇总（OpenCode ≤40 · Claude ≤30 · Codex ≤20 · DSH ≤30；全历史请看用量历史）"
    );

    TelemetrySnapshot {
        generated_at_ms: now_ms(),
        telemetry_enabled: true,
        harnesses,
        live: live_state,
        total_input_tokens: total_in,
        total_output_tokens: total_out,
        total_cache_read_tokens: total_cache_r,
        total_model_calls: total_calls,
        total_tool_calls: total_tools,
        total_api_estimated_usd: if any_cost {
            Some((total_cost * 1_000_000.0).round() / 1_000_000.0)
        } else {
            None
        },
        cost_provenance: if any_cost {
            MetricProvenance::Estimated
        } else {
            MetricProvenance::Unavailable
        },
        subscription_quotas: quotas,
        provider_rollups: by_provider.into_values().collect(),
        project_attributions: project_attributions.into_iter().take(12).collect(),
        sessions: all_sessions.into_iter().take(60).collect(),
        deduplication_notes: dedup_notes,
        scanned_sessions,
        scan_scope_note,
    }
}

pub fn get_session_telemetry_detail(
    provider: &str,
    session_id: &str,
    session_path: Option<&str>,
    custom_homes: &HashMap<String, String>,
) -> Result<SessionTelemetryDetail, String> {
    let home = custom_homes
        .get(provider)
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| default_home_for(provider));
    match provider {
        "antigravity" => {
            let p = session_path
                .map(PathBuf::from)
                .filter(|x| x.is_file() && x.extension().and_then(|e| e.to_str()) == Some("jsonl"))
                .unwrap_or_else(|| {
                    antigravity_transcript(&home.join("brain").join(session_id))
                });
            parse_antigravity_transcript_detail(&p, session_id, None, session_id, "Antigravity", "")
        }
        "opencode" => parse_opencode_session_detail(&home, session_id),
        "dsh" => {
            let path = Path::new(session_path.ok_or("Missing DSH session file path")?).canonicalize().map_err(|e|e.to_string())?;
            if !path.starts_with(home.join("sessions").canonicalize().map_err(|e|e.to_string())?) {return Err("Invalid DSH session path".into());}
            let detail = crate::dsh_log::parse_detail(&path)?;
            if detail.summary.session_id != session_id {return Err("DSH session header mismatch".into());}
            Ok(detail)
        }
        "claude-code" => {
            let p = session_path
                .map(PathBuf::from)
                .filter(|x| x.is_file())
                .ok_or("Missing Claude Code session file path")?;
            parse_claude_code_session_detail(&p)
        }
        "codex" => {
            let p = session_path
                .map(PathBuf::from)
                .filter(|x| x.is_file())
                .ok_or("Missing Codex session file path")?;
            parse_codex_session_detail(&p).map(|(d, _)| d)
        }
        "gemini-cli" => {
            let p = session_path
                .map(PathBuf::from)
                .filter(|x| x.is_file())
                .ok_or("Missing Gemini CLI session file path")?;
            parse_gemini_cli_session_detail(&p)
        }
        _ => Err(format!("Session telemetry not available for provider: {provider}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn antigravity_aggregates_all_model_calls_not_just_visible_replies() {
        let dir = std::env::temp_dir().join(format!("prism-ag-test-{}", now_ms()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("transcript.jsonl");
        let lines = [
            r#"{"step_index":0,"type":"USER_INPUT","created_at":"2026-12-03T05:54:00Z","content":"hello"}"#,
            r#"{"step_index":1,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T05:54:05Z","model":"gemini-4-neon-xhigh","input_tokens":10000,"cache_read_tokens":8000,"output_tokens":300,"tool_calls":[{"name":"read_file","args":{"Path":"a.ts"}}]}"#,
            r#"{"step_index":2,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T05:54:12Z","model":"gemini-4-neon-xhigh","input_tokens":12000,"cache_read_tokens":10000,"output_tokens":500,"content":"Visible final reply"}"#,
        ];
        fs::write(&file, lines.join("\n")).unwrap();
        let detail = parse_antigravity_transcript_detail(&file, "s1", None, "Demo", "Proj", "E:/proj").unwrap();
        assert_eq!(detail.summary.model_calls, 2);
        assert_eq!(detail.summary.visible_replies, 1);
        // Uncached input (10000 + 12000) + cache_read (8000 + 10000) = 40000 total input
        assert_eq!(detail.summary.input_tokens, 40000);
        assert_eq!(detail.summary.output_tokens, 800);
        assert_eq!(detail.summary.cache_read_tokens, 18000);
        assert!(detail.summary.input_tokens >= detail.summary.cache_read_tokens);
        assert_eq!(detail.summary.tool_call_count, 1);
        assert_eq!(detail.summary.token_provenance, MetricProvenance::Measured);
        assert_eq!(detail.summary.ttft_provenance, MetricProvenance::Unavailable);
        assert_eq!(detail.summary.cost_provenance, MetricProvenance::Estimated);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cached_snapshot_tracks_full_only_logs_edits_and_deletions() {
        use std::io::Write;
        let tmp = std::env::temp_dir().join(format!("prism-cache-test-{}-{}", std::process::id(), now_ms()));
        let logs = tmp.join("antigravity/brain/demo/.system_generated/logs");
        fs::create_dir_all(&logs).unwrap();
        let file = logs.join("transcript_full.jsonl");
        let row = r#"{"type":"PLANNER_RESPONSE","created_at":"2026-12-03T05:54:00Z","output_tokens":100,"content":"reply"}"#;
        fs::write(&file, format!("{row}\n")).unwrap();
        let homes = ["antigravity","opencode","codex","claude-code","gemini-cli","dsh"]
            .into_iter().map(|id| (id.to_string(), tmp.join(id).display().to_string())).collect();
        let mut cache = FileSummaryCache::default();
        let scan = |cache: &mut FileSummaryCache| build_cached_telemetry_snapshot(
            &homes, None, LiveSpeedState::default(), true, cache);
        let first = scan(&mut cache);
        assert_eq!(first.total_output_tokens, 100);
        assert!(first.live.output_tok_per_sec.is_none());
        let warm = scan(&mut cache);
        assert_eq!(warm.total_model_calls, first.total_model_calls);
        let mut writer = fs::OpenOptions::new().append(true).open(&file).unwrap();
        writeln!(writer, "{row}").unwrap();
        drop(writer);
        assert_eq!(scan(&mut cache).total_output_tokens, 200);
        let short = logs.join("transcript.jsonl");
        fs::copy(&file, &short).unwrap();
        assert_eq!(scan(&mut cache).total_output_tokens, 200);
        assert_eq!(cache.entries.len(), 1);
        fs::remove_file(file).unwrap();
        fs::remove_file(short).unwrap();
        assert_eq!(scan(&mut cache).total_output_tokens, 0);
        assert!(cache.entries.is_empty());
        fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn live_sqlite_reads_committed_wal_in_one_consistent_snapshot() {
        let dir = std::env::temp_dir().join(format!("prism-wal-test-{}-{}", std::process::id(), now_ms()));
        fs::create_dir_all(&dir).unwrap();
        let db = dir.join("opencode.db");
        let writer = rusqlite::Connection::open(&db).unwrap();
        writer.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE sample(n INTEGER); INSERT INTO sample VALUES (1);").unwrap();
        let reader = open_sqlite_readonly_snapshot(&db).unwrap();
        let count = |c: &rusqlite::Connection| c.query_row("SELECT COUNT(*) FROM sample", [], |r| r.get::<_,i64>(0)).unwrap();
        assert_eq!(count(&reader.conn), 1);
        writer.execute("INSERT INTO sample VALUES (2)", []).unwrap();
        assert_eq!(count(&reader.conn), 1);
        assert!(reader.conn.execute("INSERT INTO sample VALUES (3)", []).is_err());
        drop(reader);
        assert_eq!(count(&open_sqlite_readonly_snapshot(&db).unwrap().conn), 2);
        drop(writer);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn claude_statusline_tolerates_missing_fields() {
        let dir = std::env::temp_dir().join(format!("prism-cc-q-{}", now_ms()));
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join("status.json");
        fs::write(&p, r#"{"rate_limits":{"five_hour":{"used_percentage":42.5}}}"#).unwrap();
        let quotas = parse_claude_statusline_quotas(&p);
        assert_eq!(quotas.len(), 1);
        assert_eq!(quotas[0].used_percent, Some(42.5));
        assert_eq!(quotas[0].provenance, MetricProvenance::Measured);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "real local machine verification against installed harnesses"]
    fn verify_real_local_harnesses() {
        let mut cache = FileSummaryCache::default();
        let start = std::time::Instant::now();
        let snap = build_cached_telemetry_snapshot(&HashMap::new(), None, LiveSpeedState::default(), true, &mut cache);
        let cold = start.elapsed();
        let start = std::time::Instant::now();
        let warm = build_cached_telemetry_snapshot(&HashMap::new(), None, LiveSpeedState::default(), true, &mut cache);
        println!("file summaries: {}, {:.1} MiB, cold {:.1} ms, warm {:.1} ms, warm calls {}",
            cache.entries.len(), cache.entries.values().map(|item| item.revision.0).sum::<u64>() as f64 / 1048576.0,
            cold.as_secs_f64()*1000.0, start.elapsed().as_secs_f64()*1000.0, warm.total_model_calls);
        println!("=== REAL LOCAL PRISMDECK TELEMETRY VERIFICATION ===");
        println!(
            "Detected harnesses: {}/{}",
            snap.harnesses.iter().filter(|h| h.detected).count(),
            snap.harnesses.len()
        );
        for h in &snap.harnesses {
            println!("  - {:12} detected={} home={}", h.id, h.detected, h.default_home);
        }
        println!(
            "Totals: model_calls={} tool_calls={} in={} out={} cache_read={} est_usd={:?} ({:?})",
            snap.total_model_calls,
            snap.total_tool_calls,
            snap.total_input_tokens,
            snap.total_output_tokens,
            snap.total_cache_read_tokens,
            snap.total_api_estimated_usd,
            snap.cost_provenance
        );
        for r in &snap.provider_rollups {
            println!(
                "  Rollup {:12}: sessions={} calls={} tools={} in={} out={} cache={} est_usd={:?}",
                r.provider, r.session_count, r.model_calls, r.tool_call_count,
                r.input_tokens, r.output_tokens, r.cache_read_tokens, r.api_estimated_usd
            );
        }
        for q in &snap.subscription_quotas {
            println!(
                "  Quota  {:12}: {} pct={:?} prov={:?}",
                q.provider, q.window_label, q.used_percent, q.provenance
            );
        }
        if let Some(cur) = snap
            .sessions
            .iter()
            .find(|s| s.provider == "antigravity" && s.model_calls > 0)
        {
            println!(
                "  Current Antigravity sample: calls={} visible={} in={} out={} cache={} tools={} ttft_prov={:?}",
                cur.model_calls, cur.visible_replies, cur.input_tokens, cur.output_tokens,
                cur.cache_read_tokens, cur.tool_call_count, cur.ttft_provenance
            );
            assert_eq!(cur.token_provenance, MetricProvenance::Measured);
            assert_eq!(cur.ttft_provenance, MetricProvenance::Unavailable);
        }
        if let Some(oc) = snap.sessions.iter().find(|s| s.provider == "opencode") {
            println!(
                "  OpenCode sample: calls={} visible={} in={} out={} tools={} avg_tps={:?} ({:?})",
                oc.model_calls, oc.visible_replies, oc.input_tokens, oc.output_tokens,
                oc.tool_call_count, oc.avg_tok_per_sec, oc.speed_provenance
            );
            assert!(oc.model_calls > 0);
        }
    }
}
