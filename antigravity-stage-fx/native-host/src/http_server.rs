//! Embedded loopback HTTP server (`127.0.0.1:<port>` or ephemeral `:0`) implementing the full
//! Stage FX REST, static asset, preview, Mask-ACK, blocking Yield Dynamic Island API,
//! and MM-04 Zero-Trust Loopback Origin / Fetch-Metadata / X-SFX-Token security baseline.

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

use crate::config::{val_as_f64, val_as_i32, YieldResult};
use crate::{RuntimeCtx, UserEvent};

pub const MAX_SSE_CLIENTS: usize = 16;
pub const MAX_YIELD_WAITERS: usize = 4;

struct AtomicSlotGuard {
    counter: Arc<std::sync::atomic::AtomicUsize>,
}

impl AtomicSlotGuard {
    fn try_acquire(counter: &Arc<std::sync::atomic::AtomicUsize>, max: usize) -> Option<Self> {
        let mut cur = counter.load(Ordering::SeqCst);
        loop {
            if cur >= max {
                return None;
            }
            match counter.compare_exchange(cur, cur + 1, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => {
                    return Some(Self {
                        counter: Arc::clone(counter),
                    })
                }
                Err(next) => cur = next,
            }
        }
    }
}

impl Drop for AtomicSlotGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::SeqCst);
    }
}

const FALLBACK_STAGE_HTML: &str = r#"<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;}
</style></head><body><script>
window.__STAGE_FX_SYNC__ = function(){};
</script></body></html>"#;

/// Binds `127.0.0.1:<port>` (pass `0` for ephemeral OS-assigned port) and returns `(listener, actual_port)`
/// so callers can atomically publish `runtime.json` BEFORE accepting any HTTP request.
pub fn bind_http_listener(port: u16) -> std::io::Result<(TcpListener, u16)> {
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    let actual_port = listener.local_addr()?.port();
    listener.set_nonblocking(true)?;
    Ok((listener, actual_port))
}

/// Spawns the HTTP accept loop on a pre-bound non-blocking `TcpListener`.
pub fn serve_http_listener(
    listener: TcpListener,
    actual_port: u16,
    ctx: Arc<RuntimeCtx>,
) -> std::io::Result<()> {
    let running = Arc::clone(&ctx.running);
    thread::Builder::new()
        .name("stage-fx-http".to_string())
        .spawn(move || {
            while running.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _addr)) => {
                        let ctx_c = Arc::clone(&ctx);
                        thread::spawn(move || {
                            handle_client(stream, actual_port, ctx_c);
                        });
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => {
                        if !running.load(Ordering::SeqCst) {
                            break;
                        }
                        thread::sleep(Duration::from_millis(25));
                    }
                }
            }
        })?;

    Ok(())
}

