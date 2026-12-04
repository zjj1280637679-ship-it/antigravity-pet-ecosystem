mod input_tx;
mod safety_hook;
mod uia_mta;
mod vision;
mod win_util;

use input_tx::{InputEngine, InputOp, TimelineFrame};
use safety_hook::{
    active_extra_info, clear_preempt, hook_active, is_kill_switch, is_preempted,
    parse_extra_info_str, preempt_reason, preempt_severity, set_active_extra_info,
    spawn_hardware_hook_thread, spawn_parent_and_lease_watchdog, stop_hardware_hook_thread,
    trigger_preempt,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use uia_mta::UiaMtaWorker;
use vision::{capture_and_slice_compound_eye, capture_window_png, CropSpec, DiffWatcher};
use win_util::{
    activate_window, get_cursor_pos, get_foreground_info, list_monitors, list_visible_windows,
    thread_desktop_name, virtual_screen_rect, PointI,
};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};

#[derive(Debug, Deserialize)]
struct RpcRequest {
    id: Value,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Serialize)]
struct RpcResponse {
    id: Value,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn parse_cli_arg(flag: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    for i in 0..args.len() {
        if args[i] == flag {
            return args.get(i + 1).cloned();
        }
    }
    None
}

fn parse_parent_pid() -> Option<u32> {
    parse_cli_arg("--parent-pid").and_then(|v| v.parse::<u32>().ok())
}

fn parse_extra_info_arg() -> Option<usize> {
    parse_cli_arg("--extra-info")
        .or_else(|| std::env::var("AGY_CUA_EXTRA_INFO").ok())
        .and_then(|v| parse_extra_info_str(&v))
}

fn write_rpc_response(out: &Arc<Mutex<io::BufWriter<io::Stdout>>>, resp: &RpcResponse) {
    if let Ok(mut guard) = out.lock() {
        let _ = writeln!(guard, "{}", serde_json::to_string(resp).unwrap_or_default());
        let _ = guard.flush();
    }
}

fn read_plugin_build_id() -> String {
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(_) => return "dev".to_string(),
    };
    let Some(plugin_root) = exe.parent().and_then(|p| p.parent()) else {
        return "dev".to_string();
    };
    let bi_path = plugin_root.join("build-info.json");
    let Ok(raw) = std::fs::read_to_string(bi_path) else {
        return "dev".to_string();
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return "dev".to_string();
    };
    val.get("buildId")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "dev".to_string())
}

fn started_at_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn main() {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }

    let parent_pid = parse_parent_pid();
    if let Some(tag) = parse_extra_info_arg() {
        let _ = set_active_extra_info(tag);
    }
    let build_id = read_plugin_build_id();
    let started_at_ms = started_at_unix_ms();
    let shutdown_flag = Arc::new(AtomicBool::new(false));
    let input_engine = Arc::new(InputEngine::new(90));
    // Crash recovery: release any residual OS holds persisted by a previously killed cua-engine instance
    let _ = input_engine.recover_from_journal();
    let uia_worker = Arc::new(UiaMtaWorker::spawn());
    let diff_watcher = DiffWatcher::new();

    // Start low-level hardware hook & kill-switch thread (waits for hook registration)
    spawn_hardware_hook_thread();

    // Start parent PID + 90s hold-lease emergency watchdog
    {
        let eng_release = Arc::clone(&input_engine);
        let eng_lease = Arc::clone(&input_engine);
        spawn_parent_and_lease_watchdog(
            parent_pid,
            Arc::clone(&shutdown_flag),
            Arc::new(move |_reason| eng_release.emergency_release_all_receipt().all_released),
            Arc::new(move || eng_lease.is_lease_expired()),
        );
    }

    let stdin = io::stdin();
    let out = Arc::new(Mutex::new(io::BufWriter::new(io::stdout())));

    for line_res in stdin.lock().lines() {
        if shutdown_flag.load(Ordering::SeqCst) {
            break;
        }
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: RpcRequest = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(e) => {
                let resp = RpcResponse {
                    id: Value::Null,
                    ok: false,
                    result: None,
                    error: Some(format!("JSON 解析错误: {}", e)),
                };
                write_rpc_response(&out, &resp);
                continue;
            }
        };

        // Decouple slow/potentially-hung UIA calls off the main stdin dispatch loop so
        // fast control-plane RPCs (emergency_release, kill_switch, get_status, ping) are NEVER blocked!
        if req.method == "uia_snapshot" || req.method == "uia_act" {
            let uia_c = Arc::clone(&uia_worker);
            let out_c = Arc::clone(&out);
            let method = req.method;
            let params = req.params;
            let req_id = req.id;
            let _ = std::thread::Builder::new()
                .name("AgyCua-UiaRpc".into())
                .spawn(move || {
                    let handled = dispatch_uia_only(&method, &params, &uia_c);
                    let resp = match handled {
                        Ok(val) => RpcResponse {
                            id: req_id,
                            ok: true,
                            result: Some(val),
                            error: None,
                        },
                        Err(err) => RpcResponse {
                            id: req_id,
                            ok: false,
                            result: None,
                            error: Some(err),
                        },
                    };
                    write_rpc_response(&out_c, &resp);
                });
            continue;
        }

        let should_exit = req.method == "shutdown";
        let handled = dispatch(
            &req.method,
            &req.params,
            &input_engine,
            &uia_worker,
            &diff_watcher,
            &build_id,
            started_at_ms,
        );
        let resp = match handled {
            Ok(val) => RpcResponse {
                id: req.id,
                ok: true,
                result: Some(val),
                error: None,
            },
            Err(err) => RpcResponse {
                id: req.id,
                ok: false,
                result: None,
                error: Some(err),
            },
        };
        write_rpc_response(&out, &resp);

        if should_exit {
            break;
        }
    }

    // Guaranteed cleanup on EOF or shutdown: reverse-release EVERY held OS input!
    shutdown_flag.store(true, Ordering::SeqCst);
    let _ = input_engine.emergency_release_all();
    uia_worker.shutdown();
    stop_hardware_hook_thread();
}

