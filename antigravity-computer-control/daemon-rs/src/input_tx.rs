use crate::safety_hook::{
    active_extra_info, is_preempted, preempt_reason, record_self_cursor, set_exec_active,
};
use crate::win_util::{
    get_cursor_pos, hwnd_from_isize, isize_from_hwnd, thread_desktop_name, virtual_screen_rect,
    PointI,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::mem::size_of;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
    KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEINPUT,
    MOUSE_EVENT_FLAGS, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE,
    MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL,
    MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

#[derive(Debug, Clone, Deserialize)]
pub struct InputOp {
    pub op: String,
    pub button: Option<String>,
    pub key: Option<String>,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub dx: Option<i32>,
    pub dy: Option<i32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TimelineFrame {
    pub t_ms: u64,
    pub op: String,
    pub button: Option<String>,
    pub key: Option<String>,
    pub ch: Option<String>,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub dx: Option<i32>,
    pub dy: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TimelineExecStats {
    #[serde(rename = "executedFrames")]
    pub executed_frames: usize,
    #[serde(rename = "actualDurationMs")]
    pub actual_duration_ms: u64,
    #[serde(rename = "maxScheduleLagMs")]
    pub max_schedule_lag_ms: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LedgerMirror {
    pub held_buttons: Vec<String>,
    pub held_modifiers: Vec<String>,
    pub lease_remaining_sec: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct EmergencyReleaseReceipt {
    pub released: usize,
    #[serde(rename = "allReleased")]
    pub all_released: bool,
    #[serde(rename = "remainingButtons")]
    pub remaining_buttons: Vec<String>,
    #[serde(rename = "remainingModifiers")]
    pub remaining_modifiers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct HoldJournalRecord {
    pub pid: u32,
    #[serde(rename = "updatedAtMs")]
    pub updated_at_ms: u64,
    #[serde(rename = "heldButtons", default)]
    pub held_buttons: Vec<String>,
    #[serde(rename = "heldModifiers", default)]
    pub held_modifiers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct JournalRecoverySummary {
    #[serde(rename = "recoveredButtons")]
    pub recovered_buttons: usize,
    #[serde(rename = "recoveredModifiers")]
    pub recovered_modifiers: usize,
    pub released: usize,
    #[serde(rename = "allReleased")]
    pub all_released: bool,
}

/// Low-level OS input & foreground abstraction so production Win32 calls and
/// deterministic behavioral tests share 100% of the same transaction & journal logic.
pub trait InputBackend: Send + Sync {
    fn send_mouse_move_abs(&self, x: i32, y: i32) -> Result<(), String>;
    fn send_mouse_button(&self, button: &str, press: bool) -> Result<(), String>;
    fn send_mouse_wheel(&self, dx: i32, dy: i32) -> Result<(), String>;
    fn send_vk_event(&self, vk: u16, press: bool) -> Result<(), String>;
    fn send_key_tap(&self, vk: u16) -> Result<(), String>;
    fn send_unicode_str(&self, s: &str) -> Result<(), String>;
    fn send_hotkey_atomic(&self, vks: &[u16]) -> Result<usize, String>;
    fn send_text_batched(
        &self,
        text: &str,
        expected_hwnd: Option<isize>,
    ) -> Result<usize, String>;
    fn foreground_hwnd(&self) -> isize;
    fn cursor_pos(&self) -> Option<PointI>;
}

pub struct Win32InputBackend;

impl InputBackend for Win32InputBackend {
    fn send_mouse_move_abs(&self, x: i32, y: i32) -> Result<(), String> {
        send_mouse_move_abs(x, y)
    }

    fn send_mouse_button(&self, button: &str, press: bool) -> Result<(), String> {
        send_mouse_button(button, press)
    }

    fn send_mouse_wheel(&self, dx: i32, dy: i32) -> Result<(), String> {
        send_mouse_wheel(dx, dy)
    }

    fn send_vk_event(&self, vk: u16, press: bool) -> Result<(), String> {
        send_vk_event(vk, press)
    }

    fn send_key_tap(&self, vk: u16) -> Result<(), String> {
        let evs = [make_vk_input(vk, false), make_vk_input(vk, true)];
        send_inputs_atomic_with_rollback(&evs).map(|_| ())
    }

    fn send_unicode_str(&self, s: &str) -> Result<(), String> {
        let mut evs = Vec::with_capacity(4);
        for ch in s.chars() {
            let mut utf16 = [0u16; 2];
            for &unit in ch.encode_utf16(&mut utf16).iter() {
                evs.push(make_unicode_input(unit, false));
                evs.push(make_unicode_input(unit, true));
            }
        }
        if !evs.is_empty() {
            send_inputs_atomic_with_rollback(&evs)?;
        }
        Ok(())
    }

    fn send_hotkey_atomic(&self, codes: &[u16]) -> Result<usize, String> {
        let mut events: Vec<INPUT> = Vec::with_capacity(codes.len() * 2);
        for &vk in codes {
            events.push(make_vk_input(vk, false));
        }
        for &vk in codes.iter().rev() {
            events.push(make_vk_input(vk, true));
        }
        send_inputs_atomic_with_rollback(&events)
    }

    fn send_text_batched(
        &self,
        text: &str,
        expected_hwnd: Option<isize>,
    ) -> Result<usize, String> {
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        let mut total_sent = 0usize;
        let mut batch: Vec<INPUT> = Vec::with_capacity(128);
        for ch in normalized.chars() {
            if is_preempted() {
                return Err(format!("HUMAN_PREEMPT: {}", preempt_reason()));
            }
            check_expected_hwnd_with(self, expected_hwnd)?;
            if ch == '\n' || ch == '\t' {
                if !batch.is_empty() {
                    total_sent += send_inputs_atomic_with_rollback(&batch)?;
                    batch.clear();
                    std::thread::sleep(Duration::from_millis(6));
                }
                let vk = if ch == '\n' { 0x0Du16 } else { 0x09u16 };
                let ctrl_ev = [make_vk_input(vk, false), make_vk_input(vk, true)];
                total_sent += send_inputs_atomic_with_rollback(&ctrl_ev)?;
                std::thread::sleep(Duration::from_millis(6));
                continue;
            }
            let mut utf16 = [0u16; 2];
            for &unit in ch.encode_utf16(&mut utf16).iter() {
                batch.push(make_unicode_input(unit, false));
                batch.push(make_unicode_input(unit, true));
            }
            if batch.len() >= 120 {
                total_sent += send_inputs_atomic_with_rollback(&batch)?;
                batch.clear();
                std::thread::sleep(Duration::from_millis(6));
            }
        }
        if !batch.is_empty() {
            total_sent += send_inputs_atomic_with_rollback(&batch)?;
        }
        Ok(total_sent)
    }

    fn foreground_hwnd(&self) -> isize {
        unsafe { isize_from_hwnd(GetForegroundWindow()) }
    }

    fn cursor_pos(&self) -> Option<PointI> {
        get_cursor_pos()
    }
}

pub fn default_journal_path() -> PathBuf {
    if let Ok(explicit) = std::env::var("AGY_CUA_JOURNAL_PATH") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        if !appdata.is_empty() {
            return PathBuf::from(appdata)
                .join("antigravity-computer-control")
                .join("hold-journal.json");
        }
    }
    std::env::temp_dir().join("antigravity-computer-control-hold-journal.json")
}

fn unix_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn write_journal_atomic(path: &Path, rec: &HoldJournalRecord) {
    if rec.held_buttons.is_empty() && rec.held_modifiers.is_empty() {
        let _ = fs::remove_file(path);
        return;
    }
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let Ok(payload) = serde_json::to_vec(rec) else {
        return;
    };
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    if fs::write(&tmp, &payload).is_ok() {
        let _ = fs::remove_file(path);
        if fs::rename(&tmp, path).is_err() {
            let _ = fs::write(path, &payload);
            let _ = fs::remove_file(&tmp);
        }
    } else {
        let _ = fs::write(path, &payload);
    }
}

/// Unified RAII Input Batch Transaction shared by `execute_ops` and `execute_timeline`.
/// Guarantees that ANY mid-batch error (foreground_mismatch, HUMAN_PREEMPT, CURSOR_DRIFT_ABORT,
/// SendInput failure, invalid op) atomically reverse-releases EVERY button & key pressed in this batch.
struct InputBatchTx<'a> {
    engine: &'a InputEngine,
    pressed_buttons: Vec<String>,
    pressed_vks: Vec<(String, u16, bool)>,
    committed: bool,
}

impl<'a> InputBatchTx<'a> {
    fn new(engine: &'a InputEngine) -> Self {
        Self {
            engine,
            pressed_buttons: Vec::new(),
            pressed_vks: Vec::new(),
            committed: false,
        }
    }

    fn press_button(&mut self, btn: &str) -> Result<(), String> {
        let norm = btn.to_lowercase();
        self.engine.backend.send_mouse_button(&norm, true)?;
        if let Ok(mut b) = self.engine.held_buttons.lock() {
            b.insert(norm.clone());
        }
        if !self.pressed_buttons.contains(&norm) {
            self.pressed_buttons.push(norm);
        }
        self.engine.touch_lease();
        self.engine.persist_journal();
        Ok(())
    }

    fn release_button(&mut self, btn: &str) -> Result<(), String> {
        let norm = btn.to_lowercase();
        self.engine.backend.send_mouse_button(&norm, false)?;
        if let Ok(mut b) = self.engine.held_buttons.lock() {
            b.remove(&norm);
        }
        self.pressed_buttons.retain(|x| x != &norm);
        self.engine.touch_lease();
        self.engine.persist_journal();
        Ok(())
    }

    fn press_key(&mut self, key_name: &str, track_all_as_modifier: bool) -> Result<(), String> {
        let vk = key_name_to_vk(key_name).ok_or_else(|| format!("未知键名: {}", key_name))?;
        self.engine.backend.send_vk_event(vk, true)?;
        let low = key_name.to_lowercase();
        let tracked = track_all_as_modifier || matches!(low.as_str(), "ctrl" | "shift" | "alt");
        if tracked {
            if let Ok(mut m) = self.engine.held_modifiers.lock() {
                m.insert(low.clone());
            }
        }
        self.pressed_vks.push((low, vk, tracked));
        self.engine.touch_lease();
        self.engine.persist_journal();
        Ok(())
    }

    fn release_key(&mut self, key_name: &str, track_all_as_modifier: bool) -> Result<(), String> {
        let vk = key_name_to_vk(key_name).ok_or_else(|| format!("未知键名: {}", key_name))?;
        self.engine.backend.send_vk_event(vk, false)?;
        let low = key_name.to_lowercase();
        let tracked = track_all_as_modifier || matches!(low.as_str(), "ctrl" | "shift" | "alt");
        if tracked {
            if let Ok(mut m) = self.engine.held_modifiers.lock() {
                m.remove(&low);
            }
        }
        if let Some(pos) = self.pressed_vks.iter().rposition(|(_, v, _)| *v == vk) {
            self.pressed_vks.remove(pos);
        }
        self.engine.touch_lease();
        self.engine.persist_journal();
        Ok(())
    }

    fn commit(mut self) {
        self.committed = true;
    }

    fn rollback_now(&mut self) {
        for btn in self.pressed_buttons.drain(..).rev() {
            if self.engine.backend.send_mouse_button(&btn, false).is_ok() {
                if let Ok(mut b) = self.engine.held_buttons.lock() {
                    b.remove(&btn);
                }
            }
        }
        for (name, vk, tracked) in self.pressed_vks.drain(..).rev() {
            if self.engine.backend.send_vk_event(vk, false).is_ok() && tracked {
                if let Ok(mut m) = self.engine.held_modifiers.lock() {
                    m.remove(&name);
                }
            }
        }
        self.engine.touch_lease();
        self.engine.persist_journal();
    }
}

impl<'a> Drop for InputBatchTx<'a> {
    fn drop(&mut self) {
        if !self.committed && (!self.pressed_buttons.is_empty() || !self.pressed_vks.is_empty()) {
            self.rollback_now();
        }
    }
}

pub struct InputEngine {
    held_buttons: Mutex<HashSet<String>>,
    held_modifiers: Mutex<HashSet<String>>,
    lease_deadline: Mutex<Option<Instant>>,
    hold_lease_secs: u64,
    backend: Arc<dyn InputBackend>,
    journal_path: PathBuf,
    recovery_summary: Mutex<JournalRecoverySummary>,
}

impl InputEngine {
    pub fn new(hold_lease_secs: u64) -> Self {
        Self::with_backend_and_journal(
            hold_lease_secs,
            Arc::new(Win32InputBackend),
            default_journal_path(),
        )
    }

    pub fn with_backend_and_journal(
        hold_lease_secs: u64,
        backend: Arc<dyn InputBackend>,
        journal_path: PathBuf,
    ) -> Self {
        Self {
            held_buttons: Mutex::new(HashSet::new()),
            held_modifiers: Mutex::new(HashSet::new()),
            lease_deadline: Mutex::new(None),
            hold_lease_secs,
            backend,
            journal_path,
            recovery_summary: Mutex::new(JournalRecoverySummary::default()),
        }
    }

    pub fn recovery_summary(&self) -> JournalRecoverySummary {
        self.recovery_summary
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn has_any_held(&self) -> bool {
        self.held_buttons
            .lock()
            .map(|b| !b.is_empty())
            .unwrap_or(false)
            || self
                .held_modifiers
                .lock()
                .map(|m| !m.is_empty())
                .unwrap_or(false)
    }

    fn persist_journal(&self) {
        let mut btns: Vec<String> = self
            .held_buttons
            .lock()
            .map(|b| b.iter().cloned().collect())
            .unwrap_or_default();
        btns.sort();
        let mut mods: Vec<String> = self
            .held_modifiers
            .lock()
            .map(|m| m.iter().cloned().collect())
            .unwrap_or_default();
        mods.sort();
        let rec = HoldJournalRecord {
            pid: std::process::id(),
            updated_at_ms: unix_now_ms(),
            held_buttons: btns,
            held_modifiers: mods,
        };
        write_journal_atomic(&self.journal_path, &rec);
    }

    /// Reads any residual hold-journal left by a previously crashed/SIGKILLed cua-engine instance,
    /// releases all persisted buttons & modifiers via the OS backend, and clears the journal only
    /// for items confirmed released.
    pub fn recover_from_journal(&self) -> JournalRecoverySummary {
        let raw = match fs::read_to_string(&self.journal_path) {
            Ok(s) => s,
            Err(_) => return JournalRecoverySummary::default(),
        };
        let parsed: HoldJournalRecord = match serde_json::from_str(&raw) {
            Ok(r) => r,
            Err(_) => {
                // Corrupt journal file: remove so it cannot loop on startup
                let _ = fs::remove_file(&self.journal_path);
                return JournalRecoverySummary::default();
            }
        };
        let found_btns = parsed.held_buttons.len();
        let found_mods = parsed.held_modifiers.len();
        if found_btns == 0 && found_mods == 0 {
            let _ = fs::remove_file(&self.journal_path);
            return JournalRecoverySummary::default();
        }
        if let Ok(mut b) = self.held_buttons.lock() {
            for btn in parsed.held_buttons {
                b.insert(btn.to_lowercase());
            }
        }
        if let Ok(mut m) = self.held_modifiers.lock() {
            for md in parsed.held_modifiers {
                m.insert(md.to_lowercase());
            }
        }
        let receipt = self.emergency_release_all_receipt();
        let summary = JournalRecoverySummary {
            recovered_buttons: found_btns,
            recovered_modifiers: found_mods,
            released: receipt.released,
            all_released: receipt.all_released,
        };
        if let Ok(mut g) = self.recovery_summary.lock() {
            *g = summary.clone();
        }
        summary
    }

    pub fn is_lease_expired(&self) -> bool {
        if !self.has_any_held() {
            return false;
        }
        self.lease_deadline
            .lock()
            .ok()
            .and_then(|d| *d)
            .map(|dl| Instant::now() >= dl)
            .unwrap_or(false)
    }

    fn touch_lease(&self) {
        let has_held = self.has_any_held();
        if let Ok(mut d) = self.lease_deadline.lock() {
            if has_held {
                *d = Some(Instant::now() + Duration::from_secs(self.hold_lease_secs));
            } else {
                *d = None;
            }
        }
    }

    pub fn mirror_status(&self) -> LedgerMirror {
        let mut btns: Vec<String> = self
            .held_buttons
            .lock()
            .map(|b| b.iter().cloned().collect())
            .unwrap_or_default();
        btns.sort();
        let mut mods: Vec<String> = self
            .held_modifiers
            .lock()
            .map(|m| m.iter().cloned().collect())
            .unwrap_or_default();
        mods.sort();
        let rem = self
            .lease_deadline
            .lock()
            .ok()
            .and_then(|d| *d)
            .map(|dl| dl.saturating_duration_since(Instant::now()).as_secs_f64())
            .unwrap_or(0.0);
        LedgerMirror {
            held_buttons: btns,
            held_modifiers: mods,
            lease_remaining_sec: (rem * 100.0).round() / 100.0,
        }
    }

    pub fn os_physically_held_summary(&self) -> (Vec<String>, Vec<String>) {
        let mut btns = Vec::new();
        for (name, vk) in [("left", 0x01), ("right", 0x02), ("middle", 0x04)] {
            if unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 } {
                btns.push(name.to_string());
            }
        }
        let mut mods = Vec::new();
        for (name, vk) in [("ctrl", 0x11), ("shift", 0x10), ("alt", 0x12)] {
            if unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 } {
                mods.push(name.to_string());
            }
        }
        (btns, mods)
    }

    /// Emergency reverse release: retains ownership (in memory AND hold-journal) until OS accepts SendInput(UP)!
    pub fn emergency_release_with_extra(
        &self,
        extra_buttons: &[String],
        extra_modifiers: &[String],
    ) -> EmergencyReleaseReceipt {
        if !extra_buttons.is_empty() {
            if let Ok(mut b) = self.held_buttons.lock() {
                for btn in extra_buttons {
                    b.insert(btn.to_lowercase());
                }
            }
        }
        if !extra_modifiers.is_empty() {
            if let Ok(mut m) = self.held_modifiers.lock() {
                for md in extra_modifiers {
                    m.insert(md.to_lowercase());
                }
            }
        }
        self.emergency_release_all_receipt()
    }

    pub fn emergency_release_all_receipt(&self) -> EmergencyReleaseReceipt {
        let mut buttons: Vec<String> = self
            .held_buttons
            .lock()
            .map(|b| b.iter().cloned().collect())
            .unwrap_or_default();
        buttons.sort();
        let mut modifiers: Vec<String> = self
            .held_modifiers
            .lock()
            .map(|m| m.iter().cloned().collect())
            .unwrap_or_default();
        modifiers.sort();

        let mut released = 0usize;
        for btn in buttons.iter().rev() {
            if self.backend.send_mouse_button(btn, false).is_ok() {
                if let Ok(mut guard) = self.held_buttons.lock() {
                    guard.remove(btn);
                }
                released += 1;
            }
        }
        for m in modifiers.iter().rev() {
            if let Some(vk) = key_name_to_vk(m) {
                if self.backend.send_vk_event(vk, false).is_ok() {
                    if let Ok(mut guard) = self.held_modifiers.lock() {
                        guard.remove(m);
                    }
                    released += 1;
                }
            }
        }
        self.touch_lease();
        self.persist_journal();

        let mirror = self.mirror_status();
        let all_released = mirror.held_buttons.is_empty() && mirror.held_modifiers.is_empty();
        EmergencyReleaseReceipt {
            released,
            all_released,
            remaining_buttons: mirror.held_buttons,
            remaining_modifiers: mirror.held_modifiers,
        }
    }

    pub fn emergency_release_all(&self) -> Result<usize, String> {
        Ok(self.emergency_release_all_receipt().released)
    }

    pub fn execute_ops(
        &self,
        ops: &[InputOp],
        expected_hwnd: Option<isize>,
    ) -> Result<usize, String> {
        if is_preempted() {
            return Err(format!("HUMAN_PREEMPT: {}", preempt_reason()));
        }
        check_expected_hwnd_with(self.backend.as_ref(), expected_hwnd)?;
        set_exec_active(true);
        let result = (|| -> Result<usize, String> {
            let mut tx = InputBatchTx::new(self);
            let mut sent_total = 0usize;
            for op in ops {
                if is_preempted() {
                    return Err(format!("HUMAN_PREEMPT: {}", preempt_reason()));
                }
                check_expected_hwnd_with(self.backend.as_ref(), expected_hwnd)?;
                match op.op.as_str() {
                    "mouse_move" => {
                        let x = op.x.ok_or("mouse_move 缺少 x")?;
                        let y = op.y.ok_or("mouse_move 缺少 y")?;
                        self.backend.send_mouse_move_abs(x, y)?;
                        sent_total += 1;
                    }
                    "mouse_down" => {
                        let btn = op.button.as_deref().unwrap_or("left");
                        tx.press_button(btn)?;
                        sent_total += 1;
                    }
                    "mouse_up" => {
                        let btn = op.button.as_deref().unwrap_or("left");
                        tx.release_button(btn)?;
                        sent_total += 1;
                    }
                    "mouse_wheel" => {
                        self.backend
                            .send_mouse_wheel(op.dx.unwrap_or(0), op.dy.unwrap_or(0))?;
                        sent_total += 1;
                    }
                    "key_down" => {
                        let k = op.key.as_deref().ok_or("key_down 缺少 key")?;
                        tx.press_key(k, true)?;
                        sent_total += 1;
                    }
                    "key_up" => {
                        let k = op.key.as_deref().ok_or("key_up 缺少 key")?;
                        tx.release_key(k, true)?;
                        sent_total += 1;
                    }
                    other => return Err(format!("不支持的底层输入原语: {}", other)),
                }
            }
            tx.commit();
            Ok(sent_total)
        })();
        set_exec_active(false);
        result
    }

    pub fn execute_spline_path(
        &self,
        waypoints: &[[i32; 2]],
        duration_ms: u64,
        expected_hwnd: Option<isize>,
    ) -> Result<usize, String> {
        if waypoints.is_empty() {
            return Ok(0);
        }
        if is_preempted() {
            return Err(format!("HUMAN_PREEMPT: {}", preempt_reason()));
        }
        check_expected_hwnd_with(self.backend.as_ref(), expected_hwnd)?;
        set_exec_active(true);
        let res = (|| -> Result<usize, String> {
            let start = Instant::now();
            let total_dur = Duration::from_millis(duration_ms.min(15000));
            let n = waypoints.len();
            let mut prev_sent: Option<[i32; 2]> = None;
            let mut steps = 0usize;

            for (idx, &[x, y]) in waypoints.iter().enumerate() {
                if is_preempted() {
                    return Err(format!("HUMAN_PREEMPT: {}", preempt_reason()));
                }
                check_expected_hwnd_with(self.backend.as_ref(), expected_hwnd)?;
                // Per-step cursor drift check (Levity.cs tolerance)
                if let Some([px, py]) = prev_sent {
                    if let Some(cur) = self.backend.cursor_pos() {
                        let dist_sq = (cur.x - px).pow(2) + (cur.y - py).pow(2);
                        if dist_sq > 24 * 24 {
                            return Err("CURSOR_DRIFT_ABORT: 光标被外部移动，轨迹已中止".into());
                        }
                    }
                }
                if total_dur.as_millis() > 0 && n > 1 && idx > 0 {
                    let target_t = total_dur.mul_f64(idx as f64 / (n - 1) as f64);
                    let elapsed = start.elapsed();
                    if target_t > elapsed {
                        std::thread::sleep(target_t - elapsed);
                    }
                }
                if prev_sent != Some([x, y]) {
                    self.backend.send_mouse_move_abs(x, y)?;
                    prev_sent = Some([x, y]);
                    steps += 1;
                }
            }
            self.touch_lease();
            Ok(steps)
        })();
        set_exec_active(false);
        res
    }

    pub fn execute_hotkey(
        &self,
        modifiers: &[String],
        primary: &str,
        expected_hwnd: Option<isize>,
    ) -> Result<usize, String> {
        if is_preempted() {
            return Err(format!("HUMAN_PREEMPT: {}", preempt_reason()));
        }
        check_expected_hwnd_with(self.backend.as_ref(), expected_hwnd)?;
        let mut codes: Vec<u16> = Vec::new();
        for m in modifiers {
            let vk = key_name_to_vk(m).ok_or_else(|| format!("未知修饰键: {}", m))?;
            codes.push(vk);
        }
        let primary_vk =
            key_name_to_vk(primary).ok_or_else(|| format!("未知主键: {}", primary))?;
        codes.push(primary_vk);

        set_exec_active(true);
        let res = self.backend.send_hotkey_atomic(&codes);
        set_exec_active(false);
        res
    }

    pub fn execute_text(
        &self,
        text: &str,
        expected_hwnd: Option<isize>,
    ) -> Result<usize, String> {
        if is_preempted() {
            return Err(format!("HUMAN_PREEMPT: {}", preempt_reason()));
        }
        check_expected_hwnd_with(self.backend.as_ref(), expected_hwnd)?;

        set_exec_active(true);
        let res = self.backend.send_text_batched(text, expected_hwnd);
        set_exec_active(false);
        res
    }

    /// High-precision monotonic timeline executor (120Hz+ with sub-ms spin tail).
    /// Shares the unified `InputBatchTx` transaction abstraction with `execute_ops`:
    /// any mid-timeline abort (preempt, focus drift, cursor grab, SendInput error)
    /// atomically reverse-releases every button and key pressed during this timeline.
    pub fn execute_timeline(
        &self,
        frames: &[TimelineFrame],
        expected_hwnd: Option<isize>,
        dry_clock: bool,
    ) -> Result<TimelineExecStats, String> {
        if frames.is_empty() {
            return Ok(TimelineExecStats {
                executed_frames: 0,
                actual_duration_ms: 0,
                max_schedule_lag_ms: 0.0,
            });
        }
        if is_preempted() {
            return Err(format!("HUMAN_PREEMPT: {}", preempt_reason()));
        }
        if !dry_clock {
            check_expected_hwnd_with(self.backend.as_ref(), expected_hwnd)?;
        }

        let mut prev_sent: Option<[i32; 2]> = None;
        let mut executed = 0usize;
        let mut max_lag_ms = 0.0f64;

        if !dry_clock {
            set_exec_active(true);
        }
        let start = Instant::now();

        let run_result = (|| -> Result<(), String> {
            let mut tx = InputBatchTx::new(self);
            for frame in frames {
                let target = Duration::from_millis(frame.t_ms);
                // Hybrid sleep + spin tail with 4ms preempt polling granularity
                loop {
                    if is_preempted() {
                        return Err(format!("HUMAN_PREEMPT: {}", preempt_reason()));
                    }
                    let elapsed = start.elapsed();
                    if elapsed >= target {
                        let lag = (elapsed - target).as_secs_f64() * 1000.0;
                        if lag > max_lag_ms {
                            max_lag_ms = lag;
                        }
                        break;
                    }
                    let rem = target - elapsed;
                    if rem > Duration::from_millis(5) {
                        std::thread::sleep(Duration::from_millis(3));
                    } else if rem > Duration::from_millis(2) {
                        std::thread::sleep(Duration::from_millis(1));
                    } else {
                        std::hint::spin_loop();
                    }
                }

                if dry_clock {
                    executed += 1;
                    continue;
                }

                check_expected_hwnd_with(self.backend.as_ref(), expected_hwnd)?;

                match frame.op.as_str() {
                    "mouse_move" => {
                        let x = frame.x.ok_or("timeline mouse_move 缺少 x")?;
                        let y = frame.y.ok_or("timeline mouse_move 缺少 y")?;
                        if let Some([px, py]) = prev_sent {
                            if let Some(cur) = self.backend.cursor_pos() {
                                let d2 = (cur.x - px).pow(2) + (cur.y - py).pow(2);
                                if d2 > 28 * 28 {
                                    return Err(
                                        "CURSOR_DRIFT_ABORT: 光标被外部移动，时间轴已中止".into()
                                    );
                                }
                            }
                        }
                        if prev_sent != Some([x, y]) {
                            self.backend.send_mouse_move_abs(x, y)?;
                            prev_sent = Some([x, y]);
                        }
                    }
                    "mouse_down" => {
                        let btn = frame.button.as_deref().unwrap_or("left");
                        tx.press_button(btn)?;
                    }
                    "mouse_up" => {
                        let btn = frame.button.as_deref().unwrap_or("left");
                        tx.release_button(btn)?;
                    }
                    "mouse_wheel" => {
                        self.backend
                            .send_mouse_wheel(frame.dx.unwrap_or(0), frame.dy.unwrap_or(0))?;
                    }
                    "key_down" => {
                        let k = frame.key.as_deref().ok_or("timeline key_down 缺少 key")?;
                        tx.press_key(k, false)?;
                    }
                    "key_up" => {
                        let k = frame.key.as_deref().ok_or("timeline key_up 缺少 key")?;
                        tx.release_key(k, false)?;
                    }
                    "key_tap" => {
                        let k = frame.key.as_deref().ok_or("timeline key_tap 缺少 key")?;
                        let vk = key_name_to_vk(k).ok_or_else(|| format!("未知键名: {}", k))?;
                        self.backend.send_key_tap(vk)?;
                    }
                    "key_unicode" => {
                        let s = frame.ch.as_deref().ok_or("timeline key_unicode 缺少 ch")?;
                        self.backend.send_unicode_str(s)?;
                    }
                    other => return Err(format!("不支持的时间轴帧原语: {}", other)),
                }
                executed += 1;
            }
            tx.commit();
            Ok(())
        })();

        set_exec_active(false);
        run_result?;

        Ok(TimelineExecStats {
            executed_frames: executed,
            actual_duration_ms: start.elapsed().as_millis() as u64,
            max_schedule_lag_ms: (max_lag_ms * 100.0).round() / 100.0,
        })
    }
}

fn check_expected_hwnd_with(
    backend: &dyn InputBackend,
    expected_hwnd: Option<isize>,
) -> Result<(), String> {
    if let Some(exp) = expected_hwnd {
        let fg = backend.foreground_hwnd();
        if fg != exp {
            let _ = hwnd_from_isize(exp);
            return Err(format!(
                "foreground_mismatch: 前台窗口已变化（期望 {}，当前 {}），已中止输入",
                exp, fg
            ));
        }
    }
    Ok(())
}

fn is_extended_vk(vk: u16) -> bool {
    matches!(
        vk,
        0x21..=0x28 | 0x2C | 0x2D | 0x2E | 0x5B | 0x5C | 0x5D | 0x6F | 0x90
    )
}

fn make_vk_input(vk: u16, key_up: bool) -> INPUT {
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if is_extended_vk(vk) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if key_up {
        flags |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: active_extra_info(),
            },
        },
    }
}

fn make_unicode_input(scan: u16, key_up: bool) -> INPUT {
    let mut flags = KEYEVENTF_UNICODE;
    if key_up {
        flags |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: active_extra_info(),
            },
        },
    }
}

