//! Passive low-level Win32 input observer hooks (`WH_MOUSE_LL` & `WH_KEYBOARD_LL`).
//!
//! Privacy & Safety Redlines:
//! - Strictly read-only: NEVER injects or blocks OS input (SFX-INV-02).
//! - Privacy-safe: `WH_KEYBOARD_LL` ONLY inspects the `LLKHF_INJECTED` bit and emits an
//!   anonymous beat pulse — NEVER reads, stores, or decodes typed key characters (SFX-INV-05).
//! - Zero-stall design: hook callbacks only enqueue a compact struct onto an unbounded channel
//!   and return `CallNextHookEx` immediately so Windows never drops the hook.

use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};

use windows_sys::Win32::Foundation::{HINSTANCE, LPARAM, LRESULT, POINT, WPARAM};

const WH_KEYBOARD_LL: i32 = 13;
const WH_MOUSE_LL: i32 = 14;

const WM_QUIT: u32 = 0x0012;
const WM_KEYDOWN: u32 = 0x0100;
const WM_SYSKEYDOWN: u32 = 0x0104;
const WM_MOUSEMOVE: u32 = 0x0200;
const WM_LBUTTONDOWN: u32 = 0x0201;
const WM_LBUTTONUP: u32 = 0x0202;
const WM_RBUTTONDOWN: u32 = 0x0204;
const WM_RBUTTONUP: u32 = 0x0205;
const WM_MBUTTONDOWN: u32 = 0x0207;
const WM_MBUTTONUP: u32 = 0x0208;
const WM_MOUSEWHEEL: u32 = 0x020A;

const LLMHF_INJECTED: u32 = 0x0000_0001;
const LLMHF_LOWER_IL_INJECTED: u32 = 0x0000_0002;
const LLKHF_INJECTED: u32 = 0x0000_0010;
const LLKHF_LOWER_IL_INJECTED: u32 = 0x0000_0002;

#[repr(C)]
#[allow(non_snake_case)]
struct MsllHookStruct {
    pt: POINT,
    mouseData: u32,
    flags: u32,
    time: u32,
    dwExtraInfo: usize,
}

#[repr(C)]
#[allow(non_snake_case)]
struct KbdllHookStruct {
    _unused_vk_pad: u32,
    _unused_scan_pad: u32,
    flags: u32,
    time: u32,
    dwExtraInfo: usize,
}

#[repr(C)]
struct Msg {
    hwnd: *mut core::ffi::c_void,
    message: u32,
    w_param: WPARAM,
    l_param: LPARAM,
    time: u32,
    pt: POINT,
}

type HookProc = unsafe extern "system" fn(i32, WPARAM, LPARAM) -> LRESULT;

#[link(name = "user32")]
extern "system" {
    fn SetWindowsHookExW(
        id_hook: i32,
        lpfn: HookProc,
        hmod: HINSTANCE,
        dw_thread_id: u32,
    ) -> *mut core::ffi::c_void;
    fn UnhookWindowsHookEx(hhk: *mut core::ffi::c_void) -> i32;
    fn CallNextHookEx(
        hhk: *mut core::ffi::c_void,
        n_code: i32,
        w_param: WPARAM,
        l_param: LPARAM,
    ) -> LRESULT;
    fn GetMessageW(
        lp_msg: *mut Msg,
        hwnd: *mut core::ffi::c_void,
        w_msg_filter_min: u32,
        w_msg_filter_max: u32,
    ) -> i32;
    fn TranslateMessage(lp_msg: *const Msg) -> i32;
    fn DispatchMessageW(lp_msg: *const Msg) -> LRESULT;
    fn PostThreadMessageW(id_thread: u32, msg: u32, w_param: WPARAM, l_param: LPARAM) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(lp_module_name: *const u16) -> HINSTANCE;
    fn GetCurrentThreadId() -> u32;
}

#[derive(Debug, Clone, Copy)]
pub enum MouseKind {
    Move,
    LeftDown,
    LeftUp,
    RightDown,
    RightUp,
    MiddleDown,
    MiddleUp,
    Wheel(i16),
}

#[derive(Debug, Clone, Copy)]
pub enum HookEvent {
    Mouse {
        kind: MouseKind,
        x: i32,
        y: i32,
        injected: bool,
        extra_info: usize,
    },
    /// Strictly anonymous keyboard beat (ONLY injected flag & dwExtraInfo; zero character/keycode payload).
    KeyPulse {
        injected: bool,
        extra_info: usize,
    },
}

static HOOK_TX: OnceLock<Mutex<Option<mpsc::Sender<HookEvent>>>> = OnceLock::new();

