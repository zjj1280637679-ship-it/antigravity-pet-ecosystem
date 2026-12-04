//! Safe Win32 operations for Stage FX full-screen overlay:
//! - Ironclad OsCursorGuard (SFX-INV-12: guaranteed cursor restoration on preempt, idle, panic, exit)
//! - Privacy-safe geometry-only Win32 caret locator (SFX-INV-05: zero key/text decoding)
//! - Non-focus-stealing topmost overlay styles, click-through toggling, WDA_EXCLUDEFROMCAPTURE, DwmFlush
//! - Single-instance named mutex, parent-PID watchdog, foreground window bounds, browser launch
//! Strictly read-only/visual: ZERO OS input injection APIs (SFX-INV-02).

use std::ffi::OsStr;
use std::fs;
use std::io::Write;
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::{Component, Path, PathBuf, Prefix};
use std::process::Command;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, HWND, POINT, RECT,
};
use windows_sys::Win32::System::Threading::CreateMutexW;
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetForegroundWindow, GetSystemMetrics, GetWindowLongPtrW, GetWindowRect,
    SetWindowDisplayAffinity, SetWindowLongPtrW, SetWindowPos, ShowWindow, SystemParametersInfoW,
    GWL_EXSTYLE, HWND_TOPMOST, SM_CXSCREEN, SM_CYSCREEN, SWP_FRAMECHANGED, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_HIDE, SW_SHOWNOACTIVATE, SW_SHOWNORMAL,
    WDA_EXCLUDEFROMCAPTURE, WDA_NONE, WS_EX_APPWINDOW, WS_EX_LAYERED, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
};

pub const SPI_SETCURSORS: u32 = 0x0057;
pub const GLOBAL_MUTEX_NAME: &str = "Local\\AntigravityStageFxOverlay_Global";
pub const CURSOR_DIRTY_FLAG_NAME: &str = "cursor-dirty.flag";
pub const MAX_CUSTOM_IMAGE_BYTES: u64 = 32 * 1024 * 1024;
const SYNCHRONIZE: u32 = 0x0010_0000;
const INFINITE: u32 = 0xFFFF_FFFF;
const STD_INPUT_HANDLE: u32 = (-10i32) as u32;
const FILE_TYPE_UNKNOWN: u32 = 0;
const MOVEFILE_REPLACE_EXISTING: u32 = 0x0000_0001;
const MOVEFILE_WRITE_THROUGH: u32 = 0x0000_0008;
const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const SM_XVIRTUALSCREEN: i32 = 76;
const SM_YVIRTUALSCREEN: i32 = 77;
const SM_CXVIRTUALSCREEN: i32 = 78;
const SM_CYVIRTUALSCREEN: i32 = 79;
const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: isize = -4;

/// Standard Windows cursor IDs suppressed ONLY during active AI control when cursorMode is fx_pointer or hidden.
const STANDARD_CURSOR_IDS: &[u32] = &[
    32512, // OCR_NORMAL
    32513, // OCR_IBEAM
    32514, // OCR_WAIT
    32515, // OCR_CROSS
    32516, // OCR_UP
    32642, // OCR_SIZENWSE
    32643, // OCR_SIZENESW
    32644, // OCR_SIZEWE
    32645, // OCR_SIZENS
    32646, // OCR_SIZEALL
    32648, // OCR_NO
    32649, // OCR_HAND
    32650, // OCR_APPSTARTING
];

#[repr(C)]
#[allow(non_snake_case)]
struct GuiThreadInfo {
    cbSize: u32,
    flags: u32,
    hwndActive: HWND,
    hwndFocus: HWND,
    hwndCapture: HWND,
    hwndMenuOwner: HWND,
    hwndMoveSize: HWND,
    hwndCaret: HWND,
    rcCaret: RECT,
}

#[link(name = "user32")]
extern "system" {
    fn SetProcessDpiAwarenessContext(value: *mut core::ffi::c_void) -> i32;
    fn GetDpiForSystem() -> u32;
    fn CreateCursor(
        hinst: *mut core::ffi::c_void,
        x_hot_spot: i32,
        y_hot_spot: i32,
        n_width: i32,
        n_height: i32,
        pv_and_plane: *const u8,
        pv_xor_plane: *const u8,
    ) -> *mut core::ffi::c_void;
    fn CopyIcon(hicon: *mut core::ffi::c_void) -> *mut core::ffi::c_void;
    fn DestroyIcon(hicon: *mut core::ffi::c_void) -> i32;
    fn SetSystemCursor(hcur: *mut core::ffi::c_void, id: u32) -> i32;
    fn GetGUIThreadInfo(id_thread: u32, lpgui: *mut GuiThreadInfo) -> i32;
    fn ClientToScreen(hwnd: HWND, lp_point: *mut POINT) -> i32;
}

