#![windows_subsystem = "windows"]
#![recursion_limit = "256"]

mod config;
mod hooks;
mod http_server;
mod telemetry_sub;
mod tray_menu;
mod uia_caret;
mod win32_ops;

use std::env;
use std::fs;
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use muda::MenuEvent;
use serde_json::{json, Value};
use tao::dpi::{PhysicalPosition, PhysicalSize};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::WindowBuilder;
use tray_icon::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use wry::{PageLoadEvent, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows};

use crate::config::{normalize_skin_alias, round2, val_as_bool, val_as_f64, val_as_i32, StageState};
use crate::hooks::{HookEvent, PassiveHooksHandle};
use crate::http_server::{bind_http_listener, serve_http_listener};
use crate::tray_menu::{build_tray_icon, TrayMenuHandles};
use crate::uia_caret::UiaCaretWorker;
use crate::win32_ops::{
    acquire_global_instance_mutex, apply_capture_affinity, apply_overlay_styles,
    atomic_replace_file, cleanup_orphan_webview_profiles, dwm_flush,
    enable_per_monitor_v2_dpi_awareness, generate_session_token_hex, get_cursor_pos,
    get_foreground_window_rect, get_system_dpi_scale, get_virtual_screen_rect, has_valid_stdin,
    hide_window, open_url_in_browser, recover_dirty_cursor_sentinel, restore_os_cursors_emergency,
    run_cursor_guardian, show_window_noactivate, start_parent_watchdog, try_resolve_win32_caret,
    OsCursorGuard, CURSOR_DIRTY_FLAG_NAME,
};

#[derive(Debug)]
pub enum UserEvent {
    Tick,
    WakeRender,
    ApplyWindowConfig,
    ForceHide,
    MaskHideSync(mpsc::Sender<()>),
    PageLoaded,
    MenuAction(String),
    TrayEvent(TrayIconEvent),
    Quit,
}

pub struct RuntimeCtx {
    pub state: Arc<Mutex<StageState>>,
    pub cursor_guard: Arc<OsCursorGuard>,
    pub proxy: EventLoopProxy<UserEvent>,
    pub running: Arc<AtomicBool>,
    pub preview_running: Arc<AtomicBool>,
    pub hwnd: Arc<AtomicIsize>,
    pub runtime_token: String,
    pub boot_id: String,
    pub runtime_file: PathBuf,
    pub recovered_dirty_cursor: bool,
    pub sse_clients: Arc<AtomicUsize>,
    pub sse_notify: Arc<(Mutex<u64>, Condvar)>,
    pub yield_waiters: Arc<AtomicUsize>,
    pub uia_caret_worker: UiaCaretWorker,
}

#[derive(Debug, Clone, Default)]
pub struct PreviewOptions {
    pub duration_ms: Option<i32>,
    pub from_anchor: Option<(f64, f64)>,
    pub return_anchor: Option<(f64, f64)>,
    pub enter_fx: Option<String>,
    pub exit_fx: Option<String>,
}

fn write_runtime_json_atomic(runtime_file: &Path, pid: u32, port: u16, token: &str) {
    if let Some(parent) = runtime_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let started_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let payload = json!({
        "pid": pid,
        "port": port,
        "token": token,
        "startedAt": started_at,
    });
    let Ok(bytes) = serde_json::to_vec_pretty(&payload) else {
        return;
    };
    let tmp = runtime_file.with_extension(format!("json.tmp.{}", pid));
    if let Ok(mut f) = fs::File::create(&tmp) {
        if f.write_all(&bytes).is_ok() && f.sync_all().is_ok() {
            drop(f);
            if !atomic_replace_file(&tmp, runtime_file) {
                let _ = fs::rename(&tmp, runtime_file);
            }
        } else {
            drop(f);
            let _ = fs::remove_file(&tmp);
        }
    }
}

fn remove_runtime_json_if_owned(runtime_file: &Path, my_pid: u32) {
    if !runtime_file.exists() {
        return;
    }
    let should_remove = match fs::read_to_string(runtime_file) {
        Ok(raw) => match serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) {
            Ok(v) => v.get("pid").and_then(|p| p.as_u64()) == Some(my_pid as u64),
            Err(_) => true,
        },
        Err(_) => false,
    };
    if should_remove {
        let _ = fs::remove_file(runtime_file);
    }
}

fn read_runtime_port(data_dir: &Path) -> Option<u16> {
    let raw = fs::read_to_string(data_dir.join("runtime.json")).ok()?;
    let v = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')).ok()?;
    let port = v.get("port")?.as_u64()?;
    if port > 0 && port <= u16::MAX as u64 {
        Some(port as u16)
    } else {
        None
    }
}

struct RuntimeFileGuard {
    path: PathBuf,
    pid: u32,
}

impl Drop for RuntimeFileGuard {
    fn drop(&mut self) {
        remove_runtime_json_if_owned(&self.path, self.pid);
    }
}

impl RuntimeCtx {
    pub fn notify_sse(&self) {
        let (lock, cvar) = &*self.sse_notify;
        if let Ok(mut seq) = lock.lock() {
            *seq = seq.wrapping_add(1);
            cvar.notify_all();
        }
    }

    pub fn trigger_quit(&self) {
        self.preview_running.store(false, Ordering::SeqCst);
        self.cursor_guard.restore();
        remove_runtime_json_if_owned(&self.runtime_file, std::process::id());
        self.running.store(false, Ordering::SeqCst);
        self.notify_sse();
        let _ = self.proxy.send_event(UserEvent::Quit);
    }

