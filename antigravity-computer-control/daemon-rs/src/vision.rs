use crate::win_util::{
    get_foreground_info, hwnd_from_isize, virtual_screen_rect, window_print_dpi_scale,
    window_raw_rect, window_rect, PointI, RectI,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::mem::size_of;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use windows::Win32::Graphics::Dwm::DwmFlush;
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetDC,
    ReleaseDC, SelectObject, SetBrushOrgEx, SetStretchBltMode, StretchBlt, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HALFTONE, SRCCOPY,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};

const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;

#[derive(Debug, Clone)]
pub struct BgraFrame {
    pub width: i32,
    pub height: i32,
    pub phys_width: i32,
    pub phys_height: i32,
    pub origin_x: i32,
    pub origin_y: i32,
    pub bgra: Vec<u8>,
    pub method: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CropSpec {
    pub id: String,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    #[serde(rename = "outW")]
    pub out_w: i32,
    #[serde(rename = "outH")]
    pub out_h: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct CaptureResultDto {
    pub method: String,
    #[serde(rename = "originX")]
    pub origin_x: i32,
    #[serde(rename = "originY")]
    pub origin_y: i32,
    #[serde(rename = "sourceWidth")]
    pub source_width: i32,
    #[serde(rename = "sourceHeight")]
    pub source_height: i32,
    #[serde(rename = "bitmapWidth")]
    pub bitmap_width: i32,
    #[serde(rename = "bitmapHeight")]
    pub bitmap_height: i32,
    #[serde(rename = "imageWidth")]
    pub image_width: i32,
    #[serde(rename = "imageHeight")]
    pub image_height: i32,
    #[serde(rename = "scaleX")]
    pub scale_x: f64,
    #[serde(rename = "scaleY")]
    pub scale_y: f64,
    #[serde(rename = "pngBase64")]
    pub png_base64: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrintWindowCropPlan {
    pub dib_w: i32,
    pub dib_h: i32,
    pub crop_x: i32,
    pub crop_y: i32,
    pub crop_w: i32,
    pub crop_h: i32,
}

/// Aligns `PrintWindow(PW_RENDERFULLCONTENT)` (which paints from `GetWindowRect` including the
/// ~7px invisible DWM resize border) to `DWMWA_EXTENDED_FRAME_BOUNDS` (`ext_rc`) under any
/// `dpi_scale` (UNAWARE / SYSTEM_AWARE / PER_MONITOR_AWARE) so captured bitmap origin equals
/// `(ext_rc.x, ext_rc.y)` with zero border offset.
pub fn compute_print_window_crop(
    raw_rc: &RectI,
    ext_rc: &RectI,
    dpi_scale: f64,
) -> PrintWindowCropPlan {
    let scale = if dpi_scale.is_finite() && dpi_scale > 0.25 {
        dpi_scale
    } else {
        1.0
    };
    let dib_w = ((raw_rc.w as f64 / scale).round() as i32).max(1);
    let dib_h = ((raw_rc.h as f64 / scale).round() as i32).max(1);
    let dx_phys = (ext_rc.x - raw_rc.x).max(0);
    let dy_phys = (ext_rc.y - raw_rc.y).max(0);
    let crop_x = ((dx_phys as f64 / scale).round() as i32).clamp(0, dib_w.saturating_sub(1));
    let crop_y = ((dy_phys as f64 / scale).round() as i32).clamp(0, dib_h.saturating_sub(1));
    let desired_w = ((ext_rc.w as f64 / scale).round() as i32).max(1);
    let desired_h = ((ext_rc.h as f64 / scale).round() as i32).max(1);
    let crop_w = desired_w.min((dib_w - crop_x).max(1));
    let crop_h = desired_h.min((dib_h - crop_y).max(1));
    PrintWindowCropPlan {
        dib_w,
        dib_h,
        crop_x,
        crop_y,
        crop_w,
        crop_h,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SlicedTileDto {
    pub id: String,
    #[serde(rename = "imageWidth")]
    pub image_width: i32,
    #[serde(rename = "imageHeight")]
    pub image_height: i32,
    #[serde(rename = "pngBase64")]
    pub png_base64: String,
}

/// Capture window native BGRA via PrintWindow(PW_RENDERFULLCONTENT) — penetrates desktop pets & occlusion!
/// Falls back to GDI screen capture of the window rect if PrintWindow produces an all-black surface.
pub fn capture_window_native_bgra(hwnd_raw: isize) -> Result<BgraFrame, String> {
    let hwnd = hwnd_from_isize(hwnd_raw);
    let rc = window_rect(hwnd).ok_or("无法读取目标窗口矩形，窗口可能已最小化或关闭")?;
    if rc.w <= 0 || rc.h <= 0 {
        return Err("目标窗口尺寸无效".into());
    }

    if let Ok(frame) = capture_via_print_window(hwnd, &rc) {
        if !is_frame_all_black(&frame.bgra) {
            return Ok(frame);
        }
    }

    // Fallback to desktop GDI capture for hardware-protected/special surfaces
    let _ = unsafe { DwmFlush() };
    capture_desktop_region_bgra(rc.x, rc.y, rc.w, rc.h, rc.w, rc.h, "gdi_window_fallback")
}

fn capture_via_print_window(
    hwnd: windows::Win32::Foundation::HWND,
    rc: &RectI,
) -> Result<BgraFrame, String> {
    // Align PrintWindow (origin=GetWindowRect with invisible Win10/11 frame border) to
    // DWMWA_EXTENDED_FRAME_BOUNDS (`rc`) while honoring UNAWARE & SYSTEM_AWARE DPI scale!
    let raw_rc = window_raw_rect(hwnd).unwrap_or_else(|| rc.clone());
    let dpi_scale = window_print_dpi_scale(hwnd);
    let plan = compute_print_window_crop(&raw_rc, rc, dpi_scale);

    unsafe {
        let screen_dc = GetDC(None);
        if screen_dc.is_invalid() {
            return Err("无法打开屏幕 DC".into());
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.is_invalid() {
            let _ = ReleaseDC(None, screen_dc);
            return Err("无法创建内存 DC".into());
        }

        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: plan.dib_w,
                biHeight: -plan.dib_h, // top-down BGRA
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let dib = CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits, None, 0)
            .map_err(|e| format!("CreateDIBSection 失败: {}", e));

        let result = match dib {
            Ok(hbmp) if !bits.is_null() => {
                let old = SelectObject(mem_dc, hbmp);
                let ok = PrintWindow(hwnd, mem_dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT))
                    .as_bool();
                let _ = GdiFlush();
                let full_len = (plan.dib_w as usize) * (plan.dib_h as usize) * 4;
                let data = if ok {
                    let slice = std::slice::from_raw_parts(bits as *const u8, full_len);
                    let bgra = if plan.crop_x == 0
                        && plan.crop_y == 0
                        && plan.crop_w == plan.dib_w
                        && plan.crop_h == plan.dib_h
                    {
                        slice.to_vec()
                    } else {
                        let cw = plan.crop_w as usize;
                        let ch = plan.crop_h as usize;
                        let stride = (plan.dib_w as usize) * 4;
                        let mut cropped = vec![0u8; cw * ch * 4];
                        for row in 0..ch {
                            let src_off =
                                ((plan.crop_y as usize + row) * stride) + (plan.crop_x as usize) * 4;
                            let dst_off = row * cw * 4;
                            cropped[dst_off..dst_off + cw * 4]
                                .copy_from_slice(&slice[src_off..src_off + cw * 4]);
                        }
                        cropped
                    };
                    Ok(BgraFrame {
                        width: plan.crop_w,
                        height: plan.crop_h,
                        phys_width: rc.w,
                        phys_height: rc.h,
                        origin_x: rc.x,
                        origin_y: rc.y,
                        bgra,
                        method: if (dpi_scale - 1.0).abs() > 0.01 {
                            "print_window_dwm_dpi_corrected".into()
                        } else {
                            "print_window_dwm".into()
                        },
                    })
                } else {
                    Err("PrintWindow 返回 false".into())
                };
                let _ = SelectObject(mem_dc, old);
                let _ = DeleteObject(hbmp);
                data
            }
            Ok(hbmp) => {
                let _ = DeleteObject(hbmp);
                Err("DIB bits 为空".into())
            }
            Err(e) => Err(e),
        };

        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(None, screen_dc);
        result
    }
}

pub fn capture_desktop_region_bgra(
    left: i32,
    top: i32,
    src_w: i32,
    src_h: i32,
    out_w: i32,
    out_h: i32,
    method: &str,
) -> Result<BgraFrame, String> {
    unsafe {
        let screen_dc = GetDC(None);
        if screen_dc.is_invalid() {
            return Err("无法打开屏幕 DC".into());
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.is_invalid() {
            let _ = ReleaseDC(None, screen_dc);
            return Err("无法创建内存 DC".into());
        }
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: out_w,
                biHeight: -out_h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let dib = CreateDIBSection(screen_dc, &bmi, DIB_RGB_COLORS, &mut bits, None, 0)
            .map_err(|e| format!("CreateDIBSection 失败: {}", e));

        let res = match dib {
            Ok(hbmp) if !bits.is_null() => {
                let old = SelectObject(mem_dc, hbmp);
                let ok = if out_w == src_w && out_h == src_h {
                    BitBlt(
                        mem_dc,
                        0,
                        0,
                        out_w,
                        out_h,
                        screen_dc,
                        left,
                        top,
                        SRCCOPY | CAPTUREBLT,
                    )
                    .is_ok()
                } else {
                    let _ = SetStretchBltMode(mem_dc, HALFTONE);
                    let _ = SetBrushOrgEx(mem_dc, 0, 0, None);
                    StretchBlt(
                        mem_dc,
                        0,
                        0,
                        out_w,
                        out_h,
                        screen_dc,
                        left,
                        top,
                        src_w,
                        src_h,
                        SRCCOPY | CAPTUREBLT,
                    )
                    .as_bool()
                };
                let _ = GdiFlush();
                let data = if ok {
                    let byte_len = (out_w as usize) * (out_h as usize) * 4;
                    let slice = std::slice::from_raw_parts(bits as *const u8, byte_len);
                    Ok(BgraFrame {
                        width: out_w,
                        height: out_h,
                        phys_width: src_w,
                        phys_height: src_h,
                        origin_x: left,
                        origin_y: top,
                        bgra: slice.to_vec(),
                        method: method.into(),
                    })
                } else {
                    Err("GDI 截屏失败".into())
                };
                let _ = SelectObject(mem_dc, old);
                let _ = DeleteObject(hbmp);
                data
            }
            Ok(hbmp) => {
                let _ = DeleteObject(hbmp);
                Err("DIB bits 为空".into())
            }
            Err(e) => Err(e),
        };
        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(None, screen_dc);
        res
    }
}

fn is_frame_all_black(bgra: &[u8]) -> bool {
    // Stride sample to avoid scanning 33MB on 4K frame
    let step = (bgra.len() / 4096).max(4) & !3;
    let mut i = 0;
    while i + 2 < bgra.len() {
        if bgra[i] != 0 || bgra[i + 1] != 0 || bgra[i + 2] != 0 {
            return false;
        }
        i += step;
    }
    true
}

/// Crop directly from NATIVE unscaled BGRA buffer (dsh-compound-eye core rule: cut BEFORE downscaling!).
pub fn crop_and_encode_png_base64(
    frame: &BgraFrame,
    crop_x: i32,
    crop_y: i32,
    crop_w: i32,
    crop_h: i32,
    out_w: i32,
    out_h: i32,
) -> Result<String, String> {
    let cx = crop_x.clamp(0, frame.width.saturating_sub(1)) as usize;
    let cy = crop_y.clamp(0, frame.height.saturating_sub(1)) as usize;
    let cw = crop_w.max(1).min(frame.width - cx as i32) as usize;
    let ch = crop_h.max(1).min(frame.height - cy as i32) as usize;
    let ow = out_w.max(1) as usize;
    let oh = out_h.max(1) as usize;
    let fw = frame.width as usize;

    let mut rgb = vec![0u8; ow * oh * 3];
    if ow == cw && oh == ch {
        // Pure 1:1 lossless native pixel copy (BGR -> RGB)
        for row in 0..ch {
            let src_row = ((cy + row) * fw + cx) * 4;
            let dst_row = row * ow * 3;
            for col in 0..cw {
                let s = src_row + col * 4;
                let d = dst_row + col * 3;
                rgb[d] = frame.bgra[s + 2];
                rgb[d + 1] = frame.bgra[s + 1];
                rgb[d + 2] = frame.bgra[s];
            }
        }
    } else {
        // Bilinear downscale ONLY AFTER native crop
        for y in 0..oh {
            let fy = ((y as f64 + 0.5) * ch as f64 / oh as f64 - 0.5).clamp(0.0, (ch - 1) as f64);
            let y0 = fy.floor() as usize;
            let y1 = (y0 + 1).min(ch - 1);
            let wy = fy - y0 as f64;
            for x in 0..ow {
                let fx =
                    ((x as f64 + 0.5) * cw as f64 / ow as f64 - 0.5).clamp(0.0, (cw - 1) as f64);
                let x0 = fx.floor() as usize;
                let x1 = (x0 + 1).min(cw - 1);
                let wx = fx - x0 as f64;

                let idx = |px: usize, py: usize| ((cy + py) * fw + (cx + px)) * 4;
                let p00 = idx(x0, y0);
                let p10 = idx(x1, y0);
                let p01 = idx(x0, y1);
                let p11 = idx(x1, y1);

                let dst = (y * ow + x) * 3;
                for (c_dst, c_src) in [(0, 2), (1, 1), (2, 0)] {
                    let top = frame.bgra[p00 + c_src] as f64 * (1.0 - wx)
                        + frame.bgra[p10 + c_src] as f64 * wx;
                    let bot = frame.bgra[p01 + c_src] as f64 * (1.0 - wx)
                        + frame.bgra[p11 + c_src] as f64 * wx;
                    rgb[dst + c_dst] = (top * (1.0 - wy) + bot * wy).round().clamp(0.0, 255.0) as u8;
                }
            }
        }
    }

    let mut png_bytes: Vec<u8> = Vec::with_capacity(ow * oh);
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, ow as u32, oh as u32);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder
            .write_header()
            .map_err(|e| format!("PNG header 失败: {}", e))?;
        writer
            .write_image_data(&rgb)
            .map_err(|e| format!("PNG 编码失败: {}", e))?;
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(&png_bytes))
}

pub fn capture_window_png(hwnd_raw: Option<isize>, max_side: i32) -> Result<CaptureResultDto, String> {
    let frame = match hwnd_raw {
        Some(h) if h > 0 => capture_window_native_bgra(h)?,
        _ => {
            let vs = virtual_screen_rect();
            let _ = unsafe { DwmFlush() };
            capture_desktop_region_bgra(vs.x, vs.y, vs.w, vs.h, vs.w, vs.h, "gdi_virtual_desktop")?
        }
    };
    let limit = max_side.clamp(64, 3840);
    let max_dim = frame.width.max(frame.height).max(1);
    let scale = (limit as f64 / max_dim as f64).min(1.0);
    let out_w = ((frame.width as f64 * scale).round() as i32).max(1);
    let out_h = ((frame.height as f64 * scale).round() as i32).max(1);
    let png_base64 =
        crop_and_encode_png_base64(&frame, 0, 0, frame.width, frame.height, out_w, out_h)?;

    Ok(CaptureResultDto {
        method: frame.method,
        origin_x: frame.origin_x,
        origin_y: frame.origin_y,
        source_width: frame.phys_width,
        source_height: frame.phys_height,
        bitmap_width: frame.width,
        bitmap_height: frame.height,
        image_width: out_w,
        image_height: out_h,
        scale_x: frame.phys_width as f64 / out_w as f64,
        scale_y: frame.phys_height as f64 / out_h as f64,
        png_base64,
    })
}

pub fn capture_and_slice_compound_eye(
    hwnd_raw: Option<isize>,
    crops: &[CropSpec],
) -> Result<(String, i32, i32, i32, i32, Vec<SlicedTileDto>), String> {
    let frame = match hwnd_raw {
        Some(h) if h > 0 => capture_window_native_bgra(h)?,
        _ => {
            let vs = virtual_screen_rect();
            let _ = unsafe { DwmFlush() };
            capture_desktop_region_bgra(vs.x, vs.y, vs.w, vs.h, vs.w, vs.h, "gdi_virtual_desktop")?
        }
    };
    let rx = frame.width as f64 / frame.phys_width.max(1) as f64;
    let ry = frame.height as f64 / frame.phys_height.max(1) as f64;
    let mut tiles = Vec::with_capacity(crops.len());
    for c in crops {
        let sx = (c.x as f64 * rx).round() as i32;
        let sy = (c.y as f64 * ry).round() as i32;
        let sw = ((c.w as f64 * rx).round() as i32).max(1);
        let sh = ((c.h as f64 * ry).round() as i32).max(1);
        let ow = sw.min(c.out_w.max(1));
        let oh = sh.min(c.out_h.max(1));
        let png_base64 = crop_and_encode_png_base64(&frame, sx, sy, sw, sh, ow, oh)?;
        tiles.push(SlicedTileDto {
            id: c.id.clone(),
            image_width: ow,
            image_height: oh,
            png_base64,
        });
    }
    Ok((
        frame.method,
        frame.origin_x,
        frame.origin_y,
        frame.phys_width,
        frame.phys_height,
        tiles,
    ))
}

// =============================================================================
// 4-Frame Temporal Stability Diff Watcher (inherited from Codex levity 1.7.0 change_watch.py!)
// Captures pre-burst (a, b) and post-burst (c, d) to filter out videos/animations/blinking carets!
// =============================================================================

struct PendingDiffWatch {
    token: String,
    area: RectI,
    sample_w: i32,
    sample_h: i32,
    hwnd: isize,
    anchor: Option<PointI>,
    frame_a: Vec<u8>,
    frame_b: Vec<u8>,
    expires_at: Instant,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiffWatchResultDto {
    pub status: String,
    pub reason: Option<String>,
    pub point: Option<PointI>,
    pub bounds: Option<RectI>,
    pub changed_tiles: usize,
    pub basis: Option<String>,
}

pub struct DiffWatcher {
    pending: Mutex<Option<PendingDiffWatch>>,
    seq: Mutex<u64>,
}

impl DiffWatcher {
    pub fn new() -> Self {
        Self {
            pending: Mutex::new(None),
            seq: Mutex::new(0),
        }
    }

    pub fn begin(
        &self,
        expected_hwnd: Option<isize>,
        anchor: Option<PointI>,
    ) -> Result<(String, isize), String> {
        let fg = get_foreground_info();
        if let Some(exp) = expected_hwnd {
            if fg.hwnd != exp {
                return Err(format!("foreground_mismatch: 期望 {} 当前 {}", exp, fg.hwnd));
            }
        }
        let area = fg.rect.unwrap_or_else(virtual_screen_rect);
        let max_dim = area.w.max(area.h).max(1);
        let scale = (640.0 / max_dim as f64).min(1.0);
        let sw = ((area.w as f64 * scale).round() as i32).max(16);
        let sh = ((area.h as f64 * scale).round() as i32).max(16);

        let a = capture_desktop_region_bgra(area.x, area.y, area.w, area.h, sw, sh, "diff_a")?;
        std::thread::sleep(Duration::from_millis(44));
        let b = capture_desktop_region_bgra(area.x, area.y, area.w, area.h, sw, sh, "diff_b")?;

        let mut seq = self.seq.lock().map_err(|_| "diff lock poisoned")?;
        *seq += 1;
        let token = format!("dw_{}", *seq);
        let mut slot = self.pending.lock().map_err(|_| "diff lock poisoned")?;
        *slot = Some(PendingDiffWatch {
            token: token.clone(),
            area,
            sample_w: sw,
            sample_h: sh,
            hwnd: fg.hwnd,
            anchor,
            frame_a: a.bgra,
            frame_b: b.bgra,
            expires_at: Instant::now() + Duration::from_secs(60),
        });
        Ok((token, fg.hwnd))
    }

    pub fn cancel(&self, token: &str) -> bool {
        if let Ok(mut slot) = self.pending.lock() {
            if slot.as_ref().map(|p| p.token.as_str()) == Some(token) {
                *slot = None;
                return true;
            }
        }
        false
    }

    pub fn finish(&self, token: &str, anchor_override: Option<PointI>) -> Result<DiffWatchResultDto, String> {
        let item = {
            let mut slot = self.pending.lock().map_err(|_| "diff lock poisoned")?;
            match slot.take() {
                Some(p) if p.token == token => p,
                Some(other) => {
                    *slot = Some(other);
                    return Ok(DiffWatchResultDto {
                        status: "skipped".into(),
                        reason: Some("token_mismatch".into()),
                        point: None,
                        bounds: None,
                        changed_tiles: 0,
                        basis: None,
                    });
                }
                None => {
                    return Ok(DiffWatchResultDto {
                        status: "skipped".into(),
                        reason: Some("no_matching_watch".into()),
                        point: None,
                        bounds: None,
                        changed_tiles: 0,
                        basis: None,
                    });
                }
            }
        };

        if Instant::now() >= item.expires_at {
            return Ok(DiffWatchResultDto {
                status: "skipped".into(),
                reason: Some("expired".into()),
                point: None,
                bounds: None,
                changed_tiles: 0,
                basis: None,
            });
        }

        let fg_after = get_foreground_info();
        if item.hwnd != 0 && fg_after.hwnd != item.hwnd && anchor_override.is_none() && item.anchor.is_none() {
            return Ok(DiffWatchResultDto {
                status: "unchanged".into(),
                reason: Some("foreground_changed".into()),
                point: None,
                bounds: None,
                changed_tiles: 0,
                basis: None,
            });
        }
        let c = capture_desktop_region_bgra(
            item.area.x,
            item.area.y,
            item.area.w,
            item.area.h,
            item.sample_w,
            item.sample_h,
            "diff_c",
        )?;
        std::thread::sleep(Duration::from_millis(55));
        let d = capture_desktop_region_bgra(
            item.area.x,
            item.area.y,
            item.area.w,
            item.area.h,
            item.sample_w,
            item.sample_h,
            "diff_d",
        )?;

        Ok(compute_4frame_stable_diff(
            &item.frame_a,
            &item.frame_b,
            &c.bgra,
            &d.bgra,
            item.sample_w as usize,
            item.sample_h as usize,
            &item.area,
            anchor_override.or(item.anchor).or(fg_after.caret),
        ))
    }
}

fn max_rgb_delta(p: &[u8], q: &[u8], o: usize) -> i32 {
    let db = (p[o] as i32 - q[o] as i32).abs();
    let dg = (p[o + 1] as i32 - q[o + 1] as i32).abs();
    let dr = (p[o + 2] as i32 - q[o + 2] as i32).abs();
    db.max(dg).max(dr)
}

fn compute_4frame_stable_diff(
    a: &[u8],
    b: &[u8],
    c: &[u8],
    d: &[u8],
    w: usize,
    h: usize,
    area: &RectI,
    prior: Option<PointI>,
) -> DiffWatchResultDto {
    const TILE: usize = 4;
    const MIN_DELTA: i32 = 14;
    if b == c {
        return DiffWatchResultDto {
            status: "unchanged".into(),
            reason: Some("identical_frames".into()),
            point: None,
            bounds: None,
            changed_tiles: 0,
            basis: None,
        };
    }

    let mut changed: HashMap<(usize, usize), (usize, i64, Vec<(usize, usize)>)> = HashMap::new();
    let tiles_y = (h + TILE - 1) / TILE;
    let tiles_x = (w + TILE - 1) / TILE;

    for ty in 0..tiles_y {
        let y0 = ty * TILE;
        let y1 = ((ty + 1) * TILE).min(h);
        for tx in 0..tiles_x {
            let x0 = tx * TILE;
            let x1 = ((tx + 1) * TILE).min(w);
            let mut count = 0usize;
            let mut hits = 0usize;
            let mut noisy = 0usize;
            let mut strength = 0i64;
            let mut pts = Vec::new();
            for y in y0..y1 {
                for x in x0..x1 {
                    count += 1;
                    let o = (y * w + x) * 4;
                    let base = max_rgb_delta(a, b, o);
                    let settled = max_rgb_delta(c, d, o);
                    if base > 9 || settled > 9 {
                        noisy += 1;
                    } else {
                        let delta = max_rgb_delta(b, c, o);
                        if delta >= MIN_DELTA && delta > 3 * base.max(settled) {
                            hits += 1;
                            strength += delta.min(100) as i64;
                            pts.push((x, y));
                        }
                    }
                }
            }
            if hits >= ((count as f64 * 0.16).ceil() as usize).max(2)
                && (noisy as f64) <= (count as f64) * 0.20
            {
                changed.insert((tx, ty), (hits, strength, pts));
            }
        }
    }

    // 8-connected components
    let mut unseen: HashSet<(usize, usize)> = changed.keys().copied().collect();
    let mut best: Option<(f64, DiffWatchResultDto)> = None;

    while let Some(&start_tile) = unseen.iter().next() {
        unseen.remove(&start_tile);
        let mut stack = vec![start_tile];
        let mut group = vec![start_tile];
        while let Some((cx, cy)) = stack.pop() {
            for dy in -1i32..=1 {
                for dx in -1i32..=1 {
                    if dx == 0 && dy == 0 {
                        continue;
                    }
                    let nx = cx as i32 + dx;
                    let ny = cy as i32 + dy;
                    if nx >= 0 && ny >= 0 {
                        let key = (nx as usize, ny as usize);
                        if unseen.remove(&key) {
                            group.push(key);
                            stack.push(key);
                        }
                    }
                }
            }
        }

        let mut total_hits = 0usize;
        let mut total_strength = 0i64;
        let mut min_x = usize::MAX;
        let mut min_y = usize::MAX;
        let mut max_x = 0usize;
        let mut max_y = 0usize;
        let mut sum_px = 0.0f64;
        let mut sum_py = 0.0f64;

        for tile in &group {
            if let Some((hits, strg, pts)) = changed.get(tile) {
                total_hits += *hits;
                total_strength += *strg;
                for &(px, py) in pts {
                    min_x = min_x.min(px);
                    min_y = min_y.min(py);
                    max_x = max_x.max(px);
                    max_y = max_y.max(py);
                    sum_px += area.x as f64 + (px as f64 + 0.5) * area.w as f64 / w as f64;
                    sum_py += area.y as f64 + (py as f64 + 0.5) * area.h as f64 / h as f64;
                }
            }
        }
        if total_hits < 4 {
            continue;
        }
        let cx = sum_px / total_hits as f64;
        let cy = sum_py / total_hits as f64;
        let weight = if let Some(ref p) = prior {
            let dist = ((cx - p.x as f64).powi(2) + (cy - p.y as f64).powi(2)).sqrt();
            let radius = ((area.w as f64).hypot(area.h as f64) * 0.12).clamp(90.0, 380.0);
            0.5 + 1.5 * (1.0 - dist / radius).max(0.0)
        } else {
            1.0
        };
        let score = weight * (1.0 + (total_hits as f64).ln_1p()) * (total_strength as f64 / total_hits as f64);

        if best.as_ref().map(|b| score > b.0).unwrap_or(true) {
            let left = area.x + ((min_x as f64) * area.w as f64 / w as f64).floor() as i32;
            let top = area.y + ((min_y as f64) * area.h as f64 / h as f64).floor() as i32;
            let right = area.x + (((max_x + 1) as f64) * area.w as f64 / w as f64).ceil() as i32;
            let bottom = area.y + (((max_y + 1) as f64) * area.h as f64 / h as f64).ceil() as i32;
            best = Some((
                score,
                DiffWatchResultDto {
                    status: "changed".into(),
                    reason: None,
                    point: Some(PointI {
                        x: cx.round() as i32,
                        y: cy.round() as i32,
                    }),
                    bounds: Some(RectI {
                        x: left,
                        y: top,
                        w: (right - left).max(1),
                        h: (bottom - top).max(1),
                    }),
                    changed_tiles: group.len(),
                    basis: Some(if prior.is_some() {
                        "near_action_or_caret".into()
                    } else {
                        "stable_foreground".into()
                    }),
                },
            ));
        }
    }

    best.map(|b| b.1).unwrap_or(DiffWatchResultDto {
        status: "unchanged".into(),
        reason: Some("no_stable_attributed_change".into()),
        point: None,
        bounds: None,
        changed_tiles: 0,
        basis: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn print_window_crop_removes_7px_win11_invisible_border_at_100_dpi() {
        let raw = RectI { x: 93, y: 100, w: 814, h: 607 };
        let ext = RectI { x: 100, y: 100, w: 800, h: 600 };
        let plan = compute_print_window_crop(&raw, &ext, 1.0);
        assert_eq!(plan.dib_w, 814);
        assert_eq!(plan.dib_h, 607);
        assert_eq!(plan.crop_x, 7);
        assert_eq!(plan.crop_y, 0);
        assert_eq!(plan.crop_w, 800);
        assert_eq!(plan.crop_h, 600);
    }

    #[test]
    fn print_window_crop_handles_200_percent_hidpi_unaware_and_negative_monitor() {
        // Negative secondary monitor at 200% DPI with 14px physical (7px logical) frame border
        let raw = RectI { x: -1614, y: 50, w: 1028, h: 614 };
        let ext = RectI { x: -1600, y: 50, w: 1000, h: 600 };
        let plan = compute_print_window_crop(&raw, &ext, 2.0);
        assert_eq!(plan.dib_w, 514);
        assert_eq!(plan.dib_h, 307);
        assert_eq!(plan.crop_x, 7);
        assert_eq!(plan.crop_y, 0);
        assert_eq!(plan.crop_w, 500);
        assert_eq!(plan.crop_h, 300);
    }
}
