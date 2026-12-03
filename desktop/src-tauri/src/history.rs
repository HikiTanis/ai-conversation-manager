use crate::harnesses::{default_home_for, estimate_api_cost_usd, open_sqlite_readonly_snapshot};
use crate::telemetry::MetricProvenance;
use chrono::{DateTime, Datelike, Duration as ChronoDuration, Local, NaiveDate, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    sync::Arc,
    time::SystemTime,
};
use walkdir::WalkDir;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyProviderSlice {
    pub provider: String,
    pub output_tokens: u64,
    pub input_tokens: u64,
    pub cache_read_tokens: u64,
    pub requests: usize,
    pub api_estimated_usd: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyModelSlice {
    pub model: String,
    pub requests: usize,
    pub output_tokens: u64,
    pub share_pct: f64,
    pub avg_tok_per_sec: Option<f64>,
    pub api_estimated_usd: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyHistoryPoint {
    pub date: String, // YYYY-MM-DD
    pub label: String,
    pub weekday: String,
    pub output_tokens: u64,
    pub input_tokens: u64,
    pub cache_read_tokens: u64,
    pub requests: usize,
    pub unpriced_requests: usize,
    pub api_estimated_usd: f64,
    pub avg_tok_per_sec: Option<f64>,
    pub peak_tok_per_sec: Option<f64>,
    pub by_provider: Vec<DailyProviderSlice>,
    pub top_models: Vec<DailyModelSlice>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EffortBreakdownRow {
    pub level: String, // ultra | max | xhigh | high | medium | low | unrecorded
    pub label: String,
    pub share_pct: f64,
    pub requests: usize,
    pub output_tokens: u64,
    pub avg_tok_per_sec: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelBreakdownRow {
    pub model: String,
    pub providers: Vec<String>,
    pub requests: usize,
    pub output_tokens: u64,
    pub input_tokens: u64,
    pub cache_read_tokens: u64,
    pub avg_tok_per_sec: Option<f64>,
    pub api_estimated_usd: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTreeItem {
    pub provider: String,
    pub session_id: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub project_title: String,
    pub session_path: String,
    pub model: Option<String>,
    pub effort: String,
    pub is_subagent: bool,
    pub active: bool,
    pub perf_score: Option<u32>,
    pub live_tok_per_sec: Option<f64>,
    pub output_tokens: u64,
    pub input_tokens: u64,
    pub updated_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageHistoryReport {
    pub range_key: String,
    pub start_date: String,
    pub end_date: String,
    pub day_count: usize,
    pub provider_filter: String,
    pub total_output_tokens: u64,
    pub total_input_tokens: u64,
    pub total_cache_read_tokens: u64,
    pub total_requests: usize,
    pub active_days: usize,
    pub peak_input_day: Option<String>,
    pub avg_tok_per_sec: Option<f64>,
    pub speed_provenance: MetricProvenance,
    pub total_api_estimated_usd: f64,
    pub daily_avg_usd: f64,
    pub unpriced_requests: usize,
    pub output_delta_pct: Option<f64>,
    pub speed_delta_pct: Option<f64>,
    pub today_output_tokens: u64,
    pub today_input_tokens: u64,
    pub daily: Vec<DailyHistoryPoint>,
    pub efforts: Vec<EffortBreakdownRow>,
    pub models: Vec<ModelBreakdownRow>,
    pub agents: Vec<AgentTreeItem>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveTickPoint {
    pub timestamp_ms: i64,
    pub label: String,
    pub tok_per_sec: Option<f64>,
    pub generating_count: usize,
    pub tool_count: usize,
}

#[derive(Clone, Debug)]
struct RawEvent {
    date: NaiveDate,
    timestamp_ms: i64,
    provider: String,
    session_id: String,
    parent_id: Option<String>,
    model: String,
    effort: String,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    api_usd: Option<f64>,
    tok_per_sec: Option<f64>,
}

pub fn infer_effort(model: &str, explicit_effort: Option<&str>, has_thinking: bool) -> String {
    if let Some(e) = explicit_effort {
        let low = e.trim().to_ascii_lowercase();
        if matches!(
            low.as_str(),
            "ultra" | "max" | "xhigh" | "high" | "medium" | "low"
        ) {
            return low;
        }
    }
    let m = model.to_ascii_lowercase();
    if m.contains("ultra") {
        "ultra".into()
    } else if m.contains("xhigh") || m.contains("extra-high") {
        "xhigh".into()
    } else if m.contains("-max") || m.contains("opus") {
        "max".into()
    } else if m.contains("high") || m.contains("reasoner") || m.contains("thinking") {
        "high".into()
    } else if m.contains("medium") || m.contains("sonnet") || m.contains("codex") {
        "medium".into()
    } else if m.contains("low") || m.contains("flash") || m.contains("mini") || m.contains("haiku")
    {
        "low".into()
    } else if has_thinking {
        "high".into()
    } else {
        "unrecorded".into()
    }
}

fn weekday_zh(d: NaiveDate) -> String {
    match d.weekday() {
        chrono::Weekday::Mon => "周一",
        chrono::Weekday::Tue => "周二",
        chrono::Weekday::Wed => "周三",
        chrono::Weekday::Thu => "周四",
        chrono::Weekday::Fri => "周五",
        chrono::Weekday::Sat => "周六",
        chrono::Weekday::Sun => "周日",
    }
    .to_string()
}

fn event_time(iso: &str) -> Option<(NaiveDate, i64)> {
    DateTime::parse_from_rfc3339(iso)
        .ok()
        .map(|dt| (dt.with_timezone(&Local).date_naive(), dt.timestamp_millis()))
}

fn date_from_epoch_ms_local(ms: i64) -> Option<NaiveDate> {
    if ms <= 0 {
        return None;
    }
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.with_timezone(&Local).date_naive())
}

fn collect_antigravity_events(path: &Path, out: &mut Vec<RawEvent>) {
    let Some(sid) = antigravity_session_id(path) else {
        return;
    };
    let Ok(file) = fs::File::open(path) else {
        return;
    };
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if v.get("type").and_then(|s| s.as_str()) != Some("PLANNER_RESPONSE") {
            continue;
        }
        let Some((date, timestamp_ms)) = v
            .get("created_at")
            .and_then(|s| s.as_str())
            .and_then(event_time)
        else {
            continue;
        };
        let uncached_in = v.get("input_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
        let out_tok = v.get("output_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
        let cache_r = v
            .get("cache_read_tokens")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let total_in = uncached_in + cache_r;
        let model = v
            .get("model")
            .and_then(|s| s.as_str())
            .unwrap_or("antigravity")
            .to_string();
        let has_think = v
            .get("thinking")
            .and_then(|s| s.as_str())
            .map(|s| !s.is_empty())
            .unwrap_or(false);
        let effort = infer_effort(&model, None, has_think);
        let api_usd = estimate_api_cost_usd(&model, total_in, out_tok, cache_r, 0);
        out.push(RawEvent {
            date,
            timestamp_ms,
            provider: "antigravity".into(),
            session_id: sid.clone(),
            parent_id: None,
            model,
            effort,
            input_tokens: total_in,
            output_tokens: out_tok,
            cache_read_tokens: cache_r,
            api_usd,
            tok_per_sec: None,
        });
    }
}

fn collect_dsh_events(path: &Path, out: &mut Vec<RawEvent>) {
    let Ok(detail) = crate::dsh_log::parse_detail(path) else { return };
    for call in detail.model_calls {
        let Some((date,timestamp_ms)) = event_time(&call.timestamp) else { continue };
        out.push(RawEvent { date, timestamp_ms, provider: "dsh".into(), session_id: detail.summary.session_id.clone(),
            parent_id: detail.summary.parent_id.clone(), model: call.model.unwrap_or_else(|| "dsh".into()), effort: "unrecorded".into(),
            input_tokens: call.input_tokens, output_tokens: call.output_tokens, cache_read_tokens: call.cache_read_tokens,
            api_usd: call.api_estimated_usd, tok_per_sec: call.tok_per_sec });
    }
}

fn collect_opencode_events(db_path: &Path, out: &mut Vec<RawEvent>) {
    if !db_path.is_file() {
        return;
    }
    let Ok(snap) = open_sqlite_readonly_snapshot(db_path) else {
        return;
    };
    let mut parent_by_sid: HashMap<String, String> = HashMap::new();
    if let Ok(mut ps) = snap
        .conn
        .prepare("SELECT id, COALESCE(parent_id, '') FROM session WHERE parent_id IS NOT NULL AND parent_id != ''")
    {
        if let Ok(prows) = ps.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
            for (sid, pid) in prows.flatten() {
                if !pid.trim().is_empty() {
                    parent_by_sid.insert(sid, pid);
                }
            }
        }
    }
    let Ok(mut stmt) = snap
        .conn
        .prepare("SELECT session_id, time_created, data FROM message")
    else {
        return;
    };
    let Ok(rows) = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, String>(2)?,
        ))
    }) else {
        return;
    };
    for (sid, created_ms, raw) in rows.flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if v.get("role").and_then(|s| s.as_str()) != Some("assistant") {
            continue;
        }
        let t_created = v
            .pointer("/time/created")
            .and_then(|n| n.as_i64())
            .unwrap_or(created_ms);
        let Some(date) = date_from_epoch_ms_local(t_created) else {
            continue;
        };
        let t_completed = v.pointer("/time/completed").and_then(|n| n.as_i64());
        let uncached_in = v
            .pointer("/tokens/input")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let out_tok = v
            .pointer("/tokens/output")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let cache_r = v
            .pointer("/tokens/cache/read")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let cache_w = v
            .pointer("/tokens/cache/write")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let reason_tok = v
            .pointer("/tokens/reasoning")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let total_in = uncached_in + cache_r;
        let model = v
            .get("modelID")
            .and_then(|s| s.as_str())
            .unwrap_or("opencode")
            .to_string();
        let rec_cost = v.get("cost").and_then(|n| n.as_f64()).filter(|c| *c > 0.0);
        let api_usd =
            rec_cost.or_else(|| estimate_api_cost_usd(&model, total_in, out_tok, cache_r, cache_w));
        let tps = t_completed.and_then(|e| {
            let dur = e.saturating_sub(t_created);
            if dur >= 150 && out_tok > 0 {
                Some(((out_tok as f64 / (dur as f64 / 1000.0)) * 10.0).round() / 10.0)
            } else {
                None
            }
        });
        let effort = infer_effort(&model, None, reason_tok > 0);
        let parent_id = parent_by_sid.get(&sid).cloned();
        out.push(RawEvent {
            date,
            timestamp_ms: t_created,
            provider: "opencode".into(),
            session_id: sid,
            parent_id,
            model,
            effort,
            input_tokens: total_in,
            output_tokens: out_tok,
            cache_read_tokens: cache_r,
            api_usd,
            tok_per_sec: tps,
        });
    }
}

fn collect_codex_events(p: &Path, out: &mut Vec<RawEvent>) {
    let Ok(file) = crate::codex_log::open(p) else { return };
    let mut sid = p
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut parent_id: Option<String> = None;
    let mut model = "gpt-5-codex".to_string();
    let mut explicit_effort: Option<String> = None;
    let mut codex_usage = crate::codex_log::Usage::default();
    let mut prev_ts_ms: Option<i64> = None;

    let mut reader = BufReader::new(file);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        // Large tool output records usually carry no usage. Escaped JSON keys
        // and values still go through the regular parser.
        if !line.contains("token_count") && !line.contains("token_usage_record")
            && !line.contains("turn_context")
            && !line.contains("session_meta")
            && !line.contains("\\u")
        {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let typ = v.get("type").and_then(|s| s.as_str()).unwrap_or("");
        let Some(pl) = v.get("payload") else { continue };
        let ts_str = v.get("timestamp").and_then(|s| s.as_str()).unwrap_or("");
        let ts_ms = DateTime::parse_from_rfc3339(ts_str)
            .ok()
            .map(|dt| dt.timestamp_millis());

        if typ == "session_meta" {
            if let Some(id) = pl.get("id").and_then(|s| s.as_str()) {
                sid = id.to_string();
            }
            if let Some(pid) = pl
                .pointer("/source/subagent/thread_spawn/parent_thread_id")
                .or_else(|| pl.get("parent_id"))
                .and_then(|s| s.as_str())
                .filter(|s| !s.trim().is_empty())
            {
                parent_id = Some(pid.to_string());
            }
        } else if typ == "turn_context" {
            if let Some(m) = pl.get("model").and_then(|s| s.as_str()) {
                model = m.to_string();
            }
            if let Some(eff) = pl
                .get("effort")
                .or_else(|| pl.pointer("/reasoning/effort"))
                .or_else(|| pl.get("reasoning_effort"))
                .and_then(|s| s.as_str())
            {
                explicit_effort = Some(eff.to_string());
            }
            prev_ts_ms = ts_ms;
        } else if let Some(last_u) = codex_usage.event(&v,Some(&sid)) {
            let Some((date, timestamp_ms)) = event_time(ts_str) else {continue;};
            let in_tok = last_u
                .get("input_tokens")
                .and_then(|n| n.as_u64())
                .unwrap_or(0);
            let out_tok = last_u
                .get("output_tokens")
                .and_then(|n| n.as_u64())
                .unwrap_or(0);
            let cache_r = last_u
                .get("cached_input_tokens")
                .and_then(|n| n.as_u64())
                .unwrap_or(0);
            let reason_tok = last_u
                .get("reasoning_output_tokens")
                .and_then(|n| n.as_u64())
                .unwrap_or(0);
            let tps = match (prev_ts_ms, ts_ms) {
                (Some(a), Some(b)) if b > a && out_tok >= 20 => {
                    let secs = (b - a) as f64 / 1000.0;
                    if secs >= 0.4 && secs <= 300.0 {
                        Some(((out_tok as f64 / secs) * 10.0).round() / 10.0)
                    } else {
                        None
                    }
                }
                _ => None,
            };
            prev_ts_ms = ts_ms;
            let effort = infer_effort(&model, explicit_effort.as_deref(), reason_tok > 0);
            let api_usd = estimate_api_cost_usd(&model, in_tok, out_tok, cache_r, 0);
            out.push(RawEvent {
                date,
                timestamp_ms,
                provider: "codex".into(),
                session_id: sid.clone(),
                parent_id: parent_id.clone(),
                model: model.clone(),
                effort,
                input_tokens: in_tok,
                output_tokens: out_tok,
                cache_read_tokens: cache_r,
                api_usd,
                tok_per_sec: tps,
            });
        }
    }
}

fn collect_claude_code_events(p: &Path, out: &mut Vec<RawEvent>) {
    let Ok(file) = fs::File::open(p) else { return };
    let mut message_positions = HashMap::<String, usize>::new();
    let sid = p
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut parent_id: Option<String> = None;
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if parent_id.is_none() && v.get("isSidechain").and_then(|b| b.as_bool()) == Some(true) {
            if let Some(pid) = v
                .get("parentSessionId")
                .or_else(|| v.get("parentUuid"))
                .and_then(|s| s.as_str())
                .filter(|s| !s.trim().is_empty())
            {
                parent_id = Some(pid.to_string());
            }
        }
        if v.get("type").and_then(|s| s.as_str()) != Some("assistant") {
            continue;
        }
        let Some(usage) = v.pointer("/message/usage") else {
            continue;
        };
        let Some((date, timestamp_ms)) = v
            .get("timestamp")
            .and_then(|s| s.as_str())
            .and_then(event_time)
        else {
            continue;
        };
        let uncached_in = usage
            .get("input_tokens")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let out_tok = usage
            .get("output_tokens")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let cache_r = usage
            .get("cache_read_input_tokens")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let cache_w = usage
            .get("cache_creation_input_tokens")
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let total_in = uncached_in + cache_r;
        let model = v
            .pointer("/message/model")
            .and_then(|s| s.as_str())
            .unwrap_or("claude-code")
            .to_string();
        let has_think = v
            .pointer("/message/content")
            .and_then(|c| c.as_array())
            .map(|arr| {
                arr.iter()
                    .any(|b| b.get("type").and_then(|s| s.as_str()) == Some("thinking"))
            })
            .unwrap_or(false);
        let effort = infer_effort(&model, None, has_think);
        let api_usd = estimate_api_cost_usd(&model, total_in, out_tok, cache_r, cache_w);
        let event = RawEvent {
            date,
            timestamp_ms,
            provider: "claude-code".into(),
            session_id: sid.clone(),
            parent_id: parent_id.clone(),
            model,
            effort,
            input_tokens: total_in,
            output_tokens: out_tok,
            cache_read_tokens: cache_r,
            api_usd,
            tok_per_sec: None,
        };
        if let Some(id) = v.pointer("/message/id").and_then(Value::as_str) {
            if let Some(&pos) = message_positions.get(id) {
                out[pos] = event;
                continue;
            }
            message_positions.insert(id.to_owned(), out.len());
        }
        out.push(event);
    }
}

