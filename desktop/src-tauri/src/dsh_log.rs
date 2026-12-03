use ruzstd::decoding::StreamingDecoder;
use serde_json::Value;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read};
use std::path::Path;

const LIMIT: u64 = 128 * 1024 * 1024;

pub fn header(path: &Path) -> io::Result<Value> {
    let file = File::open(path)?;
    let input: Box<dyn Read> = if path.extension().is_some_and(|e| e == "zstd") {
        Box::new(StreamingDecoder::new(BufReader::new(file)).map_err(io::Error::other)?)
    } else {
        Box::new(file)
    };
    let mut line = Vec::new();
    BufReader::new(input.take(1024 * 1024)).read_until(10, &mut line)?;
    let header: Value = serde_json::from_slice(&line).map_err(io::Error::other)?;
    if header["type"] != "session" || header["version"] != 4 || header["id"].as_str().is_none() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(header)
}

pub fn read_records(path: &Path, mut visit: impl FnMut(&Value)) -> io::Result<()> {
    let file = File::open(path)?;
    if file.metadata()?.len() > LIMIT {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut reader = BufReader::new(file);
    let mut decoded = Vec::new();
    if path.extension().is_some_and(|ext| ext == "zstd") {
        while !reader.fill_buf()?.is_empty() {
            let decoder = StreamingDecoder::new(&mut reader).map_err(io::Error::other)?;
            decoder
                .take(LIMIT + 1 - decoded.len() as u64)
                .read_to_end(&mut decoded)?;
            if decoded.len() as u64 > LIMIT {
                return Err(io::ErrorKind::InvalidData.into());
            }
        }
    } else {
        reader.take(LIMIT + 1).read_to_end(&mut decoded)?;
        if decoded.len() as u64 > LIMIT {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
    for line in decoded.split(|&b| b == b'\n') {
        if let Ok(v) = serde_json::from_slice(line) {
            visit_record(&v, &mut visit);
        }
    }
    Ok(())
}

// Commit offsets only at completed frame boundaries. DSH appends independently
// compressed frames, and a watcher can wake while the last frame is still being written.
pub fn read_appended(
    file: File,
    offset: &mut u64,
    pending: &mut Vec<u8>,
    mut visit: impl FnMut(&Value),
) -> io::Result<()> {
    use std::io::{Seek, SeekFrom};
    let mut reader = BufReader::new(file);
    reader.seek(SeekFrom::Start(*offset))?;
    let mut frame = Vec::new();
    let mut decoded_size = 0;
    while !reader.fill_buf()?.is_empty() {
        frame.clear();
        let decoder = StreamingDecoder::new(&mut reader).map_err(io::Error::other)?;
        decoder
            .take(LIMIT + 1 - decoded_size)
            .read_to_end(&mut frame)?;
        decoded_size += frame.len() as u64;
        if decoded_size > LIMIT || pending.len() as u64 + frame.len() as u64 > LIMIT {
            return Err(io::ErrorKind::InvalidData.into());
        }
        pending.extend_from_slice(&frame);
        let mut consumed = 0;
        for line in pending.split_inclusive(|&b| b == 10) {
            if line.last() != Some(&10) {
                break;
            }
            consumed += line.len();
            if let Ok(v) = serde_json::from_slice(line) {
                visit_record(&v, &mut visit);
            }
        }
        pending.drain(..consumed);
        *offset = reader.stream_position()?;
    }
    Ok(())
}

pub fn visit_record(v: &Value, visit: &mut impl FnMut(&Value)) {
    match v["type"].as_str() {
        Some("event") => visit_record(&v["event"], visit),
        Some("snapshot") => {
            visit(&v["header"]);
            if let Some(rows) = v["records"].as_array() {
                for row in rows {
                    visit_record(row, visit);
                }
            }
        }
        _ => visit(v),
    }
}
use crate::telemetry::{
    now_ms, MetricProvenance, ModelCallRecord, SessionTelemetryDetail, SessionTelemetrySummary,
};
use std::collections::HashSet;
pub(crate) fn parse_detail(path: &Path) -> Result<SessionTelemetryDetail, String> {
    let mut calls = Vec::new();
    let mut seen = HashSet::new();
    let mut step = None;
    let mut id = String::new();
    let mut parent = None;
    let mut cwd = String::new();
    let mut title = String::new();
    let mut updated = 0;
    let mut model = None;
    let mut replies = 0usize;
    crate::dsh_log::read_records(path, |v| {
        let at = v["time"].as_i64();
        updated = updated.max(at.unwrap_or(0));
        match v["type"].as_str() {
            Some("session") if v["version"] == 4 => {
                id = v["id"].as_str().unwrap_or("").to_owned();
                parent = v["parentSession"].as_str().map(String::from);
                cwd = v["cwd"].as_str().unwrap_or("").to_owned();
            }
            Some("request/header") => {
                model = v
                    .pointer("/data/header/config/model")
                    .and_then(Value::as_str)
                    .map(String::from)
            }
            Some("step/start") => step = at,
            Some("user/message") if title.is_empty() => {
                let content = v
                    .pointer("/data/message/content")
                    .unwrap_or(&v["data"]["content"]);
                title = crate::harnesses::extract_text_from_value(content)
                    .chars()
                    .take(80)
                    .collect();
            }
            Some("assistant/message") => {
                let Some(usage) = v.pointer("/data/usage").filter(|u| u.is_object()) else {
                    return;
                };
                if let Some(mid) = v.pointer("/data/message/id").and_then(Value::as_str) {
                    if !seen.insert(mid.to_owned()) {
                        return;
                    }
                }
                let duration_ms = step
                    .take()
                    .zip(at)
                    .and_then(|(s, e)| e.checked_sub(s))
                    .filter(|d| *d > 0)
                    .map(|d| d as u64);
                let output_tokens = usage["outputTokens"].as_u64().unwrap_or(0);
                let cache_read_tokens = usage["cacheReadTokens"].as_u64().unwrap_or(0);
                let cache_write_tokens = usage["cacheWriteTokens"].as_u64().unwrap_or(0);
                let input_tokens = usage["inputTokens"]
                    .as_u64()
                    .unwrap_or(0)
                    .saturating_add(cache_read_tokens)
                    .saturating_add(cache_write_tokens);
                if let Some(m) = v
                    .pointer("/data/message/source/model")
                    .and_then(Value::as_str)
                {
                    model = Some(m.into());
                }
                let content = v
                    .pointer("/data/message/content")
                    .unwrap_or(&v["data"]["content"]);
                let visible = !crate::harnesses::extract_text_from_value(content).is_empty();
                replies += usize::from(visible);
                let tok_per_sec = duration_ms.map(|ms| output_tokens as f64 * 1000.0 / ms as f64);
                calls.push(ModelCallRecord {
                    index: calls.len() + 1,
                    timestamp: at
                        .and_then(chrono::DateTime::from_timestamp_millis)
                        .map(|d| d.to_rfc3339())
                        .unwrap_or_default(),
                    model: model.clone(),
                    has_visible_reply: visible,
                    input_tokens,
                    output_tokens,
                    cache_read_tokens,
                    cache_write_tokens,
                    reasoning_tokens: 0,
                    duration_ms,
                    tok_per_sec,
                    speed_provenance: if tok_per_sec.is_some() {
                        MetricProvenance::Measured
                    } else {
                        MetricProvenance::Unavailable
                    },
                    ttft_ms: None,
                    ttft_provenance: MetricProvenance::Unavailable,
                    api_estimated_usd: None,
                    tool_names: Vec::new(),
                });
            }
            _ => {}
        }
    })
    .map_err(|e| e.to_string())?;
    if id.is_empty() {
        return Err("Missing DSH v4 session header".into());
    }
    let duration: u128 = calls
        .iter()
        .filter_map(|c| c.duration_ms)
        .map(u128::from)
        .sum();
    let timed_tokens: u128 = calls
        .iter()
        .filter(|c| c.duration_ms.is_some())
        .map(|c| u128::from(c.output_tokens))
        .sum();
    let avg = (duration > 0).then(|| timed_tokens as f64 * 1000.0 / duration as f64);
    let summary = SessionTelemetrySummary {
        provider: "dsh".into(),
        source_origin: "dsh".into(),
        session_id: id.clone(),
        parent_id: parent,
        title: if title.is_empty() { id } else { title },
        project_title: Path::new(&cwd)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("DSH")
            .into(),
        project_path: cwd,
        session_path: path.to_string_lossy().into_owned(),
        updated_at: chrono::DateTime::from_timestamp_millis(updated)
            .map(|d| d.to_rfc3339())
            .unwrap_or_default(),
        updated_ms: updated,
        active_recently: (0..300_000).contains(&(now_ms() - updated)),
        model,
        model_calls: calls.len(),
        visible_replies: replies,
        input_tokens: calls.iter().map(|c| c.input_tokens).sum(),
        output_tokens: calls.iter().map(|c| c.output_tokens).sum(),
        cache_read_tokens: calls.iter().map(|c| c.cache_read_tokens).sum(),
        cache_write_tokens: calls.iter().map(|c| c.cache_write_tokens).sum(),
        reasoning_tokens: 0,
        token_provenance: if calls.is_empty() {
            MetricProvenance::Unavailable
        } else {
            MetricProvenance::Measured
        },
        api_estimated_usd: None,
        cost_provenance: MetricProvenance::Unavailable,
        avg_tok_per_sec: avg,
        speed_provenance: if avg.is_some() {
            MetricProvenance::Measured
        } else {
            MetricProvenance::Unavailable
        },
        ttft_ms: None,
        ttft_provenance: MetricProvenance::Unavailable,
        tool_call_count: 0,
        tool_error_count: 0,
        notes: vec![],
    };
    Ok(SessionTelemetryDetail {
        summary,
        model_calls: calls,
        tool_calls: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    // A single-segment Zstandard frame with one raw block, sufficient to test
    // concatenation and interrupted writes without coupling to an encoder.
    fn frame(text: &str) -> Vec<u8> {
        let bytes = text.as_bytes();
        assert!(bytes.len() < 256);
        let block = (bytes.len() as u32 * 8 + 1).to_le_bytes();
        let mut output = vec![0x28, 0xb5, 0x2f, 0xfd, 0x20, bytes.len() as u8];
        output.extend_from_slice(&block[..3]);
        output.extend_from_slice(bytes);
        output
    }
    #[test]
    fn compressed_v4_handles_split_frames_and_caches_only_complete_offsets() {
        let path = std::env::temp_dir().join(format!("prism-v4-test-{}.zstd", std::process::id()));
        let head=frame("{\"type\":\"session\",\"version\":4,\"id\":\"x\"}\n{\"type\":\"step/start\",\"time\":1000}\n");
        let tail=frame("{\"type\":\"assistant/message\",\"time\":2000,\"data\":{\"usage\":{\"inputTokens\":7,\"outputTokens\":12}}}\n");
        let mut partial = head.clone();
        partial.extend_from_slice(&tail[..6]);
        std::fs::write(&path, partial).unwrap();
        let (mut offset, mut pending, mut count) = (0, Vec::new(), 0);
        assert!(read_appended(
            File::open(&path).unwrap(),
            &mut offset,
            &mut pending,
            |_| count += 1
        )
        .is_err());
        assert_eq!((offset, count), (head.len() as u64, 2));
        File::options()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(&tail[6..])
            .unwrap();
        read_appended(
            File::open(&path).unwrap(),
            &mut offset,
            &mut pending,
            |_| count += 1,
        )
        .unwrap();
        assert_eq!(count, 3);
        assert_eq!(header(&path).unwrap()["id"], "x");
        let d = parse_detail(&path).unwrap();
        assert_eq!(
            (d.summary.output_tokens, d.summary.avg_tok_per_sec),
            (12, Some(12.0))
        );
        std::fs::remove_file(path).unwrap();
    }
}
