//! AI-typing-gated background MTA (`COINIT_MULTITHREADED`) UI Automation pure-geometry caret locator.
//!
//! Privacy & Performance Redlines:
//! - Strictly obeys SFX-INV-05: ONLY reads numeric bounding rectangles (NEVER calls `GetText`,
//!   `CurrentName`, or any text/keystroke API).
//! - Strictly gated to active AI typing sessions: normal human typing NEVER triggers `WM_GETOBJECT`
//!   or wakes Chromium/Electron `AXMode`.
//! - Runs on a dedicated windowless background MTA thread (`COINIT_MULTITHREADED`, per MS Learn
//!   UIA Threading Guidelines) with `CLSID_CUIAutomation8`, `ConnectionTimeout = 600ms`,
//!   `TransactionTimeout = 1200ms`, and 65ms rate-limiting so the main render/hook loop never stalls.

use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{HWND, RECT};

const COINIT_MULTITHREADED: u32 = 0x0;
const CLSCTX_INPROC_SERVER: u32 = 0x1;
const UIA_TEXT_PATTERN_ID: i32 = 10014;
const UIA_TEXT_PATTERN2_ID: i32 = 10024;
const OBJID_CARET: u32 = 0xFFFF_FFF8; // -8i32 as u32
const MIN_QUERY_INTERVAL_MS: u64 = 65;

#[repr(C)]
#[derive(Clone, Copy)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

impl Guid {
    const fn from_u128(v: u128) -> Self {
        Self {
            data1: (v >> 96) as u32,
            data2: ((v >> 80) & 0xFFFF) as u16,
            data3: ((v >> 64) & 0xFFFF) as u16,
            data4: [
                ((v >> 56) & 0xFF) as u8,
                ((v >> 48) & 0xFF) as u8,
                ((v >> 40) & 0xFF) as u8,
                ((v >> 32) & 0xFF) as u8,
                ((v >> 24) & 0xFF) as u8,
                ((v >> 16) & 0xFF) as u8,
                ((v >> 8) & 0xFF) as u8,
                (v & 0xFF) as u8,
            ],
        }
    }
}

// Official Microsoft UIAutomationClient / OleAcc GUIDs (verified against windows-0.58.0 IDL)
const CLSID_CUI_AUTOMATION8: Guid = Guid::from_u128(0xe22ad333_b25f_460c_83d0_0581107395c9);
const IID_IUI_AUTOMATION2: Guid = Guid::from_u128(0x34723aff_0c9d_49d0_9896_7ab52df8cd8a);
const IID_IUI_AUTOMATION_TEXT_PATTERN: Guid =
    Guid::from_u128(0x32eba289_3583_42c9_9c59_3b6d9a1e9b6a);
const IID_IUI_AUTOMATION_TEXT_PATTERN2: Guid =
    Guid::from_u128(0x506a921a_fcc9_409f_b23b_37eb74106872);
const IID_IACCESSIBLE: Guid = Guid::from_u128(0x618736e0_3c3d_11cf_810c_00aa00389b71);

#[repr(C)]
struct Variant {
    vt: u16,
    w_reserved1: u16,
    w_reserved2: u16,
    w_reserved3: u16,
    val: u64,
    #[cfg(target_pointer_width = "64")]
    _pad: u64,
}

#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(pv_reserved: *const c_void, dw_coinit: u32) -> i32;
    fn CoUninitialize();
    fn CoCreateInstance(
        rclsid: *const Guid,
        p_unk_outer: *mut c_void,
        dw_cls_context: u32,
        riid: *const Guid,
        ppv: *mut *mut c_void,
    ) -> i32;
}

#[link(name = "oleaut32")]
extern "system" {
    fn SafeArrayGetLBound(psa: *mut c_void, n_dim: u32, pl_lbound: *mut i32) -> i32;
    fn SafeArrayGetUBound(psa: *mut c_void, n_dim: u32, pl_ubound: *mut i32) -> i32;
    fn SafeArrayAccessData(psa: *mut c_void, ppv_data: *mut *mut c_void) -> i32;
    fn SafeArrayUnaccessData(psa: *mut c_void) -> i32;
    fn SafeArrayDestroy(psa: *mut c_void) -> i32;
}

