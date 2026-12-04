//! Decoupled, read-only loopback Telemetry SSE subscriber (v3-D).
//!
//! Architecture & Isolation Guarantees:
//! - Strictly zero cross-plugin source coupling (`REDLINE-01` clean): discovers any local
//!   telemetry producer via `STAGE_FX_TELEMETRY_RUNTIME_FILE` or generic scan of
//!   `<APPDATA>/*/runtime.json` matching `service == "computer-control"` (with `port` & `token`).
//! - Runs on a lightweight background thread with 35s read timeout and full-jitter exponential
//!   backoff (`500ms .. 5000ms`), consuming ~0% CPU when offline.
//! - Strictly read-only & privacy-safe: forwards ONLY sanitized geometric/status JSON frames
//!   into `StageState::apply_telemetry_event` (never reads or stores typed text, secrets, or pixels).

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::win32_ops::is_process_alive;
use crate::{RuntimeCtx, UserEvent};

#[derive(Debug, Clone)]
pub struct DiscoveredTelemetryEndpoint {
    #[allow(dead_code)]
    pub pid: u32,
    pub port: u16,
    pub token: String,
    pub session_tag32: Option<u32>,
}

fn parse_runtime_endpoint(path: &Path) -> Option<DiscoveredTelemetryEndpoint> {
    let raw = fs::read_to_string(path).ok()?;
    let cleaned = raw.trim_start_matches('\u{feff}');
    let Value::Object(map) = serde_json::from_str::<Value>(cleaned).ok()? else {
        return None;
    };
    let service = map.get("service").and_then(|v| v.as_str()).unwrap_or("");
    let protocol = map.get("protocol").and_then(|v| v.as_str()).unwrap_or("");
    let is_cua_producer = service == "computer-control"
        || protocol.starts_with("agy-cua-sse")
        || map.contains_key("sessionTag32");
    if !is_cua_producer {
        return None;
    }
    let port = map.get("port").and_then(|v| v.as_u64())? as u16;
    if port == 0 {
        return None;
    }
    let pid = map.get("pid").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    if pid > 0 && !is_process_alive(pid) {
        return None;
    }
    let token = map
        .get("token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let session_tag32 = map.get("sessionTag32").and_then(|v| {
        if let Some(n) = v.as_u64() {
            let tag = (n & 0xFFFF_FFFF) as u32;
            (tag != 0 && tag != 0xFF51_5700).then_some(tag)
        } else if let Some(s) = v.as_str() {
            let trimmed = s.trim();
            let parsed = trimmed
                .strip_prefix("0x")
                .or_else(|| trimmed.strip_prefix("0X"))
                .and_then(|h| u32::from_str_radix(h, 16).ok())
                .or_else(|| trimmed.parse::<u32>().ok());
            parsed.filter(|&t| t != 0 && t != 0xFF51_5700)
        } else {
            None
        }
    });
    Some(DiscoveredTelemetryEndpoint {
        pid,
        port,
        token,
        session_tag32,
    })
}

/// Discovers an active local telemetry SSE producer without hardcoding sibling directory names.
pub fn discover_telemetry_endpoint(appdata_root: &Path) -> Option<DiscoveredTelemetryEndpoint> {
    if let Ok(explicit) = std::env::var("STAGE_FX_TELEMETRY_RUNTIME_FILE") {
        let p = PathBuf::from(explicit.trim());
        if p.is_file() {
            return parse_runtime_endpoint(&p);
        }
    }
    let Ok(entries) = fs::read_dir(appdata_root) else {
        return None;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let candidate = path.join("runtime.json");
        if candidate.is_file() {
            if let Some(ep) = parse_runtime_endpoint(&candidate) {
                return Some(ep);
            }
        }
    }
    None
}

fn jittered_backoff_ms(attempt: u32) -> u64 {
    let cap_ms: u64 = 5000;
    let base_ms: u64 = 500u64.saturating_mul(1u64 << attempt.min(4)).min(cap_ms);
    let seed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos() as u64)
        .unwrap_or(1337);
    let min_ms = 250u64;
    let span = base_ms.saturating_sub(min_ms).max(1);
    min_ms + (seed % span)
}

