use ruzstd::decoding::{FrameDecoder, StreamingDecoder};
use std::{
    fs::File,
    io::{self, BufRead, BufReader, Read},
    path::Path,
};

type Frame = StreamingDecoder<BufReader<File>, FrameDecoder>;
struct Frames {
    current: Option<Frame>,
}

impl Read for Frames {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        while let Some(mut frame) = self.current.take() {
            let n = frame.read(buf)?;
            if n > 0 {
                self.current = Some(frame);
                return Ok(n);
            }
            let mut input = frame.into_inner();
            if input.fill_buf()?.is_empty() {
                break;
            }
            self.current = Some(StreamingDecoder::new(input).map_err(io::Error::other)?);
        }
        Ok(0)
    }
}

pub fn accepts(path: &Path) -> bool {
    path.file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|n| n.ends_with(".jsonl") || n.ends_with(".jsonl.zst"))
}
pub fn open(path: &Path) -> io::Result<Box<dyn Read>> {
    let file = File::open(path)?;
    if path.extension().is_some_and(|e| e == "zst") {
        let frame = StreamingDecoder::new(BufReader::new(file)).map_err(io::Error::other)?;
        Ok(Box::new(Frames {
            current: Some(frame),
        }))
    } else {
        Ok(Box::new(file))
    }
}

#[derive(Default)]
pub struct Usage {
    previous: Option<serde_json::Value>,
    modern: bool,
    responses: std::collections::HashSet<String>,
}

impl Usage {
    pub fn event(
        &mut self,
        row: &serde_json::Value,
        thread: Option<&str>,
    ) -> Option<serde_json::Value> {
        use serde_json::Value;
        let p = &row["payload"];
        if row["type"] == "token_usage_record" {
            let usage = p["usage"].as_object()?;
            self.modern = true;
            if p["thread_id"]
                .as_str()
                .zip(thread)
                .is_some_and(|(a, b)| a != b)
            {
                return None;
            }
            let key = p["response_id"]
                .as_str()
                .or_else(|| row["timestamp"].as_str())?;
            return self
                .responses
                .insert(key.into())
                .then(|| Value::Object(usage.clone()));
        }
        if self.modern || row["type"] != "event_msg" || p["type"] != "token_count" {
            return None;
        }
        let total = p.pointer("/info/total_token_usage")?.as_object()?;
        let last = p
            .pointer("/info/last_token_usage")
            .filter(|v| v.is_object());
        let previous = self.previous.replace(Value::Object(total.clone()));
        let Some(prev) = previous else {
            return last.cloned().or_else(|| self.previous.clone());
        };
        if self.previous.as_ref() == Some(&prev) {
            return None;
        }
        let mut delta = serde_json::Map::new();
        for (k, v) in total {
            if let Some(n) = v.as_u64() {
                let Some(diff) = n.checked_sub(prev[k].as_u64().unwrap_or(0)) else {
                    return last.cloned();
                };
                delta.insert(k.clone(), diff.into());
            }
        }
        if !delta.contains_key("output_tokens") && !delta.contains_key("input_tokens") {
            return last.cloned();
        }
        Some(Value::Object(delta))
    }
}

#[cfg(test)]
mod usage_tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn cumulative_gaps_resets_and_modern_mirrors() {
        let mut state = Usage::default();
        let record = |n, last| json!({"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":n,"output_tokens":n},"last_token_usage":{"output_tokens":last}}}});
        assert_eq!(
            state.event(&record(10, 4), None).unwrap()["output_tokens"],
            4
        );
        assert_eq!(
            state.event(&record(35, 5), None).unwrap()["output_tokens"],
            25
        );
        assert!(state.event(&record(35, 5), None).is_none());
        assert_eq!(
            state.event(&record(8, 3), None).unwrap()["output_tokens"],
            3
        );
        let modern = json!({"type":"token_usage_record","payload":{"response_id":"r","usage":{"output_tokens":9}}});
        assert_eq!(state.event(&modern, None).unwrap()["output_tokens"], 9);
        assert!(state.event(&modern, None).is_none());
        assert!(state.event(&record(44, 9), None).is_none());
    }
}
