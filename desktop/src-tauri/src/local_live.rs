use crate::harnesses::default_home_for;
use crate::history::history_paths;
use crate::telemetry::{now_ms, LiveSpeedState, MetricProvenance};
use notify::{RecursiveMode, Watcher};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant, SystemTime};

const SOURCES: [&str; 5] = ["codex", "antigravity", "dsh", "claude-code", "gemini-cli"];
const MAX_CHUNK: u64 = 4 * 1024 * 1024;

#[derive(Default)]
struct Turn {
    id: Option<String>,
    model: Option<String>,
    start: Option<i64>,
    usage: crate::codex_log::Usage,
    turn_tokens: u64,
    previous_rate: Option<f64>,
    latest: Option<LiveSpeedState>,
}

impl Turn {
    fn record(&mut self, provider: &str, v: &Value) {
        let kind = v["type"].as_str().unwrap_or("");
        let p = &v["payload"];
        let at = v["time"].as_i64().or_else(|| {
            v["timestamp"]
                .as_str()
                .or_else(|| v["created_at"].as_str())
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                .map(|t| t.timestamp_millis())
        });
        if let Some(id) = v["sessionId"]
            .as_str()
            .or_else(|| (kind == "session_meta").then(|| p["id"].as_str()).flatten())
            .or_else(|| (kind == "session").then(|| v["id"].as_str()).flatten())
        {
            self.id = Some(id.into());
        }
        if let Some(model) = v["model"]
            .as_str()
            .or_else(|| v.pointer("/message/model")?.as_str())
            .or_else(|| p["model"].as_str())
            .or_else(|| v.pointer("/data/message/source/model")?.as_str())
        {
            if self.model.as_deref() != Some(model) {
                self.previous_rate = None;
            }
            self.model = Some(model.into());
        }
        let Some(at) = at else { return };
        let subtype = p["type"].as_str().unwrap_or("");
        let start = match provider {
            "codex" => kind == "event_msg" && subtype == "task_started",
            "dsh" => kind == "step/start",
            "claude-code" | "gemini-cli" => kind == "user",
            "antigravity" => matches!(kind, "USER_INPUT" | "SYSTEM_MESSAGE" | "GENERIC"),
            _ => false,
        };
        if start {
            self.start = Some(at);
            self.turn_tokens = 0;
            let mut sample = self.sample(provider, at, self.previous_rate, None, false);
            sample.note = if self.previous_rate.is_some() {
                "本回合进行中 · 以上次有计时的回合估算"
            } else {
                "等待首个可计算速率的输出记录"
            }
            .into();
            self.latest = Some(sample);
            return;
        }
        let count = match (provider, kind) {
            ("codex", "token_usage_record" | "event_msg")
                if kind == "token_usage_record" || subtype == "token_count" =>
            {
                if let Some(delta) = self
                    .usage
                    .event(v, self.id.as_deref())
                    .and_then(|u| u["output_tokens"].as_u64())
                {
                    self.turn_tokens = self.turn_tokens.saturating_add(delta);
                    if let Some(ms) = self
                        .start
                        .and_then(|s| at.checked_sub(s))
                        .filter(|d| *d > 0 && delta > 0)
                    {
                        let rate = self.turn_tokens as f64 * 1000.0 / ms as f64;
                        self.latest = Some(self.sample(provider, at, Some(rate), None, false));
                    }
                }
                return;
            }
            ("codex", "event_msg") if subtype == "task_complete" => Some(self.turn_tokens),
            ("claude-code", "assistant") => v
                .pointer("/message/usage/output_tokens")
                .and_then(Value::as_u64),
            ("antigravity", "PLANNER_RESPONSE") => v["output_tokens"].as_u64(),
            ("gemini-cli", "gemini") => v.pointer("/tokens/output").and_then(Value::as_u64),
            ("dsh", "assistant/message") => v
                .pointer("/data/usage/outputTokens")
                .and_then(Value::as_u64),
            _ => return,
        };
        let elapsed = p["duration_ms"]
            .as_i64()
            .or_else(|| self.start.map(|t| at - t));
        let rate = count
            .zip(elapsed)
            .filter(|(n, d)| *d > 0 && *n > 0)
            .map(|(n, d)| n as f64 * 1000.0 / d as f64);
        if rate.is_some() {
            self.previous_rate = rate;
        }
        self.latest = Some(self.sample(
            provider,
            at,
            rate,
            p["time_to_first_token_ms"].as_u64(),
            provider == "codex" && p["duration_ms"].is_u64() || provider == "dsh",
        ));
        self.start = None;
    }