fn collect_gemini_cli_events(p: &Path, out: &mut Vec<RawEvent>) {
    let Ok(raw) = fs::read_to_string(p) else {
        return;
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let sid = val
        .get("sessionId")
        .and_then(|s| s.as_str())
        .map(String::from)
        .unwrap_or_else(|| {
            p.file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default()
        });
    let Some(msgs) = val.get("messages").and_then(|m| m.as_array()) else {
        return;
    };
    for m in msgs {
        if m.get("type").and_then(|s| s.as_str()) != Some("gemini") {
            continue;
        }
        let Some((date, timestamp_ms)) = m
            .get("timestamp")
            .and_then(|s| s.as_str())
            .and_then(event_time)
        else {
            continue;
        };
        let model = m
            .get("model")
            .and_then(|s| s.as_str())
            .unwrap_or("gemini-cli")
            .to_string();
        let toks = m.get("tokens");
        let in_tok = toks
            .and_then(|t| t.get("input"))
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let out_tok = toks
            .and_then(|t| t.get("output"))
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let cache_r = toks
            .and_then(|t| t.get("cached"))
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let thoughts = toks
            .and_then(|t| t.get("thoughts"))
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let effort = infer_effort(&model, None, thoughts > 0);
        let api_usd = estimate_api_cost_usd(&model, in_tok, out_tok + thoughts, cache_r, 0);
        out.push(RawEvent {
            date,
            timestamp_ms,
            provider: "gemini-cli".into(),
            session_id: sid.clone(),
            parent_id: None,
            model,
            effort,
            input_tokens: in_tok,
            output_tokens: out_tok,
            cache_read_tokens: cache_r,
            api_usd,
            tok_per_sec: None,
        });
    }
}

fn antigravity_session_id(path: &Path) -> Option<String> {
    path.ancestors()
        .nth(3)?
        .file_name()
        .map(|id| id.to_string_lossy().into_owned())
}

pub(crate) fn history_paths(provider: &str, home: &Path) -> Vec<PathBuf> {
    if provider == "opencode" {
        let db = home.join("opencode.db");
        return db.is_file().then_some(db).into_iter().collect();
    }
    if provider == "antigravity" {
        return fs::read_dir(home.join("brain"))
            .into_iter()
            .flatten()
            .flatten()
            .map(|dir| crate::harnesses::antigravity_transcript(&dir.path()))
            .filter(|path| path.is_file())
            .collect();
    }
    let (roots, depth, extension) = match provider {
        "codex" => (
            vec![home.join("sessions"), home.join("archived_sessions")],
            6,
            "jsonl",
        ),
        "dsh" => (vec![home.join("sessions")], 4, "jsonl"),
        "claude-code" => (vec![home.join("projects")], 4, "jsonl"),
        "gemini-cli" => (vec![home.to_owned()], 3, "json"),
        _ => return Vec::new(),
    };
    roots
        .into_iter()
        .flat_map(|dir| WalkDir::new(dir).max_depth(depth).into_iter().flatten())
        .filter(|entry| {
            entry.file_type().is_file()
                && (entry.path().extension().and_then(|e| e.to_str()) == Some(extension) || provider == "dsh" || provider=="codex" && crate::codex_log::accepts(entry.path()))
                && (provider != "dsh" || matches!(entry.file_name().to_str(), Some("session.v4.jsonl" | "session.v4.jsonl.zstd")))
                && (provider != "gemini-cli"
                    || entry
                        .path()
                        .parent()
                        .and_then(Path::file_name)
                        .is_some_and(|name| name == "chats"))
        })
        .map(|entry| entry.into_path())
        .collect()
}

type FileStamp = (u64, SystemTime);

fn file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = fs::metadata(path).ok()?;
    Some((meta.len(), meta.modified().ok()?))
}