fn run_sse_session(ep: &DiscoveredTelemetryEndpoint, ctx: &Arc<RuntimeCtx>) -> bool {
    let addr = format!("127.0.0.1:{}", ep.port);
    let Ok(mut stream) = TcpStream::connect_timeout(
        &addr.parse().unwrap(),
        Duration::from_millis(800),
    ) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(35)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));

    let mut req = format!(
        "GET /events HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAccept: text/event-stream\r\nConnection: keep-alive\r\n",
        ep.port
    );
    if !ep.token.is_empty() {
        req.push_str(&format!("X-CUA-Token: {}\r\n", ep.token));
    }
    req.push_str("\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }

    let mut reader = BufReader::new(stream);
    // Read HTTP status line
    let mut status_line = String::new();
    if reader.read_line(&mut status_line).unwrap_or(0) == 0 {
        return false;
    }
    if !status_line.contains(" 200 ") {
        return false;
    }
    // Skip HTTP response headers until blank line
    let mut hdr = String::new();
    loop {
        hdr.clear();
        if reader.read_line(&mut hdr).unwrap_or(0) == 0 {
            return false;
        }
        if hdr == "\r\n" || hdr == "\n" {
            break;
        }
    }

    if let Some(tag32) = ep.session_tag32 {
        if let Ok(mut g) = ctx.state.lock() {
            g.register_session_tag32(tag32);
        }
    }

    let mut cur_event = String::new();
    let mut cur_data = String::new();
    let mut line = String::new();

    while ctx.running.load(Ordering::SeqCst) {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break, // EOF
            Ok(_) => {
                let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
                if trimmed.is_empty() {
                    if !cur_data.is_empty() {
                        let ev_name = if cur_event.is_empty() {
                            "message"
                        } else {
                            cur_event.as_str()
                        };
                        if let Ok(val) = serde_json::from_str::<Value>(&cur_data) {
                            let (wake, restore_cursor) = {
                                let mut g = ctx.state.lock().unwrap();
                                g.apply_telemetry_event(ev_name, &val)
                            };
                            if restore_cursor {
                                ctx.preview_running.store(false, Ordering::SeqCst);
                                ctx.cursor_guard.restore();
                            }
                            if wake {
                                let _ = ctx.proxy.send_event(UserEvent::WakeRender);
                            }
                        }
                    }
                    cur_event.clear();
                    cur_data.clear();
                    continue;
                }
                if trimmed.starts_with(':') {
                    // SSE comment / heartbeat
                    continue;
                }
                if let Some(rest) = trimmed.strip_prefix("event:") {
                    cur_event = rest.trim().to_string();
                } else if let Some(rest) = trimmed.strip_prefix("data:") {
                    if !cur_data.is_empty() {
                        cur_data.push('\n');
                    }
                    cur_data.push_str(rest.trim_start());
                }
            }
            Err(_) => break,
        }
    }

    // Clear ephemeral session tag when producer disconnects
    if let Some(tag32) = ep.session_tag32 {
        if let Ok(mut g) = ctx.state.lock() {
            g.unregister_session_tag32(tag32);
        }
    }
    true
}

/// Spawns the background read-only telemetry SSE subscriber thread.
pub fn start_telemetry_subscriber(appdata_root: PathBuf, ctx: Arc<RuntimeCtx>) {
    let _ = thread::Builder::new()
        .name("stage-fx-telemetry-sub".to_string())
        .spawn(move || {
            let mut attempt: u32 = 0;
            while ctx.running.load(Ordering::SeqCst) {
                let enabled = ctx
                    .state
                    .lock()
                    .map(|g| g.cfg.enabled && g.cfg.subscribe_cua_telemetry)
                    .unwrap_or(false);
                if !enabled {
                    thread::sleep(Duration::from_millis(800));
                    continue;
                }
                if let Some(ep) = discover_telemetry_endpoint(&appdata_root) {
                    let connected = run_sse_session(&ep, &ctx);
                    if connected {
                        attempt = 0;
                    } else {
                        attempt = attempt.saturating_add(1);
                    }
                } else {
                    attempt = attempt.saturating_add(1);
                }

                let wait_ms = jittered_backoff_ms(attempt);
                let mut slept = 0u64;
                while slept < wait_ms && ctx.running.load(Ordering::SeqCst) {
                    let step = (wait_ms - slept).min(150);
                    thread::sleep(Duration::from_millis(step));
                    slept += step;
                }
            }
        });
}