    /// Unified synchronous command dispatcher shared by stdin NDJSON IPC and HTTP REST endpoints.
    /// Returns `(json_response, should_quit_after_flush)`.
    pub fn dispatch_command(self: &Arc<Self>, req: &Value) -> (Value, bool) {
        let mut resp = serde_json::Map::new();
        resp.insert("ok".to_string(), json!(true));
        if let Some(req_id) = req.get("id") {
            resp.insert("id".to_string(), req_id.clone());
        }

        let cmd = req.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
        match cmd {
            "show" => {
                let ai_active = {
                    let mut g = self.state.lock().unwrap();
                    g.visible = true;
                    g.cfg.enabled = true;
                    if !g.cfg.ai_only_auto_hide {
                        let now = g.elapsed_sec();
                        g.ai_session_active = true;
                        g.active_until_sec = g.active_until_sec.max(now + 2.5);
                    }
                    g.state_dirty = true;
                    g.ai_session_active
                };
                let _ = self.proxy.send_event(UserEvent::WakeRender);
                resp.insert("visible".to_string(), json!(true));
                resp.insert("aiSessionActive".to_string(), json!(ai_active));
                (Value::Object(resp), false)
            }
            "hide" => {
                self.preview_running.store(false, Ordering::SeqCst);
                self.cursor_guard.restore();
                {
                    let mut g = self.state.lock().unwrap();
                    g.visible = false;
                    g.is_holding = false;
                    g.ai_session_active = false;
                    g.is_preview_running = false;
                    g.active_until_sec = 0.0;
                    g.master_fade = 0.0;
                    g.edge_fade = 0.0;
                    g.pill_fade = 0.0;
                    g.state_dirty = true;
                }
                let _ = self.proxy.send_event(UserEvent::ForceHide);
                resp.insert("visible".to_string(), json!(false));
                (Value::Object(resp), false)
            }
            "get_config" => {
                let (cfg_view, loaded) = {
                    let g = self.state.lock().unwrap();
                    (g.cfg.to_view(), g.cfg.sprite_pack_loaded(&g.plugin_root))
                };
                resp.insert("config".to_string(), serde_json::to_value(cfg_view).unwrap_or(Value::Null));
                resp.insert("spritePackLoaded".to_string(), json!(loaded));
                resp.insert(
                    "osCursorSuppressed".to_string(),
                    json!(self.cursor_guard.is_suppressed()),
                );
                (Value::Object(resp), false)
            }
            "config" => {
                let map = req.as_object().cloned().unwrap_or_default();
                let persist = map
                    .get("persist")
                    .and_then(val_as_bool)
                    .unwrap_or(true);
                let explicit_enabled = map.get("enabled").and_then(val_as_bool);
                let (cfg_view, loaded, restore_cur) = {
                    let mut g = self.state.lock().unwrap();
                    let (_aff_changed, mut need_restore) = g.apply_config_patch(&map, persist);
                    if explicit_enabled == Some(true) {
                        g.visible = true;
                        g.state_dirty = true;
                    } else if explicit_enabled == Some(false) {
                        g.visible = false;
                        g.is_holding = false;
                        g.ai_session_active = false;
                        g.is_preview_running = false;
                        g.active_until_sec = 0.0;
                        g.master_fade = 0.0;
                        g.edge_fade = 0.0;
                        g.pill_fade = 0.0;
                        g.state_dirty = true;
                        need_restore = true;
                    }
                    let view = g.cfg.to_view();
                    let loaded = g.cfg.sprite_pack_loaded(&g.plugin_root);
                    (view, loaded, need_restore)
                };
                if restore_cur {
                    self.cursor_guard.restore();
                }
                if explicit_enabled == Some(false) {
                    let _ = self.proxy.send_event(UserEvent::ForceHide);
                } else {
                    let _ = self.proxy.send_event(UserEvent::ApplyWindowConfig);
                }
                resp.insert("skin".to_string(), json!(cfg_view.skin));
                resp.insert("variant".to_string(), json!(cfg_view.variant));
                resp.insert("watchMode".to_string(), json!(cfg_view.watch_mode));
                resp.insert("cursorMode".to_string(), json!(cfg_view.cursor_mode));
                resp.insert("cursorSkin".to_string(), json!(cfg_view.cursor_skin));
                resp.insert("aiOnlyAutoHide".to_string(), json!(cfg_view.ai_only_auto_hide));
                resp.insert("followMode".to_string(), json!(cfg_view.follow_mode));
                resp.insert("actorFxPolicy".to_string(), json!(cfg_view.actor_fx_policy));
                resp.insert(
                    "excludeFromCapture".to_string(),
                    json!(cfg_view.exclude_from_capture),
                );
                resp.insert("spritePackLoaded".to_string(), json!(loaded));
                resp.insert(
                    "osCursorSuppressed".to_string(),
                    json!(self.cursor_guard.is_suppressed()),
                );
                resp.insert(
                    "config".to_string(),
                    serde_json::to_value(cfg_view).unwrap_or(Value::Null),
                );
                (Value::Object(resp), false)
            }
            "preview" => {
                let opts = PreviewOptions {
                    duration_ms: req.get("durationMs").and_then(val_as_i32),
                    from_anchor: req
                        .get("fromAnchor")
                        .and_then(|v| v.as_object())
                        .and_then(|m| Some((val_as_f64(m.get("x")?)?, val_as_f64(m.get("y")?)?))),
                    return_anchor: req
                        .get("returnAnchor")
                        .and_then(|v| v.as_object())
                        .and_then(|m| Some((val_as_f64(m.get("x")?)?, val_as_f64(m.get("y")?)?))),
                    enter_fx: req
                        .get("enterFx")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    exit_fx: req
                        .get("exitFx")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                };
                let eff_dur = opts.duration_ms.unwrap_or(4100).clamp(1200, 15000);
                self.start_visual_preview_with_opts(opts);
                resp.insert("previewStarted".to_string(), json!(true));
                resp.insert("durationMs".to_string(), json!(eff_dur));
                (Value::Object(resp), false)
            }
            "restore_cursor" => {
                self.preview_running.store(false, Ordering::SeqCst);
                self.cursor_guard.restore();
                if let Ok(mut g) = self.state.lock() {
                    g.is_preview_running = false;
                }
                resp.insert("restored".to_string(), json!(true));
                resp.insert(
                    "osCursorSuppressed".to_string(),
                    json!(self.cursor_guard.is_suppressed()),
                );
                (Value::Object(resp), false)
            }
            "yield_status" => {
                let (active, ym, qms, mr, yjson) = {
                    let g = self.state.lock().unwrap();
                    let now = g.elapsed_sec();
                    (
                        g.yield_island.active,
                        g.cfg.yield_mode.clone(),
                        g.cfg.yield_quiet_wait_ms,
                        g.cfg.yield_max_retries,
                        g.yield_island.to_json(now),
                    )
                };
                resp.insert("active".to_string(), json!(active));
                resp.insert("yieldMode".to_string(), json!(ym));
                resp.insert("yieldQuietWaitMs".to_string(), json!(qms));
                resp.insert("yieldMaxRetries".to_string(), json!(mr));
                resp.insert("yield".to_string(), yjson);
                (Value::Object(resp), false)
            }
            "yield_resolve" => {
                let raw_dec = req
                    .get("decision")
                    .or_else(|| req.get("action"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("cancel");
                let dec = if raw_dec == "continue" {
                    "continue"
                } else {
                    "cancel"
                };
                let resolved = {
                    let mut g = self.state.lock().unwrap();
                    let now = g.elapsed_sec();
                    let ok = g.yield_island.resolve(dec, "api_resolve", now);
                    g.state_dirty = true;
                    ok
                };
                let _ = self.proxy.send_event(UserEvent::WakeRender);
                resp.insert("resolved".to_string(), json!(resolved));
                resp.insert("decision".to_string(), json!(dec));
                (Value::Object(resp), false)
            }
            "cue" => {
                let kind = req.get("kind").and_then(|v| v.as_str()).unwrap_or("move");
                let x = req.get("x").and_then(val_as_i32);
                let y = req.get("y").and_then(val_as_i32);
                let delta = req.get("delta").and_then(val_as_f64).unwrap_or(0.0);
                let mood = req.get("mood").and_then(|v| v.as_str()).unwrap_or("");
                let banner = req.get("banner").and_then(|v| v.as_str()).unwrap_or("");
                let source = req.get("source").and_then(|v| v.as_str()).unwrap_or("ipc");
                let target_source = req
                    .get("targetSource")
                    .and_then(|v| v.as_str())
                    .unwrap_or("ipc");

                let (out_mood, held, chasing, ai_active, need_restore) = {
                    let mut g = self.state.lock().unwrap();
                    if source == "os_injected" {
                        g.last_injected_sec = g.elapsed_sec();
                    }
                    let nr = g.apply_cue(kind, x, y, delta, source, target_source, mood, banner);
                    (
                        g.mood.clone(),
                        g.is_holding,
                        g.is_chasing,
                        g.ai_session_active,
                        nr,
                    )
                };
                if need_restore {
                    self.preview_running.store(false, Ordering::SeqCst);
                    self.cursor_guard.restore();
                }
                let _ = self.proxy.send_event(UserEvent::WakeRender);
                resp.insert("mood".to_string(), json!(out_mood));
                resp.insert("held".to_string(), json!(held));
                resp.insert("chasing".to_string(), json!(chasing));
                resp.insert("aiSessionActive".to_string(), json!(ai_active));
                (Value::Object(resp), false)
            }
            "mask_begin" => {
                let t0 = Instant::now();
                self.cursor_guard.restore();
                let raw_tok = req.get("token").and_then(|v| v.as_str()).unwrap_or("");
                let ttl_ms = req
                    .get("ttlMs")
                    .and_then(val_as_i32)
                    .unwrap_or(8000)
                    .clamp(100, 8000);
                let token = {
                    let mut g = self.state.lock().unwrap();
                    let now = g.elapsed_sec();
                    g.masked = true;
                    g.is_holding = false;
                    g.mask_token = if raw_tok.trim().is_empty() {
                        format!("mask_{}", (now * 1000.0) as u64)
                    } else {
                        raw_tok.trim().to_string()
                    };
                    g.mask_expires_sec = now + (ttl_ms as f64 / 1000.0);
                    g.state_dirty = true;
                    g.mask_token.clone()
                };

                // Synchronously hide overlay window on UI thread + DwmFlush (SFX-INV-03)
                let (ack_tx, ack_rx) = mpsc::channel();
                if self.proxy.send_event(UserEvent::MaskHideSync(ack_tx)).is_ok() {
                    if ack_rx.recv_timeout(Duration::from_millis(500)).is_err() {
                        hide_window(self.hwnd.load(Ordering::SeqCst));
                        dwm_flush();
                    }
                } else {
                    hide_window(self.hwnd.load(Ordering::SeqCst));
                    dwm_flush();
                }

                let mask_ms = round2(t0.elapsed().as_secs_f64() * 1000.0);
                resp.insert("acked".to_string(), json!(true));
                resp.insert("dwmFlushed".to_string(), json!(true));
                resp.insert("masked".to_string(), json!(true));
                resp.insert("token".to_string(), json!(token));
                resp.insert("mask_ms".to_string(), json!(mask_ms));
                resp.insert("alpha".to_string(), json!(0));
                (Value::Object(resp), false)
            }
            "mask_end" => {
                let raw_tok = req.get("token").and_then(|v| v.as_str()).unwrap_or("");
                let (ended, masked_now) = {
                    let mut g = self.state.lock().unwrap();
                    if !g.masked {
                        (false, false)
                    } else if !raw_tok.trim().is_empty()
                        && !g.mask_token.is_empty()
                        && raw_tok.trim() != g.mask_token
                    {
                        (false, true)
                    } else {
                        g.masked = false;
                        g.mask_token.clear();
                        g.mask_expires_sec = 0.0;
                        g.state_dirty = true;
                        (true, false)
                    }
                };
                let _ = self.proxy.send_event(UserEvent::WakeRender);
                resp.insert("acked".to_string(), json!(true));
                resp.insert("dwmFlushed".to_string(), json!(true));
                resp.insert("ended".to_string(), json!(ended));
                resp.insert("masked".to_string(), json!(masked_now));
                (Value::Object(resp), false)
            }
            "status" => {
                let snap = {
                    let mut g = self.state.lock().unwrap();
                    let now = g.elapsed_sec();
                    let _ = g.reap_expired_overlays(now);
                    g.build_status_json(self.cursor_guard.is_suppressed())
                };
                if let Value::Object(mut m) = snap {
                    if let Some(req_id) = req.get("id") {
                        m.insert("id".to_string(), req_id.clone());
                    }
                    (Value::Object(m), false)
                } else {
                    (Value::Object(resp), false)
                }
            }
            "shutdown" => {
                self.preview_running.store(false, Ordering::SeqCst);
                self.cursor_guard.restore();
                hide_window(self.hwnd.load(Ordering::SeqCst));
                resp.insert("shuttingDown".to_string(), json!(true));
                (Value::Object(resp), true)
            }
            other => {
                resp.insert("ok".to_string(), json!(false));
                resp.insert("error".to_string(), json!(format!("unknown_cmd:{}", other)));
                (Value::Object(resp), false)
            }
        }
    }

    /// Purely visual multi-point AI showcase choreography (ZERO OS input injection).
    pub fn start_visual_preview(self: &Arc<Self>) {
        self.start_visual_preview_with_opts(PreviewOptions::default());
    }

    pub fn start_visual_preview_with_opts(self: &Arc<Self>, opts: PreviewOptions) {
        if self
            .preview_running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }

        let ctx = Arc::clone(self);
        let _ = thread::Builder::new()
            .name("stage-fx-preview".to_string())
            .spawn(move || {
                let target_ms = opts.duration_ms.unwrap_or(4100).clamp(1200, 15000) as f64;
                let time_scale = (target_ms / 4100.0).clamp(0.30, 3.65);
                let sleep_scaled = |base_ms: u64| {
                    let ms = ((base_ms as f64) * time_scale).round().max(35.0) as u64;
                    thread::sleep(Duration::from_millis(ms));
                };

                let (cx, cy, dpi) = {
                    let mut g = ctx.state.lock().unwrap();
                    g.is_preview_running = true;
                    g.visible = true;
                    if let Some(from) = opts.from_anchor {
                        let _ = g.prepare_handoff(
                            "preview_handoff".to_string(),
                            from,
                            opts.return_anchor,
                            target_ms.round() as i32,
                            opts.enter_fx.clone().unwrap_or_else(|| "arc_leap".to_string()),
                            opts.exit_fx.clone().unwrap_or_else(|| "arc_leap".to_string()),
                            None,
                        );
                    }
                    (
                        g.screen_x + g.screen_w / 2,
                        g.screen_y + g.screen_h / 2,
                        g.dpi_scale,
                    )
                };
                if opts.from_anchor.is_some() {
                    let _ = ctx.proxy.send_event(UserEvent::WakeRender);
                    thread::sleep(Duration::from_millis(85));
                }
                let sc = |v: f64| -> i32 { (v * dpi).round() as i32 };
                let emit_cue = |kind: &str, x: i32, y: i32, delta: f64, banner: &str| {
                    if !ctx.running.load(Ordering::SeqCst)
                        || !ctx.preview_running.load(Ordering::SeqCst)
                    {
                        return false;
                    }
                    {
                        let mut g = ctx.state.lock().unwrap();
                        g.apply_cue(kind, Some(x), Some(y), delta, "preview", "preview", "", banner);
                    }
                    let _ = ctx.proxy.send_event(UserEvent::WakeRender);
                    ctx.notify_sse();
                    true
                };

                // Phase 1: Glide & click burst
                let p0 = (cx - sc(240.0), cy - sc(105.0));
                let _ = emit_cue("move", cx - sc(300.0), cy - sc(55.0), 0.0, "试演：AI 化身巡航入场");
                sleep_scaled(220);
                let _ = emit_cue("click", p0.0, p0.1, 0.0, "试演：锁定目标施法点击");
                sleep_scaled(380);

                // Phase 2: MouseLatch drag curve
                let drag_pts = [
                    (cx - sc(160.0), cy - sc(135.0)),
                    (cx - sc(50.0), cy - sc(115.0)),
                    (cx + sc(65.0), cy - sc(60.0)),
                    (cx + sc(165.0), cy + sc(10.0)),
                    (cx + sc(220.0), cy + sc(85.0)),
                    (cx + sc(130.0), cy + sc(125.0)),
                    (cx + sc(20.0), cy + sc(95.0)),
                ];
                let _ = emit_cue("down", p0.0, p0.1, 0.0, "试演：MouseLatch 拖拽牵引");
                sleep_scaled(160);
                for (px, py) in drag_pts {
                    if !emit_cue("move", px, py, 0.0, "试演：拖拽与指针模式预览") {
                        break;
                    }
                    sleep_scaled(150);
                }
                let _ = emit_cue("up", cx + sc(20.0), cy + sc(95.0), 0.0, "试演：拖拽释放落点");
                sleep_scaled(220);

                // Phase 3: Wheel surf pulse
                let _ = emit_cue("wheel", cx + sc(20.0), cy + sc(95.0), -120.0, "试演：滚轮惯性滑行");
                sleep_scaled(340);

                // Phase 4: Typing caret jump & rhythmic key pulses
                for k in 0..7 {
                    let kx = cx - sc(110.0) + sc(k as f64 * 28.0);
                    let ky = cy - sc(45.0);
                    if !emit_cue("key_pulse", kx, ky, 0.0, "试演：文本光标旁追逐拍字") {
                        break;
                    }
                    sleep_scaled(125);
                }

                // Phase 5: Celebratory verdict & homing return
                let _ = emit_cue("success", cx + sc(105.0), cy - sc(45.0), 0.0, "试演完成 · 即将平滑退场");
                sleep_scaled(750);

                // Phase 6: Clean auto-dismiss back to alpha = 0 & restore OS cursor (SFX-INV-11 & SFX-INV-12)
                ctx.preview_running.store(false, Ordering::SeqCst);
                ctx.cursor_guard.restore();
                if let Ok(mut g) = ctx.state.lock() {
                    g.is_preview_running = false;
                    g.is_holding = false;
                    let now = g.elapsed_sec();
                    g.active_until_sec = now;
                    g.state_dirty = true;
                }
                let _ = ctx.proxy.send_event(UserEvent::WakeRender);
                ctx.notify_sse();
            });
    }
}

struct CliArgs {
    parent_pid: u32,
    http_port: u16,
    explicit_http_port: bool,
    skin: Option<String>,
    watch: Option<String>,
    hidden: bool,
    open_settings: bool,
    standalone: bool,
    duration_ms: u64,
    cursor_guardian: bool,
    sentinel_path: Option<PathBuf>,
}

fn parse_cli() -> CliArgs {
    let args: Vec<String> = env::args().collect();
    let mut cli = CliArgs {
        parent_pid: 0,
        http_port: 0,
        explicit_http_port: false,
        skin: None,
        watch: None,
        hidden: false,
        open_settings: false,
        standalone: false,
        duration_ms: 0,
        cursor_guardian: false,
        sentinel_path: None,
    };

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--parent-pid" if i + 1 < args.len() => {
                if let Ok(p) = args[i + 1].parse::<u32>() {
                    cli.parent_pid = p;
                }
                i += 2;
            }
            "--sentinel" if i + 1 < args.len() => {
                let s = args[i + 1].trim();
                if !s.is_empty() {
                    cli.sentinel_path = Some(PathBuf::from(s));
                }
                i += 2;
            }
            "--cursor-guardian" => {
                cli.cursor_guardian = true;
                i += 1;
            }
            "--http-port" if i + 1 < args.len() => {
                if let Ok(p) = args[i + 1].parse::<u16>() {
                    if p > 0 {
                        cli.http_port = p;
                        cli.explicit_http_port = true;
                    }
                }
                i += 2;
            }
            "--skin" if i + 1 < args.len() => {
                let s = args[i + 1].trim();
                if !s.is_empty() {
                    cli.skin = Some(s.to_string());
                }
                i += 2;
            }
            "--watch" if i + 1 < args.len() => {
                let w = args[i + 1].trim();
                if !w.is_empty() {
                    cli.watch = Some(w.to_string());
                }
                i += 2;
            }
            "--duration-ms" if i + 1 < args.len() => {
                if let Ok(ms) = args[i + 1].parse::<u64>() {
                    cli.duration_ms = ms;
                }
                i += 2;
            }
            "--hidden" => {
                cli.hidden = true;
                i += 1;
            }
            "--open-settings" => {
                cli.open_settings = true;
                i += 1;
            }
            "--standalone" => {
                cli.standalone = true;
                i += 1;
            }
            _ => {
                i += 1;
            }
        }
    }
    cli
}

