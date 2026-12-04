use std::mem::size_of;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{CloseHandle, HANDLE, LPARAM, LRESULT, WPARAM, WAIT_OBJECT_0};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{
    GetCurrentThreadId, OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_ESCAPE, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetMessageW, PeekMessageW, PostThreadMessageW, SetWindowsHookExW,
    UnhookWindowsHookEx, HHOOK, KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT, PM_NOREMOVE,
    WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_MOUSEMOVE,
    WM_MOUSEWHEEL, WM_QUIT, WM_RBUTTONDOWN, WM_SYSKEYDOWN,
};

pub const SELF_EXTRA_INFO: usize = 0x4147_5943_5541_3031;
/// Windows Pen/Touch synthetic mouse signature prefix (must NEVER be used as a session tag).
pub const MI_WP_SIGNATURE_MASK: usize = 0xFFFF_FF00;
pub const MI_WP_SIGNATURE_VAL: usize = 0xFF51_5700;

/// Priority-ordered safety latch severity levels:
/// KILL_SWITCH (3) > HUMAN_PREEMPT (2) > OTHER (1) > NONE (0).
pub const SEVERITY_NONE: u8 = 0;
pub const SEVERITY_OTHER: u8 = 1;
pub const SEVERITY_HUMAN_PREEMPT: u8 = 2;
pub const SEVERITY_KILL_SWITCH: u8 = 3;

/// Lock-free reason codes packed with severity into `PREEMPT_PACKED` (AtomicU64):
/// bits 8..16 = severity, bits 0..8 = reason_code.
const CODE_NONE: u8 = 0;
const CODE_KILL_SWITCH_HOTKEY: u8 = 1;
const CODE_OWNER_DEAD: u8 = 2;
const CODE_KILL_SWITCH_API: u8 = 3;
const CODE_PHYSICAL_KEYBOARD: u8 = 4;
const CODE_PHYSICAL_MOUSE_CLICK: u8 = 5;
const CODE_PHYSICAL_MOUSE_MOVE: u8 = 6;
const CODE_LEASE_EXPIRED: u8 = 7;
const CODE_MANUAL_TAKEOVER: u8 = 8;
const CODE_CUSTOM_OTHER: u8 = 9;

static PREEMPT_PACKED: AtomicU64 = AtomicU64::new(0);
static ACTIVE_EXTRA_INFO: AtomicUsize = AtomicUsize::new(SELF_EXTRA_INFO);
static EXEC_ACTIVE: AtomicBool = AtomicBool::new(false);
static HOOK_READY: AtomicBool = AtomicBool::new(false);
static HOOK_THREAD_ID: AtomicU64 = AtomicU64::new(0);
static LAST_SELF_X: AtomicI32 = AtomicI32::new(i32::MIN);
static LAST_SELF_Y: AtomicI32 = AtomicI32::new(i32::MIN);
static LAST_ESC_MS: AtomicU64 = AtomicU64::new(0);
static START_EPOCH: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
/// Only touched by non-hook RPC callers (`trigger_preempt(custom_str)`), NEVER by `kb_hook`/`mouse_hook`!
static CUSTOM_REASON: std::sync::OnceLock<Mutex<String>> = std::sync::OnceLock::new();

#[inline]
fn pack_state(severity: u8, code: u8) -> u64 {
    ((severity as u64) << 8) | (code as u64)
}

#[inline]
fn unpack_severity(packed: u64) -> u8 {
    ((packed >> 8) & 0xFF) as u8
}

#[inline]
fn unpack_code(packed: u64) -> u8 {
    (packed & 0xFF) as u8
}

fn now_ms() -> u64 {
    START_EPOCH
        .get_or_init(Instant::now)
        .elapsed()
        .as_millis() as u64
}

fn custom_reason_slot() -> &'static Mutex<String> {
    CUSTOM_REASON.get_or_init(|| Mutex::new(String::new()))
}

pub fn is_valid_extra_info_tag(tag: usize) -> bool {
    if tag == 0 {
        return false;
    }
    // Reject Windows MI_WP_SIGNATURE range (0xFF515700..=0xFF5157FF)
    if (tag & MI_WP_SIGNATURE_MASK) == MI_WP_SIGNATURE_VAL {
        return false;
    }
    true
}

/// Configure per-session `dwExtraInfo` tag (supports 32-bit WoW64-safe sessionTag32 while keeping
/// default `SELF_EXTRA_INFO` backwards-compatible).
pub fn set_active_extra_info(tag: usize) -> usize {
    let effective = if is_valid_extra_info_tag(tag) {
        tag
    } else {
        SELF_EXTRA_INFO
    };
    ACTIVE_EXTRA_INFO.store(effective, Ordering::SeqCst);
    effective
}

