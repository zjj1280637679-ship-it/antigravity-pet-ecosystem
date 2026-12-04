//! Embedded loopback HTTP server (`127.0.0.1:<port>`) implementing the full Desktop Pet
//! REST & static asset contract with zero-trust loopback Origin/Fetch-Metadata & session-token
//! protection, synchronous DWM-flushed capture masking, and guaranteed flush + Shutdown::Write.

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tao::event_loop::EventLoopProxy;

use crate::config::{
    val_as_bool, val_as_u64, validate_custom_atlas_path, ConfigPatchError, SharedPetState,
};
use crate::win32_helpers::{dwm_flush, get_primary_work_area, open_url_in_browser};
use crate::UserEvent;

pub const SSE_MAX_SUBSCRIBERS: usize = 16;

pub struct SseHub {
    boot_id: String,
    seq: AtomicU64,
    next_sub_id: AtomicU64,
    subscribers: Mutex<Vec<(u64, mpsc::SyncSender<String>)>>,
}

struct SseSubGuard {
    hub: Arc<SseHub>,
    sub_id: u64,
}

impl Drop for SseSubGuard {
    fn drop(&mut self) {
        self.hub.unsubscribe(self.sub_id);
    }
}

impl SseHub {
    pub fn new(boot_id: String) -> Self {
        Self {
            boot_id,
            seq: AtomicU64::new(0),
            next_sub_id: AtomicU64::new(1),
            subscribers: Mutex::new(Vec::new()),
        }
    }

    pub fn format_frame(&self, event: &str, data: &Value) -> String {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let payload = serde_json::to_string(data).unwrap_or_else(|_| "{}".to_string());
        format!(
            "id: {}:{}\nevent: {}\ndata: {}\n\n",
            self.boot_id, seq, event, payload
        )
    }

    fn subscribe(self: &Arc<Self>) -> Option<(SseSubGuard, mpsc::Receiver<String>)> {
        let mut subs = self.subscribers.lock().unwrap();
        if subs.len() >= SSE_MAX_SUBSCRIBERS {
            return None;
        }
        let sub_id = self.next_sub_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::sync_channel::<String>(32);
        subs.push((sub_id, tx));
        Some((
            SseSubGuard {
                hub: Arc::clone(self),
                sub_id,
            },
            rx,
        ))
    }

    fn unsubscribe(&self, sub_id: u64) {
        let mut subs = self.subscribers.lock().unwrap();
        subs.retain(|(id, _)| *id != sub_id);
    }

    pub fn publish(&self, event: &str, data: &Value) {
        let frame = self.format_frame(event, data);
        let mut subs = self.subscribers.lock().unwrap();
        subs.retain(|(_, tx)| match tx.try_send(frame.clone()) {
            Ok(()) => true,
            Err(mpsc::TrySendError::Full(_)) => true,
            Err(mpsc::TrySendError::Disconnected(_)) => false,
        });
    }

    #[cfg(test)]
    pub fn subscriber_count(&self) -> usize {
        self.subscribers.lock().unwrap().len()
    }
}

const FALLBACK_STAGE_HTML: &str = r#"<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;}
</style></head><body><script>
window.__DESKTOP_PET_SYNC__ = function(){};
</script></body></html>"#;

struct HttpRequest {
    method: String,
    raw_path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

pub fn start_http_server(
    port: u16,
    shared: Arc<Mutex<SharedPetState>>,
    sse_hub: Arc<SseHub>,
    proxy: EventLoopProxy<UserEvent>,
    running: Arc<AtomicBool>,
) -> std::io::Result<u16> {
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    let actual_port = listener.local_addr()?.port();
    listener.set_nonblocking(true)?;

    thread::Builder::new()
        .name("desktop-pet-http".to_string())
        .spawn(move || {
            while running.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _addr)) => {
                        let shared_c = Arc::clone(&shared);
                        let sse_c = Arc::clone(&sse_hub);
                        let proxy_c = proxy.clone();
                        let running_c = Arc::clone(&running);
                        thread::spawn(move || {
                            handle_client(stream, actual_port, shared_c, sse_c, proxy_c, running_c);
                        });
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(12));
                    }
                    Err(_) => {
                        if !running.load(Ordering::SeqCst) {
                            break;
                        }
                        thread::sleep(Duration::from_millis(30));
                    }
                }
            }
        })?;

    Ok(actual_port)
}