fn resolve_plugin_root() -> PathBuf {
    let exe_dir = env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

    if let Some(parent) = exe_dir.parent() {
        if parent.join("specs").is_dir() || parent.join("ui").is_dir() {
            return parent.to_path_buf();
        }
    }
    if exe_dir.join("specs").is_dir() || exe_dir.join("ui").is_dir() {
        return exe_dir;
    }
    exe_dir.parent().map(|p| p.to_path_buf()).unwrap_or(exe_dir)
}

fn read_build_id(plugin_root: &Path) -> String {
    let p = plugin_root.join("build-info.json");
    let Ok(raw) = fs::read_to_string(&p) else {
        return "dev".to_string();
    };
    let cleaned = raw.trim_start_matches('\u{feff}').trim();
    match serde_json::from_str::<Value>(cleaned) {
        Ok(v) => v
            .get("buildId")
            .and_then(|s| s.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| "dev".to_string()),
        Err(_) => "dev".to_string(),
    }
}

fn resolve_appdata_root() -> PathBuf {
    if let Ok(appdata) = env::var("APPDATA") {
        if !appdata.trim().is_empty() {
            return PathBuf::from(appdata);
        }
    }
    if let Ok(home) = env::var("USERPROFILE") {
        if !home.trim().is_empty() {
            return PathBuf::from(home).join(".config");
        }
    }
    PathBuf::from(".")
}

