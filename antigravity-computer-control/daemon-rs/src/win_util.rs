use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::mem::size_of;
use std::os::windows::ffi::OsStringExt;
use std::path::Path;
use windows::core::PWSTR;
use windows::Win32::Foundation::{BOOL, CloseHandle, HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
};
use windows::Win32::Graphics::Gdi::{
    ClientToScreen, EnumDisplayMonitors, MonitorFromWindow, HDC, HMONITOR,
    MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::System::StationsAndDesktops::{
    GetThreadDesktop, GetUserObjectInformationW, UOI_NAME,
};
use windows::Win32::System::Threading::{
    AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::HiDpi::{
    GetAwarenessFromDpiAwarenessContext, GetDpiForMonitor, GetDpiForSystem,
    GetWindowDpiAwarenessContext, DPI_AWARENESS_SYSTEM_AWARE, DPI_AWARENESS_UNAWARE,
    MDT_EFFECTIVE_DPI,
};
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, EnumWindows, GetClassNameW, GetCursorPos, GetForegroundWindow,
    GetGUIThreadInfo, GetSystemMetrics, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow, SetWindowPos,
    ShowWindow, GUITHREADINFO, HWND_NOTOPMOST, HWND_TOPMOST, SM_CXVIRTUALSCREEN,
    SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SWP_NOMOVE, SWP_NOSIZE,
    SWP_SHOWWINDOW, SW_RESTORE, SW_SHOW,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RectI {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PointI {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowInfo {
    pub id: String,
    pub hwnd: isize,
    pub app: String,
    pub pid: u32,
    pub title: String,
    #[serde(rename = "className")]
    pub class_name: String,
    pub rect: RectI,
    pub minimized: bool,
    pub foreground: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ForegroundInfo {
    pub hwnd: isize,
    pub app: String,
    pub pid: u32,
    pub title: String,
    #[serde(rename = "className")]
    pub class_name: String,
    pub rect: Option<RectI>,
    pub cursor: Option<PointI>,
    pub caret: Option<PointI>,
}

pub fn hwnd_from_isize(h: isize) -> HWND {
    HWND(h as *mut core::ffi::c_void)
}

pub fn isize_from_hwnd(h: HWND) -> isize {
    h.0 as isize
}

pub fn thread_desktop_name() -> String {
    unsafe {
        let Ok(hdesk) = GetThreadDesktop(GetCurrentThreadId()) else {
            return String::new();
        };
        let mut buf = [0u16; 256];
        let mut needed = 0u32;
        if GetUserObjectInformationW(
            windows::Win32::Foundation::HANDLE(hdesk.0),
            UOI_NAME,
            Some(buf.as_mut_ptr() as *mut core::ffi::c_void),
            (buf.len() * 2) as u32,
            Some(&mut needed),
        )
        .is_ok()
        {
            let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            String::from_utf16_lossy(&buf[..end])
        } else {
            String::new()
        }
    }
}

pub fn get_cursor_pos() -> Option<PointI> {
    let mut pt = POINT::default();
    unsafe {
        if GetCursorPos(&mut pt).is_ok() {
            Some(PointI { x: pt.x, y: pt.y })
        } else {
            None
        }
    }
}

pub fn virtual_screen_rect() -> RectI {
    unsafe {
        RectI {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN),
            y: GetSystemMetrics(SM_YVIRTUALSCREEN),
            w: GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1),
            h: GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1),
        }
    }
}

pub fn list_monitors() -> Vec<RectI> {
    let mut out: Vec<RectI> = Vec::new();
    unsafe extern "system" fn cb(
        _hmon: HMONITOR,
        _hdc: HDC,
        rc: *mut RECT,
        data: LPARAM,
    ) -> BOOL {
        if !rc.is_null() {
            let r = *rc;
            let vec = &mut *(data.0 as *mut Vec<RectI>);
            vec.push(RectI {
                x: r.left,
                y: r.top,
                w: (r.right - r.left).max(0),
                h: (r.bottom - r.top).max(0),
            });
        }
        BOOL(1)
    }
    unsafe {
        let _ = EnumDisplayMonitors(
            HDC::default(),
            None,
            Some(cb),
            LPARAM(&mut out as *mut Vec<RectI> as isize),
        );
    }
    out
}

pub fn process_basename(pid: u32) -> String {
    if pid == 0 {
        return String::new();
    }
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return String::new();
        };
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if !ok || len == 0 {
            return String::new();
        }
        let full = OsString::from_wide(&buf[..len as usize]);
        Path::new(&full)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string()
    }
}

