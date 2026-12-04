#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, PhysicalPosition, WebviewWindow};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BridgeConfig {
    url: String,
    token: String,
    #[serde(default)]
    pid: u32,
}

#[derive(Debug, Clone, Serialize)]
struct GlobalCursorPayload {
    #[serde(rename = "localX")]
    local_x: f64,
    #[serde(rename = "localY")]
    local_y: f64,
}

#[derive(Debug, Clone, Serialize)]
struct TrayTogglePayload {
    show: bool,
}

#[derive(Debug, Clone, Serialize)]
struct DisplayModePayload {
    mode: String,
}

fn user_home_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(target_os = "windows"))]
    {
        env::var_os("HOME").map(PathBuf::from)
    }
}

fn resolve_bridge_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(explicit) = env::var_os("LIVE_CANVAS_BRIDGE_FILE") {
        out.push(PathBuf::from(explicit));
    }
    if let Some(pd) = env::var_os("PLUGIN_DATA") {
        out.push(PathBuf::from(pd).join("bridge.json"));
    }
    if let Some(home) = user_home_dir() {
        out.push(
            home.join(".gemini")
                .join("antigravity")
                .join("plugin_data")
                .join("live-canvas")
                .join("bridge.json"),
        );
        out.push(
            home.join(".gemini")
                .join("antigravity-ide")
                .join("plugin_data")
                .join("live-canvas")
                .join("bridge.json"),
        );
    }
    out
}