fn resolve_data_dir() -> PathBuf {
    resolve_appdata_root().join("antigravity-stage-fx")
}

/// C5: WebView2 User Data Folder MUST live under `%LOCALAPPDATA%` (never Roaming `%APPDATA%`).
fn resolve_local_data_dir() -> PathBuf {
    if let Ok(local) = env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            return PathBuf::from(local).join("antigravity-stage-fx");
        }
    }
    resolve_data_dir()
}

fn emit_stdout_json(stdout_lock: &Arc<Mutex<()>>, val: &Value) {
    let Ok(line) = serde_json::to_string(val) else {
        return;
    };
    let _g = stdout_lock.lock();
    let mut out = io::stdout();
    let _ = writeln!(out, "{}", line);
    let _ = out.flush();
}

fn push_stage_sync(webview: &WebView, ctx: &Arc<RuntimeCtx>) {
    let frame = {
        let mut g = ctx.state.lock().unwrap();
        g.state_dirty = false;
        g.build_stage_frame_json(ctx.cursor_guard.is_suppressed())
    };
    if let Ok(mut json_str) = serde_json::to_string(&frame) {
        if json_str.contains('\u{2028}') || json_str.contains('\u{2029}') {
            json_str = json_str
                .replace('\u{2028}', "\\u2028")
                .replace('\u{2029}', "\\u2029");
        }
        let script = format!(
            "window.__STAGE_FX_SYNC__&&window.__STAGE_FX_SYNC__({});",
            json_str
        );
        let _ = webview.evaluate_script(&script);
    }
}