fn dispatch_uia_only(method: &str, params: &Value, uia: &UiaMtaWorker) -> Result<Value, String> {
    if method == "uia_snapshot" {
        let hwnd = params
            .get("hwnd")
            .and_then(|v| v.as_i64())
            .ok_or("uia_snapshot 缺少 hwnd")? as isize;
        let max_nodes = params
            .get("maxNodes")
            .and_then(|v| v.as_u64())
            .unwrap_or(180)
            .clamp(10, 600) as usize;
        let max_depth = params
            .get("maxDepth")
            .and_then(|v| v.as_u64())
            .unwrap_or(10)
            .clamp(1, 20) as usize;
        let snap = uia.snapshot(hwnd, max_nodes, max_depth)?;
        return serde_json::to_value(snap).map_err(|e| e.to_string());
    }
    let ref_id = params
        .get("ref")
        .and_then(|v| v.as_str())
        .ok_or("uia_act 缺少 ref")?
        .to_string();
    let action = params
        .get("action")
        .and_then(|v| v.as_str())
        .ok_or("uia_act 缺少 action")?
        .to_string();
    let value = params
        .get("value")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let scroll_dir = params
        .get("direction")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let tier = uia.act(ref_id, action, value, scroll_dir)?;
    Ok(json!({ "ok": true, "tierUsed": tier }))
}