#[link(name = "dwmapi")]
extern "system" {
    fn DwmFlush() -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> HANDLE;
    fn WaitForSingleObject(h_handle: HANDLE, dw_milliseconds: u32) -> u32;
    fn GetStdHandle(n_std_handle: u32) -> HANDLE;
    fn GetFileType(h_file: HANDLE) -> u32;
    fn MoveFileExW(
        lp_existing_file_name: *const u16,
        lp_new_file_name: *const u16,
        dw_flags: u32,
    ) -> i32;
}

#[link(name = "bcrypt")]
extern "system" {
    fn BCryptGenRandom(
        h_algorithm: *mut core::ffi::c_void,
        pb_buffer: *mut u8,
        cb_buffer: u32,
        dw_flags: u32,
    ) -> i32;
}

#[link(name = "advapi32")]
extern "system" {
    fn RegGetValueW(
        hkey: isize,
        lp_sub_key: *const u16,
        lp_value: *const u16,
        dw_flags: u32,
        pdw_type: *mut u32,
        pv_data: *mut core::ffi::c_void,
        pcb_data: *mut u32,
    ) -> i32;
}

const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as i32 as isize;
const RRF_RT_REG_DWORD: u32 = 0x0000_0010;
const WAIT_TIMEOUT_WIN32: u32 = 0x0000_0102;
const ERROR_ACCESS_DENIED_WIN32: u32 = 5;

static CURSOR_SUPPRESSED_GLOBAL: AtomicBool = AtomicBool::new(false);
static CURSOR_SENTINEL_GLOBAL: OnceLock<PathBuf> = OnceLock::new();

fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

/// Generates a 64-character lowercase hexadecimal session token using Windows CSPRNG (`BCryptGenRandom`).
pub fn generate_session_token_hex() -> String {
    let mut bytes = [0u8; 32];
    let status = unsafe {
        BCryptGenRandom(
            null_mut(),
            bytes.as_mut_ptr(),
            bytes.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status != 0 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as u64;
        let mut s = nanos ^ ((std::process::id() as u64) << 32) ^ (&bytes as *const _ as usize as u64);
        for chunk in bytes.chunks_mut(8) {
            s = s.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = s;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^= z >> 31;
            chunk.copy_from_slice(&z.to_le_bytes());
        }
    }
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(64);
    for &b in &bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0F) as usize] as char);
    }
    out
}

fn write_cursor_dirty_sentinel(path: &Path) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut f) = fs::File::create(path) {
        let _ = write!(f, "pid={}\n", std::process::id());
        let _ = f.sync_all();
    }
}

fn clear_cursor_dirty_sentinel(path: &Path) {
    if path.exists() {
        let _ = fs::remove_file(path);
    }
}

/// Startup SIGKILL cursor self-healing (`PYF-18` / `M-09`):
/// If `cursor-dirty.flag` exists from a previous crash/SIGKILL while the OS cursor was suppressed,
/// immediately invoke `SystemParametersInfoW(SPI_SETCURSORS, ...)` and remove the flag.
pub fn recover_dirty_cursor_sentinel(data_dir: &Path) -> bool {
    let sentinel = data_dir.join(CURSOR_DIRTY_FLAG_NAME);
    if !sentinel.exists() {
        return false;
    }
    unsafe {
        let _ = SystemParametersInfoW(SPI_SETCURSORS, 0, null_mut(), 0);
    }
    clear_cursor_dirty_sentinel(&sentinel);
    CURSOR_SUPPRESSED_GLOBAL.store(false, Ordering::SeqCst);
    true
}

/// Emergency lock-free OS cursor restoration (safe inside panic hook or signal teardown).
pub fn restore_os_cursors_emergency() {
    if CURSOR_SUPPRESSED_GLOBAL.swap(false, Ordering::SeqCst) {
        unsafe {
            let _ = SystemParametersInfoW(SPI_SETCURSORS, 0, null_mut(), 0);
        }
        if let Some(sentinel) = CURSOR_SENTINEL_GLOBAL.get() {
            clear_cursor_dirty_sentinel(sentinel);
        }
    }
}