#[tauri::command]
fn get_bridge_config() -> Option<BridgeConfig> {
    for path in resolve_bridge_candidates() {
        if !path.is_file() {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(cfg) = serde_json::from_str::<BridgeConfig>(&raw) {
                if !cfg.url.is_empty() && !cfg.token.is_empty() {
                    return Some(cfg);
                }
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn apply_windows_no_activate(window: &WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let raw = hwnd.0 as windows_sys::Win32::Foundation::HWND;
            let ex = GetWindowLongPtrW(raw, GWL_EXSTYLE);
            let next = ex | (WS_EX_NOACTIVATE as isize) | (WS_EX_TOOLWINDOW as isize);
            SetWindowLongPtrW(raw, GWL_EXSTYLE, next);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_windows_no_activate(_window: &WebviewWindow) {}

fn position_at_work_area_corner(window: &WebviewWindow) {
    let monitor = match window.primary_monitor() {
        Ok(Some(m)) => m,
        _ => return,
    };
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    let win_size = window
        .outer_size()
        .unwrap_or(tauri::PhysicalSize::new((280.0 * scale) as u32, (260.0 * scale) as u32));
    let margin_x = (24.0 * scale).round() as i32;
    let margin_y = (6.0 * scale).round() as i32;
    let x = work.position.x + work.size.width as i32 - win_size.width as i32 - margin_x;
    let y = work.position.y + work.size.height as i32 - win_size.height as i32 - margin_y;
    let _ = window.set_position(PhysicalPosition::new(x.max(work.position.x), y.max(work.position.y)));
}

#[tauri::command]
fn set_pet_visible(window: WebviewWindow, visible: bool) {
    if visible {
        // Always use official Tauri window.show() so wry keeps WebView2 ICoreWebView2Controller::IsVisible in sync!
        // WS_EX_NOACTIVATE is already applied on the HWND so showing never steals keyboard focus.
        apply_windows_no_activate(&window);
        let _ = window.show();
        let _ = window.set_always_on_top(true);
    } else {
        let _ = window.hide();
    }
}

#[tauri::command]
fn set_click_through(window: WebviewWindow, ignore: bool) {
    let _ = window.set_ignore_cursor_events(ignore);
}

#[tauri::command]
fn start_pet_drag(window: WebviewWindow) {
    let _ = window.start_dragging();
}

#[tauri::command]
fn reset_pet_position(window: WebviewWindow) {
    position_at_work_area_corner(&window);
}

#[cfg(target_os = "windows")]
fn query_global_cursor() -> Option<(i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut pt = POINT { x: 0, y: 0 };
    unsafe {
        if GetCursorPos(&mut pt) != 0 {
            Some((pt.x, pt.y))
        } else {
            None
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn query_global_cursor() -> Option<(i32, i32)> {
    None
}

#[cfg(target_os = "windows")]
fn acquire_single_instance_guard() -> Option<*mut core::ffi::c_void> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows_sys::Win32::System::Threading::CreateMutexW;

    let name: Vec<u16> = OsStr::new("Local\\AntigravityLiveCanvasPet-v1")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        if handle.is_null() {
            return None;
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            return None;
        }
        Some(handle)
    }
}

#[cfg(not(target_os = "windows"))]
fn acquire_single_instance_guard() -> Option<()> {
    Some(())
}

fn main() {
    let _instance_guard = match acquire_single_instance_guard() {
        Some(g) => g,
        None => return,
    };

    let running = Arc::new(AtomicBool::new(true));
    let running_for_thread = Arc::clone(&running);

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_bridge_config,
            set_pet_visible,
            set_click_through,
            start_pet_drag,
            reset_pet_position,
        ])
        .setup(move |app| {
            let window = app.get_webview_window("pet").expect("pet window configured");
            apply_windows_no_activate(&window);
            position_at_work_area_corner(&window);

            // System tray menu for effortless display-mode control & recall even when both displays are off
            let m_both = MenuItem::with_id(app, "mode_both", "双端同显（画布 + 桌宠）", true, None::<&str>)?;
            let m_desktop = MenuItem::with_id(app, "mode_desktop", "仅显示桌宠（纯净画布）", true, None::<&str>)?;
            let m_canvas = MenuItem::with_id(app, "mode_canvas", "仅显示画布（隐藏桌宠）", true, None::<&str>)?;
            let m_auto = MenuItem::with_id(app, "mode_auto", "避让模式（开画布隐桌宠）", true, None::<&str>)?;
            let m_none = MenuItem::with_id(app, "mode_none", "全部关闭（两者都不出现）", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let reset_item = MenuItem::with_id(app, "reset", "重置桌宠到右下角", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出桌宠进程", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &m_both,
                    &m_desktop,
                    &m_canvas,
                    &m_auto,
                    &m_none,
                    &sep,
                    &reset_item,
                    &quit_item,
                ],
            )?;

            let tray_icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;
            let _tray = TrayIconBuilder::new()
                .icon(tray_icon)
                .tooltip("Live Canvas 界宠引擎")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    let Some(win) = app.get_webview_window("pet") else {
                        return;
                    };
                    match event.id.as_ref() {
                        "mode_both" => {
                            let _ = win.emit("pet://display-mode", DisplayModePayload { mode: "both".into() });
                        }
                        "mode_desktop" => {
                            let _ = win.emit("pet://display-mode", DisplayModePayload { mode: "desktop".into() });
                        }
                        "mode_canvas" => {
                            let _ = win.emit("pet://display-mode", DisplayModePayload { mode: "canvas".into() });
                        }
                        "mode_auto" => {
                            let _ = win.emit("pet://display-mode", DisplayModePayload { mode: "auto".into() });
                        }
                        "mode_none" => {
                            let _ = win.emit("pet://display-mode", DisplayModePayload { mode: "none".into() });
                        }
                        "reset" => {
                            position_at_work_area_corner(&win);
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(win) = app.get_webview_window("pet") {
                            let currently_vis = win.is_visible().unwrap_or(false);
                            let next = !currently_vis;
                            // Thin shell: forward intent to Desktop FSM; never bypass FSM visibility decisions!
                            let _ = win.emit("pet://tray-toggle", TrayTogglePayload { show: next });
                        }
                    }
                })
                .build(app)?;

            // 30Hz native cursor watcher for 16-direction global gaze & transparent click-through
            let poll_win = window.clone();
            thread::spawn(move || {
                let mut last_pt: Option<(i32, i32)> = None;
                while running_for_thread.load(Ordering::Relaxed) {
                    if poll_win.is_visible().unwrap_or(false) {
                        if let Some((cx, cy)) = query_global_cursor() {
                            if last_pt != Some((cx, cy)) {
                                last_pt = Some((cx, cy));
                                if let (Ok(pos), Ok(scale)) =
                                    (poll_win.outer_position(), poll_win.scale_factor())
                                {
                                    let scale = if scale > 0.1 { scale } else { 1.0 };
                                    let local_x = (cx - pos.x) as f64 / scale;
                                    let local_y = (cy - pos.y) as f64 / scale;
                                    let _ = poll_win.emit(
                                        "pet://global-cursor",
                                        GlobalCursorPayload { local_x, local_y },
                                    );
                                }
                            }
                        }
                        thread::sleep(Duration::from_millis(33));
                    } else {
                        last_pt = None;
                        thread::sleep(Duration::from_millis(180));
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Live Canvas desktop companion");

    running.store(false, Ordering::Relaxed);
}