struct ParsedRequest {
    method: String,
    raw_path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

/// LOOPBACK-AUTH v2 (A1): Strict Host validation bound to actual listening port.
/// Permits ONLY `127.0.0.1:<port>`, `localhost:<port>`, or `[::1]:<port>` (case-insensitive).
pub fn is_allowed_loopback_host(host: &str, actual_port: u16) -> bool {
    if actual_port == 0 {
        return false;
    }
    let trimmed = host.trim();
    if trimmed.is_empty() || trimmed.contains('\r') || trimmed.contains('\n') {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower == format!("127.0.0.1:{}", actual_port)
        || lower == format!("localhost:{}", actual_port)
        || lower == format!("[::1]:{}", actual_port)
}

/// LOOPBACK-AUTH v2 (A2): Strict exact same-origin check bound to actual listening port.
/// Permits ONLY `http://127.0.0.1:<port>`, `http://localhost:<port>`, or `http://[::1]:<port>`.
/// Cross-port loopback origins (e.g. `http://localhost:3000`) are strictly REJECTED.
pub fn is_exact_same_origin(origin: &str, actual_port: u16) -> bool {
    if actual_port == 0 {
        return false;
    }
    let trimmed = origin.trim();
    if trimmed.is_empty() || trimmed.contains('\r') || trimmed.contains('\n') {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower == format!("http://127.0.0.1:{}", actual_port)
        || lower == format!("http://localhost:{}", actual_port)
        || lower == format!("http://[::1]:{}", actual_port)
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

fn extract_query_param(raw_path: &str, key: &str) -> Option<String> {
    let query = raw_path.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k.eq_ignore_ascii_case(key) {
                return Some(percent_decode(v));
            }
        }
    }
    None
}

/// LOOPBACK-AUTH v2 (A3): All non-GET/non-OPTIONS methods and sensitive GET routes
/// ALWAYS require a valid session token regardless of whether `Origin` is present.
pub fn requires_session_token(method: &str, path_only: &str) -> bool {
    if method.eq_ignore_ascii_case("OPTIONS") {
        return false;
    }
    if !method.eq_ignore_ascii_case("GET") {
        return true;
    }
    matches!(
        path_only,
        "/api/config" | "/api/events" | "/api/shutdown" | "/api/custom-sprite" | "/api/custom-atlas"
    )
}

fn inject_token_script(html_bytes: &[u8], token: &str) -> Vec<u8> {
    if token.is_empty() {
        return html_bytes.to_vec();
    }
    let html = String::from_utf8_lossy(html_bytes);
    let snippet = format!(
        "<script>(function(){{const t=\"{}\";window.__SFX_TOKEN__=t;const f=window.fetch.bind(window);window.fetch=function(i,n){{try{{const u=new URL(typeof i===\"string\"?i:(i&&i.url)||\"\",window.location.href);if(u.origin===window.location.origin){{n=Object.assign({{}},n||{{}});const h=new Headers(n.headers||(typeof Request!==\"undefined\"&&i instanceof Request?i.headers:undefined));if(!h.has(\"X-SFX-Token\"))h.set(\"X-SFX-Token\",t);n.headers=h;}}}}catch(_e){{}}return f(i,n);}};}})();</script>",
        token
    );
    if let Some(pos) = html.find("<head>") {
        let idx = pos + "<head>".len();
        let mut out = String::with_capacity(html.len() + snippet.len() + 2);
        out.push_str(&html[..idx]);
        out.push('\n');
        out.push_str(&snippet);
        out.push_str(&html[idx..]);
        out.into_bytes()
    } else if let Some(pos) = html.find("<HEAD>") {
        let idx = pos + "<HEAD>".len();
        let mut out = String::with_capacity(html.len() + snippet.len() + 2);
        out.push_str(&html[..idx]);
        out.push('\n');
        out.push_str(&snippet);
        out.push_str(&html[idx..]);
        out.into_bytes()
    } else {
        let mut out = String::with_capacity(html.len() + snippet.len() + 2);
        out.push_str(&snippet);
        out.push('\n');
        out.push_str(&html);
        out.into_bytes()
    }
}

fn handle_client(mut stream: TcpStream, actual_port: u16, ctx: Arc<RuntimeCtx>) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(3000)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(3000)));

    let Some(req) = read_http_request(&mut stream) else {
        return;
    };

    let method = req.method;
    let raw_path = req.raw_path;
    let body_bytes = req.body;
    let path_only = raw_path.split('?').next().unwrap_or("/").to_string();

    // LOOPBACK-AUTH v2 (A1): Strict Host validation bound to actual_port (blocks DNS Rebinding)
    let host_ok = req
        .headers
        .get("host")
        .map(|h| is_allowed_loopback_host(h, actual_port))
        .unwrap_or(false);
    if !host_ok {
        send_json(
            &mut stream,
            "403 Forbidden",
            &json!({ "ok": false, "error": "bad_host" }),
            None,
        );
        return;
    }

    // LOOPBACK-AUTH v2 (A2): Strict Fetch-Metadata & exact same-origin validation
    if let Some(sfs) = req.headers.get("sec-fetch-site") {
        if sfs.trim().eq_ignore_ascii_case("cross-site") {
            send_json(
                &mut stream,
                "403 Forbidden",
                &json!({ "ok": false, "error": "forbidden_origin" }),
                None,
            );
            return;
        }
    }

    let origin_header = req.headers.get("origin").map(|s| s.trim().to_string());
    let cors_origin: Option<&str> = match origin_header.as_deref() {
        Some(orig) if !orig.is_empty() => {
            if !is_exact_same_origin(orig, actual_port) {
                send_json(
                    &mut stream,
                    "403 Forbidden",
                    &json!({ "ok": false, "error": "forbidden_origin" }),
                    None,
                );
                return;
            }
            Some(orig)
        }
        _ => None,
    };

    if method.eq_ignore_ascii_case("OPTIONS") {
        send_response(
            &mut stream,
            "204 No Content",
            "text/plain; charset=utf-8",
            b"",
            cors_origin,
        );
        return;
    }

    // LOOPBACK-AUTH v2 (A3): Unconditional session token enforcement on ALL non-GET & sensitive GETs
    // (no Origin-absent bypass; `?token=` ONLY accepted for GET <img>/EventSource requests).
    let provided_token = req
        .headers
        .get("x-sfx-token")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            if method.eq_ignore_ascii_case("GET") {
                extract_query_param(&raw_path, "token")
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            } else {
                None
            }
        });

    let token_valid = provided_token
        .as_deref()
        .map(|t| !ctx.runtime_token.is_empty() && constant_time_eq(t.as_bytes(), ctx.runtime_token.as_bytes()))
        .unwrap_or(false);

    if !ctx.runtime_token.is_empty()
        && ((requires_session_token(&method, &path_only) && !token_valid)
            || (provided_token.is_some() && !token_valid))
    {
        send_json(
            &mut stream,
            "401 Unauthorized",
            &json!({ "ok": false, "error": "unauthorized_token" }),
            cors_origin,
        );
        return;
    }

    let plugin_root = {
        let g = ctx.state.lock().unwrap();
        g.plugin_root.clone()
    };

    match (method.as_str(), path_only.as_str()) {
        ("GET", "/") | ("GET", "/settings") | ("GET", "/settings.html") => {
            let p = plugin_root.join("ui").join("settings.html");
            match fs::read(&p) {
                Ok(bytes) => {
                    let injected = inject_token_script(&bytes, &ctx.runtime_token);
                    send_response(
                        &mut stream,
                        "200 OK",
                        "text/html; charset=utf-8",
                        &injected,
                        cors_origin,
                    )
                }
                Err(_) => send_json(
                    &mut stream,
                    "404 Not Found",
                    &json!({ "ok": false, "error": "settings_not_found" }),
                    cors_origin,
                ),
            }
        }
        ("GET", "/stage") | ("GET", "/stage.html") => {
            let p = plugin_root.join("ui").join("stage.html");
            match fs::read(&p) {
                Ok(bytes) => {
                    let injected = inject_token_script(&bytes, &ctx.runtime_token);
                    send_response(
                        &mut stream,
                        "200 OK",
                        "text/html; charset=utf-8",
                        &injected,
                        cors_origin,
                    )
                }
                Err(_) => send_response(
                    &mut stream,
                    "200 OK",
                    "text/html; charset=utf-8",
                    FALLBACK_STAGE_HTML.as_bytes(),
                    cors_origin,
                ),
            }
        }
        ("GET", "/api/catalog") => {
            let p = plugin_root.join("specs").join("skins-catalog.json");
            match fs::read(&p) {
                Ok(bytes) => send_response(
                    &mut stream,
                    "200 OK",
                    "application/json; charset=utf-8",
                    &bytes,
                    cors_origin,
                ),
                Err(_) => send_json(
                    &mut stream,
                    "404 Not Found",
                    &json!({ "ok": false, "error": "catalog_not_found" }),
                    cors_origin,
                ),
            }
        }
        ("GET", "/api/policies") => {
            let mut out = serde_json::Map::new();
            if let Ok(raw) = fs::read_to_string(plugin_root.join("specs").join("chasing-kinematics.json")) {
                if let Ok(Value::Object(kin)) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) {
                    if let Some(pl) = kin.get("placement") {
                        out.insert("placement".to_string(), pl.clone());
                    }
                }
            }
            if let Ok(raw) = fs::read_to_string(plugin_root.join("specs").join("fx-choreography.json")) {
                if let Ok(Value::Object(ch)) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) {
                    if let Some(tp) = ch.get("typingPointerPolicies") {
                        out.insert("typingPointerPolicies".to_string(), tp.clone());
                    }
                    if let Some(afp) = ch.get("actorFxPolicies") {
                        out.insert("actorFxPolicies".to_string(), afp.clone());
                    }
                    if let Some(isf) = ch.get("injectedSourceFilters") {
                        out.insert("injectedSourceFilters".to_string(), isf.clone());
                    }
                }
            }
            if !out.contains_key("actorFxPolicies") {
                if let Ok(raw) = fs::read_to_string(plugin_root.join("specs").join("skins-catalog.json")) {
                    if let Ok(Value::Object(cat)) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) {
                        if let Some(afp) = cat.get("actorFxPolicies") {
                            out.insert("actorFxPolicies".to_string(), afp.clone());
                        }
                    }
                }
            }
            send_json(&mut stream, "200 OK", &Value::Object(out), cors_origin);
        }
        ("GET", "/status") | ("GET", "/health") | ("GET", "/healthz") | ("GET", "/probe") => {
            let (mut resp, _) = ctx.dispatch_command(&json!({ "cmd": "status" }));
            let frame = {
                let g = ctx.state.lock().unwrap();
                g.build_stage_frame_json(ctx.cursor_guard.is_suppressed())
            };
            if let Value::Object(ref mut m) = resp {
                m.insert("frame".to_string(), frame);
                m.insert(
                    "recoveredDirtyCursor".to_string(),
                    json!(ctx.recovered_dirty_cursor),
                );
            }
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("GET", "/api/events") => {
            handle_sse_events(stream, &ctx, cors_origin);
        }
        ("GET", "/api/config") => {
            let (resp, _) = ctx.dispatch_command(&json!({ "cmd": "get_config" }));
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("POST", "/api/config") => {
            let mut map = parse_json_object(&body_bytes);
            // LOOPBACK-AUTH v2 (A6): Validate non-empty customSpritePath / customAtlasPath before applying
            for path_key in ["customSpritePath", "customAtlasPath"] {
                if let Some(raw_p) = map.get(path_key).and_then(|v| v.as_str()) {
                    let trimmed = raw_p.trim();
                    if !trimmed.is_empty() {
                        if let Err(reason) = crate::win32_ops::validate_custom_image_path(trimmed) {
                            send_json(
                                &mut stream,
                                "400 Bad Request",
                                &json!({
                                    "ok": false,
                                    "error": "invalid_custom_image_path",
                                    "field": path_key,
                                    "reason": reason
                                }),
                                cors_origin,
                            );
                            return;
                        }
                    }
                }
            }
            // Contract v3-A: Fencing Token monotonic check before mutating state
            if map.contains_key("fence") {
                let owner = map
                    .get("leaseOwner")
                    .or_else(|| map.get("leaseId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("default");
                let fence_res = {
                    let mut g = ctx.state.lock().unwrap();
                    g.check_and_record_fence(owner, map.get("fence"))
                };
                if let Err(code) = fence_res {
                    send_json(
                        &mut stream,
                        "409 Conflict",
                        &json!({ "ok": false, "error": code }),
                        cors_origin,
                    );
                    return;
                }
            }
            map.insert("cmd".to_string(), json!("config"));
            let (resp, _) = ctx.dispatch_command(&Value::Object(map));
            ctx.notify_sse();
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("POST", "/api/lease/release") => {
            let mut map = parse_json_object(&body_bytes);
            if map.contains_key("fence") {
                let owner = map
                    .get("leaseOwner")
                    .or_else(|| map.get("leaseId"))
                    .or_else(|| map.get("releaseLeaseId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("default");
                let fence_res = {
                    let mut g = ctx.state.lock().unwrap();
                    g.check_and_record_fence(owner, map.get("fence"))
                };
                if let Err(code) = fence_res {
                    send_json(
                        &mut stream,
                        "409 Conflict",
                        &json!({ "ok": false, "error": code }),
                        cors_origin,
                    );
                    return;
                }
            }
            map.insert("releaseLease".to_string(), json!(true));
            map.insert("persist".to_string(), json!(false));
            map.insert("cmd".to_string(), json!("config"));
            let (resp, _) = ctx.dispatch_command(&Value::Object(map));
            ctx.notify_sse();
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("POST", "/api/handoff/prepare") => {
            let map = parse_json_object(&body_bytes);
            if map.contains_key("fence") {
                let owner = map
                    .get("leaseOwner")
                    .or_else(|| map.get("handoffId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("director");
                let fence_res = {
                    let mut g = ctx.state.lock().unwrap();
                    g.check_and_record_fence(owner, map.get("fence"))
                };
                if let Err(code) = fence_res {
                    send_json(
                        &mut stream,
                        "409 Conflict",
                        &json!({ "ok": false, "error": code }),
                        cors_origin,
                    );
                    return;
                }
            }
            let handoff_id = map
                .get("handoffId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("handoff_auto")
                .to_string();
            let from_anchor = map
                .get("fromAnchor")
                .and_then(|v| v.as_object())
                .and_then(|m| Some((val_as_f64(m.get("x")?)?, val_as_f64(m.get("y")?)?)));
            let facing_opt = map
                .get("fromAnchor")
                .and_then(|v| v.as_object())
                .and_then(|m| m.get("facing"))
                .and_then(val_as_i32);
            let return_anchor = map
                .get("returnAnchor")
                .and_then(|v| v.as_object())
                .and_then(|m| Some((val_as_f64(m.get("x")?)?, val_as_f64(m.get("y")?)?)));
            let duration_ms = map
                .get("durationMs")
                .and_then(val_as_i32)
                .unwrap_or(4200);
            let enter_fx = map
                .get("enterFx")
                .and_then(|v| v.as_str())
                .unwrap_or("arc_leap")
                .to_string();
            let exit_fx = map
                .get("exitFx")
                .and_then(|v| v.as_str())
                .unwrap_or("arc_leap")
                .to_string();

            let resp = {
                let mut g = ctx.state.lock().unwrap();
                let fallback_pt = (
                    (g.screen_x + g.screen_w / 2) as f64,
                    (g.screen_y + g.screen_h / 2) as f64,
                );
                g.prepare_handoff(
                    handoff_id,
                    from_anchor.unwrap_or(fallback_pt),
                    return_anchor,
                    duration_ms,
                    enter_fx,
                    exit_fx,
                    facing_opt,
                )
            };
            let _ = ctx.proxy.send_event(UserEvent::WakeRender);
            ctx.notify_sse();
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("POST", "/api/cue") => {
            let mut map = parse_json_object(&body_bytes);
            map.insert("cmd".to_string(), json!("cue"));
            map.entry("source".to_string())
                .or_insert_with(|| json!("http_api"));
            let (resp, _) = ctx.dispatch_command(&Value::Object(map));
            ctx.notify_sse();
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("POST", "/api/preview") => {
            let mut map = parse_json_object(&body_bytes);
            map.insert("cmd".to_string(), json!("preview"));
            let (resp, _) = ctx.dispatch_command(&Value::Object(map));
            ctx.notify_sse();
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("POST", "/api/restore-cursor") => {
            let (resp, _) = ctx.dispatch_command(&json!({ "cmd": "restore_cursor" }));
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("POST", "/api/capture-mask") => {
            let body = parse_json_object(&body_bytes);
            let phase_raw = body
                .get("phase")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let action_raw = body
                .get("action")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let is_end = matches!(phase_raw, Some("mask_end")) || matches!(action_raw, Some("end"));
            let token = body
                .get("token")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let ttl_ms = body
                .get("ttlMs")
                .and_then(val_as_i32)
                .unwrap_or(8000);
            let cmd = if is_end { "mask_end" } else { "mask_begin" };
            let (resp, _) = ctx.dispatch_command(&json!({
                "cmd": cmd,
                "token": token,
                "ttlMs": ttl_ms
            }));
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("GET", "/api/yield-status") => {
            let (resp, _) = ctx.dispatch_command(&json!({ "cmd": "yield_status" }));
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("POST", "/api/yield-resolve") => {
            let mut map = parse_json_object(&body_bytes);
            map.insert("cmd".to_string(), json!("yield_resolve"));
            let (resp, _) = ctx.dispatch_command(&Value::Object(map));
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("POST", "/api/yield-prompt") => {
            let Some(_waiter_slot) =
                AtomicSlotGuard::try_acquire(&ctx.yield_waiters, MAX_YIELD_WAITERS)
            else {
                send_json(
                    &mut stream,
                    "429 Too Many Requests",
                    &json!({ "ok": false, "error": "too_many_yield_waiters", "maxWaiters": MAX_YIELD_WAITERS }),
                    cors_origin,
                );
                return;
            };
            let body = parse_json_object(&body_bytes);
            let resp = handle_blocking_yield_prompt(&mut stream, &ctx, &body);
            send_json(&mut stream, "200 OK", &resp, cors_origin);
        }
        ("GET", "/api/custom-atlas") => {
            let path = {
                let g = ctx.state.lock().unwrap();
                g.cfg.custom_atlas_path.clone()
            };
            serve_custom_image(
                &mut stream,
                &path,
                "no_custom_atlas",
                "custom_atlas_not_found",
                cors_origin,
            );
        }
        ("GET", "/api/custom-sprite") => {
            let path = {
                let g = ctx.state.lock().unwrap();
                g.cfg.custom_sprite_path.clone()
            };
            serve_custom_image(
                &mut stream,
                &path,
                "no_custom_sprite",
                "custom_sprite_not_found",
                cors_origin,
            );
        }
        ("POST", "/api/shutdown") => {
            let (resp, should_shutdown) = ctx.dispatch_command(&json!({ "cmd": "shutdown" }));
            send_json(&mut stream, "200 OK", &resp, cors_origin);
            if should_shutdown {
                ctx.trigger_quit();
            }
        }
        ("GET", p) if p.starts_with("/assets/") => {
            if let Some(full) = safe_resolve_asset(&plugin_root, p) {
                if let Ok(bytes) = fs::read(&full) {
                    send_response(
                        &mut stream,
                        "200 OK",
                        mime_for_path(&full),
                        &bytes,
                        cors_origin,
                    );
                    return;
                }
            }
            send_json(
                &mut stream,
                "404 Not Found",
                &json!({ "ok": false, "error": "asset_not_found" }),
                cors_origin,
            );
        }
        _ => {
            send_json(
                &mut stream,
                "404 Not Found",
                &json!({ "ok": false, "error": "not_found" }),
                cors_origin,
            );
        }
    }
}

fn handle_sse_events(mut stream: TcpStream, ctx: &Arc<RuntimeCtx>, cors_origin: Option<&str>) {
    let Some(_slot) = AtomicSlotGuard::try_acquire(&ctx.sse_clients, MAX_SSE_CLIENTS) else {
        send_json(
            &mut stream,
            "503 Service Unavailable",
            &json!({ "ok": false, "error": "too_many_sse_clients", "maxClients": MAX_SSE_CLIENTS }),
            cors_origin,
        );
        return;
    };

    let _ = stream.set_write_timeout(Some(Duration::from_millis(3000)));
    let mut header = String::from(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\nX-Content-Type-Options: nosniff\r\n",
    );
    if let Some(orig) = cors_origin {
        header.push_str(&format!(
            "Access-Control-Allow-Origin: {}\r\nVary: Origin\r\n",
            orig
        ));
    }
    header.push_str("\r\n");
    if stream.write_all(header.as_bytes()).is_err() || stream.flush().is_err() {
        return;
    }

    let mut last_seq = {
        let (lock, _) = &*ctx.sse_notify;
        *lock.lock().unwrap()
    };

    // Initial full state snapshot immediately on connect (Contract v3-C)
    let snap = {
        let g = ctx.state.lock().unwrap();
        g.build_status_json(ctx.cursor_guard.is_suppressed())
    };
    let init_frame = format!(
        "id: {}:{}\nevent: state_snapshot\ndata: {}\n\n",
        ctx.boot_id,
        last_seq,
        serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string())
    );
    if stream.write_all(init_frame.as_bytes()).is_err() || stream.flush().is_err() {
        return;
    }

    while ctx.running.load(Ordering::SeqCst) {
        let (lock, cvar) = &*ctx.sse_notify;
        let cur_seq = {
            let guard = lock.lock().unwrap();
            if *guard != last_seq {
                *guard
            } else {
                let (g2, _) = cvar
                    .wait_timeout(guard, Duration::from_secs(15))
                    .unwrap_or_else(|e| e.into_inner());
                *g2
            }
        };
        if !ctx.running.load(Ordering::SeqCst) {
            break;
        }
        if cur_seq != last_seq {
            last_seq = cur_seq;
            let delta = {
                let g = ctx.state.lock().unwrap();
                let mut st = g.build_status_json(ctx.cursor_guard.is_suppressed());
                if let Value::Object(ref mut m) = st {
                    m.insert(
                        "frame".to_string(),
                        g.build_stage_frame_json(ctx.cursor_guard.is_suppressed()),
                    );
                }
                st
            };
            let ev_frame = format!(
                "id: {}:{}\nevent: state_delta\ndata: {}\n\n",
                ctx.boot_id,
                last_seq,
                serde_json::to_string(&delta).unwrap_or_else(|_| "{}".to_string())
            );
            if stream.write_all(ev_frame.as_bytes()).is_err() || stream.flush().is_err() {
                break;
            }
        } else if stream.write_all(b": heartbeat\n\n").is_err() || stream.flush().is_err() {
            break;
        }
    }
    let _ = stream.shutdown(Shutdown::Both);
}

fn handle_blocking_yield_prompt(
    stream: &mut TcpStream,
    ctx: &Arc<RuntimeCtx>,
    body: &serde_json::Map<String, Value>,
) -> Value {
    let (yield_mode, default_quiet, default_retries) = {
        let g = ctx.state.lock().unwrap();
        (
            g.cfg.yield_mode.clone(),
            g.cfg.yield_quiet_wait_ms,
            g.cfg.yield_max_retries,
        )
    };
    if yield_mode == "immediate_cancel" {
        return json!({
            "ok": true,
            "decision": "cancel",
            "source": "policy_immediate_cancel",
            "waitedMs": 0
        });
    }

    let title = body
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("检测到真人操作 · 已礼让暂停")
        .to_string();
    let attempt = body.get("attempt").and_then(val_as_i32).unwrap_or(1).max(1);
    let max_retries = body
        .get("maxRetries")
        .and_then(val_as_i32)
        .unwrap_or(default_retries)
        .max(1);
    let quiet_wait_ms = body
        .get("quietWaitMs")
        .and_then(val_as_i32)
        .unwrap_or(default_quiet)
        .max(800);
    let max_total_wait_ms = body
        .get("maxTotalWaitMs")
        .and_then(val_as_i32)
        .unwrap_or(25000)
        .max(quiet_wait_ms + 1000);

    let _ = stream.set_write_timeout(Some(Duration::from_millis((max_total_wait_ms + 5000) as u64)));

    // Guarantee OS cursor is 100% visible when human interacts with Yield Dynamic Island (SFX-INV-12)
    ctx.cursor_guard.restore();

    let waiter = {
        let mut g = ctx.state.lock().unwrap();
        g.is_holding = false;
        let now = g.elapsed_sec();
        let w = g.yield_island.begin_prompt(
            title,
            attempt,
            max_retries,
            quiet_wait_ms,
            max_total_wait_ms,
            now,
        );
        g.state_dirty = true;
        w
    };
    let _ = ctx.proxy.send_event(UserEvent::WakeRender);

    let timeout = Duration::from_millis((max_total_wait_ms + 2500) as u64);
    let (lock, cvar) = &*waiter;
    let res = {
        let guard = lock.lock().unwrap();
        let (g2, _) = cvar
            .wait_timeout_while(guard, timeout, |opt| opt.is_none())
            .unwrap();
        g2.clone()
    };

    let final_res = res.unwrap_or(YieldResult {
        ok: true,
        decision: "cancel".to_string(),
        source: "timeout".to_string(),
        attempt,
        max_retries,
        waited_ms: max_total_wait_ms as f64,
    });
    serde_json::to_value(final_res).unwrap_or_else(|_| json!({ "ok": true, "decision": "cancel" }))
}

fn serve_custom_image(
    stream: &mut TcpStream,
    raw_path: &str,
    empty_err: &str,
    missing_err: &str,
    cors_origin: Option<&str>,
) {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        send_json(
            stream,
            "404 Not Found",
            &json!({ "ok": false, "error": empty_err }),
            cors_origin,
        );
        return;
    }
    let validated = match crate::win32_ops::validate_custom_image_path(trimmed) {
        Ok(p) => p,
        Err(reason) => {
            let status = if reason == "file_not_found" {
                "404 Not Found"
            } else {
                "403 Forbidden"
            };
            send_json(
                stream,
                status,
                &json!({ "ok": false, "error": missing_err, "reason": reason }),
                cors_origin,
            );
            return;
        }
    };
    let ext = validated
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        _ => None,
    };
    match (mime, fs::read(&validated)) {
        (Some(ct), Ok(bytes)) if (bytes.len() as u64) <= crate::win32_ops::MAX_CUSTOM_IMAGE_BYTES => {
            send_response(stream, "200 OK", ct, &bytes, cors_origin)
        }
        _ => send_json(
            stream,
            "404 Not Found",
            &json!({ "ok": false, "error": missing_err }),
            cors_origin,
        ),
    }
}

fn parse_json_object(body_bytes: &[u8]) -> serde_json::Map<String, Value> {
    let s = String::from_utf8_lossy(body_bytes);
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return serde_json::Map::new();
    }
    match serde_json::from_str::<Value>(trimmed) {
        Ok(Value::Object(m)) => m,
        _ => serde_json::Map::new(),
    }
}

fn decode_chunked_body(raw: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < raw.len() {
        let rel_end = find_subsequence(&raw[pos..], b"\r\n")?;
        let size_line = String::from_utf8_lossy(&raw[pos..pos + rel_end]);
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let chunk_len = usize::from_str_radix(size_hex, 16).ok()?;
        pos += rel_end + 2;
        if chunk_len == 0 {
            return Some(out);
        }
        if pos + chunk_len + 2 > raw.len() {
            return None;
        }
        out.extend_from_slice(&raw[pos..pos + chunk_len]);
        pos += chunk_len + 2;
    }
    None
}

fn read_http_request(stream: &mut TcpStream) -> Option<ParsedRequest> {
    let mut data: Vec<u8> = Vec::with_capacity(2048);
    let mut chunk = [0u8; 4096];
    let mut header_end: Option<usize> = None;
    let mut content_length: usize = 0;
    let mut is_chunked = false;
    let mut sent_continue = false;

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
                                if k.trim().eq_ignore_ascii_case("transfer-encoding")
                                    && v.to_ascii_lowercase().contains("chunked")
                                {
                                    is_chunked = true;
                                }
                                if !sent_continue
                                    && k.trim().eq_ignore_ascii_case("expect")
                                    && v.to_ascii_lowercase().contains("100-continue")
                                {
                                    let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
                                    let _ = stream.flush();
                                    sent_continue = true;
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    let body_slice = &data[end + 4..];
                    if is_chunked {
                        if decode_chunked_body(body_slice).is_some() {
                            break;
                        }
                    } else if body_slice.len() >= content_length {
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
    let body = if is_chunked {
        decode_chunked_body(&data[body_start..]).unwrap_or_default()
    } else {
        let body_end = (body_start + content_length).min(data.len());
        if content_length > 0 && body_start <= body_end {
            data[body_start..body_end].to_vec()
        } else if body_start < data.len() {
            data[body_start..].to_vec()
        } else {
            Vec::new()
        }
    };

    Some(ParsedRequest {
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
    if rel.is_empty() || rel.contains("..") || rel.contains('\\') {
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

fn send_json(stream: &mut TcpStream, status: &str, value: &Value, cors_origin: Option<&str>) {
    let bytes = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
    send_response(
        stream,
        status,
        "application/json; charset=utf-8",
        &bytes,
        cors_origin,
    );
}

fn send_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
    cors_origin: Option<&str>,
) {
    let cors_headers = match cors_origin {
        Some(orig) => format!(
            "Access-Control-Allow-Origin: {}\r\nVary: Origin\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, X-SFX-Token\r\n",
            orig
        ),
        None => "Vary: Origin\r\n".to_string(),
    };
    let header = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\n{}X-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        status,
        content_type,
        body.len(),
        cors_headers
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
    fn host_validation_strictly_binds_to_actual_port() {
        assert!(is_allowed_loopback_host("127.0.0.1:19520", 19520));
        assert!(is_allowed_loopback_host("localhost:19520", 19520));
        assert!(is_allowed_loopback_host("LOCALHOST:19520", 19520));
        assert!(is_allowed_loopback_host("[::1]:19520", 19520));
        assert!(is_allowed_loopback_host("127.0.0.1:43210", 43210));

        assert!(!is_allowed_loopback_host("127.0.0.1:19520", 43210));
        assert!(!is_allowed_loopback_host("127.0.0.1", 19520));
        assert!(!is_allowed_loopback_host("evil.attacker.com:19520", 19520));
        assert!(!is_allowed_loopback_host("127.0.0.1.evil.com:19520", 19520));
        assert!(!is_allowed_loopback_host("", 19520));
    }

    #[test]
    fn origin_allowlist_requires_exact_same_origin_port() {
        assert!(is_exact_same_origin("http://127.0.0.1:19520", 19520));
        assert!(is_exact_same_origin("http://localhost:19520", 19520));
        assert!(is_exact_same_origin("http://[::1]:19520", 19520));

        // Cross-port loopback origins MUST be rejected (blocks localhost:3000 token theft)
        assert!(!is_exact_same_origin("http://localhost:3000", 19520));
        assert!(!is_exact_same_origin("http://127.0.0.1:8080", 19520));
        assert!(!is_exact_same_origin("http://127.0.0.1", 19520));
        assert!(!is_exact_same_origin("http://localhost", 19520));
        assert!(!is_exact_same_origin("https://evil.example", 19520));
        assert!(!is_exact_same_origin("http://evil.example:19520", 19520));
        assert!(!is_exact_same_origin("http://127.0.0.1.evil.com:19520", 19520));
        assert!(!is_exact_same_origin("null", 19520));
        assert!(!is_exact_same_origin("file://", 19520));
    }

    #[test]
    fn session_token_required_for_all_non_get_and_sensitive_gets() {
        assert!(requires_session_token("POST", "/api/config"));
        assert!(requires_session_token("POST", "/api/shutdown"));
        assert!(requires_session_token("POST", "/api/cue"));
        assert!(requires_session_token("PUT", "/api/config"));
        assert!(requires_session_token("DELETE", "/api/config"));
        assert!(requires_session_token("GET", "/api/config"));
        assert!(requires_session_token("GET", "/api/events"));
        assert!(requires_session_token("POST", "/api/handoff/prepare"));
        assert!(requires_session_token("POST", "/api/lease/release"));
        assert!(requires_session_token("GET", "/api/custom-sprite"));
        assert!(requires_session_token("GET", "/api/custom-atlas"));
        assert!(!requires_session_token("GET", "/status"));
        assert!(!requires_session_token("GET", "/health"));
        assert!(!requires_session_token("GET", "/healthz"));
        assert!(!requires_session_token("GET", "/settings"));
        assert!(!requires_session_token("OPTIONS", "/api/config"));
    }
}