fn dispatch(
    method: &str,
    params: &Value,
    input: &InputEngine,
    uia: &UiaMtaWorker,
    diff: &DiffWatcher,
    build_id: &str,
    started_at_ms: u64,
) -> Result<Value, String> {
    match method {
        "ping" => Ok(json!({
            "ok": true,
            "mode": "native_rust_win32",
            "pid": std::process::id(),
            "buildId": build_id,
            "startedAtMs": started_at_ms,
            "extraInfoHex": format!("0x{:X}", active_extra_info()),
            "uiaApartment": "MTA",
            "hookActive": hook_active(),
            "preempted": is_preempted(),
            "isKillSwitch": is_kill_switch(),
            "preemptSeverity": preempt_severity(),
        })),
        "shutdown" => {
            let receipt = input.emergency_release_all_receipt();
            Ok(json!({
                "ok": true,
                "shuttingDown": true,
                "allReleased": receipt.all_released,
                "released": receipt.released,
            }))
        }
        "get_status" => {
            let fg = get_foreground_info();
            let mirror = input.mirror_status();
            let (os_btns, os_mods) = input.os_physically_held_summary();
            let desk = thread_desktop_name();
            Ok(json!({
                "ok": true,
                "mode": "native_rust_win32",
                "pid": std::process::id(),
                "buildId": build_id,
                "startedAtMs": started_at_ms,
                "desktopName": desk,
                "desktopIsolated": !desk.eq_ignore_ascii_case("Default"),
                "hookActive": hook_active(),
                "preempted": is_preempted(),
                "isKillSwitch": is_kill_switch(),
                "preemptSeverity": preempt_severity(),
                "preemptReason": preempt_reason(),
                "journalRecovery": input.recovery_summary(),
                "cursor": get_cursor_pos(),
                "foreground": fg,
                "virtualDesktop": virtual_screen_rect(),
                "monitors": list_monitors(),
                "mirror": mirror,
                "osPhysicallyHeldButtons": os_btns,
                "osPhysicallyHeldModifiers": os_mods,
            }))
        }
        "list_windows" => {
            let windows = list_visible_windows();
            Ok(json!({ "ok": true, "windows": windows }))
        }
        "get_foreground" => {
            let fg = get_foreground_info();
            Ok(json!({
                "ok": true,
                "hwnd": fg.hwnd,
                "app": fg.app,
                "pid": fg.pid,
                "title": fg.title,
                "className": fg.class_name,
                "rect": fg.rect,
                "cursor": fg.cursor,
                "caret": fg.caret,
            }))
        }
        "activate_window" => {
            let hwnd = params
                .get("hwnd")
                .and_then(|v| v.as_i64())
                .ok_or("activate_window 缺少 hwnd")? as isize;
            let focused = activate_window(hwnd)?;
            Ok(json!({ "ok": true, "hwnd": hwnd, "focused": focused }))
        }
        "launch_app" => {
            let exe = params
                .get("exe")
                .and_then(|v| v.as_str())
                .ok_or("launch_app 缺少 exe 路径或应用名")?;
            let args: Vec<String> = params
                .get("args")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            let child = Command::new(exe)
                .args(&args)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("启动应用 {} 失败: {}", exe, e))?;
            Ok(json!({ "ok": true, "exe": exe, "pid": child.id() }))
        }
        "uia_snapshot" => {
            let hwnd = params
                .get("hwnd")
                .and_then(|v| v.as_i64())
                .ok_or("uia_snapshot 缺少 hwnd")? as isize;
            let max_nodes = params
                .get("maxNodes")
                .and_then(|v| v.as_u64())
                .unwrap_or(180)
                .clamp(10, 600) as usize;
            let max_depth = params
                .get("maxDepth")
                .and_then(|v| v.as_u64())
                .unwrap_or(10)
                .clamp(1, 20) as usize;
            let snap = uia.snapshot(hwnd, max_nodes, max_depth)?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        "uia_act" => {
            let ref_id = params
                .get("ref")
                .and_then(|v| v.as_str())
                .ok_or("uia_act 缺少 ref")?
                .to_string();
            let action = params
                .get("action")
                .and_then(|v| v.as_str())
                .ok_or("uia_act 缺少 action")?
                .to_string();
            let value = params
                .get("value")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let scroll_dir = params
                .get("direction")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let tier = uia.act(ref_id, action, value, scroll_dir)?;
            Ok(json!({ "ok": true, "tierUsed": tier }))
        }
        "capture_window" => {
            let hwnd = params.get("hwnd").and_then(|v| v.as_i64()).map(|h| h as isize);
            let max_side = params
                .get("maxSide")
                .and_then(|v| v.as_i64())
                .unwrap_or(1440) as i32;
            let dto = capture_window_png(hwnd, max_side)?;
            serde_json::to_value(dto).map_err(|e| e.to_string())
        }
        "compound_eye_slice" => {
            let hwnd = params.get("hwnd").and_then(|v| v.as_i64()).map(|h| h as isize);
            let crops: Vec<CropSpec> = serde_json::from_value(
                params
                    .get("crops")
                    .cloned()
                    .ok_or("compound_eye_slice 缺少 crops")?,
            )
            .map_err(|e| format!("crops 参数格式错误: {}", e))?;
            let (method, ox, oy, sw, sh, tiles) = capture_and_slice_compound_eye(hwnd, &crops)?;
            Ok(json!({
                "ok": true,
                "method": method,
                "originX": ox,
                "originY": oy,
                "sourceWidth": sw,
                "sourceHeight": sh,
                "tiles": tiles,
            }))
        }
        "send_input_ops" => {
            let ops: Vec<InputOp> = serde_json::from_value(
                params
                    .get("ops")
                    .cloned()
                    .ok_or("send_input_ops 缺少 ops")?,
            )
            .map_err(|e| format!("ops 解析失败: {}", e))?;
            let expected_hwnd = params
                .get("expectedHwnd")
                .and_then(|v| v.as_i64())
                .map(|h| h as isize);
            let sent = input.execute_ops(&ops, expected_hwnd)?;
            Ok(json!({ "ok": true, "sent": sent, "cursor": get_cursor_pos(), "mirror": input.mirror_status() }))
        }
        "run_spline_path" => {
            let waypoints: Vec<[i32; 2]> = serde_json::from_value(
                params
                    .get("waypoints")
                    .cloned()
                    .ok_or("run_spline_path 缺少 waypoints")?,
            )
            .map_err(|e| format!("waypoints 解析失败: {}", e))?;
            let duration_ms = params
                .get("durationMs")
                .and_then(|v| v.as_u64())
                .unwrap_or(200);
            let expected_hwnd = params
                .get("expectedHwnd")
                .and_then(|v| v.as_i64())
                .map(|h| h as isize);
            let steps = input.execute_spline_path(&waypoints, duration_ms, expected_hwnd)?;
            Ok(json!({ "ok": true, "steps": steps, "cursor": get_cursor_pos() }))
        }
        "run_timeline" => {
            let frames: Vec<TimelineFrame> = serde_json::from_value(
                params
                    .get("frames")
                    .cloned()
                    .ok_or("run_timeline 缺少 frames")?,
            )
            .map_err(|e| format!("frames 解析失败: {}", e))?;
            let expected_hwnd = params
                .get("expectedHwnd")
                .and_then(|v| v.as_i64())
                .map(|h| h as isize);
            let dry_clock = params
                .get("dryClock")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let stats = input.execute_timeline(&frames, expected_hwnd, dry_clock)?;
            Ok(json!({
                "ok": true,
                "stats": stats,
                "cursor": get_cursor_pos(),
                "mirror": input.mirror_status(),
            }))
        }
        "send_hotkey" => {
            let modifiers: Vec<String> = serde_json::from_value(
                params.get("modifiers").cloned().unwrap_or(json!([])),
            )
            .map_err(|e| format!("modifiers 解析失败: {}", e))?;
            let primary = params
                .get("primary")
                .and_then(|v| v.as_str())
                .ok_or("send_hotkey 缺少 primary")?;
            let expected_hwnd = params
                .get("expectedHwnd")
                .and_then(|v| v.as_i64())
                .map(|h| h as isize);
            let sent = input.execute_hotkey(&modifiers, primary, expected_hwnd)?;
            Ok(json!({ "ok": true, "sent": sent }))
        }
        "send_text" => {
            let text = params
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or("send_text 缺少 text")?;
            let expected_hwnd = params
                .get("expectedHwnd")
                .and_then(|v| v.as_i64())
                .map(|h| h as isize);
            let sent = input.execute_text(text, expected_hwnd)?;
            Ok(json!({ "ok": true, "sent": sent }))
        }
        "emergency_release" => {
            if let Some(reason) = params.get("reason").and_then(|v| v.as_str()) {
                trigger_preempt(reason);
            }
            let mut extra_buttons: Vec<String> = Vec::new();
            let mut extra_modifiers: Vec<String> = Vec::new();
            if let Some(ops) = params.get("ops").and_then(|v| v.as_array()) {
                for item in ops {
                    let op_name = item.get("op").and_then(|v| v.as_str()).unwrap_or("");
                    if op_name == "mouse_up" {
                        if let Some(btn) = item.get("button").and_then(|v| v.as_str()) {
                            extra_buttons.push(btn.to_string());
                        }
                    } else if op_name == "key_up" {
                        if let Some(k) = item.get("key").and_then(|v| v.as_str()) {
                            extra_modifiers.push(k.to_string());
                        }
                    }
                }
            }
            let receipt = input.emergency_release_with_extra(&extra_buttons, &extra_modifiers);
            Ok(json!({
                "ok": true,
                "released": receipt.released,
                "allReleased": receipt.all_released,
                "remainingButtons": receipt.remaining_buttons,
                "remainingModifiers": receipt.remaining_modifiers,
                "mirror": input.mirror_status(),
            }))
        }
        "clear_preempt" => {
            let receipt = input.emergency_release_all_receipt();
            if !receipt.all_released {
                return Err(format!(
                    "无法清除抢占态：仍有未释放的 OS 输入 (buttons={:?}, modifiers={:?})",
                    receipt.remaining_buttons, receipt.remaining_modifiers
                ));
            }
            clear_preempt();
            Ok(json!({ "ok": true, "preempted": false, "allReleased": true }))
        }
        "diff_watch_begin" => {
            let expected_hwnd = params
                .get("expectedHwnd")
                .and_then(|v| v.as_i64())
                .map(|h| h as isize);
            let anchor = match (params.get("x").and_then(|v| v.as_i64()), params.get("y").and_then(|v| v.as_i64())) {
                (Some(x), Some(y)) => Some(PointI { x: x as i32, y: y as i32 }),
                _ => None,
            };
            let (token, hwnd) = diff.begin(expected_hwnd, anchor)?;
            Ok(json!({ "ok": true, "status": "watching", "token": token, "hwnd": hwnd }))
        }
        "diff_watch_finish" => {
            let token = params
                .get("token")
                .and_then(|v| v.as_str())
                .ok_or("diff_watch_finish 缺少 token")?;
            let anchor = match (params.get("x").and_then(|v| v.as_i64()), params.get("y").and_then(|v| v.as_i64())) {
                (Some(x), Some(y)) => Some(PointI { x: x as i32, y: y as i32 }),
                _ => None,
            };
            let res = diff.finish(token, anchor)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "diff_watch_cancel" => {
            let token = params
                .get("token")
                .and_then(|v| v.as_str())
                .ok_or("diff_watch_cancel 缺少 token")?;
            let cancelled = diff.cancel(token);
            Ok(json!({ "ok": true, "cancelled": cancelled }))
        }
        other => Err(format!("未知守护进程方法: {}", other)),
    }
}