#[link(name = "oleacc")]
extern "system" {
    fn AccessibleObjectFromWindow(
        hwnd: HWND,
        dw_id: u32,
        riid: *const Guid,
        ppv_object: *mut *mut c_void,
    ) -> i32;
}

#[link(name = "user32")]
extern "system" {
    fn GetForegroundWindow() -> HWND;
}

/// Geometry-only caret result returned by the background MTA UIA worker.
#[derive(Debug, Clone, Copy)]
pub struct UiaCaretGeometry {
    pub x: i32,
    pub y: i32,
    pub source: &'static str,
    pub focus_rect: Option<(i32, i32, i32, i32)>,
}

static UIA_CARET_QUERY_COUNT: AtomicU64 = AtomicU64::new(0);

pub fn uia_caret_query_count() -> u64 {
    UIA_CARET_QUERY_COUNT.load(Ordering::Relaxed)
}

#[inline]
unsafe fn vtbl_slot(obj: *mut c_void, slot: usize) -> *const c_void {
    let vtbl = *(obj as *const *const *const c_void);
    *vtbl.add(slot)
}

#[inline]
unsafe fn com_release(obj: *mut c_void) {
    if !obj.is_null() {
        let release: unsafe extern "system" fn(*mut c_void) -> u32 =
            std::mem::transmute(vtbl_slot(obj, 2));
        let _ = release(obj);
    }
}

/// Reads the first `(left, top, width, height)` bounding rectangle from an `IUIAutomationTextRange`.
/// Strictly numeric geometry only (zero text retrieval — SFX-INV-05).
unsafe fn extract_caret_from_text_range(range: *mut c_void) -> Option<(i32, i32)> {
    if range.is_null() {
        return None;
    }
    // IUIAutomationTextRange_Vtbl slot 10 = GetBoundingRectangles
    let get_rects: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 =
        std::mem::transmute(vtbl_slot(range, 10));
    let mut sa: *mut c_void = null_mut();
    let hr = get_rects(range, &mut sa);
    if hr < 0 || sa.is_null() {
        return None;
    }

    let mut lb: i32 = 0;
    let mut ub: i32 = -1;
    let mut result = None;
    if SafeArrayGetLBound(sa, 1, &mut lb) >= 0 && SafeArrayGetUBound(sa, 1, &mut ub) >= 0 {
        let count = (ub - lb + 1).max(0) as usize;
        if count >= 4 {
            let mut data_ptr: *mut c_void = null_mut();
            if SafeArrayAccessData(sa, &mut data_ptr) >= 0 && !data_ptr.is_null() {
                let slice = std::slice::from_raw_parts(data_ptr as *const f64, count);
                // Use the last rect in the range (active end of caret/selection)
                let base = (count / 4 - 1) * 4;
                let left = slice[base];
                let top = slice[base + 1];
                let width = slice[base + 2];
                let height = slice[base + 3];
                if left.is_finite()
                    && top.is_finite()
                    && width.is_finite()
                    && height.is_finite()
                    && height > 1.0
                    && height < 400.0
                    && width >= 0.0
                {
                    let cx = (left + width).round() as i32;
                    let cy = (top + height * 0.5).round() as i32;
                    result = Some((cx, cy));
                }
                let _ = SafeArrayUnaccessData(sa);
            }
        }
    }
    let _ = SafeArrayDestroy(sa);
    result
}