/// Explicitly enables Per-Monitor V2 DPI awareness BEFORE any Win32 screen-geometry call.
pub fn enable_per_monitor_v2_dpi_awareness() -> bool {
    unsafe {
        SetProcessDpiAwarenessContext(
            DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 as *mut core::ffi::c_void,
        ) != 0
    }
}

/// Self-contained out-of-process Cursor Guardian (`--cursor-guardian --parent-pid <pid> --sentinel <path>`).
/// Blocks on the parent process handle (`OpenProcess(SYNCHRONIZE)` + `WaitForSingleObject`);
/// if the parent exits by ANY means (including SIGKILL/TerminateProcess/SEH crash) while
/// `cursor-dirty.flag` exists on disk, immediately restores OS cursors via `SPI_SETCURSORS`
/// and deletes the sentinel flag.
pub fn run_cursor_guardian(parent_pid: u32, sentinel_path: &Path) -> bool {
    if parent_pid > 0 {
        unsafe {
            let h = OpenProcess(SYNCHRONIZE, 0, parent_pid);
            if !h.is_null() {
                let _ = WaitForSingleObject(h, INFINITE);
                let _ = CloseHandle(h);
            }
        }
    }
    if sentinel_path.exists() {
        unsafe {
            let _ = SystemParametersInfoW(SPI_SETCURSORS, 0, null_mut(), 0);
        }
        clear_cursor_dirty_sentinel(sentinel_path);
        return true;
    }
    false
}

/// Validates a user-provided local custom image path per LOOPBACK-AUTH v2 (A6):
/// - Rejects UNC (`\\...`, `//...`), extended/device paths (`\\?\`, `\\.\`), and NUL bytes
/// - Must be a local Windows drive-letter absolute path
/// - Must be an existing regular file with size <= 32 MB
/// - Allowed extensions strictly `.png` or `.webp` (NEVER `.svg`)
pub fn validate_custom_image_path(raw: &str) -> Result<PathBuf, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty_path");
    }
    if trimmed.contains('\0') {
        return Err("invalid_path_nul");
    }
    if trimmed.starts_with("\\\\") || trimmed.starts_with("//") {
        return Err("unc_or_device_path_forbidden");
    }
    let p = Path::new(trimmed);
    if !p.is_absolute() {
        return Err("path_must_be_absolute");
    }
    match p.components().next() {
        Some(Component::Prefix(prefix_comp)) => match prefix_comp.kind() {
            Prefix::Disk(_) => {}
            _ => return Err("non_local_prefix_forbidden"),
        },
        _ => return Err("missing_drive_prefix"),
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "png" && ext != "webp" {
        return Err("unsupported_image_extension");
    }
    let meta = fs::metadata(p).map_err(|_| "file_not_found")?;
    if !meta.is_file() {
        return Err("not_a_regular_file");
    }
    if meta.len() > MAX_CUSTOM_IMAGE_BYTES {
        return Err("file_too_large");
    }
    Ok(p.to_path_buf())
}

struct OsCursorGuardInner {
    blank_template: isize,
    suppressed: bool,
    guardian_spawned: bool,
}

/// Ironclad OS Cursor Guard enforcing SFX-INV-12 & PYF-18 SIGKILL sentinel + out-of-process Cursor Guardian:
/// Suppresses Windows system cursors ONLY while AI is actively performing in fx_pointer / hidden mode,
/// spawns a self-contained `--cursor-guardian` child watching our PID so SIGKILL/crash immediately restores cursors,
/// persists `cursor-dirty.flag` while suppressed, and guarantees immediate atomic restoration via SPI_SETCURSORS.
pub struct OsCursorGuard {
    inner: Mutex<OsCursorGuardInner>,
    sentinel_path: PathBuf,
}

impl OsCursorGuard {
    pub fn new(sentinel_path: PathBuf) -> Self {
        let _ = CURSOR_SENTINEL_GLOBAL.set(sentinel_path.clone());
        // 32x32 100% transparent monochrome cursor: AND=0xFF, XOR=0x00 leaves screen pixel unchanged.
        let and_mask = [0xFFu8; 128];
        let xor_mask = [0x00u8; 128];
        let hcur = unsafe {
            CreateCursor(
                null_mut(),
                0,
                0,
                32,
                32,
                and_mask.as_ptr(),
                xor_mask.as_ptr(),
            )
        };
        Self {
            inner: Mutex::new(OsCursorGuardInner {
                blank_template: hcur as isize,
                suppressed: false,
                guardian_spawned: false,
            }),
            sentinel_path,
        }
    }