fn handle_client(
    mut stream: TcpStream,
    actual_port: u16,
    shared: Arc<Mutex<SharedPetState>>,
    sse_hub: Arc<SseHub>,
    proxy: EventLoopProxy<UserEvent>,
    running: Arc<AtomicBool>,
) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(2500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(2500)));

    let Some(req) = read_http_request(&mut stream) else {
        return;
    };

    // 1. Strict Host header validation (A1: prevents DNS rebinding; binds to actual port)
    let host_ok = req
        .headers
        .get("host")
        .map(|h| is_allowed_host(h, actual_port))
        .unwrap_or(false);
    if !host_ok {
        send_json(
            &mut stream,
            "403 Forbidden",
            &json!({ "ok": false, "error": "bad_host" }),
        );
        return;
    }

    // 2. Strict Fetch-Metadata & exact same-origin validation (A2: NEVER reflect arbitrary Origin!)
    if let Some(sfs) = req.headers.get("sec-fetch-site") {
        if sfs.trim().eq_ignore_ascii_case("cross-site") {
            send_json(
                &mut stream,
                "403 Forbidden",
                &json!({ "ok": false, "error": "forbidden_origin" }),
            );
            return;
        }
    }

    if let Some(orig) = req.headers.get("origin") {
        if !is_exact_same_origin(orig, actual_port) {
            send_json(
                &mut stream,
                "403 Forbidden",
                &json!({ "ok": false, "error": "forbidden_origin" }),
            );
            return;
        }
    }

    if req.method.eq_ignore_ascii_case("OPTIONS") {
        send_response(&mut stream, "204 No Content", "text/plain; charset=utf-8", b"");
        return;
    }

    let (path_only, query_str) = match req.raw_path.split_once('?') {
        Some((p, q)) => (p.to_string(), q),
        None => (req.raw_path.clone(), ""),
    };

    // Read plugin_root & expected session token cheaply
    let (plugin_root, expected_token) = {
        let g = shared.lock().unwrap();
        (g.plugin_root.clone(), g.session_token.clone())
    };

    // 3. Unconditional Session Token Validation (A3: NO "no-Origin" exemption!)
    let is_get_or_head = req.method == "GET" || req.method == "HEAD";
    let header_token = req
        .headers
        .get("x-dpet-token")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let query_token = if is_get_or_head
        && (path_only == "/api/custom-atlas" || path_only == "/api/events")
    {
        query_param(query_str, "token").filter(|s| !s.is_empty())
    } else {
        None
    };
    let provided_token = header_token.or(query_token);

    let token_valid = provided_token
        .as_deref()
        .map(|t| !expected_token.is_empty() && constant_time_eq(t.as_bytes(), expected_token.as_bytes()));

    if token_valid == Some(false) {
        send_json(
            &mut stream,
            "401 Unauthorized",
            &json!({ "ok": false, "error": "unauthorized_token" }),
        );
        return;
    }

    let requires_token = !is_get_or_head
        || path_only == "/api/config"
        || path_only == "/api/custom-atlas"
        || path_only == "/api/capture-mask"
        || path_only == "/api/events";

    if requires_token && token_valid != Some(true) {
        send_json(
            &mut stream,
            "401 Unauthorized",
            &json!({ "ok": false, "error": "unauthorized_token" }),
        );
        return;
    }

    match (req.method.as_str(), path_only.as_str()) {
        ("GET", "/") | ("GET", "/settings") | ("GET", "/settings.html") => {
            let p = plugin_root.join("ui").join("settings.html");
            match fs::read(&p) {
                Ok(bytes) => {
                    let injected = inject_dpet_token_html(&bytes, &expected_token);
                    send_response(
                        &mut stream,
                        "200 OK",
                        "text/html; charset=utf-8",
                        &injected,
                    );
                }
                Err(_) => send_json(
                    &mut stream,
                    "404 Not Found",
                    &json!({ "ok": false, "error": "settings_not_found" }),
                ),
            }
        }
        ("GET", "/stage") | ("GET", "/stage.html") => {
            let p = plugin_root.join("ui").join("stage.html");
            match fs::read(&p) {
                Ok(bytes) => {
                    let injected = inject_dpet_token_html(&bytes, &expected_token);
                    send_response(
                        &mut stream,
                        "200 OK",
                        "text/html; charset=utf-8",
                        &injected,
                    );
                }
                Err(_) => {
                    let injected =
                        inject_dpet_token_html(FALLBACK_STAGE_HTML.as_bytes(), &expected_token);
                    send_response(
                        &mut stream,
                        "200 OK",
                        "text/html; charset=utf-8",
                        &injected,
                    );
                }
            }
        }
        ("GET", "/api/catalog") => {
            let p = plugin_root.join("specs").join("desktop-pet-catalog.json");
            match fs::read(&p) {
                Ok(bytes) => send_response(
                    &mut stream,
                    "200 OK",
                    "application/json; charset=utf-8",
                    &bytes,
                ),
                Err(_) => send_json(
                    &mut stream,
                    "404 Not Found",
                    &json!({ "ok": false, "error": "catalog_not_found" }),
                ),
            }
        }
        ("GET", "/api/physics") => {
            let p = plugin_root.join("specs").join("desktop-pet-physics.json");
            match fs::read(&p) {
                Ok(bytes) => send_response(
                    &mut stream,
                    "200 OK",
                    "application/json; charset=utf-8",
                    &bytes,
                ),
                Err(_) => send_json(
                    &mut stream,
                    "404 Not Found",
                    &json!({ "ok": false, "error": "physics_not_found" }),
                ),
            }
        }
        ("GET", "/health") | ("GET", "/healthz") => {
            let (build_id, started_at) = {
                let g = shared.lock().unwrap();
                (g.build_id.clone(), g.started_at_ms)
            };
            send_json(
                &mut stream,
                "200 OK",
                &json!({
                    "ok": true,
                    "service": "desktop-pet",
                    "plugin": "desktop-pet",
                    "pid": std::process::id(),
                    "port": actual_port,
                    "buildId": build_id,
                    "startedAt": started_at
                }),
            );
        }
        ("GET", "/status") => {
            let (snap, reaped) = {
                let mut g = shared.lock().unwrap();
                let r = g.reap_expired_leases();
                (g.build_status_snapshot(), r)
            };
            if reaped {
                let _ = proxy.send_event(UserEvent::ApplyWindowConfig);
            }
            let bytes = serde_json::to_vec(&snap).unwrap_or_else(|_| b"{\"ok\":true}".to_vec());
            send_response(
                &mut stream,
                "200 OK",
                "application/json; charset=utf-8",
                &bytes,
            );
        }
        ("GET", "/api/events") => {
            let Some((_sub_guard, rx)) = sse_hub.subscribe() else {
                send_json(
                    &mut stream,
                    "503 Service Unavailable",
                    &json!({ "ok": false, "error": "sse_limit_reached" }),
                );
                return;
            };

            let (snap, reaped) = {
                let mut g = shared.lock().unwrap();
                let r = g.reap_expired_leases();
                (g.build_status_snapshot(), r)
            };
            if reaped {
                let _ = proxy.send_event(UserEvent::ApplyWindowConfig);
            }

            let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
            let header = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nVary: Origin\r\nConnection: keep-alive\r\n\r\n";
            if stream.write_all(header.as_bytes()).is_err() {
                return;
            }
            let init_val = serde_json::to_value(&snap).unwrap_or_else(|_| json!({ "ok": true }));
            let init_frame = sse_hub.format_frame("state_snapshot", &init_val);
            if stream.write_all(init_frame.as_bytes()).is_err() || stream.flush().is_err() {
                return;
            }

            let mut last_heartbeat = Instant::now();
            let mut probe_buf = [0u8; 16];
            while running.load(Ordering::SeqCst) {
                match rx.recv_timeout(Duration::from_millis(250)) {
                    Ok(frame) => {
                        if stream.write_all(frame.as_bytes()).is_err() || stream.flush().is_err() {
                            break;
                        }
                        last_heartbeat = Instant::now();
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        // Detect client EOF/reset promptly so subscriber slots are freed within 250ms
                        let _ = stream.set_nonblocking(true);
                        let closed = match stream.read(&mut probe_buf) {
                            Ok(0) => true,
                            Ok(_) => false,
                            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => false,
                            Err(_) => true,
                        };
                        let _ = stream.set_nonblocking(false);
                        if closed {
                            break;
                        }
                        if last_heartbeat.elapsed() >= Duration::from_secs(15) {
                            if stream.write_all(b": heartbeat\n\n").is_err()
                                || stream.flush().is_err()
                            {
                                break;
                            }
                            last_heartbeat = Instant::now();
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
            let _ = stream.shutdown(Shutdown::Both);
        }
        ("GET", "/api/config") => {
            let (snap, reaped) = {
                let mut g = shared.lock().unwrap();
                let r = g.reap_expired_leases();
                (g.build_status_snapshot(), r)
            };
            if reaped {
                let _ = proxy.send_event(UserEvent::ApplyWindowConfig);
            }
            send_json(
                &mut stream,
                "200 OK",
                &json!({
                    "ok": true,
                    "config": snap.config,
                    "durableVisible": snap.durable_visible,
                    "durableOpacity": snap.durable_opacity,
                    "effectiveVisible": snap.effective_visible,
                    "effectiveOpacity": snap.effective_opacity,
                    "captureMasked": snap.capture_masked,
                    "effectiveExcludeFromCapture": snap.effective_exclude_from_capture,
                    "activeLeases": snap.active_leases
                }),
            );
        }
        ("POST", "/api/config") => {
            let body_str = String::from_utf8_lossy(&req.body);
            let parsed = if body_str.trim().is_empty() {
                Value::Object(serde_json::Map::new())
            } else {
                match serde_json::from_str::<Value>(&body_str) {
                    Ok(v) if v.is_object() => v,
                    _ => {
                        send_json(
                            &mut stream,
                            "400 Bad Request",
                            &json!({ "ok": false, "error": "invalid_json" }),
                        );
                        return;
                    }
                }
            };

            let patch_res = {
                let mut g = shared.lock().unwrap();
                if let Value::Object(map) = parsed {
                    let persist = map
                        .get("persist")
                        .and_then(val_as_bool)
                        .unwrap_or(true);
                    match g.apply_config_patch(&map, persist) {
                        Ok(wc) => Ok((g.build_status_snapshot(), wc)),
                        Err(code) => Err(code),
                    }
                } else {
                    Ok((g.build_status_snapshot(), false))
                }
            };
            let (snap, win_changed) = match patch_res {
                Ok(v) => v,
                Err(ConfigPatchError::StaleFence) => {
                    send_json(
                        &mut stream,
                        "409 Conflict",
                        &json!({ "ok": false, "error": "stale_fence_token" }),
                    );
                    return;
                }
                Err(ConfigPatchError::BadRequest(code)) => {
                    send_json(
                        &mut stream,
                        "400 Bad Request",
                        &json!({ "ok": false, "error": code }),
                    );
                    return;
                }
            };
            if win_changed {
                let _ = proxy.send_event(UserEvent::ApplyWindowConfig);
            } else {
                let _ = proxy.send_event(UserEvent::SyncTrayAndStage);
            }
            if let Ok(val) = serde_json::to_value(&snap) {
                sse_hub.publish("state_delta", &val);
            }
            send_json(
                &mut stream,
                "200 OK",
                &json!({
                    "ok": true,
                    "config": snap.config,
                    "durableVisible": snap.durable_visible,
                    "durableOpacity": snap.durable_opacity,
                    "effectiveVisible": snap.effective_visible,
                    "effectiveOpacity": snap.effective_opacity,
                    "captureMasked": snap.capture_masked,
                    "effectiveExcludeFromCapture": snap.effective_exclude_from_capture,
                    "activeLeases": snap.active_leases,
                    "anchor": snap.anchor,
                    "transition": snap.transition
                }),
            );
        }
        ("GET", "/api/capture-mask") => {
            let (mask, durable_excl, eff_excl, reaped) = {
                let mut g = shared.lock().unwrap();
                let r = g.reap_expired_leases();
                (
                    g.active_capture_mask(),
                    g.durable_cfg.exclude_from_capture,
                    g.effective_exclude_from_capture(),
                    r,
                )
            };
            if reaped {
                let _ = proxy.send_event(UserEvent::ApplyWindowConfig);
            }
            send_json(
                &mut stream,
                "200 OK",
                &json!({
                    "ok": true,
                    "masked": mask.is_some(),
                    "token": mask.as_ref().map(|m| m.token.as_str()),
                    "expiresAtMs": mask.as_ref().map(|m| m.expires_at_ms),
                    "durableExcludeFromCapture": durable_excl,
                    "effectiveExcludeFromCapture": eff_excl
                }),
            );
        }
        ("POST", "/api/capture-mask") => {
            let body_str = String::from_utf8_lossy(&req.body);
            let parsed = serde_json::from_str::<Value>(&body_str).unwrap_or(Value::Null);
            let action = parsed
                .get("action")
                .or_else(|| parsed.get("phase"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("");
            let req_token = parsed.get("token").and_then(|v| v.as_str());
            let ttl_ms = parsed.get("ttlMs").and_then(val_as_u64);

            match action {
                "begin" | "mask_start" | "mask_begin" => {
                    let (lease, durable_excl, eff_excl, snap_val) = {
                        let mut g = shared.lock().unwrap();
                        let l = g.begin_capture_mask(req_token, ttl_ms);
                        let s = serde_json::to_value(g.build_status_snapshot()).ok();
                        (
                            l,
                            g.durable_cfg.exclude_from_capture,
                            g.effective_exclude_from_capture(),
                            s,
                        )
                    };
                    let dwm_flushed = apply_capture_mask_sync(&proxy);
                    if let Some(val) = snap_val {
                        sse_hub.publish("state_delta", &val);
                    }
                    send_json(
                        &mut stream,
                        "200 OK",
                        &json!({
                            "ok": true,
                            "acked": true,
                            "masked": true,
                            "dwmFlushed": dwm_flushed,
                            "token": lease.token,
                            "expiresAtMs": lease.expires_at_ms,
                            "durableExcludeFromCapture": durable_excl,
                            "effectiveExcludeFromCapture": eff_excl
                        }),
                    );
                }
                "end" | "mask_end" => {
                    let (active_after, durable_excl, eff_excl, snap_val) = {
                        let mut g = shared.lock().unwrap();
                        let _ = g.end_capture_mask(req_token);
                        let s = serde_json::to_value(g.build_status_snapshot()).ok();
                        (
                            g.active_capture_mask(),
                            g.durable_cfg.exclude_from_capture,
                            g.effective_exclude_from_capture(),
                            s,
                        )
                    };
                    let dwm_flushed = apply_capture_mask_sync(&proxy);
                    if let Some(val) = snap_val {
                        sse_hub.publish("state_delta", &val);
                    }
                    send_json(
                        &mut stream,
                        "200 OK",
                        &json!({
                            "ok": true,
                            "acked": true,
                            "masked": active_after.is_some(),
                            "dwmFlushed": dwm_flushed,
                            "token": active_after.as_ref().map(|m| m.token.as_str()),
                            "expiresAtMs": active_after.as_ref().map(|m| m.expires_at_ms),
                            "durableExcludeFromCapture": durable_excl,
                            "effectiveExcludeFromCapture": eff_excl
                        }),
                    );
                }
                _ => {
                    send_json(
                        &mut stream,
                        "400 Bad Request",
                        &json!({ "ok": false, "error": "invalid_action" }),
                    );
                }
            }
        }
        ("POST", "/api/lease/release") => {
            let body_str = String::from_utf8_lossy(&req.body);
            let parsed = serde_json::from_str::<Value>(&body_str).unwrap_or(Value::Null);

            let rel_res = {
                let mut g = shared.lock().unwrap();
                match parsed {
                    Value::Object(ref map) => g
                        .release_lease_with_fence(map)
                        .map(|count| (count, g.build_status_snapshot())),
                    _ => Ok((g.release_lease(None), g.build_status_snapshot())),
                }
            };
            let (released, snap) = match rel_res {
                Ok(v) => v,
                Err(ConfigPatchError::StaleFence) => {
                    send_json(
                        &mut stream,
                        "409 Conflict",
                        &json!({ "ok": false, "error": "stale_fence_token" }),
                    );
                    return;
                }
                Err(ConfigPatchError::BadRequest(code)) => {
                    send_json(
                        &mut stream,
                        "400 Bad Request",
                        &json!({ "ok": false, "error": code }),
                    );
                    return;
                }
            };
            let _ = proxy.send_event(UserEvent::ApplyWindowConfig);
            if let Ok(val) = serde_json::to_value(&snap) {
                sse_hub.publish("state_delta", &val);
            }
            send_json(
                &mut stream,
                "200 OK",
                &json!({
                    "ok": true,
                    "released": released,
                    "config": snap.config,
                    "durableVisible": snap.durable_visible,
                    "durableOpacity": snap.durable_opacity,
                    "effectiveVisible": snap.effective_visible,
                    "effectiveOpacity": snap.effective_opacity,
                    "activeLeases": snap.active_leases
                }),
            );
        }
        ("POST", "/api/trigger") => {
            let body_str = String::from_utf8_lossy(&req.body);
            let parsed = serde_json::from_str::<Value>(&body_str).unwrap_or(Value::Null);
            let kind = parsed
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("wave");
            let text = parsed
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let preserve_visibility = parsed
                .get("preserveVisibility")
                .and_then(val_as_bool)
                .unwrap_or(false);

            let (fsm_state, snap_val) = {
                let mut g = shared.lock().unwrap();
                let s = g.apply_trigger(kind, text, preserve_visibility);
                let v = serde_json::to_value(g.build_status_snapshot()).ok();
                (s, v)
            };
            let _ = proxy.send_event(UserEvent::ApplyWindowConfig);
            if let Some(val) = snap_val {
                sse_hub.publish("state_delta", &val);
            }
            send_json(
                &mut stream,
                "200 OK",
                &json!({ "ok": true, "fsmState": fsm_state }),
            );
        }
        ("POST", "/api/reset-position") => {
            let wa = get_primary_work_area();
            let (x, y, snap_val) = {
                let mut g = shared.lock().unwrap();
                let (nx, ny) = g.reset_to_bottom_right(wa);
                let v = serde_json::to_value(g.build_status_snapshot()).ok();
                (nx, ny, v)
            };
            let _ = proxy.send_event(UserEvent::MoveWindow(x, y));
            let _ = proxy.send_event(UserEvent::ApplyWindowConfig);
            if let Some(val) = snap_val {
                sse_hub.publish("state_delta", &val);
            }
            send_json(
                &mut stream,
                "200 OK",
                &json!({ "ok": true, "x": x, "y": y }),
            );
        }
        ("POST", "/api/open-settings") => {
            let url = {
                let g = shared.lock().unwrap();
                format!("http://127.0.0.1:{}/settings", g.http_port)
            };
            open_url_in_browser(&url);
            send_json(&mut stream, "200 OK", &json!({ "ok": true, "url": url }));
        }
        ("POST", "/api/quit") | ("POST", "/api/shutdown") => {
            {
                let g = shared.lock().unwrap();
                g.remove_runtime_file();
            }
            send_json(
                &mut stream,
                "200 OK",
                &json!({ "ok": true, "quitting": true }),
            );
            running.store(false, Ordering::SeqCst);
            let _ = proxy.send_event(UserEvent::Quit);
        }
        ("GET", "/api/custom-atlas") => {
            let atlas_path = {
                let g = shared.lock().unwrap();
                g.effective_cfg().custom_atlas_path
            };
            let trimmed = atlas_path.trim();
            if trimmed.is_empty() {
                send_json(
                    &mut stream,
                    "404 Not Found",
                    &json!({ "ok": false, "error": "no_custom_atlas" }),
                );
                return;
            }
            match validate_custom_atlas_path(trimmed) {
                Ok(canonical) => {
                    let ext = canonical
                        .extension()
                        .and_then(|e| e.to_str())
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    let ct = match ext.as_str() {
                        "png" => "image/png",
                        "webp" => "image/webp",
                        _ => {
                            send_json(
                                &mut stream,
                                "400 Bad Request",
                                &json!({ "ok": false, "error": "invalid_custom_atlas_path" }),
                            );
                            return;
                        }
                    };
                    match fs::read(&canonical) {
                        Ok(bytes) => send_response(&mut stream, "200 OK", ct, &bytes),
                        Err(_) => send_json(
                            &mut stream,
                            "404 Not Found",
                            &json!({ "ok": false, "error": "custom_atlas_not_found" }),
                        ),
                    }
                }
                Err("custom_atlas_not_found") => send_json(
                    &mut stream,
                    "404 Not Found",
                    &json!({ "ok": false, "error": "custom_atlas_not_found" }),
                ),
                Err(code) => send_json(
                    &mut stream,
                    "400 Bad Request",
                    &json!({ "ok": false, "error": code }),
                ),
            }
        }
        ("GET", "/api/asset") => {
            let rel_param = query_param(query_str, "path").unwrap_or_default();
            match safe_resolve_dynamic_asset(&plugin_root, &rel_param) {
                AssetResolve::Ok(full) => match fs::read(&full) {
                    Ok(bytes) => {
                        let ct = mime_for_path(&full);
                        send_response(&mut stream, "200 OK", ct, &bytes);
                    }
                    Err(_) => send_json(
                        &mut stream,
                        "404 Not Found",
                        &json!({ "ok": false, "error": "asset_not_found" }),
                    ),
                },
                AssetResolve::Forbidden => send_json(
                    &mut stream,
                    "403 Forbidden",
                    &json!({ "ok": false, "error": "forbidden_asset_path" }),
                ),
                AssetResolve::NotFound => send_json(
                    &mut stream,
                    "404 Not Found",
                    &json!({ "ok": false, "error": "asset_not_found" }),
                ),
            }
        }
        ("GET", p) if p.starts_with("/assets/") => {
            if let Some(full) = safe_resolve_asset(&plugin_root, p) {
                if let Ok(bytes) = fs::read(&full) {
                    let ct = mime_for_path(&full);
                    send_response(&mut stream, "200 OK", ct, &bytes);
                    return;
                }
            }
            send_json(
                &mut stream,
                "404 Not Found",
                &json!({ "ok": false, "error": "asset_not_found" }),
            );
        }
        _ => {
            send_json(
                &mut stream,
                "404 Not Found",
                &json!({ "ok": false, "error": "not_found" }),
            );
        }
    }
}

fn apply_capture_mask_sync(proxy: &EventLoopProxy<UserEvent>) -> bool {
    let (tx, rx) = mpsc::sync_channel::<(bool, bool)>(1);
    if proxy.send_event(UserEvent::ApplyCaptureMask(tx)).is_ok() {
        if let Ok((_aff_ok, flushed)) = rx.recv_timeout(Duration::from_millis(800)) {
            return flushed;
        }
    }
    dwm_flush()
}

/// Strict A1 Host allowlist: ONLY `127.0.0.1:<port>`, `localhost:<port>`, or `[::1]:<port>`
/// matching the actual bound port (case-insensitive).
pub fn is_allowed_host(host: &str, actual_port: u16) -> bool {
    let trimmed = host.trim();
    if trimmed.is_empty()
        || trimmed.contains('\r')
        || trimmed.contains('\n')
        || trimmed.contains(' ')
        || trimmed.contains('/')
        || trimmed.contains('@')
    {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    let expected_v4 = format!("127.0.0.1:{}", actual_port);
    let expected_lh = format!("localhost:{}", actual_port);
    let expected_v6 = format!("[::1]:{}", actual_port);
    if lower == expected_v4 || lower == expected_lh || lower == expected_v6 {
        return true;
    }
    actual_port == 80 && matches!(lower.as_str(), "127.0.0.1" | "localhost" | "[::1]")
}

/// Strict A2 exact same-origin check: ONLY `http://127.0.0.1:<port>`, `http://localhost:<port>`,
/// or `http://[::1]:<port>` matching the actual bound port.
pub fn is_exact_same_origin(origin: &str, actual_port: u16) -> bool {
    let trimmed = origin.trim();
    if trimmed.is_empty()
        || trimmed.contains('\r')
        || trimmed.contains('\n')
        || trimmed.eq_ignore_ascii_case("null")
    {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("http://") else {
        return false;
    };
    is_allowed_host(rest, actual_port)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn query_param(query: &str, name: &str) -> Option<String> {
    if query.is_empty() {
        return None;
    }
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        if percent_decode(k) == name {
            return Some(percent_decode(v));
        }
    }
    None
}

fn inject_dpet_token_html(raw_bytes: &[u8], token: &str) -> Vec<u8> {
    let raw = String::from_utf8_lossy(raw_bytes);
    let safe_tok = serde_json::to_string(token).unwrap_or_else(|_| "\"\"".to_string());
    let script = format!(
        r#"<script id="dpet-token-bootstrap">(function(){{const t={};window.__DPET_TOKEN__=t;const f=window.fetch.bind(window);window.fetch=function(input,init){{try{{const rawUrl=typeof input==="string"?input:(input&&typeof input.url==="string"?input.url:String(input));const u=new URL(rawUrl,window.location.origin);if(u.origin===window.location.origin){{const next=init?Object.assign({{}},init):{{}};const h=new Headers(next.headers||(input&&typeof input==="object"?input.headers:undefined)||{{}});if(!h.has("X-DPET-Token"))h.set("X-DPET-Token",t);next.headers=h;return f(input,next);}}}}catch(_){{}}return f(input,init);}};}})();</script>"#,
        safe_tok
    );
    let out = if let Some(idx) = raw.find("</head>") {
        format!("{}{}\n{}", &raw[..idx], script, &raw[idx..])
    } else {
        format!("{}\n{}", script, raw)
    };
    out.into_bytes()
}

fn read_http_request(stream: &mut TcpStream) -> Option<HttpRequest> {
    let mut data: Vec<u8> = Vec::with_capacity(2048);
    let mut chunk = [0u8; 4096];
    let mut header_end: Option<usize> = None;
    let mut content_length: usize = 0;

    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                data.extend_from_slice(&chunk[..n]);
                if header_end.is_none() {
                    if let Some(pos) = find_subsequence(&data, b"\r\n\r\n") {
                        header_end = Some(pos);
                        let hdr_str = String::from_utf8_lossy(&data[..pos]);
                        for line in hdr_str.split("\r\n").skip(1) {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    content_length = v.trim().parse::<usize>().unwrap_or(0);
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    let body_have = data.len().saturating_sub(end + 4);
                    if body_have >= content_length {
                        break;
                    }
                }
                if data.len() > 2 * 1024 * 1024 {
                    return None;
                }
            }
            Err(_) => break,
        }
    }

    let end = header_end?;
    let hdr_str = String::from_utf8_lossy(&data[..end]);
    let mut lines = hdr_str.split("\r\n");
    let first_line = lines.next()?;
    let mut parts = first_line.split_whitespace();
    let method = parts.next()?.to_ascii_uppercase();
    let raw_path = parts.next()?.to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let body_start = end + 4;
    let body_end = (body_start + content_length).min(data.len());
    let body = if content_length > 0 && body_start <= body_end {
        data[body_start..body_end].to_vec()
    } else if body_start < data.len() {
        data[body_start..].to_vec()
    } else {
        Vec::new()
    };

    Some(HttpRequest {
        method,
        raw_path,
        headers,
        body,
    })
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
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
    String::from_utf8_lossy(&out).into_owned()
}

fn safe_resolve_asset(plugin_root: &Path, url_path: &str) -> Option<PathBuf> {
    let decoded = percent_decode(url_path);
    let rel = decoded.strip_prefix("/assets/")?;
    if rel.is_empty() || rel.contains("..") || rel.contains('\\') || rel.contains('\0') {
        return None;
    }
    let mut rel_path = PathBuf::new();
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return None;
        }
        rel_path.push(seg);
    }
    for comp in rel_path.components() {
        if !matches!(comp, Component::Normal(_)) {
            return None;
        }
    }
    let assets_root = fs::canonicalize(plugin_root.join("assets")).ok()?;
    let target = fs::canonicalize(assets_root.join(rel_path)).ok()?;
    if target.starts_with(&assets_root) && target.is_file() {
        Some(target)
    } else {
        None
    }
}

enum AssetResolve {
    Ok(PathBuf),
    Forbidden,
    NotFound,
}

fn safe_resolve_dynamic_asset(plugin_root: &Path, raw_rel: &str) -> AssetResolve {
    let trimmed = raw_rel.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return AssetResolve::Forbidden;
    }
    let normalized = trimmed.replace('\\', "/");
    if normalized.starts_with('/')
        || normalized.contains("..")
        || (normalized.len() >= 2 && normalized.as_bytes()[1] == b':')
    {
        return AssetResolve::Forbidden;
    }
    let (base_dir_name, sub_rel) = if let Some(rest) = normalized.strip_prefix("assets/") {
        ("assets", rest)
    } else if let Some(rest) = normalized.strip_prefix("ui/") {
        ("ui", rest)
    } else {
        ("assets", normalized.as_str())
    };
    if sub_rel.is_empty() {
        return AssetResolve::Forbidden;
    }
    let mut rel_path = PathBuf::new();
    for seg in sub_rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return AssetResolve::Forbidden;
        }
        rel_path.push(seg);
    }
    for comp in rel_path.components() {
        if !matches!(comp, Component::Normal(_)) {
            return AssetResolve::Forbidden;
        }
    }
    let Ok(allowed_root) = fs::canonicalize(plugin_root.join(base_dir_name)) else {
        return AssetResolve::NotFound;
    };
    let candidate = allowed_root.join(&rel_path);
    let Ok(target) = fs::canonicalize(&candidate) else {
        return AssetResolve::NotFound;
    };
    if !target.starts_with(&allowed_root) {
        return AssetResolve::Forbidden;
    }
    if target.is_file() {
        AssetResolve::Ok(target)
    } else {
        AssetResolve::NotFound
    }
}

fn mime_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "json" => "application/json; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn send_json(stream: &mut TcpStream, status: &str, value: &Value) {
    let bytes = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
    send_response(stream, status, "application/json; charset=utf-8", &bytes);
}