#[inline]
pub fn active_extra_info() -> usize {
    ACTIVE_EXTRA_INFO.load(Ordering::Relaxed)
}

pub fn parse_extra_info_str(raw: &str) -> Option<usize> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        usize::from_str_radix(hex, 16).ok()
    } else {
        trimmed.parse::<usize>().ok()
    }
}

pub fn classify_severity(reason: &str) -> u8 {
    let up = reason.to_ascii_uppercase();
    if up.contains("KILL_SWITCH")
        || up.contains("ESC_KILL")
        || up.contains("DOUBLE_ESC")
        || up.contains("OWNER_DEAD")
    {
        SEVERITY_KILL_SWITCH
    } else if up.contains("PHYSICAL_")
        || up.contains("HUMAN_PREEMPT")
        || up.contains("HUMAN_OVERRIDE")
    {
        SEVERITY_HUMAN_PREEMPT
    } else {
        SEVERITY_OTHER
    }
}

fn classify_code(reason: &str) -> u8 {
    let up = reason.to_ascii_uppercase();
    if up == "KILL_SWITCH_HOTKEY" {
        CODE_KILL_SWITCH_HOTKEY
    } else if up.contains("OWNER_DEAD") {
        CODE_OWNER_DEAD
    } else if up.contains("KILL_SWITCH") || up.contains("ESC_KILL") || up.contains("DOUBLE_ESC") {
        CODE_KILL_SWITCH_API
    } else if up == "PHYSICAL_KEYBOARD_PREEMPT" {
        CODE_PHYSICAL_KEYBOARD
    } else if up == "PHYSICAL_MOUSE_CLICK_PREEMPT" {
        CODE_PHYSICAL_MOUSE_CLICK
    } else if up == "PHYSICAL_MOUSE_MOVE_PREEMPT" {
        CODE_PHYSICAL_MOUSE_MOVE
    } else if up == "LEASE_EXPIRED" {
        CODE_LEASE_EXPIRED
    } else if up == "MANUAL_TAKEOVER" {
        CODE_MANUAL_TAKEOVER
    } else {
        CODE_CUSTOM_OTHER
    }
}

fn code_to_str(code: u8) -> &'static str {
    match code {
        CODE_KILL_SWITCH_HOTKEY => "KILL_SWITCH_HOTKEY",
        CODE_OWNER_DEAD => "OWNER_DEAD",
        CODE_KILL_SWITCH_API => "KILL_SWITCH",
        CODE_PHYSICAL_KEYBOARD => "PHYSICAL_KEYBOARD_PREEMPT",
        CODE_PHYSICAL_MOUSE_CLICK => "PHYSICAL_MOUSE_CLICK_PREEMPT",
        CODE_PHYSICAL_MOUSE_MOVE => "PHYSICAL_MOUSE_MOVE_PREEMPT",
        CODE_LEASE_EXPIRED => "LEASE_EXPIRED",
        CODE_MANUAL_TAKEOVER => "MANUAL_TAKEOVER",
        _ => "",
    }
}

pub fn set_exec_active(active: bool) {
    EXEC_ACTIVE.store(active, Ordering::SeqCst);
}

pub fn record_self_cursor(x: i32, y: i32) {
    LAST_SELF_X.store(x, Ordering::Relaxed);
    LAST_SELF_Y.store(y, Ordering::Relaxed);
}

pub fn is_preempted() -> bool {
    unpack_severity(PREEMPT_PACKED.load(Ordering::SeqCst)) > SEVERITY_NONE
}

pub fn is_kill_switch() -> bool {
    unpack_severity(PREEMPT_PACKED.load(Ordering::SeqCst)) >= SEVERITY_KILL_SWITCH
}

pub fn preempt_severity() -> u8 {
    unpack_severity(PREEMPT_PACKED.load(Ordering::SeqCst))
}

pub fn preempt_reason() -> String {
    let packed = PREEMPT_PACKED.load(Ordering::SeqCst);
    let sev = unpack_severity(packed);
    if sev == SEVERITY_NONE {
        return String::new();
    }
    let code = unpack_code(packed);
    let known = code_to_str(code);
    if !known.is_empty() {
        return known.to_string();
    }
    custom_reason_slot()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "PREEMPTED".to_string())
}