    fn spawn_cursor_guardian(&self) -> bool {
        let Ok(exe) = std::env::current_exe() else {
            return false;
        };
        let pid_str = std::process::id().to_string();
        Command::new(exe)
            .arg("--cursor-guardian")
            .arg("--parent-pid")
            .arg(pid_str)
            .arg("--sentinel")
            .arg(&self.sentinel_path)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .is_ok()
    }

    pub fn is_suppressed(&self) -> bool {
        self.inner.lock().map(|g| g.suppressed).unwrap_or(false)
    }

    pub fn set_suppressed(&self, want: bool) {
        let Ok(mut g) = self.inner.lock() else {
            return;
        };
        if want == g.suppressed {
            return;
        }
        if want {
            if g.blank_template == 0 {
                return;
            }
            if !g.guardian_spawned {
                g.guardian_spawned = self.spawn_cursor_guardian();
            }
            // Persist SIGKILL recovery sentinel BEFORE suppressing the OS cursor
            write_cursor_dirty_sentinel(&self.sentinel_path);
            let template_ptr = g.blank_template as *mut core::ffi::c_void;
            unsafe {
                for &id in STANDARD_CURSOR_IDS {
                    let copy = CopyIcon(template_ptr);
                    if !copy.is_null() {
                        let ok = SetSystemCursor(copy, id);
                        if ok == 0 {
                            let _ = DestroyIcon(copy);
                        }
                    }
                }
            }
            g.suppressed = true;
            CURSOR_SUPPRESSED_GLOBAL.store(true, Ordering::SeqCst);
        } else {
            unsafe {
                let _ = SystemParametersInfoW(SPI_SETCURSORS, 0, null_mut(), 0);
            }
            g.suppressed = false;
            CURSOR_SUPPRESSED_GLOBAL.store(false, Ordering::SeqCst);
            clear_cursor_dirty_sentinel(&self.sentinel_path);
        }
    }

    pub fn restore(&self) {
        let Ok(mut g) = self.inner.lock() else {
            restore_os_cursors_emergency();
            return;
        };
        unsafe {
            let _ = SystemParametersInfoW(SPI_SETCURSORS, 0, null_mut(), 0);
        }
        g.suppressed = false;
        CURSOR_SUPPRESSED_GLOBAL.store(false, Ordering::SeqCst);
        clear_cursor_dirty_sentinel(&self.sentinel_path);
    }
}

impl Drop for OsCursorGuard {
    fn drop(&mut self) {
        self.restore();
        if let Ok(mut g) = self.inner.lock() {
            if g.blank_template != 0 {
                unsafe {
                    let _ = DestroyIcon(g.blank_template as *mut core::ffi::c_void);
                }
                g.blank_template = 0;
            }
        }
    }
}

/// Holds the named Win32 global single-instance mutex open for the lifetime of the process.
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

/// Acquires the global plugin-identity Win32 Mutex `Local\AntigravityStageFxOverlay_Global`
/// (independent of `--http-port` so two `stage-fx-overlay.exe` instances can NEVER run simultaneously).
/// Supports an optional `STAGE_FX_MUTEX_NAMESPACE` env var strictly for isolated test sandboxes.
pub fn acquire_global_instance_mutex() -> Option<SingleInstanceGuard> {
    let name = match std::env::var("STAGE_FX_MUTEX_NAMESPACE") {
        Ok(ns) => {
            let clean: String = ns
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .take(48)
                .collect();
            if clean.is_empty() {
                GLOBAL_MUTEX_NAME.to_string()
            } else {
                format!("{}_{}", GLOBAL_MUTEX_NAME, clean)
            }
        }
        Err(_) => GLOBAL_MUTEX_NAME.to_string(),
    };
    let wide = to_wide_null(&name);
    unsafe {
        let handle = CreateMutexW(null(), 1, wide.as_ptr());
        if handle.is_null() {
            return None;
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            CloseHandle(handle);
            return None;
        }
        Some(SingleInstanceGuard { handle })
    }
}