/// Commit-After-SendInput atomic delivery with immediate reverse-release rollback on partial injection!
fn send_inputs_atomic_with_rollback(events: &[INPUT]) -> Result<usize, String> {
    if events.is_empty() {
        return Ok(0);
    }
    let sent = unsafe { SendInput(events, size_of::<INPUT>() as i32) } as usize;
    if sent == events.len() {
        return Ok(sent);
    }
    // Reverse-release any keys already pressed in the partial batch (V04-02c fix)
    let mut rollback: Vec<INPUT> = Vec::new();
    for ev in events[..sent].iter().rev() {
        if ev.r#type == INPUT_KEYBOARD {
            let ki = unsafe { ev.Anonymous.ki };
            if (ki.dwFlags & KEYEVENTF_KEYUP) == KEYBD_EVENT_FLAGS(0) {
                rollback.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            dwFlags: ki.dwFlags | KEYEVENTF_KEYUP,
                            ..ki
                        },
                    },
                });
            }
        }
    }
    if !rollback.is_empty() {
        unsafe {
            let _ = SendInput(&rollback, size_of::<INPUT>() as i32);
        }
    }
    Err(format!(
        "Windows 未完整接受输入（送入 {}/{}，已逆序回滚），请检查目标窗口权限等级 (UIPI)",
        sent,
        events.len()
    ))
}