struct CachedHistoryFile {
    stamp: (FileStamp, Option<FileStamp>),
    events: Arc<Vec<RawEvent>>,
}

// Cache usage metadata only. A changed log is reparsed and replaces its previous contribution.
#[derive(Default)]
pub struct HistoryFileCache {
    providers: HashMap<&'static str, HashMap<PathBuf, CachedHistoryFile>>,
}
type HistorySources = Vec<(PathBuf, Arc<Vec<RawEvent>>)>;

fn historical_sources(
    home_for: &impl Fn(&str) -> PathBuf,
    filter: &str,
    cache: &mut HistoryFileCache,
) -> HistorySources {
    let mut sources = Vec::new();
    let mut ag_ids = HashSet::new();
    for provider in [
        "antigravity",
        "dsh",
        "opencode",
        "codex",
        "claude-code",
        "gemini-cli",
    ] {
        if filter != "all"
            && filter != provider
            && !(provider == "antigravity" && filter == "gemini-cli")
        {
            continue;
        }
        let paths = history_paths(provider, &home_for(provider));
        if provider == "antigravity" {
            ag_ids.extend(paths.iter().filter_map(|p| antigravity_session_id(p)));
            if filter == "gemini-cli" {
                continue;
            }
        }
        let files = cache.providers.entry(provider).or_default();
        let mut previous = std::mem::take(files);
        for path in paths {
            let Some(meta) = file_stamp(&path) else {
                continue;
            };
            let wal_path = (provider == "opencode").then(|| path.with_extension("db-wal"));
            let stamp = (meta, wal_path.as_deref().and_then(file_stamp));
            let cached = previous.remove(&path).filter(|c| c.stamp == stamp);
            let entry = cached.unwrap_or_else(|| {
                let mut events = Vec::new();
                match provider {
                    "antigravity" => collect_antigravity_events(&path, &mut events),
                    "opencode" => collect_opencode_events(&path, &mut events),
                    "dsh" => collect_dsh_events(&path, &mut events),
                    "codex" => collect_codex_events(&path, &mut events),
                    "claude-code" => collect_claude_code_events(&path, &mut events),
                    "gemini-cli" => collect_gemini_cli_events(&path, &mut events),
                    _ => unreachable!(),
                }
                CachedHistoryFile {
                    stamp,
                    events: Arc::new(events),
                }
            });
            if provider != "gemini-cli"
                || !entry
                    .events
                    .first()
                    .is_some_and(|e| ag_ids.contains(&e.session_id))
            {
                sources.push((path.clone(), Arc::clone(&entry.events)));
            }
            // Retry transient SQLite snapshot failures on the next history request.
            if provider != "opencode" || !entry.events.is_empty() {
                files.insert(path, entry);
            }
        }
    }
    sources
}