pub fn window_title(hwnd: HWND) -> String {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; (len as usize) + 2];
        let copied = GetWindowTextW(hwnd, &mut buf);
        if copied <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..copied as usize])
    }
}

pub fn window_class(hwnd: HWND) -> String {
    unsafe {
        let mut buf = [0u16; 256];
        let len = GetClassNameW(hwnd, &mut buf);
        if len <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..len as usize])
    }
}

pub fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    pid
}

pub fn is_window_cloaked(hwnd: HWND) -> bool {
    let mut cloaked: u32 = 0;
    unsafe {
        let hr = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut core::ffi::c_void,
            size_of::<u32>() as u32,
        );
        hr.is_ok() && cloaked != 0
    }
}

pub fn window_raw_rect(hwnd: HWND) -> Option<RectI> {
    let mut rc = RECT::default();
    unsafe {
        if GetWindowRect(hwnd, &mut rc).is_err() {
            return None;
        }
    }
    let w = rc.right - rc.left;
    let h = rc.bottom - rc.top;
    if w <= 0 || h <= 0 {
        return None;
    }
    Some(RectI {
        x: rc.left,
        y: rc.top,
        w,
        h,
    })
}

pub fn window_rect(hwnd: HWND) -> Option<RectI> {
    let mut rc = RECT::default();
    unsafe {
        let dwm_ok = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rc as *mut RECT as *mut core::ffi::c_void,
            size_of::<RECT>() as u32,
        )
        .is_ok();
        if !dwm_ok && GetWindowRect(hwnd, &mut rc).is_err() {
            return None;
        }
    }
    let w = rc.right - rc.left;
    let h = rc.bottom - rc.top;
    if w <= 0 || h <= 0 {
        return None;
    }
    Some(RectI {
        x: rc.left,
        y: rc.top,
        w,
        h,
    })
}

pub fn get_caret_screen_pos(hwnd: HWND) -> Option<PointI> {
    unsafe {
        let tid = GetWindowThreadProcessId(hwnd, None);
        if tid == 0 {
            return None;
        }
        let mut gui = GUITHREADINFO {
            cbSize: size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        if GetGUIThreadInfo(tid, &mut gui).is_err() || gui.hwndCaret.0.is_null() {
            return None;
        }
        let mut pt = POINT {
            x: gui.rcCaret.left,
            y: (gui.rcCaret.top + gui.rcCaret.bottom) / 2,
        };
        if ClientToScreen(gui.hwndCaret, &mut pt).as_bool() {
            Some(PointI { x: pt.x, y: pt.y })
        } else {
            None
        }
    }
}

pub fn get_foreground_info() -> ForegroundInfo {
    unsafe {
        let hwnd = GetForegroundWindow();
        let raw = isize_from_hwnd(hwnd);
        if raw == 0 {
            return ForegroundInfo {
                hwnd: 0,
                app: String::new(),
                pid: 0,
                title: String::new(),
                class_name: String::new(),
                rect: None,
                cursor: get_cursor_pos(),
                caret: None,
            };
        }
        let pid = window_pid(hwnd);
        ForegroundInfo {
            hwnd: raw,
            app: process_basename(pid),
            pid,
            title: window_title(hwnd),
            class_name: window_class(hwnd),
            rect: window_rect(hwnd),
            cursor: get_cursor_pos(),
            caret: get_caret_screen_pos(hwnd),
        }
    }
}

pub fn list_visible_windows() -> Vec<WindowInfo> {
    struct Ctx {
        fg: isize,
        out: Vec<WindowInfo>,
    }
    let fg = unsafe { isize_from_hwnd(GetForegroundWindow()) };
    let mut ctx = Ctx { fg, out: Vec::new() };

    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        if is_window_cloaked(hwnd) {
            return BOOL(1);
        }
        let title = window_title(hwnd);
        if title.trim().is_empty() {
            return BOOL(1);
        }
        let Some(rect) = window_rect(hwnd) else {
            return BOOL(1);
        };
        if rect.w < 40 || rect.h < 30 {
            return BOOL(1);
        }
        let raw = isize_from_hwnd(hwnd);
        let pid = window_pid(hwnd);
        let app = process_basename(pid);
        let class_name = window_class(hwnd);
        let minimized = IsIconic(hwnd).as_bool();
        ctx.out.push(WindowInfo {
            id: format!("hwnd:{}", raw),
            hwnd: raw,
            app,
            pid,
            title,
            class_name,
            rect,
            minimized,
            foreground: raw == ctx.fg,
        });
        BOOL(1)
    }

    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    ctx.out
}

