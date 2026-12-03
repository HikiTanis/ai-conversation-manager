use super::{now_ms, LiveSpeedState, MetricProvenance, SharedLiveState};
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

const PUBLISH_INTERVAL: Duration = Duration::from_millis(250);
const WINDOW: Duration = Duration::from_secs(4);

#[derive(Default)]
struct Step {
    started: Option<Instant>,
    source_started: Option<i64>,
    model: Option<String>,
    ttft: Option<(u64, MetricProvenance)>,
    tool: Option<String>,
    // Each bucket covers at most 100ms. No event payloads are retained.
    buckets: VecDeque<(Instant, f64)>,
    last_seen: Option<Instant>,
    last_delta: Option<Instant>,
    message_id: Option<String>,
    legacy_deltas: Option<bool>,
}

impl Step {
    fn first_token(
        &mut self,
        now: Instant,
        source_time: Option<i64>,
        reported: Option<u64>,
        explicit: bool,
    ) {
        if self.ttft.is_some() && !explicit {
            return;
        }
        let source_elapsed = source_time
            .zip(self.source_started)
            .and_then(|(end, start)| u64::try_from(end.checked_sub(start)?).ok());
        self.ttft = reported
            .or(source_elapsed)
            .or_else(|| {
                self.started
                    .map(|t| now.duration_since(t).as_millis() as u64)
            })
            .map(|ms| {
                (
                    ms,
                    if explicit && (reported.is_some() || source_elapsed.is_some()) {
                        MetricProvenance::Measured
                    } else {
                        MetricProvenance::Estimated
                    },
                )
            });
    }

    fn delta(&mut self, now: Instant, text: &str) {
        self.tool = None;
        self.last_delta = Some(now);
        while self
            .buckets
            .front()
            .is_some_and(|(t, _)| now.duration_since(*t) > WINDOW)
        {
            self.buckets.pop_front();
        }
        // No tokenizer is supplied by the API. Keep the character-based estimate explicit.
        let weight = text
            .chars()
            .map(|c| if c.is_ascii() { 0.25 } else { 1.0 })
            .sum::<f64>();
        if let Some((t, n)) = self.buckets.back_mut() {
            if now.duration_since(*t) < Duration::from_millis(100) {
                *n += weight;
                return;
            }
        }
        self.buckets.push_back((now, weight));
    }

    fn rate(&self, now: Instant) -> Option<f64> {
        if now.duration_since(self.last_delta?) >= WINDOW {
            return None;
        }
        let mut samples = self
            .buckets
            .iter()
            .filter(|(t, _)| now.duration_since(*t) <= WINDOW);
        let (first, _) = samples.next()?;
        let weight: f64 = samples.map(|(_, n)| n).sum();
        let span = now.duration_since(*first);
        // The first chunk has no observed interarrival interval.
        (weight > 0.0 && span >= PUBLISH_INTERVAL)
            .then(|| (10.0 * weight / span.as_secs_f64()).round() / 10.0)
    }
}

#[derive(Default)]
struct Tracker {
    steps: HashMap<String, Step>,
}