/// 100% LOCK-FREE, ALLOCATION-FREE priority-merging CAS latch.
/// Safe to invoke directly inside `WH_KEYBOARD_LL` / `WH_MOUSE_LL` callbacks with zero risk
/// of hitting Windows `LowLevelHooksTimeout`.
#[inline]
pub fn trigger_preempt_lockfree(severity: u8, reason_code: u8) -> bool {
    let sev = severity.max(SEVERITY_OTHER);
    let desired = pack_state(sev, reason_code);
    let mut cur = PREEMPT_PACKED.load(Ordering::Acquire);
    loop {
        let cur_sev = unpack_severity(cur);
        let cur_code = unpack_code(cur);
        if sev < cur_sev || (sev == cur_sev && cur_code != CODE_NONE) {
            return false;
        }
        match PREEMPT_PACKED.compare_exchange_weak(
            cur,
            desired,
            Ordering::SeqCst,
            Ordering::Acquire,
        ) {
            Ok(_) => return true,
            Err(observed) => cur = observed,
        }
    }
}

pub fn trigger_preempt_with_severity(severity: u8, reason: &str) {
    let code = classify_code(reason);
    if code == CODE_CUSTOM_OTHER {
        if let Ok(mut g) = custom_reason_slot().lock() {
            *g = reason.to_string();
        }
    }
    let _ = trigger_preempt_lockfree(severity, code);
}

pub fn trigger_preempt(reason: &str) {
    let sev = classify_severity(reason);
    trigger_preempt_with_severity(sev, reason);
}

pub fn clear_preempt() {
    LAST_ESC_MS.store(0, Ordering::SeqCst);
    PREEMPT_PACKED.store(0, Ordering::SeqCst);
    if let Ok(mut g) = custom_reason_slot().lock() {
        g.clear();
    }
}

pub fn hook_active() -> bool {
    HOOK_READY.load(Ordering::SeqCst)
}

/// 100% lock-free pure physical key handler invoked by `kb_hook`.
/// Guarantees both `Ctrl+Shift+Esc` and `Esc` double-tap (<= 450ms) upgrade to KILL_SWITCH
/// even when `exec_active == true` and the first `Esc` already latched `PHYSICAL_KEYBOARD_PREEMPT`.
#[inline]
pub fn handle_physical_key_event(
    vk_code: u32,
    ctrl_held: bool,
    shift_held: bool,
    now: u64,
    exec_active: bool,
) {
    let mut triggered_kill = false;
    if vk_code == VK_ESCAPE.0 as u32 {
        let prev = LAST_ESC_MS.swap(now, Ordering::SeqCst);
        let is_double_tap = prev > 0 && now.saturating_sub(prev) <= 450;
        if (ctrl_held && shift_held) || is_double_tap {
            let _ = trigger_preempt_lockfree(SEVERITY_KILL_SWITCH, CODE_KILL_SWITCH_HOTKEY);
            triggered_kill = true;
        }
    }
    if exec_active && !triggered_kill {
        let _ = trigger_preempt_lockfree(SEVERITY_HUMAN_PREEMPT, CODE_PHYSICAL_KEYBOARD);
    }
}

/// 100% lock-free, allocation-free, privacy-minimized low-level keyboard hook:
/// Never acquires mutexes, never allocates, never logs typed text.
unsafe extern "system" fn kb_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == 0 && lparam.0 != 0 {
        let msg = wparam.0 as u32;
        if msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN {
            let kb = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
            let is_injected = (kb.flags.0 & 0x10) != 0; // LLKHF_INJECTED
            let active_tag = ACTIVE_EXTRA_INFO.load(Ordering::Relaxed);
            let is_self = kb.dwExtraInfo == active_tag || kb.dwExtraInfo == SELF_EXTRA_INFO;
            if !is_injected && !is_self {
                let ctrl = (GetAsyncKeyState(VK_CONTROL.0 as i32) as u16 & 0x8000) != 0;
                let shift = (GetAsyncKeyState(VK_SHIFT.0 as i32) as u16 & 0x8000) != 0;
                handle_physical_key_event(
                    kb.vkCode,
                    ctrl,
                    shift,
                    now_ms(),
                    EXEC_ACTIVE.load(Ordering::Relaxed),
                );
            }
        }
    }
    CallNextHookEx(HHOOK::default(), code, wparam, lparam)
}

