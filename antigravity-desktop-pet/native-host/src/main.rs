#![windows_subsystem = "windows"]

mod config;
mod http_server;
mod tray_menu;
mod win32_helpers;

use std::env;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use muda::{ContextMenu, MenuEvent};
use serde_json::Value;
use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::WindowBuilder;
use tray_icon::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use wry::{PageLoadEvent, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows};

use crate::config::{
    normalize_character_alias, normalize_variant_for_class, remove_runtime_file_if_owned,
    val_as_bool, SharedPetState, LOGICAL_HEIGHT, LOGICAL_WIDTH,
};
use crate::http_server::{start_http_server, SseHub};
use crate::tray_menu::{build_tray_icon, MenuHandles};
use crate::win32_helpers::{
    acquire_global_identity_mutex, acquire_single_instance_mutex, append_rolling_log,
    apply_capture_affinity, apply_toolwindow_noactivate, cleanup_orphan_ephemeral_profiles,
    dwm_flush, enable_per_monitor_dpi_v2, get_cursor_pos, get_monitor_geometry_for_hwnd,
    get_primary_work_area, open_url_in_browser,
};

#[derive(Debug)]
pub enum UserEvent {
    Tick,
    ApplyWindowConfig,
    ApplyCaptureMask(SyncSender<(bool, bool)>),
    SyncTrayAndStage,
    MoveWindow(i32, i32),
    DragStart,
    ShowContextMenu,
    PageLoaded,
    MenuAction(String),
    TrayEvent(TrayIconEvent),
    Quit,
}

struct RuntimeFileGuard {
    path: PathBuf,
    pid: u32,
    token: String,
    owned: bool,
}

impl Drop for RuntimeFileGuard {
    fn drop(&mut self) {
        if self.owned {
            remove_runtime_file_if_owned(&self.path, self.pid, &self.token);
        }
    }
}

struct EphemeralProfileGuard {
    path: Option<PathBuf>,
}

impl Drop for EphemeralProfileGuard {
    fn drop(&mut self) {
        if let Some(ref p) = self.path {
            let _ = fs::remove_dir_all(p);
        }
    }
}

fn parse_cli() -> (u16, bool) {
    let args: Vec<String> = env::args().collect();
    let mut port: u16 = 19530;
    let mut open_settings = false;
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--http-port" && i + 1 < args.len() {
            if let Ok(p) = args[i + 1].parse::<u16>() {
                port = p;
            }
            i += 2;
            continue;
        }
        if args[i] == "--open-settings" {
            open_settings = true;
        }
        i += 1;
    }
    (port, open_settings)
}

fn resolve_plugin_root() -> PathBuf {
    let exe_dir = env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

    if let Some(parent) = exe_dir.parent() {
        if parent.join("specs").is_dir() {
            return parent.to_path_buf();
        }
    }
    if exe_dir.join("specs").is_dir() {
        return exe_dir;
    }
    exe_dir
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or(exe_dir)
}

fn resolve_data_dir() -> PathBuf {
    if let Ok(appdata) = env::var("APPDATA") {
        if !appdata.trim().is_empty() {
            return PathBuf::from(appdata).join("antigravity-desktop-pet");
        }
    }
    if let Ok(home) = env::var("USERPROFILE") {
        if !home.trim().is_empty() {
            return PathBuf::from(home).join(".config").join("antigravity-desktop-pet");
        }
    }
    PathBuf::from(".").join("antigravity-desktop-pet")
}

fn resolve_local_data_dir() -> PathBuf {
    if let Ok(local) = env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            return PathBuf::from(local).join("antigravity-desktop-pet");
        }
    }
    resolve_data_dir()
}

fn publish_sse_delta(sse_hub: &Arc<SseHub>, shared: &Arc<Mutex<SharedPetState>>) {
    let snap = {
        let g = shared.lock().unwrap();
        g.build_status_snapshot()
    };
    if let Ok(val) = serde_json::to_value(&snap) {
        sse_hub.publish("state_delta", &val);
    }
}

fn push_stage_sync(webview: &WebView, shared: &Arc<Mutex<SharedPetState>>) {
    let snap = {
        let mut g = shared.lock().unwrap();
        g.state_dirty = false;
        g.build_status_snapshot()
    };
    if let Ok(mut json) = serde_json::to_string(&snap) {
        if json.contains('\u{2028}') || json.contains('\u{2029}') {
            json = json
                .replace('\u{2028}', "\\u2028")
                .replace('\u{2029}', "\\u2029");
        }
        let script = format!("window.__DESKTOP_PET_SYNC__&&window.__DESKTOP_PET_SYNC__({});", json);
        let _ = webview.evaluate_script(&script);
    }
}