impl Tracker {
    fn event(&mut self, raw: &[u8], now: Instant) {
        let Ok(root) = serde_json::from_slice::<Value>(raw) else {
            return;
        };
        let event = root.get("payload").unwrap_or(&root);
        let Some(kind) = event["type"].as_str() else {
            return;
        };
        let props = event
            .get("properties")
            .or_else(|| event.get("data"))
            .unwrap_or(event);
        let Some(sid) = props["sessionID"]
            .as_str()
            .or_else(|| props.pointer("/part/sessionID")?.as_str())
            .or_else(|| props.pointer("/info/sessionID")?.as_str())
        else {
            return;
        };
        // OpenCode 1.19 SDK uses session.next.*, later servers use session.*.
        let kind = kind
            .strip_prefix("session.next.")
            .or_else(|| kind.strip_prefix("session."))
            .unwrap_or(kind);
        let part = &props["part"];
        let kind = if kind == "message.part.updated" {
            match part["type"].as_str() {
                Some("step-start") => "step.started",
                Some("step-finish") => "step.ended",
                Some("tool")
                    if matches!(
                        part.pointer("/state/status").and_then(Value::as_str),
                        Some("running" | "pending")
                    ) =>
                {
                    "tool.called"
                }
                Some("tool") => "tool.success",
                _ => return,
            }
        } else {
            kind
        };
        let mid = props["assistantMessageID"]
            .as_str()
            .or_else(|| props["messageID"].as_str())
            .or_else(|| part["messageID"].as_str());
        if matches!(
            kind,
            "step.ended"
                | "step.failed"
                | "execution.interrupted"
                | "execution.failed"
                | "execution.succeeded"
                | "error"
                | "idle"
        ) || (kind == "status"
            && props.pointer("/status/type").and_then(Value::as_str) == Some("idle"))
        {
            let applies = self
                .steps
                .get(sid)
                .and_then(|step| step.message_id.as_deref())
                .zip(mid)
                .is_none_or(|(current, ending)| current == ending);
            if applies {
                self.steps.remove(sid);
            }
            return;
        }
        let source_time = props["timestamp"]
            .as_i64()
            .or_else(|| event["created"].as_i64());
        let delta = match kind {
            "message.part.delta" if props["field"].as_str() != Some("text") => return,
            "message.part.delta" | "text.delta" | "reasoning.delta" => {
                let Some(text) = props["delta"].as_str().filter(|s| !s.is_empty()) else {
                    return;
                };
                Some(text)
            }
            "step.started" | "step.start" | "step.first-token" | "tool.called" | "tool.success"
            | "tool.failed" => None,
            _ => return,
        };
        if !self.steps.contains_key(sid) && self.steps.len() >= 32 {
            if let Some(oldest) = self
                .steps
                .iter()
                .min_by_key(|(_, s)| s.last_seen)
                .map(|(id, _)| id.clone())
            {
                self.steps.remove(&oldest);
            }
        }
        if matches!(kind, "tool.success" | "tool.failed") && !self.steps.contains_key(sid) {
            return;
        }
        let step = self.steps.entry(sid.to_owned()).or_default();
        if matches!(kind, "step.started" | "step.start")
            || mid
                .zip(step.message_id.as_deref())
                .is_some_and(|(new, old)| new != old)
        {
            *step = Step::default();
        }
        if delta.is_some() {
            let legacy = kind == "message.part.delta";
            if *step.legacy_deltas.get_or_insert(legacy) != legacy {
                return;
            }
        }
        if step.message_id.is_none() {
            step.message_id = mid.map(String::from);
        }
        step.last_seen = Some(now);
        if let Some(model) = props["modelID"]
            .as_str()
            .or_else(|| props.pointer("/model/modelID")?.as_str())
            .or_else(|| props.pointer("/model/id")?.as_str())
        {
            step.model = Some(model.to_owned());
        }
        if let Some(text) = delta {
            step.first_token(now, source_time, None, false);
            step.delta(now, text);
        } else if matches!(kind, "step.started" | "step.start") {
            step.started = Some(now);
            step.source_started = source_time;
        } else if kind == "step.first-token" {
            step.first_token(
                now,
                source_time,
                props["ttftMs"]
                    .as_u64()
                    .or_else(|| props["latencyMs"].as_u64()),
                true,
            );
        } else {
            step.buckets.clear();
            step.last_delta = None;
            step.tool = (kind == "tool.called").then(|| {
                part["tool"]
                    .as_str()
                    .or_else(|| props["tool"].as_str())
                    .unwrap_or("tool")
                    .to_owned()
            });
        }
    }

