//! Safe Win32 helpers for single-instance & global identity mutexes, work-area query,
//! read-only cursor position, extended window styles (toolwindow + noactivate),
//! capture affinity + DWM flush, CSPRNG token generation, and browser launch.

use std::ffi::OsStr;
use std::fs;
use std::io::Write;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_LOCK_VIOLATION,
    ERROR_SHARING_VIOLATION, HANDLE, HWND, POINT, RECT,
};
use windows_sys::Win32::Graphics::Dwm::DwmFlush;
use windows_sys::Win32::Security::Cryptography::{
    BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
};
use windows_sys::Win32::Storage::FileSystem::{
    MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
};
use windows_sys::Win32::System::Threading::CreateMutexW;
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowLongPtrW, SetWindowDisplayAffinity, SetWindowLongPtrW, SetWindowPos,
    SystemParametersInfoW, GWL_EXSTYLE, SPI_GETWORKAREA, SWP_FRAMECHANGED, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_SHOWNORMAL, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
    WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};

const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: isize = -4;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const STILL_ACTIVE: u32 = 259;
const MONITOR_DEFAULTTONEAREST: u32 = 2;
const MDT_EFFECTIVE_DPI: u32 = 0;

#[repr(C)]
#[allow(non_snake_case)]
struct MonitorInfo {
    cbSize: u32,
    rcMonitor: RECT,
    rcWork: RECT,
    dwFlags: u32,
}

#[link(name = "user32")]
extern "system" {
    fn SetProcessDpiAwarenessContext(value: isize) -> i32;
    fn MonitorFromWindow(hwnd: HWND, dw_flags: u32) -> isize;
    fn GetMonitorInfoW(h_monitor: isize, lpmi: *mut MonitorInfo) -> i32;
}

#[link(name = "shcore")]
extern "system" {
    fn GetDpiForMonitor(
        h_monitor: isize,
        dpi_type: u32,
        dpi_x: *mut u32,
        dpi_y: *mut u32,
    ) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> HANDLE;
    fn GetExitCodeProcess(h_process: HANDLE, lp_exit_code: *mut u32) -> i32;
}

/// Physical monitor geometry (negative-coordinate safe for left/top secondary monitors).
#[derive(Debug, Clone, Copy)]
#[allow(dead_code)]
pub struct MonitorGeometry {
    pub work_area: (i32, i32, i32, i32),
    pub monitor_area: (i32, i32, i32, i32),
    pub dpi_scale: f64,
}

/// Queries the monitor containing `hwnd` via `MonitorFromWindow` + `GetMonitorInfoW.rcWork`
/// + `GetDpiForMonitor`. Preserves negative virtual-desktop coordinates verbatim.
pub fn get_monitor_geometry_for_hwnd(hwnd: isize) -> MonitorGeometry {
    if hwnd != 0 {
        unsafe {
            let hmon = MonitorFromWindow(hwnd as HWND, MONITOR_DEFAULTTONEAREST);
            if hmon != 0 {
                let mut mi = MonitorInfo {
                    cbSize: std::mem::size_of::<MonitorInfo>() as u32,
                    rcMonitor: RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    rcWork: RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    dwFlags: 0,
                };
                if GetMonitorInfoW(hmon, &mut mi) != 0
                    && mi.rcWork.right > mi.rcWork.left
                    && mi.rcWork.bottom > mi.rcWork.top
                {
                    let mut dpi_x: u32 = 96;
                    let mut dpi_y: u32 = 96;
                    let hr = GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
                    let scale = if hr == 0 && (96..=480).contains(&dpi_x) {
                        (dpi_x as f64 / 96.0).clamp(1.0, 4.0)
                    } else {
                        1.0
                    };
                    return MonitorGeometry {
                        work_area: (
                            mi.rcWork.left,
                            mi.rcWork.top,
                            mi.rcWork.right,
                            mi.rcWork.bottom,
                        ),
                        monitor_area: (
                            mi.rcMonitor.left,
                            mi.rcMonitor.top,
                            mi.rcMonitor.right,
                            mi.rcMonitor.bottom,
                        ),
                        dpi_scale: scale,
                    };
                }
            }
        }
    }
    let wa = get_primary_work_area();
    MonitorGeometry {
        work_area: wa,
        monitor_area: wa,
        dpi_scale: 1.0,
    }
}