fn handle_ipc_message(
    raw: &str,
    shared: &Arc<Mutex<SharedPetState>>,
    proxy: &tao::event_loop::EventLoopProxy<UserEvent>,
) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }

    // Plain string shorthand OR JSON payload `{ type | action | cmd, ... }`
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
        "drag_start" => {
            {
                let mut g = shared.lock().unwrap();
                let now = g.elapsed_sec();
                g.is_dragging_until_sec = now + 2.5;
                g.patrol_vx = 0.0;
                if g.fsm_state == "PATROL_LEFT" || g.fsm_state == "PATROL_RIGHT" {
                    g.set_fsm_state("IDLE");
                }
            }
            let _ = proxy.send_event(UserEvent::DragStart);
        }
        "context_menu" => {
            let _ = proxy.send_event(UserEvent::ShowContextMenu);
        }
        "open_settings" => {
            let url = {
                let g = shared.lock().unwrap();
                format!("http://127.0.0.1:{}/settings", g.http_port)
            };
            open_url_in_browser(&url);
        }
        "click" | "wave" | "click_wave" => {
            {
                let mut g = shared.lock().unwrap();
                g.set_fsm_state("WAVING");
                g.trigger_seq = g.trigger_seq.wrapping_add(1);
                g.state_dirty = true;
            }
            let _ = proxy.send_event(UserEvent::SyncTrayAndStage);
        }
        "dblclick" | "jump" | "dblclick_jump" => {
            {
                let mut g = shared.lock().unwrap();
                g.set_fsm_state("CELEBRATING");
                g.trigger_seq = g.trigger_seq.wrapping_add(1);
                g.state_dirty = true;
            }
            let _ = proxy.send_event(UserEvent::SyncTrayAndStage);
        }
        "trigger" => {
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
            {
                let mut g = shared.lock().unwrap();
                g.apply_trigger(kind, text, preserve_visibility);
            }
            let _ = proxy.send_event(UserEvent::SyncTrayAndStage);
        }
        "ready" => {
            let _ = proxy.send_event(UserEvent::PageLoaded);
        }
        _ => {}
    }
}