fn handle_webview_ipc(raw: &str, ctx: &Arc<RuntimeCtx>) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    let (cmd, parsed) = if trimmed.starts_with('{') {
        let v = serde_json::from_str::<Value>(trimmed).unwrap_or(Value::Null);
        let c = v
            .get("type")
            .or_else(|| v.get("action"))
            .or_else(|| v.get("cmd"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();
        (c, v)
    } else {
        (trimmed.to_string(), Value::Null)
    };

    match cmd.as_str() {
        "ready" => {
            let _ = ctx.proxy.send_event(UserEvent::PageLoaded);
        }
        "yield_continue" => {
            let mut g = ctx.state.lock().unwrap();
            let now = g.elapsed_sec();
            g.yield_island.resolve("continue", "user_click", now);
            g.state_dirty = true;
            let _ = ctx.proxy.send_event(UserEvent::WakeRender);
        }
        "yield_cancel" => {
            let mut g = ctx.state.lock().unwrap();
            let now = g.elapsed_sec();
            g.yield_island.resolve("cancel", "user_click", now);
            g.state_dirty = true;
            let _ = ctx.proxy.send_event(UserEvent::WakeRender);
        }
        "yield_resolve" => {
            let dec = parsed
                .get("decision")
                .or_else(|| parsed.get("action"))
                .and_then(|v| v.as_str())
                .unwrap_or("cancel");
            let clean = if dec == "continue" {
                "continue"
            } else {
                "cancel"
            };
            {
                let mut g = ctx.state.lock().unwrap();
                let now = g.elapsed_sec();
                g.yield_island.resolve(clean, "user_click", now);
                g.state_dirty = true;
            }
            let _ = ctx.proxy.send_event(UserEvent::WakeRender);
        }
        "restore_cursor" => {
            ctx.cursor_guard.restore();
        }
        _ => {}
    }
}

/// Processes passive low-level Win32 hook events on a dedicated background dispatcher thread
/// so hook callbacks themselves NEVER block Windows input queues.
fn start_hook_dispatcher(rx: mpsc::Receiver<HookEvent>, ctx: Arc<RuntimeCtx>) {
    let _ = thread::Builder::new()
        .name("stage-fx-hook-dispatch".to_string())
        .spawn(move || {
            while ctx.running.load(Ordering::SeqCst) {
                let Ok(ev) = rx.recv() else {
                    break;
                };
                if !ctx.running.load(Ordering::SeqCst) {
                    break;
                }

                // B3 Gate: Skip caret lookup completely on non-matching human typing so ZERO Win32/UIA
                // cross-process calls or Chromium WM_GETOBJECT wakeups ever occur during human use!
                let caret_opt = match ev {
                    HookEvent::KeyPulse {
                        injected,
                        extra_info,
                    } => {
                        let eligible = ctx
                            .state
                            .lock()
                            .map(|g| g.should_resolve_caret_for_hook(injected, extra_info))
                            .unwrap_or(false);
                        if !eligible {
                            None
                        } else {
                            let win32_pt = try_resolve_win32_caret();
                            if win32_pt.is_none() && injected {
                                // Only fire background MTA UIA TextPattern2 fallback during active AI typing!
                                ctx.uia_caret_worker.request_ai_typing_caret();
                            }
                            win32_pt
                        }
                    }
                    _ => None,
                };

                let reaction = {
                    let mut g = ctx.state.lock().unwrap();
                    g.handle_hook_event(ev, caret_opt)
                };

                if reaction.need_restore_cursor {
                    ctx.preview_running.store(false, Ordering::SeqCst);
                    ctx.cursor_guard.restore();
                }
                if reaction.wake_render {
                    let _ = ctx.proxy.send_event(UserEvent::WakeRender);
                    ctx.notify_sse();
                }
            }
        });
}

fn start_stdin_loop(
    ctx: Arc<RuntimeCtx>,
    stdout_lock: Arc<Mutex<()>>,
    exit_on_eof: bool,
) {
    let _ = thread::Builder::new()
        .name("stage-fx-stdin".to_string())
        .spawn(move || {
            let stdin = io::stdin();
            let mut reader = BufReader::new(stdin.lock());
            let mut line = String::new();
            loop {
                if !ctx.running.load(Ordering::SeqCst) {
                    break;
                }
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) => break, // EOF
                    Ok(_) => {
                        let cleaned = line.trim_start_matches('\u{feff}').trim();
                        if cleaned.is_empty() {
                            continue;
                        }
                        match serde_json::from_str::<Value>(cleaned) {
                            Ok(req) if req.is_object() => {
                                let (resp, should_quit) = ctx.dispatch_command(&req);
                                emit_stdout_json(&stdout_lock, &resp);
                                if should_quit {
                                    ctx.trigger_quit();
                                    break;
                                }
                            }
                            Ok(_) => {
                                emit_stdout_json(
                                    &stdout_lock,
                                    &json!({ "ok": false, "error": "expected_json_object" }),
                                );
                            }
                            Err(e) => {
                                emit_stdout_json(
                                    &stdout_lock,
                                    &json!({ "ok": false, "error": e.to_string() }),
                                );
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
            if exit_on_eof && ctx.running.load(Ordering::SeqCst) {
                ctx.trigger_quit();
            }
        });
}

fn main() {
    // F-01: Enable Per-Monitor V2 DPI awareness BEFORE any Win32 geometry call (paired with embedded PE manifest).
    let _ = enable_per_monitor_v2_dpi_awareness();

    let cli = parse_cli();

    // F-03: Out-of-process Cursor Guardian mode (`--cursor-guardian --parent-pid <pid> [--sentinel <path>]`).
    // Runs without acquiring the instance mutex or creating any GUI/WebView2.
    if cli.cursor_guardian {
        let sentinel = cli
            .sentinel_path
            .unwrap_or_else(|| resolve_data_dir().join(CURSOR_DIRTY_FLAG_NAME));
        let _ = run_cursor_guardian(cli.parent_pid, &sentinel);
        return;
    }

    // Guarantee Windows system cursors are restored even on unexpected panic (SFX-INV-12)
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        restore_os_cursors_emergency();
        default_hook(info);
    }));

    // MM-03: Unconditional global plugin-identity Win32 Mutex (`Local\AntigravityStageFxOverlay_Global`),
    // completely independent of `--http-port` so two `stage-fx-overlay.exe` instances can NEVER coexist!
    let _instance_guard = match acquire_global_instance_mutex() {
        Some(g) => g,
        None => {
            if cli.open_settings {
                let port = read_runtime_port(&resolve_data_dir())
                    .unwrap_or(if cli.http_port > 0 { cli.http_port } else { 19520 });
                let url = format!("http://127.0.0.1:{}/settings", port);
                open_url_in_browser(&url);
            }
            return;
        }
    };

    let plugin_root = resolve_plugin_root();
    let data_dir = resolve_data_dir();
    let _ = fs::create_dir_all(&data_dir);
    let build_id = read_build_id(&plugin_root);
    let started_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;

    // MM-02 / PYF-18: Startup SIGKILL cursor self-healing if previous process crashed while OS cursor was hidden
    let recovered_dirty_cursor = recover_dirty_cursor_sentinel(&data_dir);

    // Build EventLoop BEFORE querying screen geometry so Per-Monitor V2 DPI context is 100% active.
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let (screen_x, screen_y, screen_w, screen_h) = get_virtual_screen_rect();
    let dpi_scale = get_system_dpi_scale();
    let init_cursor = get_cursor_pos()
        .unwrap_or((screen_x + screen_w / 2, screen_y + screen_h / 2));

    let effective_port = if cli.explicit_http_port {
        cli.http_port
    } else if cli.standalone {
        19520
    } else {
        0
    };
    let ephemeral_mode = !cli.explicit_http_port && !cli.standalone;
    let state = Arc::new(Mutex::new(StageState::new(
        plugin_root,
        data_dir.clone(),
        effective_port,
        (screen_x, screen_y, screen_w, screen_h),
        dpi_scale,
        init_cursor,
        !cli.hidden,
        cli.skin.as_deref(),
        cli.watch.as_deref(),
        ephemeral_mode,
        build_id,
        started_at_ms,
    )));
    let cursor_guard = Arc::new(OsCursorGuard::new(data_dir.join(CURSOR_DIRTY_FLAG_NAME)));
    let running = Arc::new(AtomicBool::new(true));
    let preview_running = Arc::new(AtomicBool::new(false));
    let hwnd_atomic = Arc::new(AtomicIsize::new(0));
    let stdout_lock = Arc::new(Mutex::new(()));
    let runtime_token = generate_session_token_hex();
    let boot_id = generate_session_token_hex()[..16].to_string();
    let runtime_file = data_dir.join("runtime.json");
    let sse_clients = Arc::new(AtomicUsize::new(0));
    let sse_notify = Arc::new((Mutex::new(1u64), Condvar::new()));
    let yield_waiters = Arc::new(AtomicUsize::new(0));

    // AI-typing-gated background MTA UIA caret worker (strictly dormant until AI typing needs fallback)
    let uia_state = Arc::clone(&state);
    let uia_proxy = proxy.clone();
    let uia_caret_worker = UiaCaretWorker::start(Arc::clone(&running), move |geom| {
        if let Ok(mut g) = uia_state.lock() {
            if g.ai_session_active {
                g.record_caret(geom.x, geom.y, geom.source);
                if let Some((rl, rt, rr, rb)) = geom.focus_rect {
                    g.record_target_rect(rl, rt, rr, rb, 1.5);
                }
                if g.mood == "typing" {
                    let vx0 = g.screen_x as f64;
                    let vy0 = g.screen_y as f64;
                    let vx1 = vx0 + g.screen_w as f64;
                    let vy1 = vy0 + g.screen_h as f64;
                    g.target_x = (geom.x as f64).clamp(vx0, vx1);
                    g.target_y = (geom.y as f64).clamp(vy0, vy1);
                    g.target_kind = "caret".to_string();
                    g.target_source = geom.source.to_string();
                    g.state_dirty = true;
                }
            }
        }
        let _ = uia_proxy.send_event(UserEvent::WakeRender);
    });

    let ctx = Arc::new(RuntimeCtx {
        state: Arc::clone(&state),
        cursor_guard: Arc::clone(&cursor_guard),
        proxy: proxy.clone(),
        running: Arc::clone(&running),
        preview_running: Arc::clone(&preview_running),
        hwnd: Arc::clone(&hwnd_atomic),
        runtime_token: runtime_token.clone(),
        boot_id,
        runtime_file: runtime_file.clone(),
        recovered_dirty_cursor,
        sse_clients,
        sse_notify,
        yield_waiters,
        uia_caret_worker,
    });

    // Bind loopback HTTP listener FIRST, publish runtime.json atomically BEFORE accepting requests (zero race!)
    let (listener_opt, actual_port) = match bind_http_listener(effective_port) {
        Ok((l, p)) => (Some(l), p),
        Err(_) => {
            if cli.explicit_http_port || cli.standalone {
                if cli.open_settings {
                    open_url_in_browser(&format!("http://127.0.0.1:{}/settings", effective_port));
                }
                return;
            }
            (None, 0)
        }
    };
    {
        let mut g = state.lock().unwrap();
        g.http_port = actual_port;
    }

    // MM-03: Atomically publish runtime.json (UTF-8 no BOM) BEFORE serving HTTP so /healthz clients always see it
    let _runtime_file_guard = if actual_port > 0 {
        let my_pid = std::process::id();
        write_runtime_json_atomic(&runtime_file, my_pid, actual_port, &runtime_token);
        Some(RuntimeFileGuard {
            path: runtime_file.clone(),
            pid: my_pid,
        })
    } else {
        None
    };

    if let Some(listener) = listener_opt {
        let _ = serve_http_listener(listener, actual_port, Arc::clone(&ctx));
    }

    // Build full virtual-screen transparent non-focus-stealing topmost overlay window (initially 100% hidden!)
    let init_exclude_capture = {
        let g = state.lock().unwrap();
        g.cfg.exclude_from_capture
    };

    let window = WindowBuilder::new()
        .with_title("Antigravity Stage FX Overlay")
        .with_inner_size(PhysicalSize::new(screen_w as u32, screen_h as u32))
        .with_position(PhysicalPosition::new(screen_x, screen_y))
        .with_decorations(false)
        .with_transparent(true)
        .with_resizable(false)
        .with_always_on_top(true)
        .with_visible(false)
        .with_focused(false)
        .with_focusable(false)
        .with_skip_taskbar(true)
        .with_undecorated_shadow(false)
        .build(&event_loop)
        .expect("failed to build Stage FX overlay window");

    let hwnd = window.hwnd();
    hwnd_atomic.store(hwnd, Ordering::SeqCst);
    apply_overlay_styles(hwnd, true);
    let _ = window.set_ignore_cursor_events(true);
    apply_capture_affinity(hwnd, init_exclude_capture);
    hide_window(hwnd);

    // Sync actual DPI scale from window
    let win_scale = window.scale_factor().clamp(1.0, 4.0);
    {
        let mut g = state.lock().unwrap();
        g.dpi_scale = win_scale;
    }

    // C5: WebView2 User Data Folder lives in %LOCALAPPDATA%\antigravity-stage-fx (never Roaming %APPDATA%),
    // and startup automatically sweeps orphaned ephemeral profiles in both new %LOCALAPPDATA% & legacy %APPDATA%.
    let local_data_dir = resolve_local_data_dir();
    let _ = fs::create_dir_all(&local_data_dir);
    let my_pid = std::process::id();
    let _ = cleanup_orphan_webview_profiles(&local_data_dir, my_pid);
    if local_data_dir != data_dir {
        let _ = cleanup_orphan_webview_profiles(&data_dir, my_pid);
    }

    let (profile_dir, ephemeral_profile_dir) = if cli.explicit_http_port || cli.standalone {
        (
            local_data_dir.join(format!("webview2-profile-{}", actual_port)),
            None,
        )
    } else {
        let p = local_data_dir.join(format!("webview2-profile-ephemeral-{}", my_pid));
        (p.clone(), Some(p))
    };
    let _ = fs::create_dir_all(&profile_dir);
    let mut web_context = WebContext::new(Some(profile_dir));

    let ipc_ctx = Arc::clone(&ctx);
    let load_proxy = proxy.clone();
    let stage_url = format!("http://127.0.0.1:{}/stage", actual_port);

    let mut webview_opt: Option<WebView> = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_transparent(true)
        .with_background_color((0, 0, 0, 0))
        .with_focused(false)
        .with_default_context_menus(false)
        .with_browser_accelerator_keys(false)
        .with_url(&stage_url)
        .with_ipc_handler(move |req| {
            handle_webview_ipc(req.body(), &ipc_ctx);
        })
        .with_on_page_load_handler(move |ev, _url| {
            if matches!(ev, PageLoadEvent::Finished) {
                let _ = load_proxy.send_event(UserEvent::PageLoaded);
            }
        })
        .build(&window)
        .ok();
    if let Some(ref wv) = webview_opt {
        let _ = wv.set_visible(false);
    }

    // Passive WH_MOUSE_LL & WH_KEYBOARD_LL hooks on dedicated message-loop thread
    let (hooks_handle, hook_rx) = PassiveHooksHandle::start();
    let mut hooks_opt = Some(hooks_handle);
    start_hook_dispatcher(hook_rx, Arc::clone(&ctx));

    // Read-only decoupled telemetry SSE subscriber (Contract v3-D, zero cross-plugin coupling)
    telemetry_sub::start_telemetry_subscriber(resolve_appdata_root(), Arc::clone(&ctx));

    // Parent-PID watchdog (when spawned by OverlayClient or MCP server)
    if cli.parent_pid > 0 {
        let wd_ctx = Arc::clone(&ctx);
        start_parent_watchdog(cli.parent_pid, move || {
            wd_ctx.trigger_quit();
        });
    }

    // Optional duration timeout
    if cli.duration_ms > 0 {
        let dur_ctx = Arc::clone(&ctx);
        let dur_ms = cli.duration_ms.max(500);
        let _ = thread::Builder::new()
            .name("stage-fx-duration".to_string())
            .spawn(move || {
                thread::sleep(Duration::from_millis(dur_ms));
                dur_ctx.trigger_quit();
            });
    }

    // Stdin NDJSON IPC loop (active when not --standalone and stdin pipe is valid or parent_pid > 0)
    if !cli.standalone && (cli.parent_pid > 0 || has_valid_stdin()) {
        let exit_on_eof = cli.parent_pid > 0 || !cli.explicit_http_port;
        start_stdin_loop(Arc::clone(&ctx), Arc::clone(&stdout_lock), exit_on_eof);
    }

    // System tray icon in standalone daemon mode (suppressed only when STAGE_FX_NO_TRAY=1 in headless tests)
    let (tray_handles_opt, mut tray_icon_opt): (Option<TrayMenuHandles>, Option<TrayIcon>) =
        if (cli.explicit_http_port || cli.standalone)
            && std::env::var("STAGE_FX_NO_TRAY").as_deref() != Ok("1")
        {
            let handles = {
                let g = state.lock().unwrap();
                TrayMenuHandles::build(&g.cfg)
            };
            let icon = {
                let mut builder = TrayIconBuilder::new()
                    .with_menu(Box::new(handles.menu.clone()))
                    .with_menu_on_left_click(false)
                    .with_tooltip("Antigravity Stage FX · AI 电脑控制化身引擎");
                if let Some(ic) = build_tray_icon() {
                    builder = builder.with_icon(ic);
                }
                builder.build().ok()
            };
            let menu_proxy = proxy.clone();
            MenuEvent::set_event_handler(Some(Arc::new(move |ev: MenuEvent| {
                let _ = menu_proxy.send_event(UserEvent::MenuAction(ev.id.0));
            })));
            let tray_proxy = proxy.clone();
            TrayIconEvent::set_event_handler(Some(move |ev: TrayIconEvent| {
                let _ = tray_proxy.send_event(UserEvent::TrayEvent(ev));
            }));
            (Some(handles), icon)
        } else {
            (None, None)
        };

    if cli.open_settings && actual_port > 0 {
        open_url_in_browser(&format!("http://127.0.0.1:{}/settings", actual_port));
    }

    // Adaptive 60Hz ticker thread (16ms when active, 36ms when dormant idle)
    let tick_proxy = proxy.clone();
    let tick_running = Arc::clone(&running);
    let tick_state = Arc::clone(&state);
    let _ = thread::Builder::new()
        .name("stage-fx-tick".to_string())
        .spawn(move || {
            while tick_running.load(Ordering::SeqCst) {
                let active = tick_state
                    .lock()
                    .map(|g| {
                        g.ai_session_active
                            || g.master_fade > 0.002
                            || g.yield_island.active
                            || g.is_holding
                            || g.masked
                    })
                    .unwrap_or(false);
                thread::sleep(Duration::from_millis(if active { 16 } else { 36 }));
                if !tick_running.load(Ordering::SeqCst) {
                    break;
                }
                if tick_proxy.send_event(UserEvent::Tick).is_err() {
                    break;
                }
            }
        });

    let mut last_tick_instant = Instant::now();
    let mut last_window_visible = false;
    let mut last_ignore_cursor = true;
    let mut ready_emitted = false;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;

        let mut do_exit = !running.load(Ordering::SeqCst);

        match event {
            Event::NewEvents(StartCause::Init) => {
                apply_overlay_styles(hwnd, true);
                let _ = window.set_ignore_cursor_events(true);
                if !ready_emitted {
                    ready_emitted = true;
                    let ready_msg = {
                        let g = state.lock().unwrap();
                        json!({
                            "event": "ready",
                            "pid": std::process::id(),
                            "httpPort": g.http_port,
                            "skin": g.cfg.skin,
                            "variant": g.cfg.active_variant(&g.cfg.skin),
                            "watchMode": g.cfg.watch_mode,
                            "settingsUrl": format!("http://127.0.0.1:{}/settings", g.http_port),
                            "screen": {
                                "width": g.screen_w,
                                "height": g.screen_h,
                                "dpiScale": round2(g.dpi_scale)
                            }
                        })
                    };
                    emit_stdout_json(&stdout_lock, &ready_msg);
                }
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                do_exit = true;
            }
            Event::WindowEvent {
                event: WindowEvent::ScaleFactorChanged { scale_factor, .. },
                ..
            } => {
                let (vx, vy, vw, vh) = get_virtual_screen_rect();
                window.set_outer_position(PhysicalPosition::new(vx, vy));
                window.set_inner_size(PhysicalSize::new(vw as u32, vh as u32));
                let mut g = state.lock().unwrap();
                g.screen_x = vx;
                g.screen_y = vy;
                g.screen_w = vw;
                g.screen_h = vh;
                g.dpi_scale = scale_factor.clamp(1.0, 4.0);
                g.state_dirty = true;
            }
            Event::UserEvent(UserEvent::Quit) => {
                do_exit = true;
            }
            Event::UserEvent(UserEvent::PageLoaded) => {
                if let Some(ref wv) = webview_opt {
                    if last_window_visible {
                        push_stage_sync(wv, &ctx);
                    }
                }
            }
            Event::UserEvent(UserEvent::ForceHide) => {
                cursor_guard.restore();
                if last_window_visible {
                    if let Some(ref wv) = webview_opt {
                        push_stage_sync(wv, &ctx);
                        let _ = wv.set_visible(false);
                    }
                    hide_window(hwnd);
                    last_window_visible = false;
                }
                if !last_ignore_cursor {
                    let _ = window.set_ignore_cursor_events(true);
                    apply_overlay_styles(hwnd, true);
                    last_ignore_cursor = true;
                }
            }
            Event::UserEvent(UserEvent::MaskHideSync(reply_tx)) => {
                cursor_guard.restore();
                if let Some(ref wv) = webview_opt {
                    let _ = wv.set_visible(false);
                }
                hide_window(hwnd);
                last_window_visible = false;
                if !last_ignore_cursor {
                    let _ = window.set_ignore_cursor_events(true);
                    apply_overlay_styles(hwnd, true);
                    last_ignore_cursor = true;
                }
                dwm_flush();
                let _ = reply_tx.send(());
            }
            Event::UserEvent(UserEvent::ApplyWindowConfig) => {
                let (excl, cfg_clone) = {
                    let g = state.lock().unwrap();
                    (g.cfg.exclude_from_capture, g.cfg.clone())
                };
                apply_capture_affinity(hwnd, excl);
                if let Some(ref th) = tray_handles_opt {
                    th.sync(&cfg_clone);
                }
                if last_window_visible {
                    if let Some(ref wv) = webview_opt {
                        push_stage_sync(wv, &ctx);
                    }
                }
            }
            Event::UserEvent(UserEvent::TrayEvent(ev)) => match ev {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
                | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } => {
                    let port = state.lock().unwrap().http_port;
                    if port > 0 {
                        open_url_in_browser(&format!("http://127.0.0.1:{}/settings", port));
                    }
                }
                _ => {}
            },
            Event::UserEvent(UserEvent::MenuAction(id)) => {
                if id == "quit" {
                    do_exit = true;
                } else if id == "open_settings" {
                    let port = state.lock().unwrap().http_port;
                    if port > 0 {
                        open_url_in_browser(&format!("http://127.0.0.1:{}/settings", port));
                    }
                } else if id == "preview" {
                    ctx.start_visual_preview();
                } else if id == "restore_cursor" {
                    preview_running.store(false, Ordering::SeqCst);
                    cursor_guard.restore();
                } else {
                    let (excl, cfg_clone, restore_cur) = {
                        let mut g = state.lock().unwrap();
                        let mut rc = false;
                        if let Some(rest) = id.strip_prefix("skin:") {
                            if let Some((sid, vid)) = rest.split_once(':') {
                                let (norm, _) = normalize_skin_alias(sid);
                                g.durable_cfg.skin = norm.clone();
                                g.durable_cfg.set_variant(&norm, vid);
                            } else {
                                let (norm, inferred) = normalize_skin_alias(rest);
                                g.durable_cfg.skin = norm.clone();
                                if let Some(iv) = inferred {
                                    g.durable_cfg.set_variant(&norm, &iv);
                                }
                            }
                            let _ = g.recompute_effective_cfg();
                            g.save_settings();
                        } else if let Some(cm) = id.strip_prefix("cursor:") {
                            if matches!(cm, "native" | "fx_pointer" | "hidden") {
                                g.durable_cfg.cursor_mode = cm.to_string();
                                if cm == "native" {
                                    rc = true;
                                }
                                let _ = g.recompute_effective_cfg();
                                g.save_settings();
                            }
                        } else if id == "toggle_capture" {
                            g.durable_cfg.exclude_from_capture =
                                !g.durable_cfg.exclude_from_capture;
                            let _ = g.recompute_effective_cfg();
                            g.save_settings();
                        } else if id == "toggle_ai_only" {
                            let next_on = !(g.durable_cfg.watch_mode == "injected_only"
                                && g.durable_cfg.ai_only_auto_hide);
                            g.durable_cfg.watch_mode = if next_on {
                                "injected_only".to_string()
                            } else {
                                "all_inputs".to_string()
                            };
                            g.durable_cfg.ai_only_auto_hide = next_on;
                            let _ = g.recompute_effective_cfg();
                            g.save_settings();
                        }
                        g.state_dirty = true;
                        (g.cfg.exclude_from_capture, g.cfg.clone(), rc)
                    };
                    if restore_cur {
                        cursor_guard.restore();
                    }
                    apply_capture_affinity(hwnd, excl);
                    if let Some(ref th) = tray_handles_opt {
                        th.sync(&cfg_clone);
                    }
                    if last_window_visible {
                        if let Some(ref wv) = webview_opt {
                            push_stage_sync(wv, &ctx);
                        }
                    }
                }
            }
            Event::UserEvent(UserEvent::Tick) | Event::UserEvent(UserEvent::WakeRender) => {
                let now_inst = Instant::now();
                let dt = now_inst
                    .duration_since(last_tick_instant)
                    .as_secs_f64()
                    .clamp(0.005, 0.05);
                last_tick_instant = now_inst;

                let cur_cursor = get_cursor_pos();
                let need_fg_poll = state
                    .lock()
                    .map(|g| {
                        let now = g.elapsed_sec();
                        (g.ai_session_active || g.master_fade > 0.01)
                            && (now - g.last_fg_poll_sec) >= 0.08
                    })
                    .unwrap_or(false);
                let fg_rect = if need_fg_poll {
                    get_foreground_window_rect(hwnd)
                } else {
                    None
                };

                let (want_visible, want_suppress_cursor, want_ignore_cursor, reaped_excl_opt) = {
                    let mut g = state.lock().unwrap();
                    let prev_excl = g.cfg.exclude_from_capture;
                    let (vis, sup) = g.step_frame(dt, cur_cursor, fg_rect);
                    let excl_opt = if g.cfg.exclude_from_capture != prev_excl {
                        Some(g.cfg.exclude_from_capture)
                    } else {
                        None
                    };
                    let in_yield_pill = if g.yield_island.active {
                        cur_cursor
                            .map(|(cx, cy)| {
                                g.yield_island.contains_screen_point(
                                    cx,
                                    cy,
                                    g.screen_x,
                                    g.screen_y,
                                    g.screen_w,
                                    g.dpi_scale,
                                )
                            })
                            .unwrap_or(false)
                    } else {
                        false
                    };
                    (vis, sup, !in_yield_pill, excl_opt)
                };

                if let Some(new_excl) = reaped_excl_opt {
                    apply_capture_affinity(hwnd, new_excl);
                }

                // Enforce SFX-INV-12 on every frame
                cursor_guard.set_suppressed(want_suppress_cursor);

                // Smart Yield Island hit-testing: 100% click-through everywhere except inside active Yield pill
                if want_ignore_cursor != last_ignore_cursor {
                    last_ignore_cursor = want_ignore_cursor;
                    let _ = window.set_ignore_cursor_events(want_ignore_cursor);
                    apply_overlay_styles(hwnd, want_ignore_cursor);
                }

                // Zero-GPU visibility gating: WebView2 IsVisible(false) + SW_HIDE when dormant; IsVisible(true) + SW_SHOWNOACTIVATE on wake
                if want_visible {
                    if !last_window_visible {
                        if let Some(ref wv) = webview_opt {
                            let _ = wv.set_visible(true);
                        }
                        show_window_noactivate(hwnd);
                        last_window_visible = true;
                    }
                    if let Some(ref wv) = webview_opt {
                        push_stage_sync(wv, &ctx);
                    }
                } else if last_window_visible {
                    if let Some(ref wv) = webview_opt {
                        push_stage_sync(wv, &ctx);
                        let _ = wv.set_visible(false);
                    }
                    hide_window(hwnd);
                    last_window_visible = false;
                }
            }
            _ => {}
        }

        if do_exit {
            running.store(false, Ordering::SeqCst);
            preview_running.store(false, Ordering::SeqCst);
            cursor_guard.restore();
            remove_runtime_json_if_owned(&ctx.runtime_file, std::process::id());
            hide_window(hwnd);
            if let Some(mut h) = hooks_opt.take() {
                h.stop();
            }
            drop(tray_icon_opt.take());
            drop(webview_opt.take());
            if let Some(ref eph_dir) = ephemeral_profile_dir {
                let _ = fs::remove_dir_all(eph_dir);
            }
            *control_flow = ControlFlow::Exit;
        }
    });
}