    fn sample(
        &self,
        provider: &str,
        at: i64,
        rate: Option<f64>,
        ttft: Option<u64>,
        measured: bool,
    ) -> LiveSpeedState {
        LiveSpeedState {
            active: true,
            provider: provider.into(),
            session_id: self.id.clone(),
            model: self.model.clone(),
            updated_at_ms: at,
            output_tok_per_sec: rate,
            ttft_ms: ttft,
            ttft_provenance: if ttft.is_some() {
                MetricProvenance::Measured
            } else {
                MetricProvenance::Unavailable
            },
            speed_provenance: match (rate, measured) {
                (None, _) => MetricProvenance::Unavailable,
                (Some(_), true) => MetricProvenance::Measured,
                _ => MetricProvenance::Estimated,
            },
            note: if measured {
                "本地日志 · 回合平均输出速度"
            } else {
                "本地日志 · 根据会话时间估算"
            }
            .into(),
            ..Default::default()
        }
    }
}

#[derive(Default)]
struct Cursor {
    stamp: Option<(SystemTime, u64)>,
    offset: u64,
    turn: Turn,
    skip_line: bool,
    pending_frame: Vec<u8>,
}

impl Cursor {
    fn refresh(&mut self, source: &str, path: &Path) -> Option<()> {
        let meta = fs::metadata(path).ok()?;
        let stamp = (meta.modified().ok()?, meta.len());
        if self.stamp == Some(stamp) {
            return None;
        }
        let mut file = File::open(path).ok()?;
        if (source == "dsh" && path.extension().is_some_and(|e| e == "zstd"))
            || (source == "codex" && path.extension().is_some_and(|e| e == "zst"))
        {
            if self.stamp.is_some_and(|(_, len)| stamp.1 <= len) {
                self.offset = 0;
                self.turn = Turn::default();
                self.pending_frame.clear();
            }
            // The next write retries any incomplete frame at the last committed offset.
            let _ = crate::dsh_log::read_appended(
                file,
                &mut self.offset,
                &mut self.pending_frame,
                |v| self.turn.record(source, v),
            );
        } else if source == "gemini-cli" {
            if meta.len() > MAX_CHUNK * 8 {
                return None;
            }
            let snapshot: Value = serde_json::from_reader(file.take(MAX_CHUNK * 8)).ok()?;
            self.turn = Turn {
                id: snapshot["sessionId"].as_str().map(String::from),
                ..Default::default()
            };
            for v in snapshot["messages"].as_array()? {
                self.turn.record(source, v);
            }
        } else {
            if self.stamp.is_some_and(|(_, len)| stamp.1 <= len) {
                self.offset = 0;
                self.turn = Turn::default();
                self.skip_line = false;
            }
            if stamp.1.saturating_sub(self.offset) > MAX_CHUNK {
                self.offset = stamp.1 - MAX_CHUNK;
                self.turn = Turn::default();
                self.skip_line = true;
            }
            file.seek(SeekFrom::Start(self.offset)).ok()?;
            let mut bytes = Vec::new();
            file.take(MAX_CHUNK).read_to_end(&mut bytes).ok()?;
            for line in bytes.split_inclusive(|&c| c == b'\n') {
                if line.last() != Some(&b'\n') {
                    break;
                }
                self.offset += line.len() as u64;
                if std::mem::take(&mut self.skip_line) {
                    continue;
                }
                if let Ok(value) = serde_json::from_slice::<Value>(line) {
                    if source == "dsh" {
                        crate::dsh_log::visit_record(&value, &mut |v| self.turn.record(source, v));
                    } else {
                        self.turn.record(source, &value);
                    }
                }
            }
        }
        if source == "antigravity" {
            let id = path.ancestors().nth(3)?.file_name()?.to_str()?.to_owned();
            self.turn.id = Some(id.clone());
            if let Some(last) = self.turn.latest.as_mut() {
                last.session_id = Some(id);
            }
        }
        self.stamp = Some(stamp);
        Some(())
    }
}