/// Appends a log line with size-capped single-generation rotation (`max_bytes`, e.g. 1 MB).
pub fn append_rolling_log(path: &Path, msg: &str, max_bytes: u64) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if max_bytes > 0 {
        if let Ok(meta) = fs::metadata(path) {
            if meta.len() >= max_bytes {
                let backup = path.with_extension("log.1");
                if atomic_replace_file(path, &backup).is_err() {
                    let _ = fs::remove_file(path);
                }
            }
        }
    }
    let _ = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut f| f.write_all(msg.as_bytes()));
}

/// Sweeps dead-PID orphan `webview2-profile-ephemeral-*` directories in both `%LOCALAPPDATA%`
/// and legacy `%APPDATA%` data directories. Strictly NEVER touches `settings.json`, `runtime.json`,
/// or the live canonical `webview2-profile` directory.
pub fn cleanup_orphan_ephemeral_profiles(dirs: &[&Path]) -> usize {
    let mut removed = 0usize;
    let my_pid = std::process::id();
    for dir in dirs {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let file_name = entry.file_name();
            let name = file_name.to_string_lossy();
            let Some(pid_str) = name.strip_prefix("webview2-profile-ephemeral-") else {
                continue;
            };
            let Ok(pid) = pid_str.parse::<u32>() else {
                continue;
            };
            if pid == my_pid || is_process_alive(pid) {
                continue;
            }
            let p = entry.path();
            if p.is_dir() && fs::remove_dir_all(&p).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}

/// Explicitly enables Per-Monitor V2 DPI awareness at process entry (before any Win32 metrics query).
pub fn enable_per_monitor_dpi_v2() -> bool {
    unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) != 0 }
}

/// Returns `true` if `pid` corresponds to a currently running Windows process.
pub fn is_process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return GetLastError() == ERROR_ACCESS_DENIED;
        }
        let mut exit_code: u32 = 0;
        let ok = GetExitCodeProcess(h, &mut exit_code);
        CloseHandle(h);
        ok != 0 && exit_code == STILL_ACTIVE
    }
}

fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

/// Holds a named Win32 mutex open for the lifetime of the process.
pub struct SingleInstanceGuard {
    handle: HANDLE,
}

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                CloseHandle(self.handle);
            }
            self.handle = null_mut();
        }
    }
}

fn acquire_named_mutex(name: &str) -> Option<SingleInstanceGuard> {
    let wide = to_wide_null(name);
    unsafe {
        let handle = CreateMutexW(null(), 1, wide.as_ptr());
        if handle.is_null() {
            return None;
        }
        let err = GetLastError();
        if err == ERROR_ALREADY_EXISTS {
            CloseHandle(handle);
            return None;
        }
        Some(SingleInstanceGuard { handle })
    }
}

/// Acquires the global plugin-identity Win32 mutex `Local\AntigravityDesktopPet_Global`.
/// Enforced for the canonical production instance (`port == 19530`).
pub fn acquire_global_identity_mutex() -> Option<SingleInstanceGuard> {
    acquire_named_mutex("Local\\AntigravityDesktopPet_Global")
}

/// Acquires `Local\AntigravityStandaloneDesktopPet_<port>`.
/// Returns `Some(guard)` if this process is the sole owner, or `None` if another instance holds it.
pub fn acquire_single_instance_mutex(port: u16) -> Option<SingleInstanceGuard> {
    let name = format!("Local\\AntigravityStandaloneDesktopPet_{}", port);
    acquire_named_mutex(&name)
}