fn emit_hook_event(ev: HookEvent) {
    if let Some(cell) = HOOK_TX.get() {
        if let Ok(guard) = cell.try_lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(ev);
            }
        }
    }
}

unsafe extern "system" fn mouse_hook_proc(
    n_code: i32,
    w_param: WPARAM,
    l_param: LPARAM,
) -> LRESULT {
    if n_code >= 0 && l_param != 0 {
        let info = &*(l_param as *const MsllHookStruct);
        let injected = (info.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED)) != 0;
        let msg = w_param as u32;
        let kind = match msg {
            WM_MOUSEMOVE => Some(MouseKind::Move),
            WM_LBUTTONDOWN => Some(MouseKind::LeftDown),
            WM_LBUTTONUP => Some(MouseKind::LeftUp),
            WM_RBUTTONDOWN => Some(MouseKind::RightDown),
            WM_RBUTTONUP => Some(MouseKind::RightUp),
            WM_MBUTTONDOWN => Some(MouseKind::MiddleDown),
            WM_MBUTTONUP => Some(MouseKind::MiddleUp),
            WM_MOUSEWHEEL => {
                let delta = ((info.mouseData >> 16) & 0xFFFF) as u16 as i16;
                Some(MouseKind::Wheel(delta))
            }
            _ => None,
        };
        if let Some(k) = kind {
            emit_hook_event(HookEvent::Mouse {
                kind: k,
                x: info.pt.x,
                y: info.pt.y,
                injected,
                extra_info: info.dwExtraInfo,
            });
        }
    }
    CallNextHookEx(null_mut(), n_code, w_param, l_param)
}

unsafe extern "system" fn key_hook_proc(
    n_code: i32,
    w_param: WPARAM,
    l_param: LPARAM,
) -> LRESULT {
    if n_code >= 0 && l_param != 0 {
        let msg = w_param as u32;
        if msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN {
            let info = &*(l_param as *const KbdllHookStruct);
            let injected = (info.flags & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED)) != 0;
            emit_hook_event(HookEvent::KeyPulse {
                injected,
                extra_info: info.dwExtraInfo,
            });
        }
    }
    CallNextHookEx(null_mut(), n_code, w_param, l_param)
}

pub struct PassiveHooksHandle {
    thread_id: Arc<AtomicU32>,
    join: Option<JoinHandle<()>>,
}

impl PassiveHooksHandle {
    /// Installs passive `WH_MOUSE_LL` & `WH_KEYBOARD_LL` on a dedicated Win32 message-loop thread.
    pub fn start() -> (Self, mpsc::Receiver<HookEvent>) {
        let (tx, rx) = mpsc::channel();
        let cell = HOOK_TX.get_or_init(|| Mutex::new(None));
        if let Ok(mut g) = cell.lock() {
            *g = Some(tx);
        }

        let thread_id = Arc::new(AtomicU32::new(0));
        let tid_clone = Arc::clone(&thread_id);

        let join = thread::Builder::new()
            .name("stage-fx-hooks".to_string())
            .spawn(move || unsafe {
                let tid = GetCurrentThreadId();
                tid_clone.store(tid, Ordering::SeqCst);

                let hmod = GetModuleHandleW(null());
                let h_mouse = SetWindowsHookExW(WH_MOUSE_LL, mouse_hook_proc, hmod, 0);
                let h_key = SetWindowsHookExW(WH_KEYBOARD_LL, key_hook_proc, hmod, 0);

                let mut msg = Msg {
                    hwnd: null_mut(),
                    message: 0,
                    w_param: 0,
                    l_param: 0,
                    time: 0,
                    pt: POINT { x: 0, y: 0 },
                };
                while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }

                if !h_mouse.is_null() {
                    let _ = UnhookWindowsHookEx(h_mouse);
                }
                if !h_key.is_null() {
                    let _ = UnhookWindowsHookEx(h_key);
                }
            })
            .ok();

        (Self { thread_id, join }, rx)
    }

    pub fn stop(&mut self) {
        if let Some(cell) = HOOK_TX.get() {
            if let Ok(mut g) = cell.lock() {
                *g = None;
            }
        }
        let tid = self.thread_id.swap(0, Ordering::SeqCst);
        if tid != 0 {
            unsafe {
                let _ = PostThreadMessageW(tid, WM_QUIT, 0, 0);
            }
        }
        if let Some(jh) = self.join.take() {
            let _ = jh.join();
        }
    }
}

impl Drop for PassiveHooksHandle {
    fn drop(&mut self) {
        self.stop();
    }
}