unsafe fn query_uia_caret_once(uia2: *mut c_void) -> Option<UiaCaretGeometry> {
    if uia2.is_null() {
        return None;
    }
    // IUIAutomation_Vtbl slot 8 = GetFocusedElement
    let get_focused: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 =
        std::mem::transmute(vtbl_slot(uia2, 8));
    let mut focused: *mut c_void = null_mut();
    if get_focused(uia2, &mut focused) < 0 || focused.is_null() {
        return query_objid_caret_fallback(None);
    }

    // Read focused element's pure bounding rectangle (IUIAutomationElement_Vtbl slot 43 = CurrentBoundingRectangle)
    let mut focus_rect_opt: Option<(i32, i32, i32, i32)> = None;
    let get_bbox: unsafe extern "system" fn(*mut c_void, *mut RECT) -> i32 =
        std::mem::transmute(vtbl_slot(focused, 43));
    let mut r = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    if get_bbox(focused, &mut r) >= 0 && (r.right - r.left) > 4 && (r.bottom - r.top) > 4 {
        focus_rect_opt = Some((r.left, r.top, r.right, r.bottom));
    }

    // IUIAutomationElement_Vtbl slot 14 = GetCurrentPatternAs(patternId, riid, patternObject)
    let get_pat_as: unsafe extern "system" fn(
        *mut c_void,
        i32,
        *const Guid,
        *mut *mut c_void,
    ) -> i32 = std::mem::transmute(vtbl_slot(focused, 14));

    // Step 1: IUIAutomationTextPattern2::GetCaretRange (slot 10)
    let mut tp2: *mut c_void = null_mut();
    if get_pat_as(
        focused,
        UIA_TEXT_PATTERN2_ID,
        &IID_IUI_AUTOMATION_TEXT_PATTERN2,
        &mut tp2,
    ) >= 0
        && !tp2.is_null()
    {
        let get_caret_range: unsafe extern "system" fn(
            *mut c_void,
            *mut i32,
            *mut *mut c_void,
        ) -> i32 = std::mem::transmute(vtbl_slot(tp2, 10));
        let mut is_active: i32 = 0;
        let mut range: *mut c_void = null_mut();
        let hr = get_caret_range(tp2, &mut is_active, &mut range);
        if hr >= 0 && !range.is_null() {
            let pt_opt = extract_caret_from_text_range(range);
            com_release(range);
            if let Some((cx, cy)) = pt_opt {
                com_release(tp2);
                com_release(focused);
                return Some(UiaCaretGeometry {
                    x: cx,
                    y: cy,
                    source: "uia_textpattern2_caret",
                    focus_rect: focus_rect_opt,
                });
            }
        }
        com_release(tp2);
    }

    // Step 2: IUIAutomationTextPattern::GetSelection (slot 5) -> TextRangeArray::Length (slot 3) / GetElement (slot 4)
    let mut tp1: *mut c_void = null_mut();
    if get_pat_as(
        focused,
        UIA_TEXT_PATTERN_ID,
        &IID_IUI_AUTOMATION_TEXT_PATTERN,
        &mut tp1,
    ) >= 0
        && !tp1.is_null()
    {
        let get_sel: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 =
            std::mem::transmute(vtbl_slot(tp1, 5));
        let mut arr: *mut c_void = null_mut();
        if get_sel(tp1, &mut arr) >= 0 && !arr.is_null() {
            let get_len: unsafe extern "system" fn(*mut c_void, *mut i32) -> i32 =
                std::mem::transmute(vtbl_slot(arr, 3));
            let mut len: i32 = 0;
            if get_len(arr, &mut len) >= 0 && len > 0 {
                let get_elem: unsafe extern "system" fn(*mut c_void, i32, *mut *mut c_void) -> i32 =
                    std::mem::transmute(vtbl_slot(arr, 4));
                let mut range: *mut c_void = null_mut();
                if get_elem(arr, 0, &mut range) >= 0 && !range.is_null() {
                    let pt_opt = extract_caret_from_text_range(range);
                    com_release(range);
                    if let Some((cx, cy)) = pt_opt {
                        com_release(arr);
                        com_release(tp1);
                        com_release(focused);
                        return Some(UiaCaretGeometry {
                            x: cx,
                            y: cy,
                            source: "uia_textpattern_selection",
                            focus_rect: focus_rect_opt,
                        });
                    }
                }
            }
            com_release(arr);
        }
        com_release(tp1);
    }

    com_release(focused);

    // Step 3: AccessibleObjectFromWindow(OBJID_CARET) fallback
    query_objid_caret_fallback(focus_rect_opt)
}