/// Spawns a background watchdog thread waiting for `parent_pid` to exit.
pub fn start_parent_watchdog<F>(parent_pid: u32, on_parent_exit: F)
where
    F: FnOnce() + Send + 'static,
{
    if parent_pid == 0 {
        return;
    }
    let _ = thread::Builder::new()
        .name("stage-fx-parent-watchdog".to_string())
        .spawn(move || unsafe {
            let h = OpenProcess(SYNCHRONIZE, 0, parent_pid);
            if h.is_null() {
                // Parent may already be gone.
                on_parent_exit();
                return;
            }
            let _ = WaitForSingleObject(h, INFINITE);
            let _ = CloseHandle(h);
            on_parent_exit();
        });
}

/// Returns true if this GUI-subsystem process inherited a valid stdin pipe/file handle.
pub fn has_valid_stdin() -> bool {
    unsafe {
        let h = GetStdHandle(STD_INPUT_HANDLE);
        if h.is_null() || h == (-1isize as HANDLE) {
            return false;
        }
        GetFileType(h) != FILE_TYPE_UNKNOWN
    }
}

/// Returns virtual desktop physical pixel bounding rect `(x, y, width, height)`,
/// covering all monitors including negative-coordinate secondary screens.
/// Must be called AFTER `enable_per_monitor_v2_dpi_awareness()`.
pub fn get_virtual_screen_rect() -> (i32, i32, i32, i32) {
    unsafe {
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        if vw > 0 && vh > 0 {
            (vx, vy, vw.max(800), vh.max(600))
        } else {
            let w = GetSystemMetrics(SM_CXSCREEN).max(800);
            let h = GetSystemMetrics(SM_CYSCREEN).max(600);
            (0, 0, w, h)
        }
    }
}

/// Returns primary monitor physical pixel dimensions `(width, height)`.
#[allow(dead_code)]
pub fn get_primary_screen_size() -> (i32, i32) {
    unsafe {
        let w = GetSystemMetrics(SM_CXSCREEN).max(800);
        let h = GetSystemMetrics(SM_CYSCREEN).max(600);
        (w, h)
    }
}