fn main() {
    // Enable Per-Monitor V2 DPI awareness immediately at process entry (before any Win32 metrics query)
    let _ = enable_per_monitor_dpi_v2();

    let (port, open_settings_on_start) = parse_cli();
    let mut settings_url = format!("http://127.0.0.1:{}/settings", port);

    // Global plugin-identity mutex for canonical port 19530 (custom test ports skip global lock
    // so isolated smoke tests on ephemeral ports run cleanly alongside live :19530).
    let _global_guard = if port == 19530 {
        match acquire_global_identity_mutex() {
            Some(g) => Some(g),
            None => {
                if open_settings_on_start {
                    open_url_in_browser(&settings_url);
                }
                return;
            }
        }
    } else {
        None
    };

    // Single-instance named mutex per port (skip for ephemeral :0)
    let _instance_guard = if port > 0 {
        match acquire_single_instance_mutex(port) {
            Some(g) => Some(g),
            None => {
                if open_settings_on_start {
                    open_url_in_browser(&settings_url);
                }
                return;
            }
        }
    } else {
        None
    };

    let plugin_root = resolve_plugin_root();
    let data_dir = resolve_data_dir();
    let local_data_dir = resolve_local_data_dir();
    let _ = fs::create_dir_all(&data_dir);
    let _ = fs::create_dir_all(&local_data_dir);
    let _ = cleanup_orphan_ephemeral_profiles(&[&local_data_dir, &data_dir]);

    let shared = Arc::new(Mutex::new(SharedPetState::new(
        plugin_root,
        data_dir.clone(),
        port,
    )));
    let boot_id = {
        let g = shared.lock().unwrap();
        format!("dpet-{}-{}", std::process::id(), g.started_at_ms)
    };
    let sse_hub = Arc::new(SseHub::new(boot_id));
    let running = Arc::new(AtomicBool::new(true));

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    // Start embedded loopback HTTP server BEFORE creating WebView2 so `/stage` & `/status`
    // are immediately live on first navigation!
    let actual_port = match start_http_server(
        port,
        Arc::clone(&shared),
        Arc::clone(&sse_hub),
        proxy.clone(),
        Arc::clone(&running),
    ) {
        Ok(p) => p,
        Err(err) => {
            let msg = format!(
                "[desktop-pet] FATAL: failed to bind HTTP server on 127.0.0.1:{}: {}\n",
                port, err
            );
            eprint!("{}", msg);
            let log_path = data_dir.join("host-error.log");
            append_rolling_log(&log_path, &msg, 1024 * 1024);
            return;
        }
    };
    settings_url = format!("http://127.0.0.1:{}/settings", actual_port);

    // Atomically write runtime.json (pid, port, 64-hex token, startedAt) unless another live
    // canonical instance already owns runtime.json in the same APPDATA directory (F-06).
    let is_canonical_owner = _global_guard.is_some();
    let _runtime_guard = {
        let mut g = shared.lock().unwrap();
        g.http_port = actual_port;
        let owned = g.write_runtime_file(is_canonical_owner);
        RuntimeFileGuard {
            path: g.runtime_file.clone(),
            pid: std::process::id(),
            token: g.session_token.clone(),
            owned,
        }
    };

    // Initial config values (always read effective_cfg / effective_exclude_from_capture for window rendering)
    let (init_always_on_top, init_visible, init_exclude_capture) = {
        let g = shared.lock().unwrap();
        let eff = g.effective_cfg();
        (
            eff.always_on_top,
            eff.visible && eff.enabled,
            g.effective_exclude_from_capture(),
        )
    };

    let window = WindowBuilder::new()
        .with_title("Antigravity Desktop Pet")
        .with_inner_size(LogicalSize::new(LOGICAL_WIDTH, LOGICAL_HEIGHT))
        .with_decorations(false)
        .with_transparent(true)
        .with_resizable(false)
        .with_always_on_top(init_always_on_top)
        .with_visible(false)
        .with_focused(false)
        .with_focusable(false)
        .with_skip_taskbar(true)
        .with_undecorated_shadow(false)
        .build(&event_loop)
        .expect("failed to build desktop pet window");

    let hwnd = window.hwnd();
    apply_toolwindow_noactivate(hwnd);
    apply_capture_affinity(hwnd, init_exclude_capture);

    // Compute physical size, DPI scale, and initial work-area position (negative-coordinate safe)
    let init_mon = get_monitor_geometry_for_hwnd(hwnd);
    let scale = window.scale_factor().clamp(1.0, 4.0);
    let phys_size = window.outer_size();
    let phys_w = (phys_size.width as i32).max((LOGICAL_WIDTH * scale).round() as i32);
    let phys_h = (phys_size.height as i32).max((LOGICAL_HEIGHT * scale).round() as i32);
    let wa = init_mon.work_area;

    let (init_x, init_y) = {
        let mut g = shared.lock().unwrap();
        g.scale_factor = scale;
        g.phys_w = phys_w;
        g.phys_h = phys_h;
        g.work_area = wa;
        let (x, y) = g.compute_clamped_initial_pos(wa, phys_w, phys_h, scale);
        g.win_x = x;
        g.win_y = y;
        g.patrol_target_x = x as f64;
        (x, y)
    };

    window.set_outer_position(PhysicalPosition::new(init_x, init_y));
    {
        let landed_mon = get_monitor_geometry_for_hwnd(hwnd);
        let mut g = shared.lock().unwrap();
        g.work_area = landed_mon.work_area;
        g.scale_factor = landed_mon.dpi_scale.clamp(1.0, 4.0);
    }
    if init_visible {
        window.set_visible(true);
        apply_toolwindow_noactivate(hwnd);
    }

    // WebView2 User Data Folder lives in %LOCALAPPDATA% (C7):
    // canonical :19530 uses `webview2-profile`; non-canonical ports use `webview2-profile-ephemeral-<pid>`
    // so concurrent test instances never contend with the live service's lockfile.
    let (profile_dir, _ephemeral_profile_guard) = if is_canonical_owner {
        (
            local_data_dir.join("webview2-profile"),
            EphemeralProfileGuard { path: None },
        )
    } else {
        let ephem = local_data_dir.join(format!("webview2-profile-ephemeral-{}", std::process::id()));
        (
            ephem.clone(),
            EphemeralProfileGuard { path: Some(ephem) },
        )
    };
    let _ = fs::create_dir_all(&profile_dir);
    let mut web_context = WebContext::new(Some(profile_dir));

    let ipc_shared = Arc::clone(&shared);
    let ipc_proxy = proxy.clone();
    let load_proxy = proxy.clone();
    let stage_url = format!("http://127.0.0.1:{}/stage", actual_port);

    let webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_transparent(true)
        .with_background_color((0, 0, 0, 0))
        .with_focused(false)
        .with_default_context_menus(false)
        .with_browser_accelerator_keys(false)
        .with_url(&stage_url)
        .with_ipc_handler(move |req| {
            handle_ipc_message(req.body(), &ipc_shared, &ipc_proxy);
        })
        .with_on_page_load_handler(move |ev, _url| {
            if matches!(ev, PageLoadEvent::Finished) {
                let _ = load_proxy.send_event(UserEvent::PageLoaded);
            }
        })
        .build(&window)
        .expect("failed to initialize WebView2 desktop pet stage");

    // Tray menu & system tray icon
    let tray_handles = {
        let g = shared.lock().unwrap();
        let eff = g.effective_cfg();
        MenuHandles::build(&eff)
    };
    let mut tray_icon = {
        let mut builder = TrayIconBuilder::new()
            .with_menu(Box::new(tray_handles.menu.clone()))
            .with_menu_on_left_click(false)
            .with_tooltip("Antigravity Desktop Pet · 独立桌面宠物");
        if let Some(icon) = build_tray_icon() {
            builder = builder.with_icon(icon);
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

    if open_settings_on_start {
        open_url_in_browser(&settings_url);
    }

    // Adaptive lightweight ticker thread waking the wait-mode event loop:
    // 33ms when visible/transitioning, 120ms when fully hidden (zero-idle while preserving <=400ms lease reaper SLA).
    let hidden_flag = Arc::new(AtomicBool::new(!init_visible));
    let tick_proxy = proxy.clone();
    let tick_running = Arc::clone(&running);
    let tick_hidden = Arc::clone(&hidden_flag);
    thread::Builder::new()
        .name("desktop-pet-tick".to_string())
        .spawn(move || {
            while tick_running.load(Ordering::SeqCst) {
                let sleep_ms = if tick_hidden.load(Ordering::Relaxed) {
                    120
                } else {
                    33
                };
                thread::sleep(Duration::from_millis(sleep_ms));
                if !tick_running.load(Ordering::SeqCst) {
                    break;
                }
                if tick_proxy.send_event(UserEvent::Tick).is_err() {
                    break;
                }
            }
        })
        .ok();

    let _ = webview.set_visible(init_visible);

    let mut last_ignore_cursor: Option<bool> = None;
    let mut last_tick_instant = Instant::now();
    let mut last_push_instant = Instant::now() - Duration::from_secs(1);
    let mut last_cursor_pushed: (f64, f64) = (-9999.0, -9999.0);
    let mut programmatic_move = false;
    let mut menu_open = false;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;

        if !running.load(Ordering::SeqCst) {
            shared.lock().unwrap().remove_runtime_file();
            drop(tray_icon.take());
            *control_flow = ControlFlow::Exit;
            return;
        }

        match event {
            Event::NewEvents(StartCause::Init) => {
                apply_toolwindow_noactivate(hwnd);
                push_stage_sync(&webview, &shared);
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                running.store(false, Ordering::SeqCst);
                shared.lock().unwrap().remove_runtime_file();
                drop(tray_icon.take());
                *control_flow = ControlFlow::Exit;
            }
            Event::WindowEvent {
                event: WindowEvent::Moved(pos),
                ..
            } => {
                let mon = get_monitor_geometry_for_hwnd(hwnd);
                let mut g = shared.lock().unwrap();
                g.win_x = pos.x;
                g.win_y = pos.y;
                g.work_area = mon.work_area;
                g.state_dirty = true;
                if !programmatic_move {
                    let now = g.elapsed_sec();
                    g.patrol_target_x = pos.x as f64;
                    g.is_dragging_until_sec = now + 0.45;
                    g.pending_save_pos = Some((pos.x, pos.y, Instant::now()));
                }
            }
            Event::WindowEvent {
                event:
                    WindowEvent::ScaleFactorChanged {
                        scale_factor,
                        new_inner_size,
                    },
                ..
            } => {
                let clamped = scale_factor.clamp(1.0, 4.0);
                let nw = (LOGICAL_WIDTH * clamped).round() as u32;
                let nh = (LOGICAL_HEIGHT * clamped).round() as u32;
                *new_inner_size = PhysicalSize::new(nw, nh);
                let mon = get_monitor_geometry_for_hwnd(hwnd);
                let mut g = shared.lock().unwrap();
                g.scale_factor = clamped;
                g.phys_w = nw as i32;
                g.phys_h = nh as i32;
                g.work_area = mon.work_area;
                g.state_dirty = true;
            }
            Event::UserEvent(UserEvent::Quit) => {
                running.store(false, Ordering::SeqCst);
                shared.lock().unwrap().remove_runtime_file();
                drop(tray_icon.take());
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(UserEvent::PageLoaded) => {
                push_stage_sync(&webview, &shared);
            }
            Event::UserEvent(UserEvent::ApplyWindowConfig) => {
                let (vis, transitioning, top, excl, cfg_clone) = {
                    let g = shared.lock().unwrap();
                    let eff = g.effective_cfg();
                    let show_now = eff.visible && eff.enabled;
                    (
                        show_now,
                        !show_now && g.has_active_hide_transition(),
                        eff.always_on_top,
                        g.effective_exclude_from_capture(),
                        eff,
                    )
                };
                window.set_always_on_top(top);
                if vis {
                    hidden_flag.store(false, Ordering::Relaxed);
                    let _ = webview.set_visible(true);
                    window.set_visible(true);
                } else if transitioning {
                    // Two-stage hide (A1): keep OS window visible while frontend fades out;
                    // Tick finalizes OS hide once transition deadline expires.
                    hidden_flag.store(false, Ordering::Relaxed);
                    let _ = webview.set_visible(true);
                } else {
                    hidden_flag.store(true, Ordering::Relaxed);
                    let _ = webview.set_visible(false);
                    window.set_visible(false);
                }
                let _ = apply_capture_affinity(hwnd, excl);
                apply_toolwindow_noactivate(hwnd);
                tray_handles.sync(&cfg_clone);
                push_stage_sync(&webview, &shared);
            }
            Event::UserEvent(UserEvent::ApplyCaptureMask(ack_tx)) => {
                let excl = {
                    let g = shared.lock().unwrap();
                    g.effective_exclude_from_capture()
                };
                let affinity_ok = apply_capture_affinity(hwnd, excl);
                let flushed = dwm_flush();
                let _ = ack_tx.send((affinity_ok, flushed));
                push_stage_sync(&webview, &shared);
            }
            Event::UserEvent(UserEvent::SyncTrayAndStage) => {
                let cfg_clone = {
                    let g = shared.lock().unwrap();
                    g.effective_cfg()
                };
                tray_handles.sync(&cfg_clone);
                push_stage_sync(&webview, &shared);
            }
            Event::UserEvent(UserEvent::MoveWindow(x, y)) => {
                programmatic_move = true;
                window.set_outer_position(PhysicalPosition::new(x, y));
                programmatic_move = false;
                push_stage_sync(&webview, &shared);
            }
            Event::UserEvent(UserEvent::DragStart) => {
                let _ = window.drag_window();
            }
            Event::UserEvent(UserEvent::ShowContextMenu) => {
                menu_open = true;
                let popup = {
                    let g = shared.lock().unwrap();
                    let eff = g.effective_cfg();
                    MenuHandles::build(&eff)
                };
                unsafe {
                    let _ = popup.menu.show_context_menu_for_hwnd(hwnd, None);
                }
                menu_open = false;
            }
            Event::UserEvent(UserEvent::TrayEvent(ev)) => match ev {
                TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } => {
                    let (vis, cfg_clone) = {
                        let mut g = shared.lock().unwrap();
                        g.durable_cfg.visible = !g.durable_cfg.visible;
                        g.clear_hide_transition();
                        g.save_settings();
                        let eff = g.effective_cfg();
                        let show_now = eff.visible && eff.enabled;
                        if show_now {
                            g.set_fsm_state("WAVING");
                        } else {
                            g.fsm_state = "HIDDEN".to_string();
                            g.fade_alpha = 0.0;
                        }
                        (show_now, eff)
                    };
                    hidden_flag.store(!vis, Ordering::Relaxed);
                    let _ = webview.set_visible(vis);
                    window.set_visible(vis);
                    apply_toolwindow_noactivate(hwnd);
                    tray_handles.sync(&cfg_clone);
                    push_stage_sync(&webview, &shared);
                    publish_sse_delta(&sse_hub, &shared);
                }
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } => {
                    let url = {
                        let g = shared.lock().unwrap();
                        format!("http://127.0.0.1:{}/settings", g.http_port)
                    };
                    open_url_in_browser(&url);
                }
                _ => {}
            },
            Event::UserEvent(UserEvent::MenuAction(id)) => {
                if id == "quit" {
                    running.store(false, Ordering::SeqCst);
                    shared.lock().unwrap().remove_runtime_file();
                    drop(tray_icon.take());
                    *control_flow = ControlFlow::Exit;
                    return;
                }
                if id == "open_settings" {
                    let url = {
                        let g = shared.lock().unwrap();
                        format!("http://127.0.0.1:{}/settings", g.http_port)
                    };
                    open_url_in_browser(&url);
                    return;
                }
                if id == "reset_position" {
                    let wa = get_primary_work_area();
                    let (x, y, cfg_clone) = {
                        let mut g = shared.lock().unwrap();
                        let (x, y) = g.reset_to_bottom_right(wa);
                        g.work_area = wa;
                        (x, y, g.effective_cfg())
                    };
                    programmatic_move = true;
                    window.set_outer_position(PhysicalPosition::new(x, y));
                    programmatic_move = false;
                    let vis = cfg_clone.visible && cfg_clone.enabled;
                    hidden_flag.store(!vis, Ordering::Relaxed);
                    let _ = webview.set_visible(vis);
                    window.set_visible(vis);
                    apply_toolwindow_noactivate(hwnd);
                    tray_handles.sync(&cfg_clone);
                    push_stage_sync(&webview, &shared);
                    publish_sse_delta(&sse_hub, &shared);
                    return;
                }

                let mut apply_win = false;
                let cfg_clone = {
                    let mut g = shared.lock().unwrap();
                    if let Some(rest) = id.strip_prefix("char:") {
                        if let Some((cid, vid)) = rest.split_once(':') {
                            let (norm_ch, _) = normalize_character_alias(cid);
                            let norm_v = normalize_variant_for_class(&norm_ch, vid)
                                .unwrap_or_else(|| vid.to_string());
                            g.durable_cfg.character = norm_ch.clone();
                            g.durable_cfg.set_variant(&norm_ch, &norm_v);
                        } else {
                            let (norm_ch, inferred_v) = normalize_character_alias(rest);
                            g.durable_cfg.character = norm_ch.clone();
                            if let Some(iv) = inferred_v {
                                g.durable_cfg.set_variant(&norm_ch, &iv);
                            }
                        }
                        g.durable_cfg.visible = true;
                        g.durable_cfg.enabled = true;
                        g.set_fsm_state("WAVING");
                        g.trigger_seq = g.trigger_seq.wrapping_add(1);
                        g.save_settings();
                        apply_win = true;
                    } else if let Some(sid) = id.strip_prefix("fx:") {
                        g.durable_cfg.ambient_style = sid.to_string();
                        g.save_settings();
                    } else if let Some(smid) = id.strip_prefix("shadow:") {
                        if matches!(smid, "auto" | "character_only" | "stage_pedestal") {
                            g.durable_cfg.shadow_mode = smid.to_string();
                            g.save_settings();
                        }
                    } else if id == "toggle_patrol" {
                        g.durable_cfg.patrol_enabled = !g.durable_cfg.patrol_enabled;
                        if !g.durable_cfg.patrol_enabled
                            && (g.fsm_state == "PATROL_LEFT" || g.fsm_state == "PATROL_RIGHT")
                        {
                            g.set_fsm_state("IDLE");
                        }
                        g.save_settings();
                    } else if id == "toggle_bubble" {
                        g.durable_cfg.thought_bubble = !g.durable_cfg.thought_bubble;
                        g.save_settings();
                    } else if id == "toggle_capture" {
                        g.durable_cfg.exclude_from_capture = !g.durable_cfg.exclude_from_capture;
                        g.save_settings();
                        apply_win = true;
                    } else if id == "toggle_visible" {
                        g.durable_cfg.visible = !g.durable_cfg.visible;
                        g.save_settings();
                        let eff = g.effective_cfg();
                        if eff.visible && eff.enabled {
                            g.set_fsm_state("WAVING");
                        } else {
                            g.fsm_state = "HIDDEN".to_string();
                            g.fade_alpha = 0.0;
                        }
                        apply_win = true;
                    }
                    g.state_dirty = true;
                    g.effective_cfg()
                };

                if apply_win {
                    let eff_excl = {
                        let g = shared.lock().unwrap();
                        g.effective_exclude_from_capture()
                    };
                    let vis = cfg_clone.visible && cfg_clone.enabled;
                    hidden_flag.store(!vis, Ordering::Relaxed);
                    let _ = webview.set_visible(vis);
                    window.set_visible(vis);
                    let _ = apply_capture_affinity(hwnd, eff_excl);
                    apply_toolwindow_noactivate(hwnd);
                }
                tray_handles.sync(&cfg_clone);
                push_stage_sync(&webview, &shared);
                publish_sse_delta(&sse_hub, &shared);
            }
            Event::UserEvent(UserEvent::Tick) => {
                let now_inst = Instant::now();
                let dt = now_inst
                    .duration_since(last_tick_instant)
                    .as_secs_f64()
                    .clamp(0.008, 0.08);
                last_tick_instant = now_inst;

                // Read actual outer_position + current monitor geometry + physical cursor
                let win_pos = window
                    .outer_position()
                    .map(|p| (p.x, p.y))
                    .ok();
                let cur_mon = get_monitor_geometry_for_hwnd(hwnd);
                let cur_scale = window.scale_factor().clamp(1.0, 4.0);
                let cur_cursor = get_cursor_pos();
                let wa = cur_mon.work_area;

                let (move_to, inside_hitbox, should_push, lease_reaped, finalize_hide, stage_hidden, publish_delta) = {
                    let mut g = shared.lock().unwrap();
                    let now = g.elapsed_sec();
                    g.scale_factor = cur_scale;
                    g.work_area = wa;

                    if let Some((wx, wy)) = win_pos {
                        g.win_x = wx;
                        g.win_y = wy;
                    }

                    // Debounced drag position persistence (ONLY writes durable_cfg!)
                    if let Some((px, py, when)) = g.pending_save_pos {
                        if now_inst.duration_since(when) >= Duration::from_millis(380) {
                            g.pending_save_pos = None;
                            g.durable_cfg.saved_x = px;
                            g.durable_cfg.saved_y = py;
                            g.save_settings();
                        }
                    }

                    // Background volatile lease TTL reaper (runs <= 120ms when hidden, <= 33ms when visible)
                    let reaped = g.reap_expired_leases();

                    // Poll activity.json every ~350ms
                    let prev_fsm = g.fsm_state.clone();
                    let prev_bubble = g.bubble_text.clone();
                    g.poll_activity_file();

                    // One-shot FSM timer expiry
                    if g.timer_expires_sec > 0.0 && now >= g.timer_expires_sec {
                        g.timer_expires_sec = 0.0;
                        if matches!(
                            g.fsm_state.as_str(),
                            "WAVING" | "CELEBRATING" | "FAILED"
                        ) {
                            g.fsm_state = "IDLE".to_string();
                            g.state_dirty = true;
                        }
                    }
                    if matches!(g.fsm_state.as_str(), "WORKING" | "REVIEW" | "WAITING")
                        && now > g.bubble_until_sec
                    {
                        g.fsm_state = "IDLE".to_string();
                        g.was_activity_running = false;
                        g.state_dirty = true;
                    }

                    // Always read folded effective_cfg() for rendering & visibility
                    let eff = g.effective_cfg();
                    let show_now = eff.visible && eff.enabled;
                    let is_dragging = now < g.is_dragging_until_sec;

                    // Two-stage hide deadline check (A1)
                    let mut do_finalize_hide = false;
                    let mut transitioning_hide = false;
                    if !show_now {
                        if let Some(deadline) = g.pending_hide_deadline {
                            if now_inst >= deadline {
                                g.clear_hide_transition();
                                g.fade_alpha = 0.0;
                                g.fsm_state = "HIDDEN".to_string();
                                g.state_dirty = true;
                                do_finalize_hide = true;
                            } else {
                                transitioning_hide = true;
                            }
                        }
                    } else if g.pending_hide_deadline.is_some() {
                        g.clear_hide_transition();
                    }

                    // Smooth bottom-edge patrol when IDLE & enabled (negative-coordinate monitor safe)
                    let mut next_move: Option<(i32, i32)> = None;
                    if !eff.patrol_enabled
                        && (g.fsm_state == "PATROL_LEFT" || g.fsm_state == "PATROL_RIGHT")
                    {
                        g.fsm_state = "IDLE".to_string();
                        g.patrol_vx = 0.0;
                    }
                    if show_now && eff.patrol_enabled && !is_dragging && !menu_open {
                        let (wa_l, _wa_t, wa_r, _wa_b) = wa;
                        let margin = (18.0 * cur_scale).round() as i32;
                        let min_x = wa_l + margin;
                        let max_x = (wa_r - g.phys_w - margin).max(min_x);
                        if g.fsm_state == "IDLE" && now >= g.patrol_next_decision_sec {
                            let r1 = g.next_rand_f64();
                            let r2 = g.next_rand_f64();
                            let r3 = g.next_rand_f64();
                            g.patrol_next_decision_sec = now + 4.8 + r1 * 5.2;
                            if r2 < 0.62 && max_x > min_x + 40 {
                                let span = (320.0 * cur_scale).min((max_x - min_x) as f64);
                                let target = (g.win_x as f64 + (r3 * 2.0 - 1.0) * span)
                                    .clamp(min_x as f64, max_x as f64);
                                if (target - g.win_x as f64).abs() > 36.0 * cur_scale {
                                    g.patrol_target_x = target;
                                    if target < g.win_x as f64 {
                                        g.fsm_state = "PATROL_LEFT".to_string();
                                        g.facing = -1;
                                    } else {
                                        g.fsm_state = "PATROL_RIGHT".to_string();
                                        g.facing = 1;
                                    }
                                    g.state_dirty = true;
                                }
                            }
                        } else if g.fsm_state == "PATROL_LEFT" || g.fsm_state == "PATROL_RIGHT" {
                            let dx = g.patrol_target_x - g.win_x as f64;
                            let speed_phys = 54.0 * cur_scale;
                            let dir = if dx < 0.0 { -1.0 } else { 1.0 };
                            let step = dir * dx.abs().min(speed_phys * dt);
                            let new_x = (g.win_x as f64 + step)
                                .clamp(min_x as f64, max_x as f64)
                                .round() as i32;
                            g.patrol_vx = dir * 54.0;
                            g.facing = if dir < 0.0 { -1 } else { 1 };
                            if new_x != g.win_x {
                                g.win_x = new_x;
                                next_move = Some((new_x, g.win_y));
                            }
                            if (g.patrol_target_x - g.win_x as f64).abs() <= 3.0 {
                                let r1 = g.next_rand_f64();
                                g.fsm_state = "IDLE".to_string();
                                g.patrol_vx = 0.0;
                                g.patrol_next_decision_sec = now + 4.5 + r1 * 5.5;
                                g.state_dirty = true;
                            }
                        } else {
                            g.patrol_vx = 0.0;
                        }
                    } else {
                        g.patrol_vx = 0.0;
                    }

                    // Smooth fade & bubble alpha (always reads effective_cfg().opacity!)
                    let target_alpha = if show_now { eff.opacity } else { 0.0 };
                    if transitioning_hide {
                        if let Some(started) = g.transition_started_at {
                            let elapsed_ms = now_inst.duration_since(started).as_millis() as u64;
                            if elapsed_ms <= g.transition_delay_ms {
                                // Hold alpha during delayMs before fade begins
                            } else if g.transition_fade_ms > 0 {
                                let fade_p = ((elapsed_ms - g.transition_delay_ms) as f64
                                    / g.transition_fade_ms as f64)
                                    .clamp(0.0, 1.0);
                                g.fade_alpha = eff.opacity * (1.0 - fade_p);
                            } else {
                                g.fade_alpha = 0.0;
                            }
                        }
                    } else {
                        g.fade_alpha += (target_alpha - g.fade_alpha) * (dt * 11.0).min(1.0);
                        if !show_now && g.fade_alpha < 0.015 {
                            g.fade_alpha = 0.0;
                        }
                    }

                    let want_bubble = show_now
                        && eff.thought_bubble
                        && !g.bubble_text.trim().is_empty()
                        && now < g.bubble_until_sec;
                    let target_bubble = if want_bubble { 1.0 } else { 0.0 };
                    g.bubble_alpha += (target_bubble - g.bubble_alpha) * (dt * 8.0).min(1.0);
                    if !want_bubble && g.bubble_alpha < 0.01 {
                        g.bubble_alpha = 0.0;
                    }

                    // Cursor gaze + smart hitbox test (ONLY pet body is interactive; bubble area is ALWAYS OS click-through, B2)
                    let mut hit = false;
                    let mut cursor_moved = false;
                    if let Some((cx, cy)) = cur_cursor {
                        let lx = (cx - g.win_x) as f64 / cur_scale;
                        let ly = (cy - g.win_y) as f64 / cur_scale;
                        if (lx - last_cursor_pushed.0).abs() > 1.5
                            || (ly - last_cursor_pushed.1).abs() > 1.5
                        {
                            cursor_moved = true;
                        }
                        g.cursor_local_x = lx;
                        g.cursor_local_y = ly;

                        if show_now {
                            let ldx = lx - 170.0;
                            let ldy = ly - 196.0;
                            let ldist = (ldx * ldx + ldy * ldy).sqrt();
                            let tgx = if ldist > 10.0 {
                                (ldx / ldist).clamp(-1.0, 1.0)
                            } else {
                                0.0
                            };
                            let tgy = if ldist > 10.0 {
                                (ldy / ldist).clamp(-1.0, 1.0)
                            } else {
                                0.0
                            };
                            let k = (dt * 8.0).min(1.0);
                            g.gaze_x += (tgx - g.gaze_x) * k;
                            g.gaze_y += (tgy - g.gaze_y) * k;

                            if g.fsm_state == "IDLE" && ldist >= 42.0 {
                                let deg = ((ldx.atan2(-ldy).to_degrees()) + 360.0) % 360.0;
                                g.look_slot = ((deg / 22.5).round() as i32) % 16;
                            } else {
                                g.look_slot = -1;
                            }

                            let ex = (lx - 170.0) / 82.0;
                            let ey = (ly - 196.0) / 88.0;
                            hit = ex * ex + ey * ey <= 1.0;
                        }
                    }

                    let active_stage = show_now || transitioning_hide;
                    let animating = transitioning_hide
                        || next_move.is_some()
                        || (target_alpha - g.fade_alpha).abs() > 0.005
                        || (target_bubble - g.bubble_alpha).abs() > 0.005;
                    let min_interval = if animating || cursor_moved {
                        Duration::from_millis(50)
                    } else {
                        Duration::from_millis(250)
                    };
                    let due_push = active_stage
                        && (g.state_dirty
                            || now_inst.duration_since(last_push_instant) >= min_interval);
                    if due_push {
                        last_cursor_pushed = (g.cursor_local_x, g.cursor_local_y);
                    }
                    let state_changed_for_sse =
                        reaped || do_finalize_hide || g.fsm_state != prev_fsm || g.bubble_text != prev_bubble;
                    (
                        next_move,
                        hit,
                        due_push,
                        reaped,
                        do_finalize_hide,
                        !active_stage,
                        state_changed_for_sse,
                    )
                };

                hidden_flag.store(stage_hidden, Ordering::Relaxed);

                if lease_reaped {
                    let _ = proxy.send_event(UserEvent::ApplyWindowConfig);
                }

                if let Some((nx, ny)) = move_to {
                    programmatic_move = true;
                    window.set_outer_position(PhysicalPosition::new(nx, ny));
                    programmatic_move = false;
                }

                // Toggle smart click-through ONLY when hitbox state changes (zero flicker)
                let want_ignore = !inside_hitbox;
                if last_ignore_cursor != Some(want_ignore) {
                    last_ignore_cursor = Some(want_ignore);
                    let _ = window.set_ignore_cursor_events(want_ignore);
                    apply_toolwindow_noactivate(hwnd);
                }

                if finalize_hide {
                    // Push final alpha=0 frame so frontend stops rAF, then hide WebView2 + OS window
                    push_stage_sync(&webview, &shared);
                    let _ = webview.set_visible(false);
                    window.set_visible(false);
                    hidden_flag.store(true, Ordering::Relaxed);
                } else if should_push {
                    last_push_instant = now_inst;
                    push_stage_sync(&webview, &shared);
                }

                if publish_delta {
                    publish_sse_delta(&sse_hub, &shared);
                }
            }
            Event::LoopDestroyed => {
                running.store(false, Ordering::SeqCst);
                shared.lock().unwrap().remove_runtime_file();
                drop(tray_icon.take());
            }
            _ => {}
        }
    });
}