unsafe fn query_objid_caret_fallback(
    focus_rect: Option<(i32, i32, i32, i32)>,
) -> Option<UiaCaretGeometry> {
    let fg = GetForegroundWindow();
    if fg.is_null() {
        return None;
    }
    let mut acc: *mut c_void = null_mut();
    if AccessibleObjectFromWindow(fg, OBJID_CARET, &IID_IACCESSIBLE, &mut acc) < 0 || acc.is_null()
    {
        return None;
    }
    // IAccessible_Vtbl slot 22 = accLocation(pxLeft, pyTop, pcxWidth, pcyHeight, varChild)
    let acc_loc: unsafe extern "system" fn(
        *mut c_void,
        *mut i32,
        *mut i32,
        *mut i32,
        *mut i32,
        Variant,
    ) -> i32 = std::mem::transmute(vtbl_slot(acc, 22));
    let mut x: i32 = 0;
    let mut y: i32 = 0;
    let mut w: i32 = 0;
    let mut h: i32 = 0;
    let var_self = Variant {
        vt: 3, // VT_I4
        w_reserved1: 0,
        w_reserved2: 0,
        w_reserved3: 0,
        val: 0, // CHILDID_SELF
        #[cfg(target_pointer_width = "64")]
        _pad: 0,
    };
    let hr = acc_loc(acc, &mut x, &mut y, &mut w, &mut h, var_self);
    com_release(acc);
    if hr >= 0 && h > 1 && h < 400 && (x != 0 || y != 0) {
        return Some(UiaCaretGeometry {
            x: x + w.max(0),
            y: y + h / 2,
            source: "msaa_objid_caret",
            focus_rect,
        });
    }
    None
}

/// Handle to the rate-limited windowless background MTA UIA caret worker.
pub struct UiaCaretWorker {
    tx: mpsc::SyncSender<()>,
}

impl UiaCaretWorker {
    /// Spawns the windowless background MTA thread. It stays completely dormant until
    /// `request_ai_typing_caret()` is explicitly invoked during an active AI typing session.
    pub fn start<F>(running: Arc<AtomicBool>, on_caret: F) -> Self
    where
        F: Fn(UiaCaretGeometry) + Send + 'static,
    {
        let (tx, rx) = mpsc::sync_channel::<()>(1);
        let _ = thread::Builder::new()
            .name("stage-fx-uia-mta".to_string())
            .spawn(move || unsafe {
                // Windowless MTA COM apartment (NEVER STA!) per MS Learn UIA Threading Guidelines.
                let co_hr = CoInitializeEx(null(), COINIT_MULTITHREADED);
                let com_ok = co_hr >= 0;

                // Lazily create CUIAutomation8 ONLY on first AI typing query so human-only sessions
                // never even instantiate UIA COM objects!
                let mut uia2: *mut c_void = null_mut();
                let mut uia_init_attempted = false;
                let mut last_query = Instant::now() - Duration::from_secs(10);

                while running.load(Ordering::SeqCst) {
                    match rx.recv_timeout(Duration::from_millis(250)) {
                        Ok(()) => {
                            if !running.load(Ordering::SeqCst) {
                                break;
                            }
                            if last_query.elapsed() < Duration::from_millis(MIN_QUERY_INTERVAL_MS) {
                                continue;
                            }
                            last_query = Instant::now();
                            UIA_CARET_QUERY_COUNT.fetch_add(1, Ordering::Relaxed);

                            if !uia_init_attempted {
                                uia_init_attempted = true;
                                let mut raw_uia: *mut c_void = null_mut();
                                let hr = CoCreateInstance(
                                    &CLSID_CUI_AUTOMATION8,
                                    null_mut(),
                                    CLSCTX_INPROC_SERVER,
                                    &IID_IUI_AUTOMATION2,
                                    &mut raw_uia,
                                );
                                if hr >= 0 && !raw_uia.is_null() {
                                    // Configure bounded timeouts on IUIAutomation2:
                                    // slot 61 = SetConnectionTimeout(600ms), slot 63 = SetTransactionTimeout(1200ms)
                                    let set_conn: unsafe extern "system" fn(*mut c_void, u32) -> i32 =
                                        std::mem::transmute(vtbl_slot(raw_uia, 61));
                                    let set_tx: unsafe extern "system" fn(*mut c_void, u32) -> i32 =
                                        std::mem::transmute(vtbl_slot(raw_uia, 63));
                                    let _ = set_conn(raw_uia, 600);
                                    let _ = set_tx(raw_uia, 1200);
                                    uia2 = raw_uia;
                                }
                            }

                            if let Some(geom) = query_uia_caret_once(uia2) {
                                on_caret(geom);
                            }
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => continue,
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }

                if !uia2.is_null() {
                    com_release(uia2);
                }
                if com_ok {
                    CoUninitialize();
                }
            });

        Self { tx }
    }

    /// Non-blocking trigger; drops cleanly if the worker is busy or throttled.
    /// Callers MUST gate this strictly to active AI typing sessions!
    pub fn request_ai_typing_caret(&self) {
        let _ = self.tx.try_send(());
    }
}