fn send_vk_event(vk: u16, press: bool) -> Result<(), String> {
    let ev = [make_vk_input(vk, !press)];
    let sent = unsafe { SendInput(&ev, size_of::<INPUT>() as i32) };
    if sent != 1 {
        return Err(format!("Windows 拒绝按键事件 vk=0x{:02X}", vk));
    }
    Ok(())
}

pub fn send_mouse_move_abs(x: i32, y: i32) -> Result<(), String> {
    let vs = virtual_screen_rect();
    let dx = (((x - vs.x) as f64 + 0.5) * 65536.0 / (vs.w.max(1) as f64))
        .clamp(0.0, 65535.0) as i32;
    let dy = (((y - vs.y) as f64 + 0.5) * 65536.0 / (vs.h.max(1) as f64))
        .clamp(0.0, 65535.0) as i32;
    record_self_cursor(x, y);
    let ev = [INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: 0,
                dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                time: 0,
                dwExtraInfo: active_extra_info(),
            },
        },
    }];
    let sent = unsafe { SendInput(&ev, size_of::<INPUT>() as i32) };
    if sent != 1 {
        let desk = thread_desktop_name();
        if !desk.is_empty() && !desk.eq_ignore_ascii_case("Default") {
            return Err(format!(
                "Windows 拒绝鼠标绝对移动：当前进程位于隔离桌面 ({}) 而非交互桌面 Default",
                desk
            ));
        }
        return Err("Windows 拒绝鼠标绝对移动（请检查是否锁屏或目标窗口权限高于当前进程）".into());
    }
    Ok(())
}