/// Returns system DPI scale factor (e.g. 1.0, 1.25, 1.5, 2.0).
pub fn get_system_dpi_scale() -> f64 {
    let dpi = unsafe { GetDpiForSystem() };
    if (96..=480).contains(&dpi) {
        (dpi as f64 / 96.0).clamp(1.0, 4.0)
    } else {
        1.0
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

/// Read-only foreground window physical bounds `(left, top, right, bottom)` for `auto_window_fit`.
pub fn get_foreground_window_rect(ignore_hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_null() || (fg as isize) == ignore_hwnd {
            return None;
        }
        let mut r = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetWindowRect(fg, &mut r) != 0 && (r.right - r.left) >= 160 && (r.bottom - r.top) >= 120
        {
            Some((r.left, r.top, r.right, r.bottom))
        } else {
            None
        }
    }
}

/// Privacy-safe pure-geometry Win32 caret locator (`GetGUIThreadInfo` + `ClientToScreen`).
/// Strictly NEVER reads text characters or key codes (SFX-INV-05).
pub fn try_resolve_win32_caret() -> Option<(i32, i32)> {
    unsafe {
        let mut gti = GuiThreadInfo {
            cbSize: size_of::<GuiThreadInfo>() as u32,
            flags: 0,
            hwndActive: null_mut(),
            hwndFocus: null_mut(),
            hwndCapture: null_mut(),
            hwndMenuOwner: null_mut(),
            hwndMoveSize: null_mut(),
            hwndCaret: null_mut(),
            rcCaret: RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
        };
        if GetGUIThreadInfo(0, &mut gti) == 0 || gti.hwndCaret.is_null() {
            return None;
        }
        let w = gti.rcCaret.right - gti.rcCaret.left;
        let h = gti.rcCaret.bottom - gti.rcCaret.top;
        if w >= 0 && h > 0 && (gti.rcCaret.left != 0 || gti.rcCaret.top != 0 || h > 2) {
            let mut pt = POINT {
                x: gti.rcCaret.right,
                y: gti.rcCaret.top + h / 2,
            };
            if ClientToScreen(gti.hwndCaret, &mut pt) != 0 {
                return Some((pt.x, pt.y));
            }
        }
        None
    }
}

/// Applies topmost, toolwindow, no-activate, layered, and optional click-through extended styles.
pub fn apply_overlay_styles(hwnd: isize, click_through: bool) {
    if hwnd == 0 {
        return;
    }
    let h = hwnd as HWND;
    unsafe {
        let cur = GetWindowLongPtrW(h, GWL_EXSTYLE);
        let mut desired = (cur
            | (WS_EX_TOOLWINDOW as isize)
            | (WS_EX_NOACTIVATE as isize)
            | (WS_EX_LAYERED as isize)
            | (WS_EX_TOPMOST as isize))
            & !(WS_EX_APPWINDOW as isize);
        if click_through {
            desired |= WS_EX_TRANSPARENT as isize;
        } else {
            desired &= !(WS_EX_TRANSPARENT as isize);
        }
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

/// Shows the overlay window topmost WITHOUT stealing focus (SFX-INV-01).
pub fn show_window_noactivate(hwnd: isize) {
    if hwnd == 0 {
        return;
    }
    let h = hwnd as HWND;
    unsafe {
        ShowWindow(h, SW_SHOWNOACTIVATE);
        SetWindowPos(
            h,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
}

/// Hides the overlay window completely (`SW_HIDE`, 0% GPU/CPU, alpha = 0).
pub fn hide_window(hwnd: isize) {
    if hwnd == 0 {
        return;
    }
    unsafe {
        ShowWindow(hwnd as HWND, SW_HIDE);
    }
}

/// Updates Windows capture affinity (`WDA_EXCLUDEFROMCAPTURE` vs `WDA_NONE`).
pub fn apply_capture_affinity(hwnd: isize, exclude: bool) {
    if hwnd == 0 {
        return;
    }
    let affinity = if exclude {
        WDA_EXCLUDEFROMCAPTURE
    } else {
        WDA_NONE
    };
    unsafe {
        let _ = SetWindowDisplayAffinity(hwnd as HWND, affinity);
    }
}

/// Flushes DWM composition frame synchronously for guaranteed Mask-ACK (SFX-INV-03).
pub fn dwm_flush() {
    unsafe {
        let _ = DwmFlush();
    }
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

/// Atomically replaces `dst` with `src` using `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)`
/// with a short retry loop for transient Windows sharing/AV locks. NEVER deletes `dst` prior to replacement.
pub fn atomic_replace_file(src: &std::path::Path, dst: &std::path::Path) -> bool {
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
    for attempt in 0..5 {
        let ok = unsafe {
            MoveFileExW(
                src_wide.as_ptr(),
                dst_wide.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok != 0 {
            return true;
        }
        if attempt < 4 {
            thread::sleep(std::time::Duration::from_millis(15 * (attempt as u64 + 1)));
        }
    }
    false
}

/// Checks whether a Windows PID is still alive without modifying it.
pub fn is_process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }
    unsafe {
        let h = OpenProcess(SYNCHRONIZE, 0, pid);
        if h.is_null() {
            return GetLastError() == ERROR_ACCESS_DENIED_WIN32;
        }
        let wait = WaitForSingleObject(h, 0);
        let _ = CloseHandle(h);
        wait == WAIT_TIMEOUT_WIN32
    }
}

/// Passively reads Windows `AppsUseLightTheme` registry DWORD (zero `GetPixel`, zero GPU stall).
/// Returns `true` when Windows light theme is enabled, `false` for dark theme or on error.
pub fn read_apps_use_light_theme() -> bool {
    let sub_key = to_wide_null("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
    let value_name = to_wide_null("AppsUseLightTheme");
    let mut data: u32 = 0;
    let mut size: u32 = size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            sub_key.as_ptr(),
            value_name.as_ptr(),
            RRF_RT_REG_DWORD,
            null_mut(),
            (&mut data as *mut u32) as *mut core::ffi::c_void,
            &mut size,
        )
    };
    status == 0 && data != 0
}

/// Sweeps orphaned `webview2-profile-ephemeral-<pid>` directories whose owning PID has exited.
/// Strictly NEVER touches `settings.json`, `runtime.json`, canonical port profiles, or live PIDs.
pub fn cleanup_orphan_webview_profiles(dir: &Path, my_pid: u32) -> usize {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(pid_str) = name.strip_prefix("webview2-profile-ephemeral-") else {
            continue;
        };
        let Ok(pid) = pid_str.parse::<u32>() else {
            continue;
        };
        if pid == my_pid || is_process_alive(pid) {
            continue;
        }
        if fs::remove_dir_all(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}