pub fn build_usage_history(
    custom_homes: &HashMap<String, String>,
    range_key: &str,
    provider_filter: &str,
    sessions: &[crate::telemetry::SessionTelemetrySummary],
    cache: &mut HistoryFileCache,
) -> UsageHistoryReport {
    let home_for = |id: &str| {
        custom_homes
            .get(id)
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| default_home_for(id))
    };

    let sources = historical_sources(&home_for, provider_filter, cache);
    let events = || sources.iter().flat_map(|(_, records)| records.iter());
    let today = Local::now().date_naive();
    let (start_date, end_date) = match range_key {
        "today" => (today, today),
        "yesterday" => (
            today - ChronoDuration::days(1),
            today - ChronoDuration::days(1),
        ),
        "7d" => (today - ChronoDuration::days(6), today),
        "90d" => (today - ChronoDuration::days(89), today),
        "year" => (
            NaiveDate::from_ymd_opt(today.year(), 1, 1).unwrap_or(today),
            today,
        ),
        "all" => {
            let min_d = events()
                .map(|e| e.date)
                .min()
                .unwrap_or(today - ChronoDuration::days(29));
            (min_d, today)
        }
        _ => (today - ChronoDuration::days(29), today), // default 30d
    };
    let day_count = ((end_date - start_date).num_days().max(0) + 1) as usize;
    let prev_end = start_date - ChronoDuration::days(1);
    let prev_start = prev_end - ChronoDuration::days((day_count as i64 - 1).max(0));

    let mut today_out = 0u64;
    let mut today_in = 0u64;
    let mut prev_out = 0u64;
    let mut prev_speed_sum = 0.0f64;
    let mut prev_speed_cnt = 0usize;

    #[derive(Default)]
    struct DayAcc {
        out: u64,
        inp: u64,
        cache: u64,
        reqs: usize,
        unpriced: usize,
        usd: f64,
        speed_sum: f64,
        speed_cnt: usize,
        speed_peak: f64,
        by_prov: BTreeMap<String, (u64, u64, u64, usize, f64)>,
        by_model: BTreeMap<String, (usize, u64, f64, usize, f64, bool)>,
    }

    let mut days_map: BTreeMap<NaiveDate, DayAcc> = BTreeMap::new();
    // Pre-populate continuous calendar range (up to 120 buckets for readability)
    if day_count <= 120 {
        for offset in 0..day_count {
            let d = start_date + ChronoDuration::days(offset as i64);
            days_map.insert(d, DayAcc::default());
        }
    }

    let mut effort_map: HashMap<String, (usize, u64, f64, usize)> = HashMap::new();
    let mut model_map: BTreeMap<
        String,
        (HashSet<String>, usize, u64, u64, u64, f64, usize, f64, bool),
    > = BTreeMap::new();

    let mut agent_totals: HashMap<(&str, &str), AgentTreeItem> = HashMap::new();
    for (path, ev) in sources
        .iter()
        .flat_map(|(path, records)| records.iter().map(move |ev| (path, ev)))
    {
        if ev.date == today {
            today_out += ev.output_tokens;
            today_in += ev.input_tokens;
        }
        if ev.date >= prev_start && ev.date <= prev_end {
            prev_out += ev.output_tokens;
            if let Some(s) = ev.tok_per_sec {
                prev_speed_sum += s;
                prev_speed_cnt += 1;
            }
        }
        if ev.date < start_date || ev.date > end_date {
            continue;
        }
        let agent = agent_totals
            .entry((&ev.provider, &ev.session_id))
            .or_insert_with(|| AgentTreeItem {
                provider: ev.provider.clone(),
                session_id: ev.session_id.clone(),
                parent_id: ev.parent_id.clone(),
                title: ev.session_id.clone(),
                project_title: String::new(),
                session_path: path.to_string_lossy().into_owned(),
                model: None,
                effort: String::new(),
                is_subagent: ev.parent_id.is_some(),
                active: false,
                perf_score: None,
                live_tok_per_sec: None,
                output_tokens: 0,
                input_tokens: 0,
                updated_ms: i64::MIN,
            });
        if agent.parent_id.is_none() && ev.parent_id.is_some() {
            agent.parent_id = ev.parent_id.clone();
            agent.is_subagent = true;
        }
        agent.output_tokens += ev.output_tokens;
        agent.input_tokens += ev.input_tokens;
        if ev.timestamp_ms >= agent.updated_ms {
            agent.updated_ms = ev.timestamp_ms;
            agent.model = Some(ev.model.clone());
            agent.effort.clone_from(&ev.effort);
        }
        let d_acc = days_map.entry(ev.date).or_default();
        d_acc.out += ev.output_tokens;
        d_acc.inp += ev.input_tokens;
        d_acc.cache += ev.cache_read_tokens;
        d_acc.reqs += 1;
        if let Some(c) = ev.api_usd {
            d_acc.usd += c;
        } else {
            d_acc.unpriced += 1;
        }
        if let Some(s) = ev.tok_per_sec {
            d_acc.speed_sum += s;
            d_acc.speed_cnt += 1;
            if s > d_acc.speed_peak {
                d_acc.speed_peak = s;
            }
        }
        let p_slot = d_acc.by_prov.entry(ev.provider.clone()).or_default();
        p_slot.0 += ev.output_tokens;
        p_slot.1 += ev.input_tokens;
        p_slot.2 += ev.cache_read_tokens;
        p_slot.3 += 1;
        p_slot.4 += ev.api_usd.unwrap_or(0.0);

        let m_slot = d_acc.by_model.entry(ev.model.clone()).or_default();
        m_slot.0 += 1;
        m_slot.1 += ev.output_tokens;
        if let Some(s) = ev.tok_per_sec {
            m_slot.2 += s;
            m_slot.3 += 1;
        }
        if let Some(c) = ev.api_usd {
            m_slot.4 += c;
            m_slot.5 = true;
        }

        let eff = effort_map.entry(ev.effort.clone()).or_default();
        eff.0 += 1;
        eff.1 += ev.output_tokens;
        if let Some(s) = ev.tok_per_sec {
            eff.2 += s;
            eff.3 += 1;
        }

        let gm = model_map.entry(ev.model.clone()).or_default();
        gm.0.insert(ev.provider.clone());
        gm.1 += 1;
        gm.2 += ev.output_tokens;
        gm.3 += ev.input_tokens;
        gm.4 += ev.cache_read_tokens;
        if let Some(s) = ev.tok_per_sec {
            gm.5 += s;
            gm.6 += 1;
        }
        if let Some(c) = ev.api_usd {
            gm.7 += c;
            gm.8 = true;
        }
    }

    let mut total_out = 0u64;
    let mut total_in = 0u64;
    let mut total_cache = 0u64;
    let mut total_reqs = 0usize;
    let mut unpriced_reqs = 0usize;
    let mut total_usd = 0.0f64;
    let mut active_days = 0usize;
    let mut peak_in = 0u64;
    let mut peak_day: Option<String> = None;
    let mut speed_sum = 0.0f64;
    let mut speed_cnt = 0usize;

    let mut daily = Vec::with_capacity(days_map.len());
    for (date, acc) in days_map {
        total_out += acc.out;
        total_in += acc.inp;
        total_cache += acc.cache;
        total_reqs += acc.reqs;
        unpriced_reqs += acc.unpriced;
        total_usd += acc.usd;
        if acc.reqs > 0 {
            active_days += 1;
        }
        if acc.inp > peak_in {
            peak_in = acc.inp;
            peak_day = Some(format!("{}/{}", date.month(), date.day()));
        }
        speed_sum += acc.speed_sum;
        speed_cnt += acc.speed_cnt;

        let by_provider: Vec<DailyProviderSlice> = acc
            .by_prov
            .into_iter()
            .map(|(provider, (o, i, c, r, u))| DailyProviderSlice {
                provider,
                output_tokens: o,
                input_tokens: i,
                cache_read_tokens: c,
                requests: r,
                api_estimated_usd: (u * 100.0).round() / 100.0,
            })
            .collect();

        let mut top_models: Vec<DailyModelSlice> = acc
            .by_model
            .into_iter()
            .map(
                |(model, (reqs, out_t, s_sum, s_cnt, usd, has_price))| DailyModelSlice {
                    model,
                    requests: reqs,
                    output_tokens: out_t,
                    share_pct: if acc.out > 0 {
                        ((out_t as f64 / acc.out as f64) * 1000.0).round() / 10.0
                    } else {
                        0.0
                    },
                    avg_tok_per_sec: if s_cnt > 0 {
                        Some(((s_sum / s_cnt as f64) * 10.0).round() / 10.0)
                    } else {
                        None
                    },
                    api_estimated_usd: if has_price {
                        Some((usd * 100.0).round() / 100.0)
                    } else {
                        None
                    },
                },
            )
            .collect();
        top_models.sort_by(|a, b| b.output_tokens.cmp(&a.output_tokens));
        top_models.truncate(4);

        daily.push(DailyHistoryPoint {
            date: date.format("%Y-%m-%d").to_string(),
            label: format!("{}/{}", date.month(), date.day()),
            weekday: weekday_zh(date),
            output_tokens: acc.out,
            input_tokens: acc.inp,
            cache_read_tokens: acc.cache,
            requests: acc.reqs,
            unpriced_requests: acc.unpriced,
            api_estimated_usd: (acc.usd * 100.0).round() / 100.0,
            avg_tok_per_sec: if acc.speed_cnt > 0 {
                Some(((acc.speed_sum / acc.speed_cnt as f64) * 10.0).round() / 10.0)
            } else {
                None
            },
            peak_tok_per_sec: if acc.speed_peak > 0.0 {
                Some((acc.speed_peak * 10.0).round() / 10.0)
            } else {
                None
            },
            by_provider,
            top_models,
        });
    }

    let effort_order = [
        ("ultra", "ultra"),
        ("max", "max"),
        ("xhigh", "xhigh"),
        ("high", "high"),
        ("medium", "medium"),
        ("low", "low"),
        ("unrecorded", "未记录"),
    ];
    let efforts: Vec<EffortBreakdownRow> = effort_order
        .into_iter()
        .map(|(level, label)| {
            let (reqs, out_t, s_sum, s_cnt) = effort_map.get(level).copied().unwrap_or_default();
            EffortBreakdownRow {
                level: level.into(),
                label: label.into(),
                share_pct: if total_reqs > 0 {
                    ((reqs as f64 / total_reqs as f64) * 1000.0).round() / 10.0
                } else {
                    0.0
                },
                requests: reqs,
                output_tokens: out_t,
                avg_tok_per_sec: if s_cnt > 0 {
                    Some(((s_sum / s_cnt as f64) * 10.0).round() / 10.0)
                } else {
                    None
                },
            }
        })
        .collect();

    let mut models: Vec<ModelBreakdownRow> = model_map
        .into_iter()
        .map(
            |(model, (provs, reqs, out_t, in_t, cache_t, s_sum, s_cnt, usd, priced))| {
                let mut providers: Vec<String> = provs.into_iter().collect();
                providers.sort();
                ModelBreakdownRow {
                    model,
                    providers,
                    requests: reqs,
                    output_tokens: out_t,
                    input_tokens: in_t,
                    cache_read_tokens: cache_t,
                    avg_tok_per_sec: if s_cnt > 0 {
                        Some(((s_sum / s_cnt as f64) * 10.0).round() / 10.0)
                    } else {
                        None
                    },
                    api_estimated_usd: if priced {
                        Some((usd * 100.0).round() / 100.0)
                    } else {
                        None
                    },
                }
            },
        )
        .collect();
    models.sort_by(|a, b| b.output_tokens.cmp(&a.output_tokens));

    let avg_speed = if speed_cnt > 0 {
        Some(((speed_sum / speed_cnt as f64) * 10.0).round() / 10.0)
    } else {
        None
    };
    let output_delta = if prev_out > 0 {
        Some((((total_out as f64 - prev_out as f64) / prev_out as f64) * 1000.0).round() / 10.0)
    } else {
        None
    };
    let speed_delta = match (avg_speed, prev_speed_cnt > 0) {
        (Some(cur), true) => {
            let prev = prev_speed_sum / prev_speed_cnt as f64;
            if prev > 0.0 {
                Some((((cur - prev) / prev) * 1000.0).round() / 10.0)
            } else {
                None
            }
        }
        _ => None,
    };

    // Logs supply the rows even before the first dashboard snapshot has completed.
    let mut agents: Vec<_> = agent_totals.into_values().collect();
    agents.sort_unstable_by(|a, b| {
        b.updated_ms
            .cmp(&a.updated_ms)
            .then_with(|| a.provider.cmp(&b.provider))
            .then_with(|| a.session_id.cmp(&b.session_id))
    });
    agents.truncate(20);
    for agent in &mut agents {
        if let Some(s) = sessions
            .iter()
            .find(|s| s.provider == agent.provider && s.session_id == agent.session_id)
        {
            agent.title.clone_from(&s.title);
            agent.project_title.clone_from(&s.project_title);
            agent.active = s.active_recently;
            if agent.parent_id.is_none() && s.parent_id.is_some() {
                agent.parent_id.clone_from(&s.parent_id);
                agent.is_subagent = true;
            }
            if let Some(speed) = s.avg_tok_per_sec.filter(|_| s.model_calls > 0) {
                let cache_ratio = if s.input_tokens == 0 {
                    0.0
                } else {
                    s.cache_read_tokens as f64 / s.input_tokens as f64
                };
                let tool_ok = if s.tool_call_count == 0 {
                    1.0
                } else {
                    1.0 - s.tool_error_count as f64 / s.tool_call_count as f64
                };
                agent.perf_score = Some(
                    ((speed.min(120.0) / 120.0 * 350.0 + cache_ratio * 350.0 + tool_ok * 300.0)
                        .round() as u32)
                        .clamp(100, 999),
                );
            }
        }
    }

    UsageHistoryReport {
        range_key: range_key.to_string(),
        start_date: start_date.format("%Y/%m/%d").to_string(),
        end_date: end_date.format("%Y/%m/%d").to_string(),
        day_count,
        provider_filter: provider_filter.to_string(),
        total_output_tokens: total_out,
        total_input_tokens: total_in,
        total_cache_read_tokens: total_cache,
        total_requests: total_reqs,
        active_days,
        peak_input_day: peak_day,
        avg_tok_per_sec: avg_speed,
        speed_provenance: if avg_speed.is_some() {
            MetricProvenance::Estimated
        } else {
            MetricProvenance::Unavailable
        },
        total_api_estimated_usd: (total_usd * 100.0).round() / 100.0,
        daily_avg_usd: if active_days > 0 {
            ((total_usd / active_days as f64) * 100.0).round() / 100.0
        } else {
            0.0
        },
        unpriced_requests: unpriced_reqs,
        output_delta_pct: output_delta,
        speed_delta_pct: speed_delta,
        today_output_tokens: today_out,
        today_input_tokens: today_in,
        daily,
        efforts,
        models,
        agents,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn effort_inference_matches_model_tiers() {
        assert_eq!(infer_effort("gemini-4-neon-xhigh", None, false), "xhigh");
        assert_eq!(infer_effort("gpt-6.2-astra", Some("ultra"), false), "ultra");
        assert_eq!(infer_effort("gemini-2.5-flash", None, false), "low");
        assert_eq!(infer_effort("unknown-custom", None, false), "unrecorded");
    }

    #[test]
    fn histories_include_archives_and_more_than_sixty_codex_rollouts() {
        let root =
            std::env::temp_dir().join(format!("prism-codex-range-{}", crate::telemetry::now_ms()));
        let current = root.join("sessions/2026/01/01");
        let archived = root.join("archived_sessions");
        fs::create_dir_all(&current).unwrap();
        fs::create_dir_all(&archived).unwrap();
        let stamp = Utc::now().to_rfc3339();
        let text =
            serde_json::json!({"type":"response_item", "payload":{"content":"x".repeat(16384)}});
        let record = serde_json::json!({
            "type":"event_msg","timestamp":stamp,
            "payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":20},"last_token_usage":{"input_tokens":12,"output_tokens":8}}}
        });
        let contents = format!("{text}\n{record}\n");
        for n in 0..65 {
            let dir = if n == 64 { &archived } else { &current };
            fs::write(dir.join(format!("rollout-{n}.jsonl")), &contents).unwrap();
        }
        let homes = HashMap::from([("codex".to_owned(), root.to_string_lossy().into_owned())]);
        let start = std::time::Instant::now();
        let mut cache = HistoryFileCache::default();
        let cold = build_usage_history(&homes, "today", "codex", &[], &mut cache);
        let cold_time = start.elapsed();
        let start = std::time::Instant::now();
        let warm = build_usage_history(&homes, "7d", "codex", &[], &mut cache);
        eprintln!(
            "65 synthetic rollouts, {} bytes: cold {cold_time:?}, cached {:?}",
            65 * contents.len(),
            start.elapsed()
        );
        assert_eq!(cold.total_requests, 65);
        assert_eq!(warm.total_output_tokens, 65 * 8);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn unchanged_history_is_reused_and_rewrites_replace_previous_usage() {
        let dir =
            std::env::temp_dir().join(format!("prism-history-{}", crate::telemetry::now_ms()));
        let project = dir.join("projects/test");
        fs::create_dir_all(&project).unwrap();
        let path = project.join("session.jsonl");
        let stamp = Utc::now().to_rfc3339();
        let message = |out: u64| {
            serde_json::json!({
                "type": "assistant", "timestamp": stamp,
                "message": {"id":"reply", "model":"claude-sonnet", "usage":{"input_tokens":12, "output_tokens":out}}
            })
        };
        fs::write(&path, format!("{}\n{}", message(2), message(8))).unwrap();
        let homes = HashMap::from([("claude-code".to_owned(), dir.to_string_lossy().into_owned())]);
        let provider = "claude-code";
        let mut cache = HistoryFileCache::default();
        let cold = build_usage_history(&homes, "today", provider, &[], &mut cache);
        assert_eq!((cold.total_requests, cold.total_output_tokens), (1, 8));
        assert_eq!(cold.agents[0].session_id, "session");
        assert_eq!(cold.agents[0].output_tokens, 8);
        let mut source = || {
            historical_sources(&|_| dir.clone(), provider, &mut cache)
                .pop()
                .unwrap()
                .1
        };
        let first = source();
        assert!(Arc::ptr_eq(&first, &source()));
        fs::write(&path, message(123).to_string()).unwrap();
        assert!(!Arc::ptr_eq(&first, &source()));
        let updated = build_usage_history(&homes, "7d", provider, &[], &mut cache);
        assert_eq!(
            (updated.total_requests, updated.total_output_tokens),
            (1, 123)
        );
        fs::remove_file(&path).unwrap();
        assert_eq!(
            build_usage_history(&homes, "today", provider, &[], &mut cache).total_requests,
            0
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn codex_subagent_parent_id_is_extracted_honestly() {
        let root =
            std::env::temp_dir().join(format!("prism-parent-test-{}", crate::telemetry::now_ms()));
        let dir = root.join("sessions/2026/12/03");
        fs::create_dir_all(&dir).unwrap();
        let stamp = Utc::now().to_rfc3339();
        let parent_meta = serde_json::json!({
            "type": "session_meta",
            "timestamp": stamp,
            "payload": { "id": "parent-thread", "cwd": "E:/proj" }
        });
        let child_meta = serde_json::json!({
            "type": "session_meta",
            "timestamp": stamp,
            "payload": {
                "id": "child-thread",
                "cwd": "E:/proj",
                "source": { "subagent": { "thread_spawn": { "parent_thread_id": "parent-thread" } } }
            }
        });
        let usage = serde_json::json!({
            "type": "event_msg",
            "timestamp": stamp,
            "payload": {
                "type": "token_count",
                "info": {
                    "total_token_usage": { "total_tokens": 30 },
                    "last_token_usage": { "input_tokens": 20, "output_tokens": 10 }
                }
            }
        });
        fs::write(dir.join("parent.jsonl"), format!("{parent_meta}\n{usage}\n")).unwrap();
        fs::write(dir.join("child.jsonl"), format!("{child_meta}\n{usage}\n")).unwrap();
        let homes = HashMap::from([("codex".to_owned(), root.to_string_lossy().into_owned())]);
        let mut cache = HistoryFileCache::default();
        let report = build_usage_history(&homes, "today", "codex", &[], &mut cache);
        let parent = report.agents.iter().find(|a| a.session_id == "parent-thread").unwrap();
        let child = report.agents.iter().find(|a| a.session_id == "child-thread").unwrap();
        assert_eq!(parent.parent_id, None);
        assert!(!parent.is_subagent);
        assert_eq!(child.parent_id.as_deref(), Some("parent-thread"));
        assert!(child.is_subagent);
        fs::remove_dir_all(root).unwrap();
    }
}