    fn snapshot(&mut self, url: &str, connected: bool, now: Instant) -> LiveSpeedState {
        self.steps.retain(|_, s| {
            s.last_seen
                .is_some_and(|t| now.duration_since(t) < Duration::from_secs(120))
        });
        let mut state = LiveSpeedState {
            sse_url: url.to_owned(),
            sse_connected: connected,
            note: if connected {
                "已连接 OpenCode SSE，等待生成"
            } else {
                "等待连接 OpenCode SSE"
            }
            .into(),
            ..Default::default()
        };
        if let Some((id, s)) = self.steps.iter().max_by_key(|(_, s)| s.last_seen) {
            state.active = true;
            state.session_id = Some(id.clone());
            state.model = s.model.clone();
            state.active_tool = s.tool.clone();
            state.output_tok_per_sec = s.rate(now);
            if state.output_tok_per_sec.is_some() {
                state.speed_provenance = MetricProvenance::Estimated;
                state.note = "OpenCode SSE · 最近 4 秒文本增量估算".into();
            } else {
                state.note = "OpenCode SSE · 等待输出增量".into();
            }
            if let Some((ms, provenance)) = &s.ttft {
                state.ttft_ms = Some(*ms);
                state.ttft_provenance = provenance.clone();
            }
        }
        state
    }
}

// SSE data can cross HTTP chunks and UTF-8 boundaries and may span several lines.
#[derive(Default)]
struct SseFrames {
    line: Vec<u8>,
    data: Vec<u8>,
    discard: bool,
}

impl SseFrames {
    fn feed(&mut self, chunk: &[u8], tracker: &mut Tracker) {
        const MAX_EVENT_BYTES: usize = 1024 * 1024;
        for piece in chunk.split_inclusive(|&byte| byte == b'\n') {
            let complete = piece.ends_with(b"\n");
            let bytes = if complete {
                &piece[..piece.len() - 1]
            } else {
                piece
            };
            if self.line.len() + self.data.len() + bytes.len() > MAX_EVENT_BYTES {
                self.discard = true;
            }
            if !self.discard {
                self.line.extend_from_slice(bytes);
            }
            if !complete {
                continue;
            }
            let line = self.line.strip_suffix(b"\r").unwrap_or(&self.line);
            if self.discard {
                if bytes.is_empty() || bytes == b"\r" {
                    self.discard = false;
                    self.data.clear();
                }
            } else if line.is_empty() {
                if !self.data.is_empty() {
                    tracker.event(&self.data, Instant::now());
                    self.data.clear();
                }
            } else if let Some(data) = line.strip_prefix(b"data:") {
                if !self.data.is_empty() {
                    self.data.push(b'\n');
                }
                self.data
                    .extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
            }
            self.line.clear();
        }
    }
}