/// 100% lock-free, allocation-free low-level mouse hook:
/// Inspects ONLY LLMHF_INJECTED flag and displacement threshold during active execution.
unsafe extern "system" fn mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == 0 && lparam.0 != 0 {
        let msg = wparam.0 as u32;
        let ms = &*(lparam.0 as *const MSLLHOOKSTRUCT);
        let is_injected = (ms.flags & 0x01) != 0; // LLMHF_INJECTED
        let active_tag = ACTIVE_EXTRA_INFO.load(Ordering::Relaxed);
        let is_self = ms.dwExtraInfo == active_tag || ms.dwExtraInfo == SELF_EXTRA_INFO;
        if !is_injected && !is_self && EXEC_ACTIVE.load(Ordering::Relaxed) {
            if msg == WM_LBUTTONDOWN
                || msg == WM_RBUTTONDOWN
                || msg == WM_MBUTTONDOWN
                || msg == WM_MOUSEWHEEL
            {
                let _ = trigger_preempt_lockfree(SEVERITY_HUMAN_PREEMPT, CODE_PHYSICAL_MOUSE_CLICK);
            } else if msg == WM_MOUSEMOVE {
                let lx = LAST_SELF_X.load(Ordering::Relaxed);
                let ly = LAST_SELF_Y.load(Ordering::Relaxed);
                if lx != i32::MIN {
                    let dx = (ms.pt.x - lx).abs() as i64;
                    let dy = (ms.pt.y - ly).abs() as i64;
                    if dx * dx + dy * dy >= 48 * 48 {
                        let _ = trigger_preempt_lockfree(
                            SEVERITY_HUMAN_PREEMPT,
                            CODE_PHYSICAL_MOUSE_MOVE,
                        );
                    }
                }
            }
        }
    }
    CallNextHookEx(HHOOK::default(), code, wparam, lparam)
}

pub fn spawn_hardware_hook_thread() {
    let _ = START_EPOCH.get_or_init(Instant::now);
    let (ready_tx, ready_rx) = mpsc::sync_channel::<bool>(1);
    let spawned = std::thread::Builder::new()
        .name("AgyCua-LLHook".into())
        .spawn(move || unsafe {
            let tid = GetCurrentThreadId();
            HOOK_THREAD_ID.store(tid as u64, Ordering::SeqCst);
            let mut msg = MSG::default();
            let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
            let hmod = GetModuleHandleW(None).unwrap_or_default();
            let hk_kb = SetWindowsHookExW(WH_KEYBOARD_LL, Some(kb_hook), hmod, 0).ok();
            let hk_ms = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), hmod, 0).ok();
            let ready = hk_kb.is_some() && hk_ms.is_some();
            HOOK_READY.store(ready, Ordering::SeqCst);
            let _ = ready_tx.send(ready);
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                // Low-level hooks are dispatched during GetMessageW
            }
            if let Some(h) = hk_ms {
                let _ = UnhookWindowsHookEx(h);
            }
            if let Some(h) = hk_kb {
                let _ = UnhookWindowsHookEx(h);
            }
            HOOK_READY.store(false, Ordering::SeqCst);
        });
    if spawned.is_ok() {
        let _ = ready_rx.recv_timeout(Duration::from_millis(500));
    }
}

pub fn stop_hardware_hook_thread() {
    let tid = HOOK_THREAD_ID.load(Ordering::SeqCst) as u32;
    if tid != 0 {
        unsafe {
            let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
        }
    }
}

/// Parent PID SYNCHRONIZE watchdog + 90s hold-lease watchdog (inherits Levity.cs).
pub fn spawn_parent_and_lease_watchdog(
    parent_pid: Option<u32>,
    shutdown_flag: Arc<AtomicBool>,
    on_emergency: Arc<dyn Fn(&str) -> bool + Send + Sync>,
    is_lease_expired: Arc<dyn Fn() -> bool + Send + Sync>,
) {
    std::thread::Builder::new()
        .name("AgyCua-Watchdog".into())
        .spawn(move || {
            let parent_handle: Option<HANDLE> = parent_pid.and_then(|pid| unsafe {
                OpenProcess(PROCESS_SYNCHRONIZE, false, pid).ok()
            });
            let _ = size_of::<HANDLE>();
            while !shutdown_flag.load(Ordering::SeqCst) {
                if let Some(h) = parent_handle {
                    let wait = unsafe { WaitForSingleObject(h, 0) };
                    if wait == WAIT_OBJECT_0 {
                        let _ = trigger_preempt_lockfree(SEVERITY_KILL_SWITCH, CODE_OWNER_DEAD);
                        for _ in 0..8 {
                            if on_emergency("OWNER_DEAD") {
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(150));
                        }
                        shutdown_flag.store(true, Ordering::SeqCst);
                        break;
                    }
                }
                if is_preempted() {
                    let _ = on_emergency(&preempt_reason());
                } else if is_lease_expired() {
                    let _ = trigger_preempt_lockfree(SEVERITY_OTHER, CODE_LEASE_EXPIRED);
                    let _ = on_emergency("LEASE_EXPIRED");
                }
                std::thread::sleep(Duration::from_millis(120));
            }
            if let Some(h) = parent_handle {
                unsafe {
                    let _ = CloseHandle(h);
                }
            }
        })
        .ok();
}