fn send_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
    let header = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nVary: Origin\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        status,
        content_type,
        body.len(),
    );
    let _ = stream.write_all(header.as_bytes());
    if !body.is_empty() {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
    let _ = stream.shutdown(Shutdown::Write);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_and_origin_enforce_exact_bound_port() {
        assert!(is_allowed_host("127.0.0.1:19530", 19530));
        assert!(is_allowed_host("localhost:19530", 19530));
        assert!(is_allowed_host("LOCALHOST:19530", 19530));
        assert!(is_allowed_host("[::1]:19530", 19530));
        assert!(!is_allowed_host("127.0.0.1:19531", 19530));
        assert!(!is_allowed_host("evil.attacker.com:19530", 19530));
        assert!(!is_allowed_host("localhost", 19530));
        assert!(!is_allowed_host("", 19530));

        assert!(is_exact_same_origin("http://127.0.0.1:19530", 19530));
        assert!(is_exact_same_origin("http://localhost:19530", 19530));
        assert!(is_exact_same_origin("http://[::1]:19530", 19530));
        // Cross-port loopback origin MUST be rejected (fixes CORS token leak!)
        assert!(!is_exact_same_origin("http://localhost:3000", 19530));
        assert!(!is_exact_same_origin("http://127.0.0.1:3000", 19530));
        assert!(!is_exact_same_origin("https://evil.example", 19530));
        assert!(!is_exact_same_origin("null", 19530));
    }

    #[test]
    fn sse_hub_enforces_16_subscriber_cap_and_releases_on_drop() {
        let hub = Arc::new(SseHub::new("boot-test-1".to_string()));
        let mut subs = Vec::new();
        for _ in 0..SSE_MAX_SUBSCRIBERS {
            subs.push(hub.subscribe().expect("within 16-subscriber cap"));
        }
        assert_eq!(hub.subscriber_count(), SSE_MAX_SUBSCRIBERS);
        assert!(hub.subscribe().is_none(), "17th subscriber must be rejected");

        hub.publish("state_delta", &json!({ "ok": true }));
        let frame = subs[0].1.try_recv().expect("subscriber receives published frame");
        assert!(frame.starts_with("id: boot-test-1:1\nevent: state_delta\ndata: "));

        // Drop one guard -> slot immediately becomes available
        subs.pop();
        assert_eq!(hub.subscriber_count(), SSE_MAX_SUBSCRIBERS - 1);
        assert!(hub.subscribe().is_some());
    }
}