pub fn spawn(
    stop: Arc<AtomicBool>,
    homes: HashMap<String, String>,
    publish: impl Fn(LiveSpeedState) + Send + 'static,
) {
    std::thread::spawn(move || {
        monitor(
            &stop,
            |id| {
                homes
                    .get(id)
                    .map(PathBuf::from)
                    .unwrap_or_else(|| default_home_for(id))
            },
            publish,
        )
    });
}
fn monitor(
    stop: &AtomicBool,
    home_for: impl Fn(&str) -> PathBuf,
    publish: impl Fn(LiveSpeedState),
) {
    let mut files: HashMap<(&str, PathBuf), Cursor> = HashMap::new();
    let roots = SOURCES.map(|source| {
        let home = home_for(source);
        let root = match source {
            "codex" | "dsh" => home.join("sessions"),
            "antigravity" => home.join("brain"),
            "claude-code" => home.join("projects"),
            _ => home.clone(),
        };
        (source, home, root)
    });
    let (tx, rx) = std::sync::mpsc::sync_channel(2048);
    let overflow = Arc::new(AtomicBool::new(false));
    let reset = overflow.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(event) = event {
            if event.need_rescan() {
                reset.store(true, Ordering::Relaxed);
            }
            if matches!(
                event.kind,
                notify::EventKind::Create(_) | notify::EventKind::Modify(_)
            ) {
                for path in event.paths {
                    if tx.try_send(path).is_err() {
                        reset.store(true, Ordering::Relaxed);
                    }
                }
            }
        } else {
            reset.store(true, Ordering::Relaxed);
        }
    })
    .ok();
    let mut watched = HashSet::new();
    let mut last_pruned = Instant::now();
    let mut scanned = None;
    let db = home_for("opencode").join("opencode.db");
    let wal = db.with_extension("db-wal");
    let mut db_stamp = (None, None);
    let mut db_sample: Option<LiveSpeedState> = None;
    let mut shown: Option<LiveSpeedState> = None;
    let mut last_emit = Instant::now();
    while !stop.load(Ordering::SeqCst) {
        let overflowed = overflow.swap(false, Ordering::Relaxed);
        if scanned.is_none_or(|at: Instant| at.elapsed() >= Duration::from_secs(10)) || overflowed {
            let recover = scanned.is_none() || overflowed;
            for (source, home, root) in &roots {
                if !root.is_dir() {
                    watched.remove(source);
                    continue;
                }
                if !watched.contains(source) || recover {
                    if !watched.contains(source)
                        && watcher
                            .as_mut()
                            .is_some_and(|w| w.watch(root, RecursiveMode::Recursive).is_ok())
                    {
                        watched.insert(*source);
                    }
                    for path in history_paths(source, home) {
                        if path.starts_with(root) && recently_written(&path) {
                            files.entry((*source, path)).or_default();
                        }
                    }
                }
            }
            scanned = Some(Instant::now());
        }
        for path in rx.try_iter().take(2048) {
            for (source, _, root) in &roots {
                if path.starts_with(root) && accepts_path(source, &path) {
                    files.entry((*source, path.clone())).or_default();
                }
            }
        }
        if last_pruned.elapsed() >= Duration::from_secs(60) {
            files.retain(|(_, p), _| recently_written(p));
            last_pruned = Instant::now();
        }
        let now = now_ms();
        {
            let stamp = |p: &Path| {
                fs::metadata(p)
                    .ok()
                    .and_then(|m| Some((m.modified().ok()?, m.len())))
            };
            let current = (stamp(&db), stamp(&wal));
            if current != db_stamp {
                db_sample = opencode_sample(&db, now);
                db_stamp = current;
            }
        }
        let mut newest = db_sample
            .clone()
            .filter(|s| (0..4000).contains(&(now - s.updated_at_ms)));
        for ((source, path), cursor) in &mut files {
            cursor.refresh(source, path);
            if let Some(sample) = &cursor.turn.latest {
                let ttl = if cursor.turn.start.is_some() {
                    60_000
                } else {
                    4_000
                };
                if (0..ttl).contains(&(now - sample.updated_at_ms))
                    && newest
                        .as_ref()
                        .is_none_or(|s: &LiveSpeedState| s.updated_at_ms < sample.updated_at_ms)
                {
                    newest = Some(sample.clone());
                }
            }
        }
        if newest != shown || newest.is_some() && last_emit.elapsed() >= Duration::from_secs(2) {
            let next = newest.clone().unwrap_or_else(|| LiveSpeedState {
                provider: shown
                    .as_ref()
                    .map(|s| s.provider.clone())
                    .unwrap_or_default(),
                note: "等待本地会话活动".into(),
                ..Default::default()
            });
            last_emit = Instant::now();
            publish(next);
            shown = newest;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

fn opencode_sample(db: &Path, now: i64) -> Option<LiveSpeedState> {
    let snap = crate::harnesses::open_sqlite_readonly_snapshot(db).ok()?;
    let mut stmt = snap
        .conn
        .prepare(
            "SELECT m.session_id, m.data, s.title, m.id FROM session s
        JOIN message m ON m.session_id = s.id WHERE s.time_updated >= ?1 AND m.time_created >= ?2
        ORDER BY m.time_created DESC LIMIT 16",
        )
        .ok()?;
    let rows = stmt
        .query_map([now - 120_000, now - 600_000], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .ok()?;
    for (id, raw, title, message_id) in rows.flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if v["role"] != "assistant" {
            continue;
        }
        let Some(start) = v.pointer("/time/created").and_then(Value::as_i64) else {
            continue;
        };
        let turn = Turn {
            id: Some(id),
            model: v["modelID"].as_str().map(String::from),
            ..Default::default()
        };
        let mut sample = if let Some(end) = v.pointer("/time/completed").and_then(Value::as_i64) {
            let Some(tokens) = v.pointer("/tokens/output").and_then(Value::as_u64) else {
                continue;
            };
            if tokens == 0 || end <= start || !(0..4000).contains(&(now - end)) {
                continue;
            }
            turn.sample(
                "opencode",
                end,
                Some(tokens as f64 * 1000.0 / (end - start) as f64),
                None,
                true,
            )
        } else {
            let (chars,at): (i64,i64) = snap.conn.query_row("SELECT COALESCE(SUM(length(json_extract(data, '$.text'))),0),
                COALESCE(MAX(time_updated),0) FROM part WHERE message_id=?1 AND json_extract(data,'$.type')='text'",
                [&message_id], |r| Ok((r.get(0)?,r.get(1)?))).unwrap_or_default();
            if chars == 0 || at <= start || !(0..4000).contains(&(now - at)) {
                continue;
            }
            turn.sample(
                "opencode",
                at,
                Some(chars as f64 * 250.0 / (at - start) as f64),
                None,
                false,
            )
        };
        sample.session_title = title;
        return Some(sample);
    }
    None
}

fn accepts_path(source: &str, p: &Path) -> bool {
    let filename = p.file_name().and_then(|f| f.to_str());
    match source {
        "dsh" => matches!(filename, Some("session.v4.jsonl" | "session.v4.jsonl.zstd")),
        "antigravity" => {
            p.ends_with(".system_generated/logs/transcript.jsonl")
                || p.ends_with(".system_generated/logs/transcript_full.jsonl")
                    && !p.with_file_name("transcript.jsonl").is_file()
        }
        "gemini-cli" => {
            p.parent()
                .and_then(Path::file_name)
                .is_some_and(|d| d == "chats")
                && p.extension().is_some_and(|e| e == "json")
        }
        "codex" => crate::codex_log::accepts(p),
        _ => p.extension().is_some_and(|e| e == "jsonl"),
    }
}

fn recently_written(path: &Path) -> bool {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|age| age < Duration::from_secs(120))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    #[test]
    fn codex_estimates_then_corrects_without_recounting_totals() {
        let mut t = Turn::default();
        let record = |t: &mut Turn, time, payload| {
            t.record(
                "codex",
                &json!({"time":time,"type":"event_msg","payload":payload}),
            )
        };
        record(&mut t, 1000, json!({"type":"task_started"}));
        let usage = json!({"type":"token_count","info":{"total_token_usage":{"output_tokens":200},"last_token_usage":{"output_tokens":40}}});
        record(&mut t, 2000, usage.clone());
        record(&mut t, 2200, usage);
        assert_eq!(t.latest.as_ref().unwrap().output_tok_per_sec, Some(40.0));
        record(
            &mut t,
            3000,
            json!({"type":"task_complete","duration_ms":2000,"time_to_first_token_ms":250}),
        );
        let last = t.latest.as_ref().unwrap();
        assert_eq!(
            (
                last.output_tok_per_sec,
                last.ttft_ms,
                last.speed_provenance.clone()
            ),
            (Some(20.0), Some(250), MetricProvenance::Measured)
        );
        record(&mut t, 5000, json!({"type":"task_started"}));
        assert_eq!(
            t.latest.unwrap().speed_provenance,
            MetricProvenance::Estimated
        );
    }

    #[test]
    fn local_formats_publish_rates_only_after_timed_output() {
        for (source, start, end) in [
            (
                "antigravity",
                json!({"type":"USER_INPUT"}),
                json!({"type":"PLANNER_RESPONSE","output_tokens":30}),
            ),
            (
                "claude-code",
                json!({"type":"user"}),
                json!({"type":"assistant","message":{"usage":{"output_tokens":30}}}),
            ),
            (
                "gemini-cli",
                json!({"type":"user"}),
                json!({"type":"gemini","tokens":{"output":30}}),
            ),
            (
                "dsh",
                json!({"type":"step/start"}),
                json!({"type":"assistant/message","data":{"usage":{"outputTokens":30}}}),
            ),
        ] {
            let mut t = Turn::default();
            let (mut start, mut end) = (start, end);
            start["time"] = json!(1000);
            end["time"] = json!(3000);
            t.record(source, &start);
            assert_eq!(t.latest.as_ref().unwrap().output_tok_per_sec, None);
            t.record(source, &end);
            assert_eq!(t.latest.unwrap().output_tok_per_sec, Some(15.0), "{source}");
        }
    }

    #[test]
    fn jsonl_cursor_retries_partial_record_on_append() {
        let path =
            std::env::temp_dir().join(format!("prism-live-partial-{}.jsonl", std::process::id()));
        fs::write(
            &path,
            b"{\"type\":\"step/start\",\"time\":1000}\n{\"type\":\"event\",\"event\":",
        )
        .unwrap();
        let mut cursor = Cursor::default();
        cursor.refresh("dsh", &path).unwrap();
        assert_eq!(cursor.turn.start, Some(1000));
        File::options().append(true).open(&path).unwrap().write_all(b"{\"type\":\"assistant/message\",\"time\":3000,\"data\":{\"usage\":{\"outputTokens\":30}}}}\n").unwrap();
        cursor.refresh("dsh", &path).unwrap();
        assert_eq!(cursor.turn.latest.unwrap().output_tok_per_sec, Some(15.0));
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn sqlite_completion_respects_timing_and_idle_cutoff() {
        let path =
            std::env::temp_dir().join(format!("prism-live-db-{}.sqlite", std::process::id()));
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE session(id TEXT,title TEXT,time_updated INTEGER);
            CREATE TABLE message(session_id TEXT,time_created INTEGER,data TEXT,id TEXT);
            INSERT INTO session VALUES ('s','test',3000);
            INSERT INTO message VALUES ('s',1000,'{\"role\":\"assistant\",\"time\":{\"created\":1000,\"completed\":3000},\"tokens\":{\"output\":30}}','m');").unwrap();
        assert_eq!(
            opencode_sample(&path, 3500).unwrap().output_tok_per_sec,
            Some(15.0)
        );
        assert!(opencode_sample(&path, 7000).is_none());
        drop(conn);
        fs::remove_file(path).unwrap();
    }
    #[test]
    fn watcher_delivers_new_files_then_expires_the_last_sample() {
        use std::sync::mpsc;
        let root = std::env::temp_dir().join(format!("prism-watch-test-{}", std::process::id()));
        let sessions = root.join("dsh/sessions/project/session");
        fs::create_dir_all(&sessions).unwrap();
        let dir = root.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let (tx, rx) = mpsc::channel();
        let thread = std::thread::spawn(move || {
            monitor(
                &flag,
                |s| dir.join(s),
                |sample| {
                    let _ = tx.send(sample);
                },
            )
        });
        let now = now_ms();
        let payload = format!(
            "{}\n{}\n",
            json!({"type":"step/start","time":now-1000}),
            json!({"type":"assistant/message","time":now,"data":{"usage":{"outputTokens":30}}})
        );
        fs::write(sessions.join("session.v4.jsonl"), payload).unwrap();
        let active = rx.recv_timeout(Duration::from_secs(8)).unwrap();
        assert_eq!(active.provider, "dsh");
        assert_eq!(active.output_tok_per_sec, Some(30.0));
        let deadline = Instant::now() + Duration::from_secs(7);
        while rx
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap()
            .active
        {}
        stop.store(true, Ordering::SeqCst);
        thread.join().unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