#[cfg(test)]
pub(crate) static TEST_GUARD: Mutex<()> = Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn double_esc_during_active_exec_upgrades_to_kill_switch() {
        let _g = TEST_GUARD.lock().unwrap();
        clear_preempt();

        handle_physical_key_event(VK_ESCAPE.0 as u32, false, false, 1000, true);
        assert!(is_preempted());
        assert!(!is_kill_switch());
        assert_eq!(preempt_severity(), SEVERITY_HUMAN_PREEMPT);
        assert_eq!(preempt_reason(), "PHYSICAL_KEYBOARD_PREEMPT");

        handle_physical_key_event(VK_ESCAPE.0 as u32, false, false, 1180, true);
        assert!(is_preempted());
        assert!(is_kill_switch());
        assert_eq!(preempt_severity(), SEVERITY_KILL_SWITCH);
        assert_eq!(preempt_reason(), "KILL_SWITCH_HOTKEY");

        trigger_preempt("PHYSICAL_MOUSE_MOVE_PREEMPT");
        trigger_preempt("LEASE_EXPIRED");
        assert!(is_kill_switch());
        assert_eq!(preempt_severity(), SEVERITY_KILL_SWITCH);
        assert_eq!(preempt_reason(), "KILL_SWITCH_HOTKEY");

        clear_preempt();
    }

    #[test]
    fn ctrl_shift_esc_during_active_exec_triggers_kill_switch_immediately() {
        let _g = TEST_GUARD.lock().unwrap();
        clear_preempt();

        handle_physical_key_event(VK_ESCAPE.0 as u32, true, true, 2000, true);
        assert!(is_preempted());
        assert!(is_kill_switch());
        assert_eq!(preempt_severity(), SEVERITY_KILL_SWITCH);
        assert_eq!(preempt_reason(), "KILL_SWITCH_HOTKEY");

        clear_preempt();
    }

    #[test]
    fn priority_merge_strictly_monotonic_other_to_human_to_kill() {
        let _g = TEST_GUARD.lock().unwrap();
        clear_preempt();

        trigger_preempt("LEASE_EXPIRED");
        assert_eq!(preempt_severity(), SEVERITY_OTHER);
        assert_eq!(preempt_reason(), "LEASE_EXPIRED");

        trigger_preempt("PHYSICAL_MOUSE_CLICK_PREEMPT");
        assert_eq!(preempt_severity(), SEVERITY_HUMAN_PREEMPT);
        assert_eq!(preempt_reason(), "PHYSICAL_MOUSE_CLICK_PREEMPT");

        trigger_preempt("KILL_SWITCH_HOTKEY");
        assert_eq!(preempt_severity(), SEVERITY_KILL_SWITCH);
        assert_eq!(preempt_reason(), "KILL_SWITCH_HOTKEY");

        trigger_preempt("MANUAL_TAKEOVER");
        assert_eq!(preempt_severity(), SEVERITY_KILL_SWITCH);
        assert_eq!(preempt_reason(), "KILL_SWITCH_HOTKEY");

        clear_preempt();
    }

    #[test]
    fn extra_info_tag_rejects_zero_and_mi_wp_signature() {
        let _g = TEST_GUARD.lock().unwrap();
        assert!(!is_valid_extra_info_tag(0));
        assert!(!is_valid_extra_info_tag(0xFF51_5700));
        assert!(!is_valid_extra_info_tag(0xFF51_5780));
        assert!(is_valid_extra_info_tag(0xA1B2_C3D4));

        assert_eq!(set_active_extra_info(0xFF51_5712), SELF_EXTRA_INFO);
        assert_eq!(set_active_extra_info(0xA1B2_C3D4), 0xA1B2_C3D4);
        assert_eq!(active_extra_info(), 0xA1B2_C3D4);
        // Restore default
        set_active_extra_info(SELF_EXTRA_INFO);
    }
}