pub fn send_mouse_button(button: &str, press: bool) -> Result<(), String> {
    let (flags, data): (MOUSE_EVENT_FLAGS, u32) = match button.to_lowercase().as_str() {
        "left" | "l" => (
            if press {
                MOUSEEVENTF_LEFTDOWN
            } else {
                MOUSEEVENTF_LEFTUP
            },
            0,
        ),
        "right" | "r" => (
            if press {
                MOUSEEVENTF_RIGHTDOWN
            } else {
                MOUSEEVENTF_RIGHTUP
            },
            0,
        ),
        "middle" | "m" => (
            if press {
                MOUSEEVENTF_MIDDLEDOWN
            } else {
                MOUSEEVENTF_MIDDLEUP
            },
            0,
        ),
        "x1" => (
            if press {
                MOUSEEVENTF_XDOWN
            } else {
                MOUSEEVENTF_XUP
            },
            1,
        ),
        "x2" => (
            if press {
                MOUSEEVENTF_XDOWN
            } else {
                MOUSEEVENTF_XUP
            },
            2,
        ),
        other => return Err(format!("不支持的鼠标按键: {}", other)),
    };
    let ev = [INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: data,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: active_extra_info(),
            },
        },
    }];
    let sent = unsafe { SendInput(&ev, size_of::<INPUT>() as i32) };
    if sent != 1 {
        return Err(format!("Windows 拒绝鼠标 {} 事件", button));
    }
    Ok(())
}