/// Generates a lowercase hex token of `byte_len * 2` characters using Windows `BCryptGenRandom`.
pub fn generate_random_hex_token(byte_len: usize) -> String {
    let mut buf = vec![0u8; byte_len];
    let status = unsafe {
        BCryptGenRandom(
            null_mut(),
            buf.as_mut_ptr(),
            buf.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status != 0 {
        // Deterministic-free fallback entropy mixer if BCryptGenRandom fails
        let mut x = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0x9E37_79B9_7F4A_7C15)
            ^ ((std::process::id() as u64) << 32)
            ^ (&buf as *const Vec<u8> as u64);
        for b in &mut buf {
            x ^= x >> 12;
            x ^= x << 25;
            x ^= x >> 27;
            *b = (x.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 56) as u8;
        }
    }
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(byte_len * 2);
    for b in buf {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

/// Launches a URL in the user's default browser without flashing a console window.
pub fn open_url_in_browser(url: &str) {
    let verb = to_wide_null("open");
    let target = to_wide_null(url);
    unsafe {
        ShellExecuteW(
            null_mut(),
            verb.as_ptr(),
            target.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        );
    }
}

/// Returns primary monitor physical work area `(left, top, right, bottom)`.
pub fn get_primary_work_area() -> (i32, i32, i32, i32) {
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 1920,
        bottom: 1040,
    };
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            (&mut rect as *mut RECT).cast(),
            0,
        )
    };
    if ok != 0 && rect.right > rect.left && rect.bottom > rect.top {
        (rect.left, rect.top, rect.right, rect.bottom)
    } else {
        (0, 0, 1920, 1040)
    }
}

/// Pure read-only cursor position query in physical screen pixels.
pub fn get_cursor_pos() -> Option<(i32, i32)> {
    let mut pt = POINT { x: 0, y: 0 };
    let ok = unsafe { GetCursorPos(&mut pt) };
    if ok != 0 {
        Some((pt.x, pt.y))
    } else {
        None
    }
}

/// Ensures the pet window carries `WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE` and never `WS_EX_APPWINDOW`,
/// preserving any existing layered / transparent / topmost bits set by the windowing backend.
pub fn apply_toolwindow_noactivate(hwnd: isize) {
    if hwnd == 0 {
        return;
    }
    let h = hwnd as HWND;
    unsafe {
        let cur = GetWindowLongPtrW(h, GWL_EXSTYLE);
        let desired = (cur | (WS_EX_TOOLWINDOW as isize) | (WS_EX_NOACTIVATE as isize))
            & !(WS_EX_APPWINDOW as isize);
        if desired != cur {
            SetWindowLongPtrW(h, GWL_EXSTYLE, desired);
            SetWindowPos(
                h,
                null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
}

/// Updates Windows capture affinity (`WDA_EXCLUDEFROMCAPTURE` vs `WDA_NONE`).
/// Returns `true` if `SetWindowDisplayAffinity` succeeded.
pub fn apply_capture_affinity(hwnd: isize, exclude: bool) -> bool {
    if hwnd == 0 {
        return false;
    }
    let h = hwnd as HWND;
    let affinity = if exclude {
        WDA_EXCLUDEFROMCAPTURE
    } else {
        WDA_NONE
    };
    unsafe { SetWindowDisplayAffinity(h, affinity) != 0 }
}

/// Blocks until DWM finishes composing the current frame so capture-affinity changes are
/// visible to screen-capture APIs immediately before HTTP responses return.
pub fn dwm_flush() -> bool {
    unsafe { DwmFlush() == 0 }
}

/// Atomically replaces `dst` with `src` using Win32 `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)`
/// with a short retry loop on transient Windows sharing/access locks. Never deletes `dst` before replacement.
pub fn atomic_replace_file(src: &Path, dst: &Path) -> std::io::Result<()> {
    let src_wide: Vec<u16> = src
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let dst_wide: Vec<u16> = dst
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let flags = MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH;
    let mut last_err: u32 = 0;

    for attempt in 0..6u32 {
        let ok = unsafe { MoveFileExW(src_wide.as_ptr(), dst_wide.as_ptr(), flags) };
        if ok != 0 {
            return Ok(());
        }
        last_err = unsafe { GetLastError() };
        let retryable = matches!(
            last_err,
            ERROR_SHARING_VIOLATION | ERROR_ACCESS_DENIED | ERROR_LOCK_VIOLATION
        );
        if !retryable || attempt == 5 {
            break;
        }
        thread::sleep(Duration::from_millis(15 * (attempt as u64 + 1)));
    }

    Err(std::io::Error::from_raw_os_error(last_err as i32))
}