pub fn spawn_opencode_sse_listener(
    url: String,
    shared: SharedLiveState,
    stop: Arc<AtomicBool>,
    on_tick: impl Fn(LiveSpeedState) + Send + Sync + 'static,
) {
    tauri::async_runtime::spawn(async move {
        let Ok(client) = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(2))
            .build()
        else {
            return;
        };
        let base = url.trim_end_matches('/');
        let endpoints = if base.ends_with("/event") {
            vec![base.to_owned()]
        } else {
            vec![
                format!("{base}/global/event"),
                format!("{base}/event"),
                format!("{base}/api/event"),
            ]
        };
        let mut last_publish = Instant::now();
        let mut publish = |mut next: LiveSpeedState| {
            let Ok(mut current) = shared.lock() else {
                return;
            };
            if stop.load(Ordering::SeqCst) {
                return;
            }
            next.updated_at_ms = current.updated_at_ms;
            let sample_due = next.active
                && next.output_tok_per_sec.is_some()
                && last_publish.elapsed() >= Duration::from_secs(2);
            if *current == next && !sample_due {
                return;
            }
            next.updated_at_ms = now_ms();
            last_publish = Instant::now();
            *current = next.clone();
            drop(current);
            on_tick(next);
        };
        while !stop.load(Ordering::SeqCst) {
            let mut tracker = Tracker::default();
            for endpoint in &endpoints {
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                let request = client
                    .get(endpoint)
                    .header("Accept", "text/event-stream")
                    .send();
                let Ok(Ok(mut response)) =
                    tokio::time::timeout(Duration::from_secs(4), request).await
                else {
                    break;
                };
                if !response.status().is_success() {
                    if matches!(response.status().as_u16(), 404 | 405) {
                        continue;
                    }
                    break;
                }
                if !response
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|v| {
                        v.split(';')
                            .next()
                            .unwrap_or("")
                            .trim()
                            .eq_ignore_ascii_case("text/event-stream")
                    })
                {
                    continue;
                }
                publish(tracker.snapshot(&url, true, Instant::now()));
                let mut frames = SseFrames::default();
                let mut deadline = tokio::time::Instant::now() + PUBLISH_INTERVAL;
                loop {
                    if stop.load(Ordering::SeqCst) {
                        return;
                    }
                    if tokio::time::Instant::now() >= deadline {
                        publish(tracker.snapshot(&url, true, Instant::now()));
                        deadline = tokio::time::Instant::now() + PUBLISH_INTERVAL;
                    }
                    match tokio::time::timeout_at(deadline, response.chunk()).await {
                        Ok(Ok(Some(bytes))) => frames.feed(&bytes, &mut tracker),
                        Ok(_) => break,
                        Err(_) => {}
                    }
                }
                break;
            }
            publish(Tracker::default().snapshot(&url, false, Instant::now()));
            for _ in 0..24 {
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                tokio::time::sleep(PUBLISH_INTERVAL).await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        sync::{mpsc, Mutex},
        thread,
    };

    #[test]
    fn first_token_uses_source_clocks_for_measured_latency() {
        let t = Instant::now();
        let mut tracker = Tracker::default();
        tracker.event(
            br#"{"type":"session.step.started","data":{"sessionID":"s","timestamp":2340}}"#,
            t,
        );
        tracker.event(
            br#"{"type":"session.step.first-token","data":{"sessionID":"s","timestamp":2670}}"#,
            t + Duration::from_secs(1),
        );
        let measured = tracker.snapshot("test", true, t + Duration::from_secs(1));
        assert_eq!(measured.ttft_ms, Some(330));
        assert_eq!(measured.ttft_provenance, MetricProvenance::Measured);
        tracker.event(
            br#"{"type":"session.step.started","data":{"sessionID":"s"}}"#,
            t + Duration::from_secs(2),
        );
        tracker.event(
            br#"{"type":"session.step.first-token","data":{"sessionID":"s"}}"#,
            t + Duration::from_millis(2350),
        );
        let estimated = tracker.snapshot("test", true, t + Duration::from_millis(2350));
        assert_eq!(estimated.ttft_ms, Some(350));
        assert_eq!(estimated.ttft_provenance, MetricProvenance::Estimated);
    }

    #[test]
    fn overlapping_sessions_and_step_totals_do_not_pollute_live_speed() {
        let mut tracker = Tracker::default();
        let t = Instant::now();
        let start = br#"{"type":"session.next.step.started","properties":{"sessionID":"a","timestamp":3000,"assistantMessageID":"m"}}"#;
        let delta = br#"{"payload":{"type":"message.part.delta","properties":{"sessionID":"a","messageID":"m","field":"text","delta":"abcd"}}}"#;
        tracker.event(start, t);
        tracker.event(delta, t + Duration::from_millis(100));
        tracker.event(delta, t + Duration::from_millis(600));
        tracker.event(br#"{"type":"session.next.text.delta","properties":{"sessionID":"a","assistantMessageID":"m","delta":"abcd"}}"#, t + Duration::from_millis(600));
        let state = tracker.snapshot("test", true, t + Duration::from_millis(600));
        assert_eq!(state.output_tok_per_sec, Some(2.0));
        assert_eq!(state.ttft_ms, Some(100));
        assert_eq!(state.ttft_provenance, MetricProvenance::Estimated);
        tracker.event(br#"{"type":"session.next.step.ended","properties":{"sessionID":"a","assistantMessageID":"previous","tokens":{"output":1000}}}"#, t + Duration::from_millis(600));
        assert!(
            tracker
                .snapshot("test", true, t + Duration::from_millis(600))
                .active
        );
        tracker.event(
            br#"{"type":"session.step.first-token","data":{"sessionID":"b","ttftMs":129}}"#,
            t + Duration::from_millis(610),
        );
        let b = tracker.snapshot("test", true, t + Duration::from_millis(610));
        assert_eq!(b.session_id.as_deref(), Some("b"));
        assert_eq!(b.ttft_ms, Some(129));
        assert_eq!(b.ttft_provenance, MetricProvenance::Measured);
        assert!(b.output_tok_per_sec.is_none());
        tracker.event(br#"{"type":"message.part.updated","properties":{"part":{"type":"step-finish","sessionID":"b","tokens":{"output":9999}}}}"#, t + Duration::from_millis(700));
        let restored = tracker.snapshot("test", true, t + Duration::from_millis(700));
        assert_eq!(restored.session_id.as_deref(), Some("a"));
        assert_eq!(restored.speed_provenance, MetricProvenance::Estimated);
        assert!(tracker
            .snapshot("test", true, t + Duration::from_secs(5))
            .output_tok_per_sec
            .is_none());
        tracker.event(
            br#"{"type":"session.idle","properties":{"sessionID":"a"}}"#,
            t + Duration::from_secs(6),
        );
        assert!(
            !tracker
                .snapshot("test", true, t + Duration::from_secs(6))
                .active
        );
    }

    #[test]
    fn loopback_stream_coalesces_bursts_and_cancels_a_silent_socket() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let stop = Arc::new(AtomicBool::new(false));
        let live = Arc::new(Mutex::new(LiveSpeedState::default()));
        let (updates, rx) = mpsc::channel();
        let (written, ready) = mpsc::channel();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(6)))
                .unwrap();
            let mut request = BufReader::new(socket.try_clone().unwrap());
            let mut line = String::new();
            request.read_line(&mut line).unwrap();
            assert!(line.starts_with("GET /global/event "));
            while !line.trim().is_empty() {
                line.clear();
                request.read_line(&mut line).unwrap();
            }
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n").unwrap();
            let delta = b"data: {\"payload\":{\"type\":\"message.part.delta\",\r\ndata: \"properties\":{\"sessionID\":\"s\",\"field\":\"text\",\"delta\":\"abcd\"}}}\r\n\r\n";
            let burst = delta.repeat(40);
            for _ in 0..40 {
                socket.write_all(&burst[..17]).unwrap();
                socket.write_all(&burst[17..]).unwrap();
                thread::sleep(Duration::from_millis(25));
            }
            written.send(()).unwrap();
            match socket.read(&mut [0u8; 1]) {
                Ok(0) => {}
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted
                    ) => {}
                other => panic!("listener did not close the idle socket: {other:?}"),
            }
        });
        let started = Instant::now();
        spawn_opencode_sse_listener(url, live.clone(), stop.clone(), move |s| {
            let _ = updates.send(s);
        });
        ready.recv_timeout(Duration::from_secs(6)).unwrap();
        let elapsed = started.elapsed();
        let states: Vec<_> = rx.try_iter().collect();
        assert!(states
            .iter()
            .any(|s| s.output_tok_per_sec.is_some()
                && s.speed_provenance == MetricProvenance::Estimated));
        assert!(states.len() <= 2 + (elapsed.as_millis() / PUBLISH_INTERVAL.as_millis()) as usize);
        println!(
            "1600 SSE deltas in {:.2}s, {} published states",
            elapsed.as_secs_f64(),
            states.len()
        );
        stop.store(true, Ordering::SeqCst);
        server.join().unwrap();
        let before = live.lock().unwrap().clone();
        thread::sleep(PUBLISH_INTERVAL * 2);
        assert_eq!(*live.lock().unwrap(), before);
    }
}