/// Compute the true PrintWindow render scale factor for DPI-unaware AND System-DPI-aware windows
/// on HiDPI / Mixed-DPI multi-monitor setups.
/// - DPI_AWARENESS_UNAWARE: renders at 96 DPI logical -> scale = monitor_dpi / 96.0
/// - DPI_AWARENESS_SYSTEM_AWARE: renders at primary/system DPI -> scale = monitor_dpi / system_dpi
/// - DPI_AWARENESS_PER_MONITOR_AWARE: renders natively at monitor DPI -> scale = 1.0
pub fn window_print_dpi_scale(hwnd: HWND) -> f64 {
    unsafe {
        let ctx = GetWindowDpiAwarenessContext(hwnd);
        let awareness = GetAwarenessFromDpiAwarenessContext(ctx);
        if awareness != DPI_AWARENESS_UNAWARE && awareness != DPI_AWARENESS_SYSTEM_AWARE {
            return 1.0;
        }
        let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut dpi_x = 96u32;
        let mut dpi_y = 96u32;
        if GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y).is_err() || dpi_x == 0 {
            return 1.0;
        }
        let base_dpi = if awareness == DPI_AWARENESS_UNAWARE {
            96.0
        } else {
            let sys = GetDpiForSystem();
            if sys > 0 { sys as f64 } else { 96.0 }
        };
        let scale = (dpi_x as f64) / base_dpi;
        if scale.is_finite() && scale > 0.25 && scale <= 8.0 {
            scale
        } else {
            1.0
        }
    }
}

/// Reliable Windows 10/11 foreground activation using documented AttachThreadInput + Z-order bump.
pub fn activate_window(hwnd_raw: isize) -> Result<bool, String> {
    let hwnd = hwnd_from_isize(hwnd_raw);
    if hwnd_raw == 0 {
        return Err("无效 HWND (0)".into());
    }
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        } else {
            let _ = ShowWindow(hwnd, SW_SHOW);
        }
        let fg = GetForegroundWindow();
        if isize_from_hwnd(fg) == hwnd_raw {
            return Ok(true);
        }

        let cur_tid = GetCurrentThreadId();
        let fg_tid = if !fg.0.is_null() {
            GetWindowThreadProcessId(fg, None)
        } else {
            0
        };
        let target_tid = GetWindowThreadProcessId(hwnd, None);

        let att_fg = fg_tid != 0 && fg_tid != cur_tid && AttachThreadInput(cur_tid, fg_tid, true).as_bool();
        let att_tgt = target_tid != 0 && target_tid != cur_tid && target_tid != fg_tid
            && AttachThreadInput(cur_tid, target_tid, true).as_bool();

        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);

        if isize_from_hwnd(GetForegroundWindow()) != hwnd_raw {
            // Documented TOPMOST -> NOTOPMOST Z-order bump fallback
            let _ = SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            let _ = SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            let _ = BringWindowToTop(hwnd);
            let _ = SetForegroundWindow(hwnd);
        }

        if att_tgt {
            let _ = AttachThreadInput(cur_tid, target_tid, false);
        }
        if att_fg {
            let _ = AttachThreadInput(cur_tid, fg_tid, false);
        }

        std::thread::sleep(std::time::Duration::from_millis(60));
        Ok(isize_from_hwnd(GetForegroundWindow()) == hwnd_raw)
    }
}