pub fn send_mouse_wheel(dx: i32, dy: i32) -> Result<(), String> {
    let mut events = Vec::new();
    if dy != 0 {
        events.push(INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: dy as u32,
                    dwFlags: MOUSEEVENTF_WHEEL,
                    time: 0,
                    dwExtraInfo: active_extra_info(),
                },
            },
        });
    }
    if dx != 0 {
        events.push(INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: dx as u32,
                    dwFlags: MOUSEEVENTF_HWHEEL,
                    time: 0,
                    dwExtraInfo: active_extra_info(),
                },
            },
        });
    }
    if events.is_empty() {
        return Ok(());
    }
    let sent = unsafe { SendInput(&events, size_of::<INPUT>() as i32) } as usize;
    if sent != events.len() {
        return Err("Windows 拒绝滚轮输入".into());
    }
    Ok(())
}

pub fn key_name_to_vk(name: &str) -> Option<u16> {
    let lower = name.trim().to_lowercase();
    if lower.len() == 1 {
        let b = lower.as_bytes()[0];
        if b.is_ascii_lowercase() {
            return Some((b - b'a' + 0x41) as u16);
        }
        if b.is_ascii_digit() {
            return Some(b as u16);
        }
    }
    match lower.as_str() {
        "ctrl" | "control" | "control_l" | "control_r" => Some(0x11),
        "shift" | "shift_l" | "shift_r" => Some(0x10),
        "alt" | "alt_l" | "alt_r" => Some(0x12),
        "backspace" => Some(0x08),
        "tab" => Some(0x09),
        "enter" | "return" => Some(0x0D),
        "pause" => Some(0x13),
        "capslock" => Some(0x14),
        "esc" | "escape" => Some(0x1B),
        "space" => Some(0x20),
        "pageup" | "pgup" => Some(0x21),
        "pagedown" | "pgdn" => Some(0x22),
        "end" => Some(0x23),
        "home" => Some(0x24),
        "left" => Some(0x25),
        "up" => Some(0x26),
        "right" => Some(0x27),
        "down" => Some(0x28),
        "printscreen" => Some(0x2C),
        "insert" | "ins" => Some(0x2D),
        "delete" | "del" => Some(0x2E),
        "menu" => Some(0x5D),
        "numlock" => Some(0x90),
        "scrolllock" => Some(0x91),
        "plus" => Some(0x6B),
        "minus" | "-" => Some(0xBD),
        "equal" | "=" => Some(0xBB),
        "comma" | "," => Some(0xBC),
        "period" | "." => Some(0xBE),
        "slash" | "/" => Some(0xBF),
        ";" => Some(0xBA),
        "[" => Some(0xDB),
        "]" => Some(0xDD),
        "\\" => Some(0xDC),
        s if s.starts_with("numpad") || s.starts_with("kp_") => {
            let d = s.trim_start_matches("numpad").trim_start_matches("kp_");
            d.parse::<u16>().ok().filter(|&n| n <= 9).map(|n| 0x60 + n)
        }
        s if s.starts_with('f') && s.len() <= 3 => {
            s[1..].parse::<u16>().ok().filter(|&n| (1..=24).contains(&n)).map(|n| 0x6F + n)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::safety_hook::clear_preempt;
    use std::sync::atomic::{AtomicIsize, Ordering};

    struct MockBackend {
        fg_hwnd: AtomicIsize,
        change_fg_on_mouse_down_to: AtomicIsize,
        fail_mouse_up_for: Mutex<HashSet<String>>,
        events: Mutex<Vec<String>>,
        os_buttons: Mutex<HashSet<String>>,
        os_vks: Mutex<HashSet<u16>>,
    }

    impl MockBackend {
        fn new(initial_fg: isize) -> Self {
            Self {
                fg_hwnd: AtomicIsize::new(initial_fg),
                change_fg_on_mouse_down_to: AtomicIsize::new(0),
                fail_mouse_up_for: Mutex::new(HashSet::new()),
                events: Mutex::new(Vec::new()),
                os_buttons: Mutex::new(HashSet::new()),
                os_vks: Mutex::new(HashSet::new()),
            }
        }
    }

    impl InputBackend for MockBackend {
        fn send_mouse_move_abs(&self, x: i32, y: i32) -> Result<(), String> {
            self.events.lock().unwrap().push(format!("move:{},{}", x, y));
            Ok(())
        }
        fn send_mouse_button(&self, button: &str, press: bool) -> Result<(), String> {
            let norm = button.to_lowercase();
            if !press && self.fail_mouse_up_for.lock().unwrap().contains(&norm) {
                return Err(format!("mock_uipi_reject_up:{}", norm));
            }
            self.events.lock().unwrap().push(format!(
                "{}:{}",
                if press { "mdown" } else { "mup" },
                norm
            ));
            if press {
                self.os_buttons.lock().unwrap().insert(norm);
                let next_fg = self.change_fg_on_mouse_down_to.load(Ordering::SeqCst);
                if next_fg != 0 {
                    self.fg_hwnd.store(next_fg, Ordering::SeqCst);
                }
            } else {
                self.os_buttons.lock().unwrap().remove(&norm);
            }
            Ok(())
        }
        fn send_mouse_wheel(&self, _dx: i32, _dy: i32) -> Result<(), String> {
            Ok(())
        }
        fn send_vk_event(&self, vk: u16, press: bool) -> Result<(), String> {
            self.events.lock().unwrap().push(format!(
                "{}:0x{:02X}",
                if press { "kdown" } else { "kup" },
                vk
            ));
            if press {
                self.os_vks.lock().unwrap().insert(vk);
            } else {
                self.os_vks.lock().unwrap().remove(&vk);
            }
            Ok(())
        }
        fn send_key_tap(&self, vk: u16) -> Result<(), String> {
            self.events.lock().unwrap().push(format!("ktap:0x{:02X}", vk));
            Ok(())
        }
        fn send_unicode_str(&self, _s: &str) -> Result<(), String> {
            Ok(())
        }
        fn send_hotkey_atomic(&self, codes: &[u16]) -> Result<usize, String> {
            Ok(codes.len() * 2)
        }
        fn send_text_batched(
            &self,
            text: &str,
            _expected_hwnd: Option<isize>,
        ) -> Result<usize, String> {
            Ok(text.len() * 2)
        }
        fn foreground_hwnd(&self) -> isize {
            self.fg_hwnd.load(Ordering::SeqCst)
        }
        fn cursor_pos(&self) -> Option<PointI> {
            Some(PointI { x: 100, y: 100 })
        }
    }

    fn temp_journal(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "agy-cua-test-{}-{}-{}.json",
            name,
            std::process::id(),
            unix_now_ms()
        ));
        let _ = fs::remove_file(&p);
        p
    }

    #[test]
    fn execute_ops_mid_batch_foreground_mismatch_rolls_back_mouse_down_and_key_down() {
        let _g = crate::safety_hook::TEST_GUARD.lock().unwrap();
        clear_preempt();
        let backend = Arc::new(MockBackend::new(1001));
        // Simulate clicking a button that switches foreground to a popup dialog on mouse_down!
        backend.change_fg_on_mouse_down_to.store(2002, Ordering::SeqCst);
        let journal = temp_journal("ops-rollback");
        let engine = InputEngine::with_backend_and_journal(90, backend.clone(), journal.clone());

        let ops = vec![
            InputOp { op: "key_down".into(), button: None, key: Some("ctrl".into()), x: None, y: None, dx: None, dy: None },
            InputOp { op: "mouse_move".into(), button: None, key: None, x: Some(150), y: Some(150), dx: None, dy: None },
            InputOp { op: "mouse_down".into(), button: Some("left".into()), key: None, x: None, y: None, dx: None, dy: None },
            InputOp { op: "mouse_up".into(), button: Some("left".into()), key: None, x: None, y: None, dx: None, dy: None },
        ];

        let err = engine.execute_ops(&ops, Some(1001)).unwrap_err();
        assert!(err.contains("foreground_mismatch"), "got: {}", err);

        // Unified InputBatchTx MUST have reverse-released left mouse AND ctrl!
        assert!(backend.os_buttons.lock().unwrap().is_empty(), "OS left button stuck!");
        assert!(backend.os_vks.lock().unwrap().is_empty(), "OS ctrl key stuck!");
        let mirror = engine.mirror_status();
        assert!(mirror.held_buttons.is_empty());
        assert!(mirror.held_modifiers.is_empty());
        assert!(!journal.exists(), "Journal must be cleared after full rollback");

        let evs = backend.events.lock().unwrap().clone();
        assert_eq!(evs, vec!["kdown:0x11", "move:150,150", "mdown:left", "mup:left", "kup:0x11"]);
    }

    #[test]
    fn hold_journal_persists_across_simulated_crash_and_new_engine_recovers_and_clears() {
        let _g = crate::safety_hook::TEST_GUARD.lock().unwrap();
        clear_preempt();
        let backend = Arc::new(MockBackend::new(1001));
        let journal = temp_journal("crash-recover");

        // Instance 1 presses left mouse + holds ctrl, then "crashes" (dropped without emergency_release)
        {
            let engine1 = InputEngine::with_backend_and_journal(90, backend.clone(), journal.clone());
            let ops = vec![
                InputOp { op: "mouse_down".into(), button: Some("left".into()), key: None, x: None, y: None, dx: None, dy: None },
                InputOp { op: "key_down".into(), button: None, key: Some("ctrl".into()), x: None, y: None, dx: None, dy: None },
            ];
            engine1.execute_ops(&ops, Some(1001)).unwrap();
            assert!(journal.exists(), "hold-journal must be persisted on disk");
            let raw = fs::read_to_string(&journal).unwrap();
            let rec: HoldJournalRecord = serde_json::from_str(&raw).unwrap();
            assert_eq!(rec.held_buttons, vec!["left"]);
            assert_eq!(rec.held_modifiers, vec!["ctrl"]);
        }

        // OS still has left + ctrl stuck down after instance 1 crashed
        assert!(backend.os_buttons.lock().unwrap().contains("left"));
        assert!(backend.os_vks.lock().unwrap().contains(&0x11));

        // Instance 2 starts up -> reads journal -> releases residual OS holds -> clears journal!
        let engine2 = InputEngine::with_backend_and_journal(90, backend.clone(), journal.clone());
        let summary = engine2.recover_from_journal();
        assert_eq!(summary.recovered_buttons, 1);
        assert_eq!(summary.recovered_modifiers, 1);
        assert_eq!(summary.released, 2);
        assert!(summary.all_released);
        assert!(backend.os_buttons.lock().unwrap().is_empty());
        assert!(backend.os_vks.lock().unwrap().is_empty());
        assert!(!journal.exists(), "Journal must be deleted once all holds are released");
    }

    #[test]
    fn partial_emergency_release_retains_unreleased_ownership_in_memory_and_journal() {
        let _g = crate::safety_hook::TEST_GUARD.lock().unwrap();
        clear_preempt();
        let backend = Arc::new(MockBackend::new(1001));
        let journal = temp_journal("partial-release");
        let engine = InputEngine::with_backend_and_journal(90, backend.clone(), journal.clone());

        let ops = vec![
            InputOp { op: "mouse_down".into(), button: Some("left".into()), key: None, x: None, y: None, dx: None, dy: None },
            InputOp { op: "key_down".into(), button: None, key: Some("ctrl".into()), x: None, y: None, dx: None, dy: None },
        ];
        engine.execute_ops(&ops, Some(1001)).unwrap();

        // Simulate UIPI rejecting mouse_up("left") while allowing key_up("ctrl")
        backend.fail_mouse_up_for.lock().unwrap().insert("left".into());
        let r1 = engine.emergency_release_all_receipt();
        assert!(!r1.all_released);
        assert_eq!(r1.released, 1);
        assert_eq!(r1.remaining_buttons, vec!["left"]);
        assert!(r1.remaining_modifiers.is_empty());
        assert!(journal.exists(), "Journal must retain unreleased left button!");

        // Once UIPI clears, retry releases remaining left button and deletes journal
        backend.fail_mouse_up_for.lock().unwrap().clear();
        let r2 = engine.emergency_release_all_receipt();
        assert!(r2.all_released);
        assert_eq!(r2.released, 1);
        assert!(r2.remaining_buttons.is_empty());
        assert!(!journal.exists());
    }
}
