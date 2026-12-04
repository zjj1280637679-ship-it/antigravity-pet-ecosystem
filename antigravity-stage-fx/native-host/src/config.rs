//! Stage FX configuration, atomic settings.json persistence, full-body chasing kinematics,
//! Yield Dynamic Island state machine, status snapshots, and 60Hz WebView2 stage frame builder.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Value};

use crate::hooks::{HookEvent, MouseKind};

/// Default signed `dwExtraInfo` tag (ASCII "AGYCUA01") recognized for trusted automated input.
/// Stored as canonical hex string so JSON/JS consumers preserve full 64-bit precision.
#[cfg_attr(not(test), allow(dead_code))]
pub const DEFAULT_ALLOWED_INJECTED_TAG: usize = 0x4147_5943_5541_3031;
pub const DEFAULT_ALLOWED_INJECTED_TAG_HEX: &str = "0x4147594355413031";
pub const MAX_VOLATILE_OVERLAYS: usize = 64;
const MI_WP_SIGNATURE_32: u32 = 0xFF51_5700;

/// Pure decision outcome returned by `StageState::handle_hook_event` so hook dispatching
/// stays decoupled from Win32 window/cursor side effects and fully unit-testable.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct HookReaction {
    pub wake_render: bool,
    pub need_restore_cursor: bool,
}

/// Parses a configurable `dwExtraInfo` tag from canonical hex (`"0x..."`), decimal integer,
/// or 1..=8-byte ASCII signature (e.g. `"AGYCUA01"` -> `0x4147594355413031`).
pub fn parse_extra_info_tag(raw: &str) -> Option<usize> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        return u64::from_str_radix(hex, 16)
            .ok()
            .filter(|&v| v != 0)
            .map(|v| v as usize);
    }
    if trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return trimmed
            .parse::<u64>()
            .ok()
            .filter(|&v| v != 0)
            .map(|v| v as usize);
    }
    let bytes = trimmed.as_bytes();
    if !bytes.is_empty() && bytes.len() <= 8 && bytes.iter().all(|b| b.is_ascii_graphic()) {
        let mut acc: u64 = 0;
        for &b in bytes {
            acc = (acc << 8) | (b as u64);
        }
        return (acc != 0).then_some(acc as usize);
    }
    None
}

pub fn format_extra_info_hex(tag: usize) -> String {
    format!("0x{:x}", tag)
}

#[derive(Debug, Clone)]
pub struct VolatileOverlay {
    pub lease_id: String,
    pub owner: String,
    pub patch: serde_json::Map<String, Value>,
    pub expires_at_sec: f64,
    pub updated_at_sec: f64,
}

#[derive(Debug, Clone)]
pub struct StageConfig {
    pub enabled: bool,
    pub watch_mode: String,             // injected_only | all_inputs | api_only
    pub injected_source_filter: String, // signed_or_api | mouse_gated_injected | any_injected
    pub allowed_injected_tags: Vec<String>,
    pub ai_only_auto_hide: bool,        // SFX-INV-11
    pub ai_idle_hide_ms: i32,          // 400..=10000
    pub skin: String,                  // sprite-hero | arthropod | glyph-blueprint | fantasy-actor | stylized-craft | minimal-reticle | custom
    pub variants: BTreeMap<String, String>,
    pub follow_mode: String,           // chase_target | reticle_only
    pub cursor_mode: String,           // native | fx_pointer | hidden
    pub cursor_skin: String,           // prism_blade | star_wand | neon_paw | reticle_dot
    pub actor_scale: f64,              // 0.65..=1.50
    pub standoff_dx: i32,              // 48..=120 logical px
    pub standoff_side_policy: String,  // auto_window_fit | prefer_right | prefer_left | auto_screen_fit
    pub typing_pointer_policy: String, // auto_dim | keep_visible | hide_during_typing
    pub actor_fx_policy: String,       // auto | character_only | stage_enhanced
    pub typing_idle_hide_ms: i32,      // 400..=5000
    pub yield_mode: String,            // island_retry | immediate_cancel
    pub yield_quiet_wait_ms: i32,      // 800..=10000
    pub yield_max_retries: i32,        // 1..=5
    pub show_actor: bool,
    pub show_beam_to_target: bool,
    pub show_cursor_trail: bool,
    pub show_click_ripples: bool,
    pub show_edge_aura: bool,
    pub show_key_sparks: bool,
    pub show_status_pill: bool,
    pub show_ai_badge: bool,
    pub subscribe_cua_telemetry: bool,
    pub exclude_from_capture: bool,
    pub opacity: f64,                  // 0.15..=1.0
    pub custom_sprite_path: String,
    pub custom_atlas_path: String,
    pub custom_atlas_cols: i32,        // 1..=32
    pub custom_atlas_rows: i32,        // 1..=32
}

impl Default for StageConfig {
    fn default() -> Self {
        let mut variants = BTreeMap::new();
        variants.insert("sprite-hero".to_string(), "gemini-neon".to_string());
        variants.insert("arthropod".to_string(), "prism".to_string());
        variants.insert("glyph-blueprint".to_string(), "whale".to_string());
        variants.insert("fantasy-actor".to_string(), "odm".to_string());
        variants.insert("stylized-craft".to_string(), "ink".to_string());
        Self {
            enabled: true,
            watch_mode: "injected_only".to_string(),
            injected_source_filter: "signed_or_api".to_string(),
            allowed_injected_tags: vec![DEFAULT_ALLOWED_INJECTED_TAG_HEX.to_string()],
            ai_only_auto_hide: true,
            ai_idle_hide_ms: 1800,
            skin: "sprite-hero".to_string(),
            variants,
            follow_mode: "chase_target".to_string(),
            cursor_mode: "native".to_string(),
            cursor_skin: "prism_blade".to_string(),
            actor_scale: 1.0,
            standoff_dx: 74,
            standoff_side_policy: "auto_window_fit".to_string(),
            typing_pointer_policy: "auto_dim".to_string(),
            actor_fx_policy: "auto".to_string(),
            typing_idle_hide_ms: 1050,
            yield_mode: "island_retry".to_string(),
            yield_quiet_wait_ms: 3500,
            yield_max_retries: 3,
            show_actor: true,
            show_beam_to_target: true,
            show_cursor_trail: true,
            show_click_ripples: true,
            show_edge_aura: true,
            show_key_sparks: true,
            show_status_pill: false,
            show_ai_badge: true,
            subscribe_cua_telemetry: true,
            exclude_from_capture: true,
            opacity: 0.96,
            custom_sprite_path: String::new(),
            custom_atlas_path: String::new(),
            custom_atlas_cols: 8,
            custom_atlas_rows: 11,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageConfigView {
    pub enabled: bool,
    pub skin: String,
    pub variant: String,
    pub variants: BTreeMap<String, String>,
    pub watch_mode: String,
    pub injected_source_filter: String,
    pub allowed_injected_tags: Vec<String>,
    pub ai_only_auto_hide: bool,
    pub ai_idle_hide_ms: i32,
    pub follow_mode: String,
    pub cursor_mode: String,
    pub cursor_skin: String,
    pub actor_scale: f64,
    pub standoff_dx: i32,
    pub standoff_side_policy: String,
    pub typing_pointer_policy: String,
    pub actor_fx_policy: String,
    pub typing_idle_hide_ms: i32,
    pub yield_mode: String,
    pub yield_quiet_wait_ms: i32,
    pub yield_max_retries: i32,
    pub show_actor: bool,
    pub show_beam_to_target: bool,
    pub show_cursor_trail: bool,
    pub show_click_ripples: bool,
    pub show_edge_aura: bool,
    pub show_key_sparks: bool,
    pub show_status_pill: bool,
    pub show_ai_badge: bool,
    pub subscribe_cua_telemetry: bool,
    pub exclude_from_capture: bool,
    pub opacity: f64,
    pub custom_sprite_path: String,
    pub custom_atlas_path: String,
    pub custom_atlas_cols: i32,
    pub custom_atlas_rows: i32,
}

impl StageConfig {
    pub fn active_variant(&self, skin_id: &str) -> String {
        let trimmed = skin_id.trim();
        if trimmed.is_empty()
            || trimmed.eq_ignore_ascii_case("minimal-reticle")
            || trimmed.eq_ignore_ascii_case("custom")
        {
            return String::new();
        }
        let lower = trimmed.to_ascii_lowercase();
        for (k, v) in &self.variants {
            if k.eq_ignore_ascii_case(&lower) && !v.trim().is_empty() {
                let nv = normalize_variant_for_skin(&lower, v);
                if is_valid_variant_for_skin(&lower, &nv) {
                    return nv;
                }
            }
        }
        default_variant_for_skin(&lower).to_string()
    }

    pub fn set_variant(&mut self, skin_id: &str, variant: &str) {
        let (canon_skin, _) = normalize_skin_alias(skin_id);
        let norm_var = normalize_variant_for_skin(&canon_skin, variant);
        if norm_var.is_empty() || !is_valid_variant_for_skin(&canon_skin, &norm_var) {
            return;
        }
        let existing = self
            .variants
            .keys()
            .find(|k| k.eq_ignore_ascii_case(&canon_skin))
            .cloned();
        if let Some(k) = existing {
            self.variants.insert(k, norm_var);
        } else {
            self.variants.insert(canon_skin, norm_var);
        }
    }

    pub fn atlas_exists(&self) -> bool {
        let p = self.custom_atlas_path.trim();
        !p.is_empty() && crate::win32_ops::validate_custom_image_path(p).is_ok()
    }

    pub fn custom_sprite_exists(&self) -> bool {
        let p = self.custom_sprite_path.trim();
        !p.is_empty() && crate::win32_ops::validate_custom_image_path(p).is_ok()
    }

    pub fn sprite_pack_loaded(&self, plugin_root: &Path) -> bool {
        match self.skin.as_str() {
            "sprite-hero" | "arthropod" | "glyph-blueprint" | "fantasy-actor"
            | "stylized-craft" | "minimal-reticle" => {
                // Built-in 5 Art Classes + Precision Reticle always load cleanly from self-contained assets.
                let _ = plugin_root;
                true
            }
            "custom" => self.atlas_exists() || self.custom_sprite_exists(),
            _ => self.custom_sprite_exists() || self.atlas_exists(),
        }
    }

    pub fn parsed_allowed_extra_info(&self) -> Vec<usize> {
        self.allowed_injected_tags
            .iter()
            .filter_map(|s| parse_extra_info_tag(s))
            .collect()
    }

    pub fn is_allowed_extra_info(&self, extra_info: usize) -> bool {
        if extra_info == 0 {
            return false;
        }
        self.allowed_injected_tags
            .iter()
            .filter_map(|s| parse_extra_info_tag(s))
            .any(|tag| tag == extra_info)
    }

    pub fn to_view(&self) -> StageConfigView {
        StageConfigView {
            enabled: self.enabled,
            skin: self.skin.clone(),
            variant: self.active_variant(&self.skin),
            variants: self.variants.clone(),
            watch_mode: self.watch_mode.clone(),
            injected_source_filter: self.injected_source_filter.clone(),
            allowed_injected_tags: self.allowed_injected_tags.clone(),
            ai_only_auto_hide: self.ai_only_auto_hide,
            ai_idle_hide_ms: self.ai_idle_hide_ms,
            follow_mode: self.follow_mode.clone(),
            cursor_mode: self.cursor_mode.clone(),
            cursor_skin: self.cursor_skin.clone(),
            actor_scale: round2(self.actor_scale),
            standoff_dx: self.standoff_dx,
            standoff_side_policy: self.standoff_side_policy.clone(),
            typing_pointer_policy: self.typing_pointer_policy.clone(),
            actor_fx_policy: self.actor_fx_policy.clone(),
            typing_idle_hide_ms: self.typing_idle_hide_ms,
            yield_mode: self.yield_mode.clone(),
            yield_quiet_wait_ms: self.yield_quiet_wait_ms,
            yield_max_retries: self.yield_max_retries,
            show_actor: self.show_actor,
            show_beam_to_target: self.show_beam_to_target,
            show_cursor_trail: self.show_cursor_trail,
            show_click_ripples: self.show_click_ripples,
            show_edge_aura: self.show_edge_aura,
            show_key_sparks: self.show_key_sparks,
            show_status_pill: self.show_status_pill,
            show_ai_badge: self.show_ai_badge,
            subscribe_cua_telemetry: self.subscribe_cua_telemetry,
            exclude_from_capture: self.exclude_from_capture,
            opacity: round2(self.opacity),
            custom_sprite_path: self.custom_sprite_path.clone(),
            custom_atlas_path: self.custom_atlas_path.clone(),
            custom_atlas_cols: self.custom_atlas_cols,
            custom_atlas_rows: self.custom_atlas_rows,
        }
    }
}

pub fn default_variant_for_skin(skin_id: &str) -> &'static str {
    match skin_id.to_ascii_lowercase().as_str() {
        "sprite-hero" => "gemini-neon",
        "arthropod" => "prism",
        "glyph-blueprint" => "whale",
        "fantasy-actor" => "odm",
        "stylized-craft" => "ink",
        _ => "",
    }
}

pub fn normalize_variant_for_skin(skin_id: &str, raw_variant: &str) -> String {
    let lower = raw_variant.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return String::new();
    }
    match (skin_id.to_ascii_lowercase().as_str(), lower.as_str()) {
        ("sprite-hero", "neon") => "gemini-neon".to_string(),
        ("sprite-hero", "ironclad-warrior") => "warrior".to_string(),
        ("fantasy-actor", "gemini") => "gemini-star".to_string(),
        ("fantasy-actor", "cyber-cat") => "cat".to_string(),
        ("fantasy-actor", "prism-spirit") => "angel".to_string(),
        _ => lower,
    }
}

pub fn is_valid_variant_for_skin(skin_id: &str, variant: &str) -> bool {
    match skin_id.to_ascii_lowercase().as_str() {
        "sprite-hero" => matches!(
            variant,
            "gemini-neon" | "blackcat" | "gemini-classic" | "warrior"
        ),
        "arthropod" => matches!(
            variant,
            "prism" | "carbon" | "centipede" | "walknet" | "limbo"
        ),
        "glyph-blueprint" => matches!(variant, "whale" | "braille-cat" | "blueprint-line"),
        "fantasy-actor" => matches!(variant, "odm" | "angel" | "cat" | "skeleton" | "gemini-star"),
        "stylized-craft" => matches!(variant, "ink" | "pixel" | "poly3d" | "hologram" | "origami"),
        _ => false,
    }
}

/// Normalizes canonical 5 Art Classes and all legacy skin aliases into the unified class + variant model.
pub fn normalize_skin_alias(raw: &str) -> (String, Option<String>) {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return ("sprite-hero".to_string(), None);
    }
    match lower.as_str() {
        "sprite-hero" | "arthropod" | "glyph-blueprint" | "fantasy-actor" | "stylized-craft"
        | "minimal-reticle" | "custom" => (lower, None),
        "gemini-neon" => ("sprite-hero".to_string(), Some("gemini-neon".to_string())),
        "gemini-blackcat" => ("sprite-hero".to_string(), Some("blackcat".to_string())),
        "gemini-classic" => ("sprite-hero".to_string(), Some("gemini-classic".to_string())),
        "warrior" | "ironclad-warrior" => ("sprite-hero".to_string(), Some("warrior".to_string())),
        "spider" => ("arthropod".to_string(), Some("prism".to_string())),
        "whale" => ("glyph-blueprint".to_string(), Some("whale".to_string())),
        "braille-cat" => ("glyph-blueprint".to_string(), Some("braille-cat".to_string())),
        "blueprint-line" => (
            "glyph-blueprint".to_string(),
            Some("blueprint-line".to_string()),
        ),
        "odm" => ("fantasy-actor".to_string(), Some("odm".to_string())),
        "angel" | "prism-spirit" => ("fantasy-actor".to_string(), Some("angel".to_string())),
        "cat" | "cyber-cat" => ("fantasy-actor".to_string(), Some("cat".to_string())),
        "skeleton" => ("fantasy-actor".to_string(), Some("skeleton".to_string())),
        "gemini" | "gemini-star" => ("fantasy-actor".to_string(), Some("gemini-star".to_string())),
        "ink" => ("stylized-craft".to_string(), Some("ink".to_string())),
        "pixel" => ("stylized-craft".to_string(), Some("pixel".to_string())),
        "poly3d" => ("stylized-craft".to_string(), Some("poly3d".to_string())),
        "hologram" => ("stylized-craft".to_string(), Some("hologram".to_string())),
        "origami" => ("stylized-craft".to_string(), Some("origami".to_string())),
        _ => (lower, None),
    }
}

pub fn skin_badge(skin: &str, variant: &str) -> &'static str {
    match (skin, variant) {
        ("sprite-hero", "blackcat") => "Neon Blackcat",
        ("sprite-hero", "gemini-classic") => "Gemini Classic",
        ("sprite-hero", "warrior") => "Ironclad Warrior",
        ("sprite-hero", _) => "Gemini Neon",
        ("arthropod", "carbon") => "Carbon Spider",
        ("arthropod", "centipede") => "Cyber Centipede",
        ("arthropod", "walknet") => "Walknet Beetle",
        ("arthropod", "limbo") => "Limbo Harvestman",
        ("arthropod", _) => "Prism Spider",
        ("glyph-blueprint", "braille-cat") => "Braille Cat",
        ("glyph-blueprint", "blueprint-line") => "Blueprint Line",
        ("glyph-blueprint", _) => "ASCII Whale",
        ("fantasy-actor", "angel") => "Seraph Angel",
        ("fantasy-actor", "cat") => "Cyber Tabby",
        ("fantasy-actor", "skeleton") => "Ghost Wraith",
        ("fantasy-actor", "gemini-star") => "Gemini Star",
        ("fantasy-actor", _) => "ODM Scout",
        ("stylized-craft", "pixel") => "8-Bit Pixel",
        ("stylized-craft", "poly3d") => "Poly3D Drone",
        ("stylized-craft", "hologram") => "Prism Hologram",
        ("stylized-craft", "origami") => "Origami 12fps",
        ("stylized-craft", _) => "Ink Silhouette",
        ("minimal-reticle", _) => "Precision Reticle",
        ("custom", _) => "Custom Avatar",
        _ => "Stage FX",
    }
}

#[derive(Debug, Clone)]
pub struct TrailSample {
    pub x: f64,
    pub y: f64,
    pub time_sec: f64,
    pub speed: f64,
}

#[derive(Debug, Clone)]
pub struct RippleFx {
    pub id: u64,
    pub x: f64,
    pub y: f64,
    pub style: String,
    pub delta: f64,
    pub start_sec: f64,
    pub duration_sec: f64,
    pub color: &'static str,
}

#[derive(Debug, Clone)]
pub struct ActorGhost {
    pub x: f64,
    pub y: f64,
    pub facing: i32,
    pub time_sec: f64,
}

#[derive(Debug, Clone)]
pub struct HandoffState {
    pub handoff_id: String,
    pub from_anchor: (f64, f64),
    pub return_anchor: Option<(f64, f64)>,
    pub duration_ms: i32,
    pub enter_fx: String,
    pub exit_fx: String,
    pub prepared_at_sec: f64,
    pub lock_until_sec: f64,
    pub fade_duration_sec: f64,
    pub homing_active: bool,
    pub homing_start_sec: f64,
}

#[derive(Debug, Clone)]
pub struct HudFocusLock {
    pub id: u64,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub verb_label: String,
    pub control_type: String,
    pub tier: String,
    pub start_sec: f64,
    pub duration_sec: f64,
}

#[derive(Debug, Clone)]
pub struct HudCompoundGrid {
    pub tiles: Vec<(f64, f64, f64, f64)>,
    pub avoid_rects: Vec<(f64, f64, f64, f64)>,
    pub start_sec: f64,
    pub duration_sec: f64,
}

#[derive(Debug, Clone)]
pub struct HudMotionPlan {
    pub waypoints: Vec<(f64, f64)>,
    pub profile: String,
    pub start_sec: f64,
    pub duration_sec: f64,
}

#[derive(Debug, Clone)]
pub struct HudVerdict {
    pub id: u64,
    pub verdict: String, // matched | mismatched | unknown
    pub rect: Option<(f64, f64, f64, f64)>,
    pub start_sec: f64,
    pub duration_sec: f64,
}

#[derive(Debug, Clone)]
pub struct HudSafetyBanner {
    pub level: String, // armed | preempt | kill_switch
    pub text: String,
    pub all_released: bool,
    pub start_sec: f64,
    pub duration_sec: f64,
}

fn sanitize_short_hud_label(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(max_chars)
        .collect();
    cleaned.trim().to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YieldResult {
    pub ok: bool,
    pub decision: String,
    pub source: String,
    pub attempt: i32,
    pub max_retries: i32,
    pub waited_ms: f64,
}

pub type YieldWaiter = Arc<(Mutex<Option<YieldResult>>, Condvar)>;

pub struct YieldIslandState {
    pub active: bool,
    pub title: String,
    pub attempt: i32,
    pub max_retries: i32,
    pub quiet_wait_sec: f64,
    pub max_total_wait_sec: f64,
    pub opened_at_sec: f64,
    pub last_human_activity_sec: f64,
    pub countdown_deadline_sec: f64,
    pub slide_progress: f64,
    pub waiter: Option<YieldWaiter>,
    pub last_result: Option<YieldResult>,
}

impl Default for YieldIslandState {
    fn default() -> Self {
        Self {
            active: false,
            title: "检测到真人操作 · 已礼让暂停".to_string(),
            attempt: 1,
            max_retries: 3,
            quiet_wait_sec: 3.5,
            max_total_wait_sec: 25.0,
            opened_at_sec: 0.0,
            last_human_activity_sec: 0.0,
            countdown_deadline_sec: 0.0,
            slide_progress: 0.0,
            waiter: None,
            last_result: None,
        }
    }
}

impl YieldIslandState {
    /// Checks whether a physical screen coordinate lies within the top-center Yield Dynamic Island pill.
    pub fn contains_screen_point(
        &self,
        sx: i32,
        sy: i32,
        screen_x: i32,
        screen_y: i32,
        screen_w: i32,
        dpi_scale: f64,
    ) -> bool {
        if !self.active {
            return false;
        }
        let lx = (sx - screen_x) as f64 / dpi_scale.max(1.0);
        let ly = (sy - screen_y) as f64 / dpi_scale.max(1.0);
        let logical_w = screen_w as f64 / dpi_scale.max(1.0);
        let half_w = 325.0; // matches .yield-island max-width: 640px + small hover margin
        let cx = logical_w * 0.5;
        lx >= (cx - half_w) && lx <= (cx + half_w) && ly >= 8.0 && ly <= 108.0
    }

    pub fn begin_prompt(
        &mut self,
        title: String,
        attempt: i32,
        max_retries: i32,
        quiet_wait_ms: i32,
        max_total_wait_ms: i32,
        now_sec: f64,
    ) -> YieldWaiter {
        if let Some(prev) = self.waiter.take() {
            let (lock, cvar) = &*prev;
            if let Ok(mut g) = lock.lock() {
                if g.is_none() {
                    *g = Some(YieldResult {
                        ok: true,
                        decision: "cancel".to_string(),
                        source: "superseded".to_string(),
                        attempt: self.attempt,
                        max_retries: self.max_retries,
                        waited_ms: round1(((now_sec - self.opened_at_sec).max(0.0)) * 1000.0),
                    });
                }
            }
            cvar.notify_all();
        }

        let waiter: YieldWaiter = Arc::new((Mutex::new(None), Condvar::new()));
        self.title = if title.trim().is_empty() {
            "检测到真人操作 · 已礼让暂停".to_string()
        } else {
            title
        };
        self.attempt = attempt.max(1);
        self.max_retries = max_retries.max(1);
        self.quiet_wait_sec = (quiet_wait_ms as f64 / 1000.0).max(0.8);
        self.max_total_wait_sec = (max_total_wait_ms as f64 / 1000.0).max(self.quiet_wait_sec + 1.0);
        self.opened_at_sec = now_sec;
        self.last_human_activity_sec = now_sec;
        self.countdown_deadline_sec = now_sec + self.quiet_wait_sec;
        self.slide_progress = 0.0;
        self.active = true;
        self.last_result = None;
        self.waiter = Some(Arc::clone(&waiter));
        waiter
    }

    pub fn notify_external_human_activity(&mut self, now_sec: f64) {
        if !self.active {
            return;
        }
        if (now_sec - self.opened_at_sec) >= self.max_total_wait_sec {
            self.finish("exhausted", "wall_clock_limit", now_sec);
            return;
        }
        self.last_human_activity_sec = now_sec;
        let max_dead = self.opened_at_sec + self.max_total_wait_sec;
        self.countdown_deadline_sec = (now_sec + self.quiet_wait_sec).min(max_dead);
    }

    pub fn tick(&mut self, now_sec: f64, dt: f64) {
        if !self.active {
            return;
        }
        if (now_sec - self.opened_at_sec) >= self.max_total_wait_sec {
            self.finish("exhausted", "wall_clock_limit", now_sec);
            return;
        }
        if now_sec >= self.countdown_deadline_sec {
            self.finish("auto_retry", "quiet_timeout", now_sec);
            return;
        }
        self.slide_progress = (self.slide_progress + dt * 7.5).min(1.0);
    }

    pub fn resolve(&mut self, decision: &str, source: &str, now_sec: f64) -> bool {
        if !self.active {
            return false;
        }
        self.finish(decision, source, now_sec);
        true
    }

    pub fn finish(&mut self, decision: &str, source: &str, now_sec: f64) {
        if !self.active {
            return;
        }
        self.active = false;
        let waited_ms = round1(((now_sec - self.opened_at_sec).max(0.0)) * 1000.0);
        let res = YieldResult {
            ok: true,
            decision: decision.to_string(),
            source: source.to_string(),
            attempt: self.attempt,
            max_retries: self.max_retries,
            waited_ms,
        };
        self.last_result = Some(res.clone());
        if let Some(waiter) = self.waiter.take() {
            let (lock, cvar) = &*waiter;
            if let Ok(mut g) = lock.lock() {
                *g = Some(res);
            }
            cvar.notify_all();
        }
    }

    pub fn to_json(&self, now_sec: f64) -> Value {
        let rem = if self.active {
            (self.countdown_deadline_sec - now_sec).max(0.0)
        } else {
            0.0
        };
        let frac = if self.active && self.quiet_wait_sec > 0.0 {
            (rem / self.quiet_wait_sec).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let human_busy = self.active && (now_sec - self.last_human_activity_sec) < 0.35;
        json!({
            "active": self.active,
            "title": self.title,
            "reason": self.title,
            "attempt": self.attempt,
            "retryIndex": self.attempt,
            "maxRetries": self.max_retries,
            "remainingSec": round2(rem),
            "remainingMs": (rem * 1000.0).round() as i64,
            "quietWaitSec": round2(self.quiet_wait_sec),
            "totalMs": (self.quiet_wait_sec * 1000.0).round() as i64,
            "fraction": round3(frac),
            "humanBusy": human_busy,
            "slideProgress": round3(self.slide_progress),
        })
    }
}

pub struct StageState {
    pub plugin_root: PathBuf,
    pub data_dir: PathBuf,
    pub settings_file: PathBuf,
    pub http_port: u16,

    pub start_instant: Instant,
    pub started_at_ms: u64,
    pub build_id: String,
    pub screen_x: i32,
    pub screen_y: i32,
    pub screen_w: i32,
    pub screen_h: i32,
    pub dpi_scale: f64,

    pub durable_cfg: StageConfig,
    pub cfg: StageConfig,
    pub volatile_overlays: BTreeMap<String, VolatileOverlay>,
    pub fence_watermarks: HashMap<String, (String, u64)>,
    pub session_injected_tags: Vec<u32>,
    pub last_cue_source: String,
    pub visible: bool,
    pub ai_session_active: bool,
    pub masked: bool,
    pub mask_token: String,
    pub mask_expires_sec: f64,

    pub mood: String,
    pub sprite_pose: String,
    pub action_pose: String,
    pub banner: String,
    pub is_holding: bool,
    pub is_preview_running: bool,
    pub active_until_sec: f64,
    pub beam_until_sec: f64,
    pub last_injected_sec: f64,
    pub last_injected_mouse_sec: f64,
    pub last_mouse_cue_sec: f64,

    // Cursor & Target (physical pixels)
    pub cursor_x: f64,
    pub cursor_y: f64,
    pub prev_cursor_x: f64,
    pub prev_cursor_y: f64,
    pub last_click_x: f64,
    pub last_click_y: f64,
    pub has_last_click: bool,

    pub target_x: f64,
    pub target_y: f64,
    pub target_kind: String,
    pub target_source: String,

    // Caret & target rect cache (geometry-only, SFX-INV-05)
    pub recent_caret: Option<(i32, i32, &'static str, f64)>,
    pub caret_resolutions: u64,
    pub active_target_rect: Option<(f64, f64, f64, f64, f64)>,

    // Foreground window cache for auto_window_fit
    pub cached_fg_rect: Option<(i32, i32, i32, i32)>,
    pub last_fg_poll_sec: f64,
    pub system_light_theme: bool,
    pub last_theme_poll_sec: f64,

    // 2PC Handoff & Wind-down state
    pub handoff: Option<HandoffState>,
    pub wind_down_progress: f64,
    pub reduced_motion: bool,

    // Full-body chasing kinematics
    pub actor_x: f64,
    pub actor_y: f64,
    pub actor_vx: f64,
    pub actor_vy: f64,
    pub actor_facing: i32,
    pub actor_bank_deg: f64,
    pub hop_p: f64,
    pub hop_start_x: f64,
    pub hop_start_y: f64,
    pub hop_target_x: f64,
    pub hop_target_y: f64,
    pub hop_arc_y: f64,
    pub squash_x: f64,
    pub squash_y: f64,
    pub is_chasing: bool,
    pub chase_start_sec: f64,
    pub last_chase_duration_ms: f64,
    pub total_chases: u64,
    pub landed_events: u64,

    pub anchor_x: f64,
    pub anchor_y: f64,
    pub anchor_clearance_logical: f64,
    pub last_anchor_side: &'static str,

    // Smooth fades & choreography pulses
    pub master_fade: f64,
    pub edge_fade: f64,
    pub pill_fade: f64,
    pub fx_pointer_opacity_mul: f64,
    pub hold_glow: f64,
    pub typing_pulse: f64,
    pub click_strike_pulse: f64,
    pub wheel_surf_pulse: f64,
    pub wheel_dir: f64,
    pub verdict_pulse: f64,

    pub queued_blinks: i32,
    pub blink_progress: f64,
    pub is_blinking: bool,
    pub next_idle_blink_sec: f64,

    // Physical human preemption anchor
    pub physical_anchor: Option<(i32, i32)>,

    // Telemetry & FX collections
    pub event_count: u64,
    pub hook_event_count: u64,
    pub ignored_human_events: u64,
    pub telemetry_events_received: u64,
    pub trigger_seq: u64,
    pub ripple_seq: u64,
    pub hud_seq: u64,
    pub trail: Vec<TrailSample>,
    pub ripples: Vec<RippleFx>,
    pub ghosts: Vec<ActorGhost>,
    pub hud_locks: Vec<HudFocusLock>,
    pub hud_grid: Option<HudCompoundGrid>,
    pub hud_motion_plan: Option<HudMotionPlan>,
    pub hud_verdicts: Vec<HudVerdict>,
    pub hud_safety_banner: Option<HudSafetyBanner>,

    // Yield Dynamic Island
    pub yield_island: YieldIslandState,

    // Dirty flag for immediate WebView2 push & SSE broadcast
    pub state_dirty: bool,
    pub state_version: u64,
}

impl StageState {
    pub fn new(
        plugin_root: PathBuf,
        data_dir: PathBuf,
        http_port: u16,
        screen_rect: (i32, i32, i32, i32),
        dpi_scale: f64,
        init_cursor: (i32, i32),
        start_visible: bool,
        cli_skin: Option<&str>,
        cli_watch: Option<&str>,
        ephemeral_mode: bool,
        build_id: String,
        started_at_ms: u64,
    ) -> Self {
        let _ = fs::create_dir_all(&data_dir);
        let settings_file = data_dir.join("settings.json");

        let (screen_x, screen_y, screen_w, screen_h) = screen_rect;
        let cx = init_cursor.0 as f64;
        let cy = init_cursor.1 as f64;

        let mut st = Self {
            plugin_root,
            data_dir,
            settings_file,
            http_port,
            start_instant: Instant::now(),
            started_at_ms,
            build_id,
            screen_x,
            screen_y,
            screen_w: screen_w.max(800),
            screen_h: screen_h.max(600),
            dpi_scale: dpi_scale.clamp(1.0, 4.0),
            durable_cfg: StageConfig::default(),
            cfg: StageConfig::default(),
            volatile_overlays: BTreeMap::new(),
            fence_watermarks: HashMap::new(),
            session_injected_tags: Vec::new(),
            last_cue_source: "init".to_string(),
            visible: start_visible,
            ai_session_active: false,
            masked: false,
            mask_token: String::new(),
            mask_expires_sec: 0.0,
            mood: "idle".to_string(),
            sprite_pose: "idle".to_string(),
            action_pose: "standby".to_string(),
            banner: "Gemini Neon · AI 控制化身待命".to_string(),
            is_holding: false,
            is_preview_running: false,
            active_until_sec: 0.0,
            beam_until_sec: 0.0,
            last_injected_sec: -10.0,
            last_injected_mouse_sec: -10.0,
            last_mouse_cue_sec: -10.0,
            cursor_x: cx,
            cursor_y: cy,
            prev_cursor_x: cx,
            prev_cursor_y: cy,
            last_click_x: cx,
            last_click_y: cy,
            has_last_click: false,
            target_x: cx,
            target_y: cy,
            target_kind: "standby".to_string(),
            target_source: "init".to_string(),
            recent_caret: None,
            caret_resolutions: 0,
            active_target_rect: None,
            cached_fg_rect: None,
            last_fg_poll_sec: -10.0,
            system_light_theme: crate::win32_ops::read_apps_use_light_theme(),
            last_theme_poll_sec: 0.0,
            handoff: None,
            wind_down_progress: 0.0,
            reduced_motion: false,
            actor_x: cx,
            actor_y: cy,
            actor_vx: 0.0,
            actor_vy: 0.0,
            actor_facing: -1,
            actor_bank_deg: 0.0,
            hop_p: 1.0,
            hop_start_x: cx,
            hop_start_y: cy,
            hop_target_x: cx,
            hop_target_y: cy,
            hop_arc_y: 0.0,
            squash_x: 1.0,
            squash_y: 1.0,
            is_chasing: false,
            chase_start_sec: 0.0,
            last_chase_duration_ms: 0.0,
            total_chases: 0,
            landed_events: 0,
            anchor_x: cx,
            anchor_y: cy,
            anchor_clearance_logical: 66.0,
            last_anchor_side: "right",
            master_fade: 0.0,
            edge_fade: 0.0,
            pill_fade: 0.0,
            fx_pointer_opacity_mul: 1.0,
            hold_glow: 0.0,
            typing_pulse: 0.0,
            click_strike_pulse: 0.0,
            wheel_surf_pulse: 0.0,
            wheel_dir: 1.0,
            verdict_pulse: 0.0,
            queued_blinks: 0,
            blink_progress: 0.0,
            is_blinking: false,
            next_idle_blink_sec: 2.8,
            physical_anchor: None,
            event_count: 0,
            hook_event_count: 0,
            ignored_human_events: 0,
            telemetry_events_received: 0,
            trigger_seq: 0,
            ripple_seq: 0,
            hud_seq: 0,
            trail: Vec::with_capacity(40),
            ripples: Vec::with_capacity(28),
            ghosts: Vec::with_capacity(10),
            hud_locks: Vec::with_capacity(8),
            hud_grid: None,
            hud_motion_plan: None,
            hud_verdicts: Vec::with_capacity(8),
            hud_safety_banner: None,
            yield_island: YieldIslandState::default(),
            state_dirty: true,
            state_version: 1,
        };

        st.load_settings();

        // Apply explicit CLI overrides cleanly after persisted settings (in-memory only)
        if let Some(sk) = cli_skin {
            let (norm, iv) = normalize_skin_alias(sk);
            st.durable_cfg.skin = norm.clone();
            if let Some(v) = iv {
                st.durable_cfg.set_variant(&norm, &v);
            }
        }
        if let Some(wm) = cli_watch {
            if matches!(wm, "injected_only" | "all_inputs" | "api_only") {
                st.durable_cfg.watch_mode = wm.to_string();
                // Enforce SFX-INV-11 when explicitly launched with --watch injected_only in ephemeral/subproc mode
                if wm == "injected_only" && ephemeral_mode {
                    st.durable_cfg.ai_only_auto_hide = true;
                    st.durable_cfg.exclude_from_capture = true;
                    st.durable_cfg.enabled = true;
                }
            }
        }
        st.recompute_effective_cfg();

        let (ax, ay, cl) = st.solve_polite_anchor(st.target_x, st.target_y);
        st.anchor_x = ax;
        st.anchor_y = ay;
        st.anchor_clearance_logical = cl;
        st.actor_x = ax;
        st.actor_y = ay;
        st.hop_start_x = ax;
        st.hop_start_y = ay;
        st.hop_target_x = ax;
        st.hop_target_y = ay;

        // SFX-INV-11: start 100% invisible when aiOnlyAutoHide is active!
        if st.visible && !st.cfg.ai_only_auto_hide && st.cfg.enabled {
            st.ai_session_active = true;
            st.active_until_sec = st.elapsed_sec() + 3.0;
            let var = st.cfg.active_variant(&st.cfg.skin);
            st.banner = format!("{} · 独立全屏追逐化身已就绪", skin_badge(&st.cfg.skin, &var));
        } else {
            st.ai_session_active = false;
            st.active_until_sec = 0.0;
            st.master_fade = 0.0;
        }

        st
    }

    pub fn elapsed_sec(&self) -> f64 {
        self.start_instant.elapsed().as_secs_f64()
    }

    fn scale_f(&self, px: f64) -> f64 {
        px * self.dpi_scale
    }

    pub fn load_settings(&mut self) {
        let Ok(raw) = fs::read_to_string(&self.settings_file) else {
            return;
        };
        let cleaned = raw.trim_start_matches('\u{feff}');
        match serde_json::from_str::<Value>(cleaned) {
            Ok(Value::Object(map)) => {
                apply_patch_to_config(&mut self.durable_cfg, &map);
                self.recompute_effective_cfg();
            }
            _ => {
                // C7: Back up corrupt settings.json before falling back to defaults (never silently discard)
                let ts_ms = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                let backup = self
                    .data_dir
                    .join(format!("settings.corrupt-{}.json", ts_ms));
                let _ = fs::rename(&self.settings_file, &backup).or_else(|_| {
                    let ok = crate::win32_ops::atomic_replace_file(&self.settings_file, &backup);
                    if ok {
                        Ok(())
                    } else {
                        Err(std::io::Error::other("backup_failed"))
                    }
                });
            }
        }
    }

    /// Monotonic Fencing Token check (Contract v3-A):
    /// Keyed per `owner`; if `fence: { bootId, seq }` shares the same `bootId` with `seq < maxSeq`,
    /// rejects with `Err("stale_fence_token")` without mutating any state. A new `bootId` resets the watermark.
    pub fn check_and_record_fence(
        &mut self,
        owner: &str,
        fence_val: Option<&Value>,
    ) -> Result<(), &'static str> {
        let Some(Value::Object(fmap)) = fence_val else {
            return Ok(());
        };
        let boot_id = fmap
            .get("bootId")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let seq = fmap.get("seq").and_then(|v| v.as_u64());
        let (Some(bid), Some(s)) = (boot_id, seq) else {
            return Ok(());
        };
        let key = if owner.trim().is_empty() {
            "default".to_string()
        } else {
            owner.trim().to_string()
        };
        if let Some((prev_bid, prev_seq)) = self.fence_watermarks.get(&key) {
            if prev_bid == bid && s < *prev_seq {
                return Err("stale_fence_token");
            }
        }
        self.fence_watermarks.insert(key, (bid.to_string(), s));
        // Bound watermark table defensively
        if self.fence_watermarks.len() > 64 {
            if let Some(oldest_k) = self
                .fence_watermarks
                .keys()
                .find(|k| k.as_str() != owner.trim())
                .cloned()
            {
                self.fence_watermarks.remove(&oldest_k);
            }
        }
        Ok(())
    }

    pub fn register_session_tag32(&mut self, tag: u32) {
        if tag == 0 || tag == MI_WP_SIGNATURE_32 {
            return;
        }
        if !self.session_injected_tags.contains(&tag) {
            if self.session_injected_tags.len() >= 16 {
                self.session_injected_tags.remove(0);
            }
            self.session_injected_tags.push(tag);
        }
    }

    pub fn unregister_session_tag32(&mut self, tag: u32) {
        self.session_injected_tags.retain(|&t| t != tag);
    }

    pub fn is_allowed_extra_info_with_sessions(&self, extra_info: usize) -> bool {
        if extra_info == 0 {
            return false;
        }
        if self.cfg.is_allowed_extra_info(extra_info) {
            return true;
        }
        let low32 = (extra_info as u64 & 0xFFFF_FFFF) as u32;
        low32 != 0 && low32 != MI_WP_SIGNATURE_32 && self.session_injected_tags.contains(&low32)
    }

    /// Strict AI-typing gate (B3): returns `true` ONLY when a keyboard hook event is eligible
    /// to resolve caret coordinates. Normal human typing in `injected_only` mode returns `false`
    /// immediately so ZERO Win32/UIA caret queries or `WM_GETOBJECT` ever fire!
    pub fn should_resolve_caret_for_hook(&self, injected: bool, extra_info: usize) -> bool {
        if !self.cfg.enabled || self.cfg.watch_mode == "api_only" {
            return false;
        }
        if self.cfg.watch_mode == "all_inputs" {
            return true;
        }
        if !injected {
            return false;
        }
        let now = self.elapsed_sec();
        match self.cfg.injected_source_filter.as_str() {
            "any_injected" => true,
            "mouse_gated_injected" => {
                self.is_allowed_extra_info_with_sessions(extra_info)
                    || (self.ai_session_active && (now - self.last_injected_mouse_sec) < 1.8)
            }
            _ => self.is_allowed_extra_info_with_sessions(extra_info),
        }
    }

    pub fn record_target_rect(&mut self, l: i32, t: i32, r: i32, b: i32, ttl_sec: f64) {
        if (r - l) > 2 && (b - t) > 2 {
            let now = self.elapsed_sec();
            self.active_target_rect = Some((
                l as f64,
                t as f64,
                r as f64,
                b as f64,
                now + ttl_sec.clamp(0.2, 5.0),
            ));
        }
    }

    /// 2PC Handoff Preparation Barrier (Contract v3-B):
    /// Locks actor at `fromAnchor` and begins deterministic Porter-Duff cover fade-in (`0 -> 1` in ~75ms)
    /// so the underlying window can stay at 1.0 during 40ms overlap without mid-fade opacity dipping.
    pub fn prepare_handoff(
        &mut self,
        handoff_id: String,
        from_anchor: (f64, f64),
        return_anchor: Option<(f64, f64)>,
        duration_ms: i32,
        enter_fx: String,
        exit_fx: String,
        facing_opt: Option<i32>,
    ) -> Value {
        let now = self.elapsed_sec();
        let vx0 = self.screen_x as f64;
        let vy0 = self.screen_y as f64;
        let vx1 = vx0 + self.screen_w as f64;
        let vy1 = vy0 + self.screen_h as f64;
        let fx = from_anchor.0.clamp(vx0, vx1);
        let fy = from_anchor.1.clamp(vy0, vy1);
        let ret = return_anchor.map(|(rx, ry)| (rx.clamp(vx0, vx1), ry.clamp(vy0, vy1)));
        let dur_ms = duration_ms.clamp(1200, 15000);
        let fade_dur = if self.reduced_motion || enter_fx == "instant" {
            0.04
        } else {
            0.075
        };

        self.visible = true;
        self.ai_session_active = true;
        self.actor_x = fx;
        self.actor_y = fy;
        self.actor_vx = 0.0;
        self.actor_vy = 0.0;
        self.anchor_x = fx;
        self.anchor_y = fy;
        self.hop_start_x = fx;
        self.hop_start_y = fy;
        self.hop_target_x = fx;
        self.hop_target_y = fy;
        self.hop_p = 1.0;
        self.hop_arc_y = 0.0;
        if let Some(f) = facing_opt {
            self.actor_facing = if f >= 0 { 1 } else { -1 };
        }
        // Start from 0 for clean 0->1 Porter-Duff cover ramp locked on exact anchor
        self.master_fade = 0.02;
        self.wind_down_progress = 0.0;
        self.active_until_sec = self.active_until_sec.max(now + (dur_ms as f64 / 1000.0));
        self.handoff = Some(HandoffState {
            handoff_id: handoff_id.clone(),
            from_anchor: (fx, fy),
            return_anchor: ret.or(Some((fx, fy))),
            duration_ms: dur_ms,
            enter_fx,
            exit_fx,
            prepared_at_sec: now,
            lock_until_sec: now + fade_dur + 0.015,
            fade_duration_sec: fade_dur,
            homing_active: false,
            homing_start_sec: 0.0,
        });
        self.state_dirty = true;
        self.state_version = self.state_version.wrapping_add(1);

        json!({
            "ok": true,
            "ready": true,
            "handoffId": handoff_id,
            "fromAnchor": { "x": fx.round() as i32, "y": fy.round() as i32 },
            "durationMs": dur_ms
        })
    }

    /// Consumes a read-only sanitized telemetry SSE event (Contract v3-D) and updates
    /// semantic HUD overlays. NEVER fakes mouse motion or suppresses the OS cursor for Tier 0 UIA.
    /// Returns `(wake_render, need_restore_cursor)`.
    pub fn apply_telemetry_event(&mut self, event_name: &str, payload: &Value) -> (bool, bool) {
        let now = self.elapsed_sec();
        self.telemetry_events_received += 1;
        let mut wake = false;
        let mut restore_cursor = false;

        match event_name {
            "cua.session" | "hello" => {
                if let Some(tag) = payload.get("sessionTag32").and_then(|v| {
                    v.as_u64().map(|n| (n & 0xFFFF_FFFF) as u32).or_else(|| {
                        v.as_str().and_then(|s| {
                            let t = s.trim();
                            t.strip_prefix("0x")
                                .or_else(|| t.strip_prefix("0X"))
                                .and_then(|h| u32::from_str_radix(h, 16).ok())
                                .or_else(|| t.parse::<u32>().ok())
                        })
                    })
                }) {
                    self.register_session_tag32(tag);
                }
            }
            "cua.uia_focus_lock" => {
                if let Some(Value::Object(rmap)) = payload.get("rect") {
                    let rx = rmap.get("x").and_then(val_as_f64).unwrap_or(0.0);
                    let ry = rmap.get("y").and_then(val_as_f64).unwrap_or(0.0);
                    let rw = rmap.get("w").and_then(val_as_f64).unwrap_or(0.0);
                    let rh = rmap.get("h").and_then(val_as_f64).unwrap_or(0.0);
                    if rw > 2.0 && rh > 2.0 {
                        let verb = sanitize_short_hud_label(
                            payload
                                .get("verbLabel")
                                .or_else(|| payload.get("action"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("UIA"),
                            24,
                        );
                        let ctype = sanitize_short_hud_label(
                            payload
                                .get("controlType")
                                .and_then(|v| v.as_str())
                                .unwrap_or("Control"),
                            18,
                        );
                        let tier = sanitize_short_hud_label(
                            payload
                                .get("tierUsed")
                                .and_then(|v| v.as_str())
                                .unwrap_or("tier0_uia"),
                            24,
                        );
                        self.hud_seq = self.hud_seq.wrapping_add(1);
                        self.hud_locks.push(HudFocusLock {
                            id: self.hud_seq,
                            x: rx,
                            y: ry,
                            w: rw,
                            h: rh,
                            verb_label: verb.clone(),
                            control_type: ctype,
                            tier: tier.clone(),
                            start_sec: now,
                            duration_sec: 0.85,
                        });
                        while self.hud_locks.len() > 6 {
                            self.hud_locks.remove(0);
                        }
                        self.record_target_rect(
                            rx.round() as i32,
                            ry.round() as i32,
                            (rx + rw).round() as i32,
                            (ry + rh).round() as i32,
                            1.5,
                        );
                        // Wake visual stage in semantic mode for Tier 0 UIA (zero OS mouse injection / zero cursor suppression!)
                        let cx = (rx + rw * 0.5).round() as i32;
                        let cy = (ry + rh * 0.5).round() as i32;
                        self.apply_cue(
                            "click",
                            Some(cx),
                            Some(cy),
                            0.0,
                            "cua_uia_semantic",
                            "uia_focus_lock",
                            "focused",
                            &format!("UIA 语义操作 · {}", verb),
                        );
                        wake = true;
                    }
                }
            }
            "cua.compound_eye_grid" => {
                let mut tiles = Vec::new();
                if let Some(Value::Array(arr)) = payload.get("tiles") {
                    for item in arr.iter().take(24) {
                        if let Value::Object(m) = item {
                            let x = m.get("x").and_then(val_as_f64).unwrap_or(0.0);
                            let y = m.get("y").and_then(val_as_f64).unwrap_or(0.0);
                            let w = m.get("w").and_then(val_as_f64).unwrap_or(0.0);
                            let h = m.get("h").and_then(val_as_f64).unwrap_or(0.0);
                            if w > 4.0 && h > 4.0 {
                                tiles.push((x, y, w, h));
                            }
                        }
                    }
                }
                let mut avoids = Vec::new();
                if let Some(Value::Array(arr)) = payload.get("avoidRects") {
                    for item in arr.iter().take(16) {
                        if let Value::Object(m) = item {
                            let x = m.get("x").and_then(val_as_f64).unwrap_or(0.0);
                            let y = m.get("y").and_then(val_as_f64).unwrap_or(0.0);
                            let w = m.get("w").and_then(val_as_f64).unwrap_or(0.0);
                            let h = m.get("h").and_then(val_as_f64).unwrap_or(0.0);
                            if w > 2.0 && h > 2.0 {
                                avoids.push((x, y, w, h));
                            }
                        }
                    }
                }
                if !tiles.is_empty() {
                    self.hud_grid = Some(HudCompoundGrid {
                        tiles,
                        avoid_rects: avoids,
                        start_sec: now,
                        duration_sec: 0.45,
                    });
                    self.visible = true;
                    self.ai_session_active = true;
                    self.active_until_sec = self.active_until_sec.max(now + 0.65);
                    self.state_dirty = true;
                    wake = true;
                }
            }
            "cua.motion_plan" => {
                let mut pts = Vec::new();
                if let Some(Value::Array(arr)) = payload.get("waypoints") {
                    for item in arr.iter().take(12) {
                        if let Value::Array(pair) = item {
                            if pair.len() >= 2 {
                                if let (Some(px), Some(py)) =
                                    (val_as_f64(&pair[0]), val_as_f64(&pair[1]))
                                {
                                    pts.push((px, py));
                                }
                            }
                        }
                    }
                }
                if pts.len() >= 2 {
                    let dur_ms = payload
                        .get("durationMs")
                        .and_then(val_as_f64)
                        .unwrap_or(450.0)
                        .clamp(120.0, 2500.0);
                    let prof = sanitize_short_hud_label(
                        payload
                            .get("profile")
                            .and_then(|v| v.as_str())
                            .unwrap_or("minimum_jerk"),
                        20,
                    );
                    self.hud_motion_plan = Some(HudMotionPlan {
                        waypoints: pts,
                        profile: prof,
                        start_sec: now,
                        duration_sec: (dur_ms / 1000.0) + 0.25,
                    });
                    self.state_dirty = true;
                    wake = true;
                }
            }
            "cua.verify_verdict" | "cua.target_check" => {
                let verdict = sanitize_short_hud_label(
                    payload
                        .get("verdict")
                        .and_then(|v| v.as_str())
                        .unwrap_or("matched"),
                    16,
                );
                let rect = payload.get("rect").and_then(|v| {
                    let m = v.as_object()?;
                    let x = m.get("x").and_then(val_as_f64)?;
                    let y = m.get("y").and_then(val_as_f64)?;
                    let w = m.get("w").and_then(val_as_f64)?;
                    let h = m.get("h").and_then(val_as_f64)?;
                    (w > 2.0 && h > 2.0).then_some((x, y, w, h))
                });
                self.hud_seq = self.hud_seq.wrapping_add(1);
                self.hud_verdicts.push(HudVerdict {
                    id: self.hud_seq,
                    verdict: verdict.clone(),
                    rect,
                    start_sec: now,
                    duration_sec: 0.85,
                });
                while self.hud_verdicts.len() > 6 {
                    self.hud_verdicts.remove(0);
                }
                if verdict == "matched" {
                    self.apply_cue("success", None, None, 0.0, "cua_telemetry", "verify", "", "核验通过 ✓");
                } else if verdict == "mismatched" {
                    self.apply_cue("error", None, None, 0.0, "cua_telemetry", "verify", "", "核验不符");
                }
                wake = true;
            }
            "cua.safety_state" | "cua.kill_switch" | "cua.human_preempt" | "cua.yield_pause" => {
                let is_kill = event_name == "cua.kill_switch"
                    || payload.get("isKillSwitch").and_then(val_as_bool) == Some(true)
                    || payload
                        .get("state")
                        .and_then(|v| v.as_str())
                        .map(|s| s.eq_ignore_ascii_case("KILL_SWITCH"))
                        .unwrap_or(false);
                let all_released = payload
                    .get("allReleased")
                    .and_then(val_as_bool)
                    .unwrap_or(true);
                let (level, text, dur) = if is_kill {
                    (
                        "kill_switch".to_string(),
                        if all_released {
                            "急停已生效 · 键鼠持握已安全释放 ✓".to_string()
                        } else {
                            "急停已触发 · 正在释放持握".to_string()
                        },
                        1.8,
                    )
                } else {
                    (
                        "preempt".to_string(),
                        "检测到真人接管 · 已让权给您".to_string(),
                        1.1,
                    )
                };
                self.hud_safety_banner = Some(HudSafetyBanner {
                    level,
                    text,
                    all_released,
                    start_sec: now,
                    duration_sec: dur,
                });
                self.is_holding = false;
                self.last_injected_sec = -10.0;
                self.last_injected_mouse_sec = -10.0;
                restore_cursor = true;
                self.apply_cue("preempt", None, None, 0.0, "human_preempt", "cua_safety", "", "已安全让权");
                self.active_until_sec = self.active_until_sec.max(now + dur);
                wake = true;
            }
            _ => {}
        }

        if wake {
            self.state_dirty = true;
            self.state_version = self.state_version.wrapping_add(1);
        }
        (wake, restore_cursor)
    }

    /// Atomically persists ONLY `self.durable_cfg` using MoveFileExW (NEVER deletes settings.json prior to rename).
    /// Volatile (`persist: false`) overlays NEVER contaminate disk state (MM-02).
    pub fn save_settings(&self) {
        let _ = fs::create_dir_all(&self.data_dir);
        let view = self.durable_cfg.to_view();
        if let Ok(json_str) = serde_json::to_string(&view) {
            let tmp = self
                .data_dir
                .join(format!("settings.{}.tmp", std::process::id()));
            let wrote_ok = fs::File::create(&tmp)
                .and_then(|mut f| {
                    f.write_all(json_str.as_bytes())?;
                    f.sync_all()
                })
                .is_ok();
            if wrote_ok {
                if !crate::win32_ops::atomic_replace_file(&tmp, &self.settings_file) {
                    // Clean up temp file without touching existing settings.json
                    let _ = fs::remove_file(&tmp);
                }
            } else {
                let _ = fs::remove_file(&tmp);
            }
        }
    }

    /// Recomputes effective `self.cfg = durable_cfg ⊕ active_volatile_overlays`.
    /// Returns `(capture_affinity_changed, restore_cursor_needed)`.
    pub fn recompute_effective_cfg(&mut self) -> (bool, bool) {
        let now = self.elapsed_sec();
        let prev_excl = self.cfg.exclude_from_capture;
        let prev_cursor = self.cfg.cursor_mode.clone();
        let prev_enabled = self.cfg.enabled;

        let mut eff = self.durable_cfg.clone();
        let mut active_list: Vec<&VolatileOverlay> = self
            .volatile_overlays
            .values()
            .filter(|ov| now < ov.expires_at_sec)
            .collect();
        active_list.sort_by(|a, b| {
            a.updated_at_sec
                .partial_cmp(&b.updated_at_sec)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.lease_id.cmp(&b.lease_id))
        });
        for ov in active_list {
            apply_patch_to_config(&mut eff, &ov.patch);
        }

        let affinity_changed = eff.exclude_from_capture != prev_excl;
        let need_restore_cursor = (!eff.enabled && prev_enabled)
            || (eff.cursor_mode == "native" && prev_cursor != "native");
        self.cfg = eff;
        (affinity_changed, need_restore_cursor)
    }

    /// Evicts expired volatile overlays. Returns `(reaped_any, affinity_changed, restore_cursor_needed)`.
    pub fn reap_expired_overlays(&mut self, now_sec: f64) -> (bool, bool, bool) {
        if self.volatile_overlays.is_empty() {
            return (false, false, false);
        }
        let before = self.volatile_overlays.len();
        self.volatile_overlays
            .retain(|_, ov| now_sec < ov.expires_at_sec);
        if self.volatile_overlays.len() != before {
            let (aff, rc) = self.recompute_effective_cfg();
            self.state_dirty = true;
            (true, aff, rc)
        } else {
            (false, false, false)
        }
    }

    /// Applies partial config patch cleanly into either `durable_cfg` (`persist: true`)
    /// or the TTL-bounded `volatile_overlays` layer (`persist: false`), guaranteeing zero disk contamination.
    /// Returns `(capture_affinity_changed, restore_cursor_needed)`.
    pub fn apply_config_patch(
        &mut self,
        map: &serde_json::Map<String, Value>,
        persist: bool,
    ) -> (bool, bool) {
        let now = self.elapsed_sec();
        self.volatile_overlays.retain(|_, ov| now < ov.expires_at_sec);

        if map.get("clearVolatile").and_then(val_as_bool) == Some(true) {
            self.volatile_overlays.clear();
        }
        // CONFIG-PATCH v2 (B4): releaseLease removes the target lease(s) and returns IMMEDIATELY,
        // ignoring all other fields in the same payload so effective config falls back cleanly to durable
        // without ever reconstructing a zombie lease or mutating durable_cfg.
        let mut released_lease = false;
        if let Some(rel_id) = map
            .get("releaseLeaseId")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
            self.volatile_overlays.remove(rel_id);
            released_lease = true;
        } else if map.get("releaseLease").and_then(val_as_bool) == Some(true) {
            if let Some(lid) = map
                .get("leaseId")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                self.volatile_overlays.remove(lid);
            } else {
                self.volatile_overlays.clear();
            }
            released_lease = true;
        }
        if released_lease {
            let (affinity_changed, recompute_restore) = self.recompute_effective_cfg();
            self.state_dirty = true;
            return (affinity_changed, recompute_restore);
        }

        let mut clean_patch = serde_json::Map::new();
        for (k, v) in map {
            if is_config_patch_key(k) {
                clean_patch.insert(k.clone(), v.clone());
            }
        }

        let mut explicit_restore_cursor = false;
        if let Some(cm) = clean_patch.get("cursorMode").and_then(|v| v.as_str()) {
            if cm == "native" {
                explicit_restore_cursor = true;
            }
        }
        if clean_patch.get("enabled").and_then(val_as_bool) == Some(false) {
            explicit_restore_cursor = true;
        }

        if persist {
            apply_patch_to_config(&mut self.durable_cfg, &clean_patch);
            // If an unnamed ephemeral preview overlay held keys the user just explicitly persisted,
            // drop those keys from the ephemeral overlay so durable user edits take immediate effect.
            if let Some(ephem) = self.volatile_overlays.get_mut("ephemeral") {
                for k in clean_patch.keys() {
                    ephem.patch.remove(k);
                    if k == "skin" || k == "character" {
                        ephem.patch.remove("skin");
                        ephem.patch.remove("character");
                        if !clean_patch.contains_key("variant") {
                            ephem.patch.remove("variant");
                        }
                    }
                }
                if ephem.patch.is_empty() {
                    self.volatile_overlays.remove("ephemeral");
                }
            }
        } else if !clean_patch.is_empty() {
            let lease_id = map
                .get("leaseId")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("ephemeral")
                .to_string();
            let owner = map
                .get("leaseOwner")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("ephemeral")
                .to_string();
            let ttl_ms = map
                .get("leaseTtlMs")
                .or_else(|| map.get("ttlMs"))
                .and_then(val_as_i32)
                .map(|v| v.clamp(250, 60000))
                .unwrap_or(30000);
            let expires_at_sec = now + (ttl_ms as f64 / 1000.0);

            // C7: Cap volatile_overlays to MAX_VOLATILE_OVERLAYS (64) to prevent unbounded memory growth
            if !self.volatile_overlays.contains_key(&lease_id)
                && self.volatile_overlays.len() >= MAX_VOLATILE_OVERLAYS
            {
                if let Some(oldest_key) = self
                    .volatile_overlays
                    .iter()
                    .min_by(|(_, a), (_, b)| {
                        a.updated_at_sec
                            .partial_cmp(&b.updated_at_sec)
                            .unwrap_or(std::cmp::Ordering::Equal)
                    })
                    .map(|(k, _)| k.clone())
                {
                    self.volatile_overlays.remove(&oldest_key);
                }
            }

            let entry = self
                .volatile_overlays
                .entry(lease_id.clone())
                .or_insert_with(|| VolatileOverlay {
                    lease_id,
                    owner: owner.clone(),
                    patch: serde_json::Map::new(),
                    expires_at_sec,
                    updated_at_sec: now,
                });
            entry.owner = owner;
            entry.expires_at_sec = expires_at_sec;
            entry.updated_at_sec = now;

            let sets_skin = clean_patch.contains_key("skin") || clean_patch.contains_key("character");
            let has_explicit_variant = clean_patch
                .get("variant")
                .and_then(|v| v.as_str())
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
            if sets_skin {
                entry.patch.remove("skin");
                entry.patch.remove("character");
                if !has_explicit_variant {
                    entry.patch.remove("variant");
                }
            }

            for (k, v) in clean_patch {
                if k == "variants" {
                    if let Value::Object(new_vm) = v {
                        let existing_vm = entry
                            .patch
                            .entry("variants".to_string())
                            .or_insert_with(|| Value::Object(serde_json::Map::new()));
                        if let Value::Object(ref mut cur_vm) = existing_vm {
                            for (vk, vv) in new_vm {
                                cur_vm.insert(vk, vv);
                            }
                        } else {
                            *existing_vm = Value::Object(new_vm);
                        }
                        continue;
                    }
                }
                entry.patch.insert(k, v);
            }
        }

        let (affinity_changed, recompute_restore) = self.recompute_effective_cfg();
        self.state_dirty = true;
        if persist {
            self.save_settings();
        }
        (affinity_changed, recompute_restore || explicit_restore_cursor)
    }

    pub fn record_caret(&mut self, x: i32, y: i32, source: &'static str) {
        let now = self.elapsed_sec();
        self.recent_caret = Some((x, y, source, now));
        self.caret_resolutions += 1;
    }

    pub fn recent_caret_within(&self, max_age_sec: f64) -> Option<(i32, i32, &'static str)> {
        let now = self.elapsed_sec();
        if let Some((x, y, src, ts)) = self.recent_caret {
            if (now - ts) <= max_age_sec {
                return Some((x, y, src));
            }
        }
        None
    }

    /// Pure geometric polite standoff solver (supports full virtual screen including negative coordinates).
    pub fn solve_polite_anchor(&mut self, raw_tx: f64, raw_ty: f64) -> (f64, f64, f64) {
        let vx0 = self.screen_x as f64;
        let vy0 = self.screen_y as f64;
        let sw = self.screen_w as f64;
        let sh = self.screen_h as f64;
        let vx1 = vx0 + sw;
        let vy1 = vy0 + sh;
        let tx = raw_tx.clamp(vx0, vx1);
        let ty = raw_ty.clamp(vy0, vy1);

        let dx_mag = self.scale_f(if self.mood == "typing" {
            (self.cfg.standoff_dx.clamp(48, 120) as f64 + 12.0).min(126.0)
        } else {
            self.cfg.standoff_dx.clamp(48, 120) as f64
        });
        // B3: Typing compact stance parks below the active typing line (dy > 0) so avatar never covers typed text;
        // regular click/move uses gentle downward offset (+16) to avoid colliding with card headers above cursor.
        let dy_mag = if self.mood == "typing" {
            self.scale_f(34.0)
        } else {
            self.scale_f(14.0)
        };
        let right_margin = self.scale_f(150.0);
        let left_margin = self.scale_f(150.0);
        let top_margin = self.scale_f(130.0);
        let bottom_margin = self.scale_f(110.0);
        let pad_edge_x = self.scale_f(56.0);
        let pad_edge_y = self.scale_f(64.0);

        let policy = self.cfg.standoff_side_policy.as_str();
        let mut side: &'static str;

        if policy.eq_ignore_ascii_case("prefer_left") {
            side = if tx < (vx0 + left_margin) { "right" } else { "left" };
        } else if policy.eq_ignore_ascii_case("prefer_right")
            || policy.eq_ignore_ascii_case("auto_screen_fit")
        {
            side = if tx > (vx1 - right_margin) { "left" } else { "right" };
        } else {
            // auto_window_fit with hysteresis
            let min_win_w = self.scale_f(220.0);
            let edge_margin = self.scale_f(24.0);
            let actor_half_w = self.scale_f(46.0 * self.cfg.actor_scale.clamp(0.65, 1.5));
            let hyst = self.scale_f(20.0);
            let tol = self.scale_f(24.0);
            let mut decided_by_window = false;
            side = "right";

            if let Some((wl, wt, wr, wb)) = self.cached_fg_rect {
                let wx0 = wl as f64;
                let wy0 = wt as f64;
                let wx1 = wr as f64;
                let wy1 = wb as f64;
                if (wx1 - wx0) >= min_win_w
                    && (wy1 - wy0) >= 120.0
                    && tx >= wx0 - tol
                    && tx <= wx1 + tol
                    && ty >= wy0 - tol
                    && ty <= wy1 + tol
                {
                    let right_room = (wx1 - edge_margin) - (tx + dx_mag + actor_half_w);
                    let left_room = (tx - dx_mag - actor_half_w) - (wx0 + edge_margin);
                    let right_overflows =
                        right_room < if self.last_anchor_side == "left" { hyst } else { 0.0 };
                    let left_fits =
                        left_room >= if self.last_anchor_side == "right" { 0.0 } else { -hyst };
                    side = if right_overflows && (left_fits || left_room > right_room) {
                        "left"
                    } else {
                        "right"
                    };
                    decided_by_window = true;
                }
            }
            if !decided_by_window {
                side = if tx > (vx1 - right_margin) { "left" } else { "right" };
            }
            if side == "right" && tx + dx_mag > vx1 - pad_edge_x {
                side = "left";
            } else if side == "left" && tx - dx_mag < vx0 + pad_edge_x {
                side = "right";
            }
        }

        self.last_anchor_side = side;
        let mut ax = if side == "left" {
            tx - dx_mag
        } else {
            tx + dx_mag
        };
        let mut ay = ty + dy_mag;
        if ty < vy0 + top_margin {
            ay = ty + dy_mag.abs() + self.scale_f(28.0);
        } else if ty > vy1 - bottom_margin {
            ay = ty - dy_mag.abs() - self.scale_f(24.0);
        }

        ax = ax.clamp(vx0 + pad_edge_x, vx1 - pad_edge_x);
        ay = ay.clamp(vy0 + pad_edge_y, vy1 - pad_edge_y);

        // B3: Push actor outside `active_target_rect` (if valid & unexpired) to avoid occluding UI control text
        let now = self.elapsed_sec();
        if let Some((rl, rt_y, rr, rb, exp)) = self.active_target_rect {
            if now < exp && (rr - rl) > 2.0 && (rb - rt_y) > 2.0 {
                let half_w = self.scale_f(44.0 * self.cfg.actor_scale.clamp(0.65, 1.5));
                let half_h = self.scale_f(44.0 * self.cfg.actor_scale.clamp(0.65, 1.5));
                let margin = self.scale_f(14.0);
                let overlaps = |cx: f64, cy: f64| -> bool {
                    (cx + half_w) > (rl - 4.0)
                        && (cx - half_w) < (rr + 4.0)
                        && (cy + half_h) > (rt_y - 4.0)
                        && (cy - half_h) < (rb + 4.0)
                };
                if overlaps(ax, ay) {
                    let candidates = [
                        (rr + half_w + margin, ay),
                        (rl - half_w - margin, ay),
                        (ax, rb + half_h + margin),
                        (rr + half_w + margin, rb + half_h + margin * 0.5),
                        (rl - half_w - margin, rb + half_h + margin * 0.5),
                        (ax, rt_y - half_h - margin),
                    ];
                    for (cx_raw, cy_raw) in candidates {
                        let cx = cx_raw.clamp(vx0 + pad_edge_x, vx1 - pad_edge_x);
                        let cy = cy_raw.clamp(vy0 + pad_edge_y, vy1 - pad_edge_y);
                        if !overlaps(cx, cy) {
                            ax = cx;
                            ay = cy;
                            break;
                        }
                    }
                }
            }
        }

        let min_clear = self.scale_f(48.0);
        let mut d = dist(ax, ay, tx, ty);
        if d < min_clear {
            let mid_x = vx0 + sw * 0.5;
            ax = (tx + if tx > mid_x { -min_clear } else { min_clear })
                .clamp(vx0 + pad_edge_x, vx1 - pad_edge_x);
            d = dist(ax, ay, tx, ty);
            if d < min_clear {
                let mid_y = vy0 + sh * 0.5;
                ay = (ty + if ty > mid_y { -min_clear } else { min_clear })
                    .clamp(vy0 + pad_edge_y, vy1 - pad_edge_y);
                d = dist(ax, ay, tx, ty);
            }
        }
        (ax, ay, d / self.dpi_scale)
    }

    pub fn apply_cue(
        &mut self,
        kind: &str,
        x: Option<i32>,
        y: Option<i32>,
        delta: f64,
        source: &str,
        target_source: &str,
        explicit_mood: &str,
        banner: &str,
    ) -> bool {
        let now = self.elapsed_sec();
        let vx0 = self.screen_x as f64;
        let vy0 = self.screen_y as f64;
        let vx1 = vx0 + self.screen_w as f64;
        let vy1 = vy0 + self.screen_h as f64;

        if let (Some(xv), Some(yv)) = (x, y) {
            self.target_x = (xv as f64).clamp(vx0, vx1);
            self.target_y = (yv as f64).clamp(vy0, vy1);
            self.target_kind = kind.to_string();
            self.target_source = if target_source.trim().is_empty() {
                source.to_string()
            } else {
                target_source.to_string()
            };
        } else if kind == "key_pulse" {
            if let Some((cx, cy, src)) = self.recent_caret_within(2.5) {
                self.target_x = (cx as f64).clamp(vx0, vx1);
                self.target_y = (cy as f64).clamp(vy0, vy1);
                self.target_kind = "caret".to_string();
                self.target_source = src.to_string();
            }
        }

        if !self.visible && source != "human_preempt" {
            self.visible = true;
        }
        self.last_cue_source = source.to_string();
        self.event_count += 1;
        self.trigger_seq = self.trigger_seq.wrapping_add(1);
        self.state_dirty = true;

        let pal_primary = "#22D3EE";
        let pal_accent = "#F472B6";
        let pal_secondary = "#A78BFA";
        // B3: Reserve #F59E0B strictly for human-preempt/alert; use vibrant cyan-violet for active MouseLatch holding
        let pal_hold = "#38BDF8";
        let pal_typing = "#38BDF8";
        let pal_success = "#34D399";
        let pal_error = "#FB7185";
        let pal_alert = "#F59E0B";

        // Fresh summon from silent AI standby: swoop in cleanly near the AI's first action point!
        if !self.ai_session_active && kind != "preempt" {
            self.ai_session_active = true;
            let (ax, ay, cl) = self.solve_polite_anchor(self.target_x, self.target_y);
            self.anchor_x = ax;
            self.anchor_y = ay;
            self.anchor_clearance_logical = cl;
            self.actor_x = ax + self.scale_f(36.0);
            self.actor_y = ay - self.scale_f(26.0);
            self.hop_start_x = self.actor_x;
            self.hop_start_y = self.actor_y;
            self.hop_target_x = ax;
            self.hop_target_y = ay;
            self.hop_p = 1.0;
            self.add_ripple(ax, ay, "click_burst", 0.0, 0.45, pal_accent);
        }

        let idle_sec = (self.cfg.ai_idle_hide_ms as f64 / 1000.0).max(0.45);
        let mut hold_sec = idle_sec;
        let mut need_restore_cursor = false;

        match kind {
            "move" => {
                self.last_mouse_cue_sec = now;
                self.mood = if self.is_holding { "holding" } else { "focused" }.to_string();
                self.sprite_pose = if self.is_holding { "work" } else { "idle" }.to_string();
                self.action_pose = if self.is_holding {
                    "tether_pull"
                } else {
                    "chase_glide"
                }
                .to_string();
                self.add_trail_point(self.target_x, self.target_y, now);
                if self.is_holding {
                    self.beam_until_sec = self.beam_until_sec.max(now + 0.35);
                }
            }
            "down" => {
                self.last_mouse_cue_sec = now;
                self.is_holding = true;
                self.mood = "holding".to_string();
                self.sprite_pose = "work".to_string();
                self.action_pose = "tether_pull".to_string();
                hold_sec = idle_sec.max(3.6);
                self.beam_until_sec = self.beam_until_sec.max(now + 0.60);
                self.queue_blinks(1);
                let (tx, ty) = (self.target_x, self.target_y);
                self.add_ripple(tx, ty, "lock_in", 0.0, 0.56, pal_hold);
                self.add_trail_point(tx, ty, now);
                self.trigger_chase_if_needed(now, true);
            }
            "up" => {
                self.last_mouse_cue_sec = now;
                self.is_holding = false;
                self.mood = "spark".to_string();
                self.sprite_pose = "work".to_string();
                self.action_pose = "click_strike".to_string();
                self.click_strike_pulse = 1.0;
                self.beam_until_sec = self.beam_until_sec.max(now + 0.50);
                self.queue_blinks(1);
                let (tx, ty) = (self.target_x, self.target_y);
                self.add_ripple(tx, ty, "click_burst", 0.0, 0.56, pal_primary);
                self.trigger_chase_if_needed(now, true);
            }
            "click" => {
                self.last_mouse_cue_sec = now;
                self.is_holding = false;
                self.mood = "spark".to_string();
                self.sprite_pose = "work".to_string();
                self.action_pose = "click_strike".to_string();
                self.click_strike_pulse = 1.0;
                self.beam_until_sec = self.beam_until_sec.max(now + 0.55);
                self.queue_blinks(2);
                let (tx, ty) = (self.target_x, self.target_y);
                self.add_ripple(tx, ty, "click_burst", 0.0, 0.62, pal_primary);
                self.trigger_chase_if_needed(now, true);
            }
            "wheel" => {
                self.last_mouse_cue_sec = now;
                self.mood = if self.is_holding { "holding" } else { "focused" }.to_string();
                self.sprite_pose = "work".to_string();
                self.action_pose = "wheel_surf".to_string();
                self.wheel_surf_pulse = 1.0;
                self.wheel_dir = if delta >= 0.0 { -1.0 } else { 1.0 };
                let (tx, ty) = (self.target_x, self.target_y);
                let d_eff = if delta == 0.0 { -120.0 } else { delta };
                self.add_ripple(tx, ty, "wheel_chevron", d_eff, 0.56, pal_secondary);
                self.trigger_chase_if_needed(now, true);
            }
            "key_pulse" => {
                self.mood = "typing".to_string();
                self.sprite_pose = "work".to_string();
                self.action_pose = "caret_knead".to_string();
                hold_sec = idle_sec.min((self.cfg.typing_idle_hide_ms as f64 / 1000.0).max(0.45));
                self.typing_pulse = 1.0;
                self.beam_until_sec = self.beam_until_sec.max(now + 0.52);
                if self.cfg.show_key_sparks {
                    let (tx, ty) = (self.target_x, self.target_y);
                    self.add_ripple(tx, ty, "key_wave", 0.0, 0.48, pal_typing);
                }
                self.trigger_chase_if_needed(now, true);
            }
            "success" => {
                self.is_holding = false;
                self.mood = "happy".to_string();
                self.sprite_pose = "work".to_string();
                self.action_pose = "celebrate_hop".to_string();
                hold_sec = idle_sec.max(2.0);
                self.verdict_pulse = 1.0;
                self.queue_blinks(1);
                let (tx, ty) = (self.target_x, self.target_y);
                self.add_ripple(tx, ty, "success_ring", 0.0, 0.74, pal_success);
            }
            "error" => {
                self.is_holding = false;
                self.mood = "blush".to_string();
                self.sprite_pose = "pensive".to_string();
                self.action_pose = "flustered_shake".to_string();
                hold_sec = idle_sec.max(2.0);
                self.verdict_pulse = 1.0;
                self.queue_blinks(2);
                let (tx, ty) = (self.target_x, self.target_y);
                self.add_ripple(tx, ty, "error_ring", 0.0, 0.70, pal_error);
            }
            "preempt" => {
                self.is_holding = false;
                self.is_preview_running = false;
                need_restore_cursor = true;
                self.mood = "alert".to_string();
                self.sprite_pose = "pensive".to_string();
                self.action_pose = "yield_step".to_string();
                self.queue_blinks(2);
                let (tx, ty) = (self.target_x, self.target_y);
                self.add_ripple(tx, ty, "preempt_ring", 0.0, 0.50, pal_alert);
                self.active_until_sec = now + 0.55;
                if !banner.trim().is_empty() {
                    let var = self.cfg.active_variant(&self.cfg.skin);
                    self.banner = format!("{} · {}", skin_badge(&self.cfg.skin, &var), banner.trim());
                }
                return need_restore_cursor;
            }
            "takeover" => {
                self.is_holding = false;
                need_restore_cursor = true;
                self.mood = "waiting".to_string();
                self.sprite_pose = "pensive".to_string();
                self.action_pose = "standby_watch".to_string();
                hold_sec = 4.0;
                self.queue_blinks(1);
            }
            _ => {}
        }

        if !explicit_mood.trim().is_empty() {
            self.mood = explicit_mood.trim().to_string();
        }
        if !banner.trim().is_empty() {
            let var = self.cfg.active_variant(&self.cfg.skin);
            self.banner = format!("{} · {}", skin_badge(&self.cfg.skin, &var), banner.trim());
        }
        self.active_until_sec = self.active_until_sec.max(now + hold_sec);
        need_restore_cursor
    }

    fn trigger_chase_if_needed(&mut self, now: f64, allow_retarget_mid_air: bool) {
        let (ax, ay, cl) = self.solve_polite_anchor(self.target_x, self.target_y);
        self.anchor_x = ax;
        self.anchor_y = ay;
        self.anchor_clearance_logical = cl;

        let d = dist(self.actor_x, self.actor_y, ax, ay);
        let hop_trigger = self.scale_f(52.0);
        if d > hop_trigger && (self.hop_p >= 1.0 || allow_retarget_mid_air) {
            if self.hop_p >= 1.0 {
                self.hop_start_x = self.actor_x;
                self.hop_start_y = self.actor_y;
                self.hop_p = 0.0;
                self.squash_x = 0.84;
                self.squash_y = 1.22;
                self.chase_start_sec = now;
                self.total_chases += 1;
            } else if dist(self.hop_target_x, self.hop_target_y, ax, ay) > self.scale_f(70.0) {
                self.hop_start_x = self.actor_x;
                self.hop_start_y = self.actor_y;
                self.hop_p = 0.0;
                self.chase_start_sec = now;
            }
            self.hop_target_x = ax;
            self.hop_target_y = ay;
            self.actor_facing = if ax >= self.actor_x { 1 } else { -1 };
            self.is_chasing = true;
        }
    }

    fn add_trail_point(&mut self, x: f64, y: f64, now: f64) {
        if !self.cfg.show_cursor_trail {
            return;
        }
        if let Some(last) = self.trail.last() {
            let d = dist(last.x, last.y, x, y);
            if d < 2.5 && (now - last.time_sec) < 0.014 {
                return;
            }
            let dt = (now - last.time_sec).max(0.004);
            self.trail.push(TrailSample {
                x,
                y,
                time_sec: now,
                speed: (d / dt).min(4200.0),
            });
        } else {
            self.trail.push(TrailSample {
                x,
                y,
                time_sec: now,
                speed: 0.0,
            });
        }
        while self.trail.len() > 36 {
            self.trail.remove(0);
        }
    }

    fn add_ripple(
        &mut self,
        x: f64,
        y: f64,
        style: &str,
        delta: f64,
        duration_sec: f64,
        color: &'static str,
    ) {
        if !self.cfg.show_click_ripples
            && matches!(style, "click_burst" | "release_snap" | "lock_in")
        {
            return;
        }
        self.ripple_seq = self.ripple_seq.wrapping_add(1);
        self.ripples.push(RippleFx {
            id: self.ripple_seq,
            x,
            y,
            style: style.to_string(),
            delta,
            start_sec: self.elapsed_sec(),
            duration_sec,
            color,
        });
        while self.ripples.len() > 24 {
            self.ripples.remove(0);
        }
    }

    fn queue_blinks(&mut self, count: i32) {
        self.queued_blinks = (self.queued_blinks + count).min(3);
    }

    /// Processes a passive low-level Win32 hook event using the current clock.
    ///
    /// Architectural duty boundaries:
    /// - Strictly passive visual feedback: NEVER spawns `yield_island.begin_prompt(...)`.
    ///   The Yield Dynamic Island may ONLY be opened by an explicit authenticated control API
    ///   call (`POST /api/yield-prompt`) or the settings preview button.
    /// - Respects `injected_source_filter` under `watch_mode == "injected_only"`:
    ///   - `"signed_or_api"` (default): only `injected && is_allowed_extra_info(extra_info)`
    ///     activates the AI session; unsigned injected events (e.g. IME commits with
    ///     `extra_info == 0`) are silently ignored.
    ///   - `"mouse_gated_injected"`: any `LLMHF_INJECTED` mouse event activates/refreshes the
    ///     session; unsigned `LLKHF_INJECTED` keyboard beats only activate while an injected
    ///     mouse session is already active (`< 1.8s`), so isolated IME input never wakes.
    ///   - `"any_injected"`: any injected mouse or keyboard event activates the session.
    /// - Keeps external human debouncing (`notify_external_human_activity`) whenever an
    ///   explicitly opened `yield_island` is already active.
    pub fn handle_hook_event(
        &mut self,
        ev: HookEvent,
        caret_opt: Option<(i32, i32)>,
    ) -> HookReaction {
        let now = self.elapsed_sec();
        self.handle_hook_event_at(ev, caret_opt, now)
    }

    pub fn handle_hook_event_at(
        &mut self,
        ev: HookEvent,
        caret_opt: Option<(i32, i32)>,
        now: f64,
    ) -> HookReaction {
        let mut reaction = HookReaction::default();
        if !self.cfg.enabled || self.cfg.watch_mode == "api_only" {
            return reaction;
        }

        let watch_all = self.cfg.watch_mode == "all_inputs";
        let watch_injected_only = self.cfg.watch_mode == "injected_only";

        match ev {
            HookEvent::Mouse {
                kind,
                x,
                y,
                injected,
                extra_info,
            } => {
                // Debounce an already-active Yield Island on external physical mouse activity
                if !injected && self.yield_island.active {
                    let in_island = self.yield_island.contains_screen_point(
                        x,
                        y,
                        self.screen_x,
                        self.screen_y,
                        self.screen_w,
                        self.dpi_scale,
                    );
                    if !in_island {
                        self.yield_island.notify_external_human_activity(now);
                        reaction.wake_render = true;
                    }
                }

                let accept_as_active = if watch_all {
                    true
                } else if watch_injected_only && injected {
                    match self.cfg.injected_source_filter.as_str() {
                        "mouse_gated_injected" | "any_injected" => true,
                        _ => self.is_allowed_extra_info_with_sessions(extra_info),
                    }
                } else {
                    false
                };

                if accept_as_active {
                    if injected {
                        self.last_injected_sec = now;
                        self.last_injected_mouse_sec = now;
                    }
                    self.physical_anchor = None;
                    self.hook_event_count += 1;
                    let src = if injected {
                        "os_injected"
                    } else {
                        "os_physical"
                    };
                    match kind {
                        MouseKind::Move => {
                            let tsrc = if self.is_holding {
                                "mouse_drag"
                            } else {
                                "mouse_move"
                            };
                            let ban = if self.is_holding {
                                "角色正在牵引拖拽 (MouseLatch)"
                            } else {
                                "角色正在追随指针轨迹"
                            };
                            self.apply_cue("move", Some(x), Some(y), 0.0, src, tsrc, "", ban);
                        }
                        MouseKind::LeftDown | MouseKind::RightDown | MouseKind::MiddleDown => {
                            self.last_click_x = x as f64;
                            self.last_click_y = y as f64;
                            self.has_last_click = true;
                            self.apply_cue(
                                "down",
                                Some(x),
                                Some(y),
                                0.0,
                                src,
                                "mouse_click",
                                "",
                                "角色飞扑锁定点击点位",
                            );
                        }
                        MouseKind::LeftUp | MouseKind::RightUp | MouseKind::MiddleUp => {
                            self.last_click_x = x as f64;
                            self.last_click_y = y as f64;
                            self.has_last_click = true;
                            self.apply_cue(
                                "up",
                                Some(x),
                                Some(y),
                                0.0,
                                src,
                                "mouse_click",
                                "",
                                "角色点触目标完成",
                            );
                        }
                        MouseKind::Wheel(delta) => {
                            let ban = if delta >= 0 {
                                "角色随滚轮向上滑行"
                            } else {
                                "角色随滚轮向下滑行"
                            };
                            self.apply_cue(
                                "wheel",
                                Some(x),
                                Some(y),
                                delta as f64,
                                src,
                                "mouse_wheel",
                                "",
                                ban,
                            );
                        }
                    }
                    reaction.wake_render = true;
                } else if watch_injected_only && injected {
                    // Unsigned injected mouse event filtered out under `signed_or_api`: stay silent.
                    self.ignored_human_events += 1;
                } else if watch_injected_only && !injected {
                    if !self.ai_session_active || (now - self.last_injected_sec) >= 1.8 {
                        // Strictly silent during human computer use (SFX-INV-11)
                        self.ignored_human_events += 1;
                    } else {
                        let is_preempt = match kind {
                            MouseKind::LeftDown | MouseKind::RightDown => true,
                            MouseKind::Move => match self.physical_anchor {
                                None => {
                                    self.physical_anchor = Some((x, y));
                                    false
                                }
                                Some((ax, ay)) => {
                                    let dx = x - ax;
                                    let dy = y - ay;
                                    if dx * dx + dy * dy > 48 * 48 {
                                        self.physical_anchor = None;
                                        true
                                    } else {
                                        false
                                    }
                                }
                            },
                            _ => false,
                        };
                        if is_preempt {
                            self.ignored_human_events += 1;
                            reaction.need_restore_cursor = true;
                            self.apply_cue(
                                "preempt",
                                Some(x),
                                Some(y),
                                0.0,
                                "human_preempt",
                                "human_preempt",
                                "",
                                "真人已接管控制 · 化身退场",
                            );
                            self.last_injected_sec = -10.0;
                            self.last_injected_mouse_sec = -10.0;
                            reaction.wake_render = true;
                        }
                    }
                }
            }
            HookEvent::KeyPulse {
                injected,
                extra_info,
            } => {
                if !injected && self.yield_island.active {
                    self.yield_island.notify_external_human_activity(now);
                    reaction.wake_render = true;
                }

                let accept_as_active = if watch_all {
                    true
                } else if watch_injected_only && injected {
                    match self.cfg.injected_source_filter.as_str() {
                        "any_injected" => true,
                        "mouse_gated_injected" => {
                            self.is_allowed_extra_info_with_sessions(extra_info)
                                || (self.ai_session_active
                                    && (now - self.last_injected_mouse_sec) < 1.8)
                        }
                        _ => self.is_allowed_extra_info_with_sessions(extra_info),
                    }
                } else {
                    false
                };

                if accept_as_active {
                    if injected {
                        self.last_injected_sec = now;
                    }
                    self.hook_event_count += 1;
                    let (tx, ty, tsrc) = if let Some((cx, cy)) = caret_opt {
                        self.record_caret(cx, cy, "win32_caret");
                        (cx, cy, "win32_caret")
                    } else if let Some((cx, cy, src)) = self.recent_caret_within(2.5) {
                        (cx, cy, src)
                    } else if self.has_last_click {
                        (
                            self.last_click_x.round() as i32,
                            self.last_click_y.round() as i32,
                            "last_click_fallback",
                        )
                    } else {
                        (
                            self.cursor_x.round() as i32,
                            self.cursor_y.round() as i32,
                            "cursor_fallback",
                        )
                    };
                    let src = if injected {
                        "os_injected"
                    } else {
                        "os_physical"
                    };
                    self.apply_cue(
                        "key_pulse",
                        Some(tx),
                        Some(ty),
                        0.0,
                        src,
                        tsrc,
                        "",
                        "正在输入光标旁拍字（隐私保护）",
                    );
                    reaction.wake_render = true;
                } else if watch_injected_only && injected {
                    // Unsigned injected keyboard beat (e.g. IME composition commit, extra_info == 0):
                    // strictly ignored; NEVER sets ai_session_active or opens yield_island.
                    self.ignored_human_events += 1;
                } else if watch_injected_only && !injected {
                    if !self.ai_session_active || (now - self.last_injected_sec) >= 1.8 {
                        self.ignored_human_events += 1;
                    } else {
                        self.ignored_human_events += 1;
                        reaction.need_restore_cursor = true;
                        let cx = self.cursor_x.round() as i32;
                        let cy = self.cursor_y.round() as i32;
                        self.apply_cue(
                            "preempt",
                            Some(cx),
                            Some(cy),
                            0.0,
                            "human_preempt",
                            "human_preempt",
                            "",
                            "真人已接管控制 · 化身退场",
                        );
                        self.last_injected_sec = -10.0;
                        self.last_injected_mouse_sec = -10.0;
                        reaction.wake_render = true;
                    }
                }
            }
        }

        reaction
    }

    /// Advances 60Hz kinematics, fades, trails, ripples, yield island, and returns
    /// `(want_window_visible, want_suppress_os_cursor)`.
    pub fn step_frame(
        &mut self,
        dt: f64,
        cur_cursor: Option<(i32, i32)>,
        fg_rect: Option<(i32, i32, i32, i32)>,
    ) -> (bool, bool) {
        let now = self.elapsed_sec();
        let _ = self.reap_expired_overlays(now);

        if self.masked {
            if self.mask_expires_sec > 0.0 && now >= self.mask_expires_sec {
                self.masked = false;
                self.mask_token.clear();
                self.mask_expires_sec = 0.0;
            } else {
                self.yield_island.tick(now, dt);
                return (false, false);
            }
        }

        if let Some((cx, cy)) = cur_cursor {
            self.prev_cursor_x = self.cursor_x;
            self.prev_cursor_y = self.cursor_y;
            self.cursor_x = cx as f64;
            self.cursor_y = cy as f64;
        }

        if fg_rect.is_some() || (now - self.last_fg_poll_sec) >= 0.08 {
            self.cached_fg_rect = fg_rect;
            self.last_fg_poll_sec = now;
        }

        // Expire trail, ripples, ghosts, and semantic HUD overlays
        self.trail.retain(|s| (now - s.time_sec) <= 0.44);
        self.ripples
            .retain(|r| (now - r.start_sec) <= r.duration_sec);
        self.ghosts.retain(|g| (now - g.time_sec) <= 0.18);
        self.hud_locks
            .retain(|h| (now - h.start_sec) <= h.duration_sec);
        self.hud_verdicts
            .retain(|h| (now - h.start_sec) <= h.duration_sec);
        if let Some(ref grid) = self.hud_grid {
            if (now - grid.start_sec) > grid.duration_sec {
                self.hud_grid = None;
            }
        }
        if let Some(ref mp) = self.hud_motion_plan {
            if (now - mp.start_sec) > mp.duration_sec {
                self.hud_motion_plan = None;
            }
        }
        if let Some(ref sb) = self.hud_safety_banner {
            if (now - sb.start_sec) > sb.duration_sec {
                self.hud_safety_banner = None;
            }
        }
        if let Some((_, _, _, _, exp)) = self.active_target_rect {
            if now >= exp {
                self.active_target_rect = None;
            }
        }
        if (now - self.last_theme_poll_sec) >= 5.0 {
            self.last_theme_poll_sec = now;
            self.system_light_theme = crate::win32_ops::read_apps_use_light_theme();
        }

        let has_hud = !self.hud_locks.is_empty()
            || self.hud_grid.is_some()
            || self.hud_motion_plan.is_some()
            || !self.hud_verdicts.is_empty()
            || self.hud_safety_banner.is_some();

        let is_active = self.is_holding || now < self.active_until_sec || has_hud;
        if is_active && !self.is_holding && self.active_until_sec > now {
            let rem = self.active_until_sec - now;
            // Final 450ms gentle wind-down envelope (B3)
            self.wind_down_progress = if rem < 0.45 {
                ((0.45 - rem) / 0.45).clamp(0.0, 1.0)
            } else {
                0.0
            };
            if rem < 0.28 {
                if let Some(ref mut ho) = self.handoff {
                    if !ho.homing_active && ho.return_anchor.is_some() {
                        ho.homing_active = true;
                        ho.homing_start_sec = now;
                    }
                }
            }
        } else {
            self.wind_down_progress = 0.0;
        }
        if !is_active {
            if self.mood != "idle" {
                self.mood = "idle".to_string();
                self.sprite_pose = "idle".to_string();
                self.action_pose = "standby".to_string();
                let var = self.cfg.active_variant(&self.cfg.skin);
                self.banner = format!("{} · AI 待命", skin_badge(&self.cfg.skin, &var));
            }
            if self.cfg.ai_only_auto_hide && self.ai_session_active {
                self.ai_session_active = false;
            }
            if self.master_fade <= 0.015 {
                self.handoff = None;
            }
        }

        if is_active || !self.cfg.ai_only_auto_hide || self.master_fade > 0.01 {
            self.step_actor_kinematics(now, dt);
        }

        let should_render_master =
            self.visible && self.cfg.enabled && (!self.cfg.ai_only_auto_hide || is_active);
        let target_master = if should_render_master {
            self.cfg.opacity
        } else {
            0.0
        };
        let target_edge = if should_render_master && self.cfg.show_edge_aura && is_active {
            self.cfg.opacity
        } else {
            0.0
        };
        let target_pill = if should_render_master && self.cfg.show_status_pill && is_active {
            self.cfg.opacity
        } else {
            0.0
        };

        // Porter-Duff non-dip deterministic cover ramp (0 -> 1 over 60..90ms) during 2PC handoff preparation
        if should_render_master {
            if let Some(ref ho) = self.handoff {
                if now <= ho.lock_until_sec {
                    let elapsed_ramp = (now - ho.prepared_at_sec).max(dt);
                    let frac = (elapsed_ramp / ho.fade_duration_sec.max(0.03)).clamp(0.0, 1.0);
                    let ease = 1.0 - (1.0 - frac).powf(2.0);
                    self.master_fade = (self.cfg.opacity * ease).max(self.master_fade);
                } else {
                    self.master_fade = lerp(self.master_fade, target_master, (dt * 14.0).min(1.0));
                }
            } else {
                self.master_fade = lerp(self.master_fade, target_master, (dt * 14.0).min(1.0));
            }
        } else {
            self.master_fade = lerp(self.master_fade, target_master, (dt * 11.0).min(1.0));
        }
        if !should_render_master && self.master_fade < 0.015 {
            self.master_fade = 0.0;
        }
        self.edge_fade = lerp(self.edge_fade, target_edge, (dt * 8.0).min(1.0));
        if target_edge == 0.0 && self.edge_fade < 0.015 {
            self.edge_fade = 0.0;
        }
        self.pill_fade = lerp(self.pill_fade, target_pill, (dt * 9.0).min(1.0));
        if target_pill == 0.0 && self.pill_fade < 0.015 {
            self.pill_fade = 0.0;
        }

        self.hold_glow = lerp(
            self.hold_glow,
            if self.is_holding { 1.0 } else { 0.0 },
            (dt * 12.0).min(1.0),
        );
        self.typing_pulse = (self.typing_pulse - dt * 3.0).max(0.0);
        self.click_strike_pulse = (self.click_strike_pulse - dt * 2.8).max(0.0);
        self.wheel_surf_pulse = (self.wheel_surf_pulse - dt * 2.8).max(0.0);
        self.verdict_pulse = (self.verdict_pulse - dt * 0.9).max(0.0);

        // Blink state machine
        if !self.is_blinking {
            if self.queued_blinks > 0 {
                self.queued_blinks -= 1;
                self.is_blinking = true;
                self.blink_progress = 0.0;
            } else if now >= self.next_idle_blink_sec {
                self.is_blinking = true;
                self.blink_progress = 0.0;
                self.next_idle_blink_sec = now + 2.9 + ((now * 3.1).sin() + 1.0) * 1.1;
            }
        }
        if self.is_blinking {
            self.blink_progress += dt * 7.5;
            if self.blink_progress >= 1.0 {
                self.is_blinking = false;
                self.blink_progress = 0.0;
            }
        }

        // Tick Yield Dynamic Island
        self.yield_island.tick(now, dt);

        // Data-driven Typing Pointer Policy
        let typing_caret_mode =
            is_active && self.mood == "typing" && (now - self.last_mouse_cue_sec) > 0.22;
        let hide_pointer_for_typing = typing_caret_mode
            && self.cfg.cursor_mode == "fx_pointer"
            && self.cfg.typing_pointer_policy == "hide_during_typing";
        let target_ptr_mul = if hide_pointer_for_typing {
            0.0
        } else if typing_caret_mode && self.cfg.typing_pointer_policy == "auto_dim" {
            0.24
        } else {
            1.0
        };
        self.fx_pointer_opacity_mul =
            lerp(self.fx_pointer_opacity_mul, target_ptr_mul, (dt * 10.0).min(1.0));

        // SFX-INV-12: Strictly suppress OS cursor ONLY while AI is actively performing injected control
        // (or explicit visual preview). NEVER suppress the user's physical OS cursor on non-injected human
        // events, even when watchMode == "all_inputs" and cursorMode == "fx_pointer"!
        let is_human_event =
            self.last_cue_source == "os_physical" || self.last_cue_source == "human_preempt";
        let is_semantic_uia = self.last_cue_source == "cua_uia_semantic";
        let has_active_injected_control = !is_human_event
            && !is_semantic_uia
            && (self.last_cue_source == "os_injected"
                || (self.cfg.watch_mode == "injected_only"
                    && (now - self.last_injected_sec) < 1.8));
        let want_suppress_cursor = self.visible
            && self.cfg.enabled
            && self.ai_session_active
            && is_active
            && !self.masked
            && !self.yield_island.active
            && self.master_fade > 0.05
            && !hide_pointer_for_typing
            && (self.cfg.cursor_mode == "fx_pointer" || self.cfg.cursor_mode == "hidden")
            && self.mood != "alert"
            && self.mood != "waiting"
            && (self.is_preview_running || has_active_injected_control);

        let want_visible = !self.masked && (self.master_fade > 0.002 || self.yield_island.active);
        (want_visible, want_suppress_cursor)
    }

    fn step_actor_kinematics(&mut self, now: f64, dt: f64) {
        // 2PC Handoff anchor lock (keep actor locked at exact fromAnchor during initial Porter-Duff cover ramp)
        if let Some(ref ho) = self.handoff {
            if now < ho.lock_until_sec {
                self.actor_x = ho.from_anchor.0;
                self.actor_y = ho.from_anchor.1;
                self.actor_vx = 0.0;
                self.actor_vy = 0.0;
                self.anchor_x = ho.from_anchor.0;
                self.anchor_y = ho.from_anchor.1;
                self.hop_arc_y = 0.0;
                self.is_chasing = false;
                return;
            }
        }

        let (ax, ay, cl) = if let Some(ref ho) = self.handoff {
            if ho.homing_active {
                if let Some((rx, ry)) = ho.return_anchor {
                    (rx, ry, self.anchor_clearance_logical)
                } else {
                    self.solve_polite_anchor(self.target_x, self.target_y)
                }
            } else {
                self.solve_polite_anchor(self.target_x, self.target_y)
            }
        } else {
            self.solve_polite_anchor(self.target_x, self.target_y)
        };
        self.anchor_x = ax;
        self.anchor_y = ay;
        self.anchor_clearance_logical = cl;

        self.squash_x = lerp(self.squash_x, 1.0, (dt * 12.0).clamp(0.0, 1.0));
        self.squash_y = lerp(self.squash_y, 1.0, (dt * 12.0).clamp(0.0, 1.0));

        // Reduced-motion accessibility: skip spatial flight arcs, snap directly to polite anchor
        if self.reduced_motion {
            self.actor_x = ax;
            self.actor_y = ay;
            self.actor_vx = 0.0;
            self.actor_vy = 0.0;
            self.hop_p = 1.0;
            self.hop_arc_y = 0.0;
            self.actor_bank_deg = 0.0;
            self.is_chasing = false;
            return;
        }

        // Critically-damped 2D spring dynamics (Contract v3-B: preserves momentum cleanly across mid-flight retargets!)
        let d = dist(self.actor_x, self.actor_y, ax, ay);
        let hop_trigger = self.scale_f(52.0);
        if d > hop_trigger && !self.is_chasing {
            self.is_chasing = true;
            self.chase_start_sec = now;
            self.total_chases += 1;
            self.hop_start_x = self.actor_x;
            self.hop_start_y = self.actor_y;
            self.hop_target_x = ax;
            self.hop_target_y = ay;
            self.hop_p = 0.0;
            self.squash_x = 0.86;
            self.squash_y = 1.18;
        }

        // Spring parameters: response ~0.36s (omega = 17.5 rad/s), damping ratio zeta = 0.86
        let omega = if self.is_holding { 21.0 } else { 17.5 };
        let zeta = 0.86;
        let step_dt = dt.clamp(0.004, 0.04);
        let disp_x = self.actor_x - ax;
        let disp_y = self.actor_y - ay;
        let acc_x = -(omega * omega) * disp_x - 2.0 * zeta * omega * self.actor_vx;
        let acc_y = -(omega * omega) * disp_y - 2.0 * zeta * omega * self.actor_vy;
        self.actor_vx += acc_x * step_dt;
        self.actor_vy += acc_y * step_dt;
        self.actor_x += self.actor_vx * step_dt;
        self.actor_y += self.actor_vy * step_dt;

        let post_d = dist(self.actor_x, self.actor_y, ax, ay);
        let speed = (self.actor_vx * self.actor_vx + self.actor_vy * self.actor_vy).sqrt();

        if self.is_chasing {
            let total_d = dist(self.hop_start_x, self.hop_start_y, ax, ay).max(1.0);
            self.hop_p = (1.0 - (post_d / total_d).clamp(0.0, 1.0)).clamp(0.0, 1.0);
            let jump_h = (total_d * 0.18).clamp(self.scale_f(14.0), self.scale_f(72.0));
            self.hop_arc_y = (self.hop_p * std::f64::consts::PI).sin() * jump_h;

            let push_ghost = self
                .ghosts
                .last()
                .map(|g| (now - g.time_sec) > 0.028)
                .unwrap_or(true);
            if push_ghost && speed > self.scale_f(180.0) {
                self.ghosts.push(ActorGhost {
                    x: self.actor_x,
                    y: self.actor_y - self.hop_arc_y,
                    facing: self.actor_facing,
                    time_sec: now,
                });
                while self.ghosts.len() > 7 {
                    self.ghosts.remove(0);
                }
            }

            if post_d <= self.scale_f(10.0) && speed <= self.scale_f(90.0) {
                self.actor_x = ax;
                self.actor_y = ay;
                self.actor_vx = 0.0;
                self.actor_vy = 0.0;
                self.hop_p = 1.0;
                self.hop_arc_y = 0.0;
                self.actor_bank_deg = 0.0;
                self.squash_x = 1.20;
                self.squash_y = 0.82;
                self.is_chasing = false;
                self.landed_events += 1;
                if self.chase_start_sec > 0.0 {
                    self.last_chase_duration_ms = round1((now - self.chase_start_sec) * 1000.0);
                }
                let (lx, ly) = (self.actor_x, self.actor_y + self.scale_f(22.0));
                self.add_ripple(lx, ly, "landing_dust", 0.0, 0.34, "#F472B6");
            }
        } else {
            if self.typing_pulse > 0.08 {
                self.hop_arc_y =
                    (now * 16.0).sin().abs() * self.scale_f(4.5) * self.typing_pulse;
            } else if self.mood == "happy" && self.verdict_pulse > 0.1 {
                self.hop_arc_y =
                    (now * 11.0).sin().abs() * self.scale_f(14.0) * self.verdict_pulse;
            } else if self.wheel_surf_pulse > 0.08 {
                self.hop_arc_y = self.scale_f(10.0) * self.wheel_surf_pulse * -self.wheel_dir;
            } else {
                self.hop_arc_y = 0.0;
            }
            if post_d <= self.scale_f(1.5) && speed <= self.scale_f(15.0) {
                self.actor_x = ax;
                self.actor_y = ay;
                self.actor_vx = 0.0;
                self.actor_vy = 0.0;
            }
        }

        self.actor_facing = if self.target_x >= self.actor_x { 1 } else { -1 };
        let target_bank = (self.actor_vx * 0.008).clamp(-14.0, 14.0);
        self.actor_bank_deg =
            lerp(self.actor_bank_deg, target_bank, (step_dt * 12.0).clamp(0.0, 1.0));
    }

    pub fn build_status_json(&self, os_cursor_suppressed: bool) -> Value {
        let now = self.elapsed_sec();
        let dist_anchor = dist(self.actor_x, self.actor_y, self.anchor_x, self.anchor_y);
        let dist_target = dist(self.actor_x, self.actor_y, self.target_x, self.target_y);
        let eff_alpha = if self.masked {
            0.0
        } else {
            round3(self.master_fade)
        };
        let half_box = 190.0 * self.dpi_scale;
        let win_x = (self.actor_x - half_box).round() as i32;
        let win_y = (self.actor_y - half_box).round() as i32;
        let variant = self.cfg.active_variant(&self.cfg.skin);
        let active_volatile_leases: Vec<Value> = self
            .volatile_overlays
            .values()
            .filter(|ov| now < ov.expires_at_sec)
            .map(|ov| {
                json!({
                    "leaseId": ov.lease_id,
                    "owner": ov.owner,
                    "remainingMs": ((ov.expires_at_sec - now).max(0.0) * 1000.0).round() as i64
                })
            })
            .collect();

        json!({
            "ok": true,
            "service": "stage-fx",
            "buildId": self.build_id,
            "startedAt": self.started_at_ms,
            "pid": std::process::id(),
            "httpPort": self.http_port,
            "settingsUrl": format!("http://127.0.0.1:{}/settings", self.http_port),
            "visible": self.visible,
            "aiSessionActive": self.ai_session_active,
            "aiOnlyAutoHide": self.cfg.ai_only_auto_hide,
            "effectiveAlpha": eff_alpha,
            "edgeAlpha": if self.masked { 0.0 } else { round3(self.edge_fade) },
            "pillAlpha": if self.masked { 0.0 } else { round3(self.pill_fade) },
            "osCursorSuppressed": os_cursor_suppressed,
            "masked": self.masked,
            "mood": self.mood,
            "spritePose": self.sprite_pose,
            "actionPose": self.action_pose,
            "banner": self.banner,
            "held": self.is_holding,
            "skin": self.cfg.skin,
            "variant": variant,
            "cursorMode": self.cfg.cursor_mode,
            "cursorSkin": self.cfg.cursor_skin,
            "spritePackLoaded": self.cfg.sprite_pack_loaded(&self.plugin_root),
            "atlasLoaded": self.cfg.atlas_exists(),
            "watchMode": self.cfg.watch_mode,
            "followMode": self.cfg.follow_mode,
            "actorFxPolicy": self.cfg.actor_fx_policy,
            "excludeFromCapture": self.cfg.exclude_from_capture,
            "config": self.cfg.to_view(),
            "durableConfig": self.durable_cfg.to_view(),
            "activeVolatileLeases": active_volatile_leases,
            "eventCount": self.event_count,
            "hookEventCount": self.hook_event_count,
            "ignoredHumanEvents": self.ignored_human_events,
            "cursor": {
                "x": self.cursor_x.round() as i32,
                "y": self.cursor_y.round() as i32
            },
            "target": {
                "x": self.target_x.round() as i32,
                "y": self.target_y.round() as i32,
                "kind": self.target_kind,
                "source": self.target_source
            },
            "anchor": {
                "x": self.anchor_x.round() as i32,
                "y": self.anchor_y.round() as i32,
                "clearanceLogicalPx": round1(self.anchor_clearance_logical),
                "side": self.last_anchor_side
            },
            "actor": {
                "x": self.actor_x.round() as i32,
                "y": self.actor_y.round() as i32,
                "vx": round1(self.actor_vx),
                "vy": round1(self.actor_vy),
                "facing": self.actor_facing,
                "bankDeg": round2(self.actor_bank_deg),
                "hopArcY": round1(self.hop_arc_y),
                "squashX": round3(self.squash_x),
                "squashY": round3(self.squash_y),
                "chasing": self.is_chasing,
                "windowX": win_x,
                "windowY": win_y,
                "staticCornerDisk": false
            },
            "metrics": {
                "distToAnchorPx": round2(dist_anchor),
                "distToTargetPx": round2(dist_target),
                "distToTargetLogicalPx": round1(dist_target / self.dpi_scale),
                "lastChaseDurationMs": self.last_chase_duration_ms,
                "totalChases": self.total_chases,
                "landedEvents": self.landed_events,
                "caretResolutions": self.caret_resolutions,
                "uiaCaretQueries": crate::uia_caret::uia_caret_query_count()
            },
            "telemetry": {
                "eventsReceived": self.telemetry_events_received,
                "activeHudLocks": self.hud_locks.len(),
                "sessionTagsCount": self.session_injected_tags.len()
            },
            "systemLightTheme": self.system_light_theme,
            "handoffActive": self.handoff.is_some(),
            "screen": {
                "x": self.screen_x,
                "y": self.screen_y,
                "width": self.screen_w,
                "height": self.screen_h,
                "logicalWidth": (self.screen_w as f64 / self.dpi_scale).round() as i32,
                "logicalHeight": (self.screen_h as f64 / self.dpi_scale).round() as i32,
                "dpiScale": round2(self.dpi_scale)
            },
            "yield": self.yield_island.to_json(now)
        })
    }

    /// Rich 60Hz logical-coordinate frame payload matching `ui/stage.html` `window.__STAGE_FX_SYNC__(frame)`.
    pub fn build_stage_frame_json(&self, os_cursor_suppressed: bool) -> Value {
        let now = self.elapsed_sec();
        let dpi = self.dpi_scale.max(1.0);
        let inv_dpi = 1.0 / dpi;
        let is_active = self.is_holding || now < self.active_until_sec;
        let typing_caret_mode =
            is_active && self.mood == "typing" && (now - self.last_mouse_cue_sec) > 0.22;
        let hide_pointer_for_typing = typing_caret_mode
            && self.cfg.cursor_mode == "fx_pointer"
            && self.cfg.typing_pointer_policy == "hide_during_typing";
        let draw_fx_pointer_now = is_active
            && self.cfg.cursor_mode == "fx_pointer"
            && !hide_pointer_for_typing
            && self.fx_pointer_opacity_mul > 0.03;

        let ptr_x = if self.is_preview_running {
            self.target_x
        } else {
            self.cursor_x
        };
        let ptr_y = if self.is_preview_running {
            self.target_y
        } else {
            self.cursor_y
        };
        let ptr_vx = (self.cursor_x - self.prev_cursor_x) * 60.0 * inv_dpi;
        let ptr_vy = (self.cursor_y - self.prev_cursor_y) * 60.0 * inv_dpi;

        let fsm_state = if self.masked {
            "MASKED_FOR_CAPTURE"
        } else if !self.visible || !self.cfg.enabled {
            "DORMANT"
        } else if self.mood == "waiting" {
            "MANUAL_TAKEOVER_CUE"
        } else if self.is_holding {
            "PERFORMING_HOLD"
        } else if self.is_chasing {
            "CHASING_TARGET"
        } else if self.mood == "typing" {
            "PERFORMING_TYPING"
        } else if self.mood == "happy" || self.mood == "blush" {
            "PERFORMING_VERDICT"
        } else if is_active {
            "PERFORMING_MOVE"
        } else {
            "STANDBY"
        };

        let eff_alpha = if self.masked {
            0.0
        } else {
            round3(self.master_fade)
        };

        let ox = self.screen_x as f64;
        let oy = self.screen_y as f64;
        let trail_json: Vec<Value> = self
            .trail
            .iter()
            .map(|s| {
                json!({
                    "x": round1((s.x - ox) * inv_dpi),
                    "y": round1((s.y - oy) * inv_dpi),
                    "age": round3((now - s.time_sec).max(0.0)),
                    "maxAge": 0.44,
                    "speed": round1(s.speed * inv_dpi),
                })
            })
            .collect();

        let ripples_json: Vec<Value> = self
            .ripples
            .iter()
            .map(|r| {
                json!({
                    "id": r.id,
                    "x": round1((r.x - ox) * inv_dpi),
                    "y": round1((r.y - oy) * inv_dpi),
                    "style": r.style,
                    "delta": round1(r.delta),
                    "age": round3((now - r.start_sec).max(0.0)),
                    "maxAge": round3(r.duration_sec),
                    "color": r.color,
                })
            })
            .collect();

        // Synthesize lightweight burst sparks from fresh click / key ripples for Layer 5 shimmer
        let mut sparks_json: Vec<Value> = Vec::new();
        for r in &self.ripples {
            let age = (now - r.start_sec).max(0.0);
            let max_age = 0.42;
            if age < max_age
                && matches!(
                    r.style.as_str(),
                    "click_burst" | "key_wave" | "lock_in" | "success_ring"
                )
            {
                let base_x = (r.x - ox) * inv_dpi;
                let base_y = (r.y - oy) * inv_dpi;
                let count = if r.style == "key_wave" { 3 } else { 5 };
                for k in 0..count {
                    let seed = (r.id.wrapping_mul(131) + k as u64 * 37) as f64;
                    let ang = (seed % 360.0).to_radians();
                    let spd = 28.0 + ((seed * 1.7) % 44.0);
                    let sx = base_x + ang.cos() * spd * age;
                    let sy = base_y + ang.sin() * spd * age - 14.0 * age + 42.0 * age * age;
                    sparks_json.push(json!({
                        "x": round1(sx),
                        "y": round1(sy),
                        "age": round3(age),
                        "maxAge": max_age,
                        "size": if k % 2 == 0 { 5.2 } else { 3.6 },
                        "color": r.color,
                    }));
                }
            }
        }

        let actor_logical_x = (self.actor_x - ox) * inv_dpi;
        let actor_logical_y = (self.actor_y - self.hop_arc_y - oy) * inv_dpi;

        let hud_locks_json: Vec<Value> = self
            .hud_locks
            .iter()
            .map(|h| {
                json!({
                    "id": h.id,
                    "x": round1((h.x - ox) * inv_dpi),
                    "y": round1((h.y - oy) * inv_dpi),
                    "w": round1(h.w * inv_dpi),
                    "h": round1(h.h * inv_dpi),
                    "verbLabel": h.verb_label,
                    "controlType": h.control_type,
                    "tier": h.tier,
                    "age": round3((now - h.start_sec).max(0.0)),
                    "maxAge": round3(h.duration_sec),
                })
            })
            .collect();

        let hud_grid_json: Value = match self.hud_grid {
            Some(ref g) => json!({
                "tiles": g.tiles.iter().map(|(x, y, w, h)| json!({
                    "x": round1((x - ox) * inv_dpi),
                    "y": round1((y - oy) * inv_dpi),
                    "w": round1(w * inv_dpi),
                    "h": round1(h * inv_dpi),
                })).collect::<Vec<_>>(),
                "avoidRects": g.avoid_rects.iter().map(|(x, y, w, h)| json!({
                    "x": round1((x - ox) * inv_dpi),
                    "y": round1((y - oy) * inv_dpi),
                    "w": round1(w * inv_dpi),
                    "h": round1(h * inv_dpi),
                })).collect::<Vec<_>>(),
                "age": round3((now - g.start_sec).max(0.0)),
                "maxAge": round3(g.duration_sec),
            }),
            None => Value::Null,
        };

        let hud_motion_json: Value = match self.hud_motion_plan {
            Some(ref mp) => json!({
                "waypoints": mp.waypoints.iter().map(|(x, y)| json!([
                    round1((x - ox) * inv_dpi),
                    round1((y - oy) * inv_dpi),
                ])).collect::<Vec<_>>(),
                "profile": mp.profile,
                "age": round3((now - mp.start_sec).max(0.0)),
                "maxAge": round3(mp.duration_sec),
            }),
            None => Value::Null,
        };

        let hud_verdicts_json: Vec<Value> = self
            .hud_verdicts
            .iter()
            .map(|v| {
                json!({
                    "id": v.id,
                    "verdict": v.verdict,
                    "rect": v.rect.map(|(x, y, w, h)| json!({
                        "x": round1((x - ox) * inv_dpi),
                        "y": round1((y - oy) * inv_dpi),
                        "w": round1(w * inv_dpi),
                        "h": round1(h * inv_dpi),
                    })),
                    "age": round3((now - v.start_sec).max(0.0)),
                    "maxAge": round3(v.duration_sec),
                })
            })
            .collect();

        let hud_safety_json: Value = match self.hud_safety_banner {
            Some(ref sb) => json!({
                "level": sb.level,
                "text": sb.text,
                "allReleased": sb.all_released,
                "age": round3((now - sb.start_sec).max(0.0)),
                "maxAge": round3(sb.duration_sec),
            }),
            None => Value::Null,
        };

        json!({
            "screenX": self.screen_x,
            "screenY": self.screen_y,
            "screenW": (self.screen_w as f64 * inv_dpi).round() as i32,
            "screenH": (self.screen_h as f64 * inv_dpi).round() as i32,
            "dpiScale": round2(dpi),
            "nowSec": round3(now),
            "effectiveAlpha": eff_alpha,
            "windDown": round3(self.wind_down_progress),
            "systemLightTheme": self.system_light_theme,
            "handoffActive": self.handoff.is_some(),
            "aiSessionActive": self.ai_session_active,
            "osCursorSuppressed": os_cursor_suppressed,
            "masked": self.masked,
            "fsmState": fsm_state,
            "mood": self.mood,
            "spritePose": self.sprite_pose,
            "actionPose": self.action_pose,
            "held": self.is_holding,
            "banner": self.banner,
            "triggerSeq": self.trigger_seq,
            "actor": {
                "x": round1(actor_logical_x),
                "y": round1(actor_logical_y),
                "vx": round1(self.actor_vx * inv_dpi),
                "vy": round1(self.actor_vy * inv_dpi),
                "facing": self.actor_facing,
                "anchorX": round1((self.anchor_x - ox) * inv_dpi),
                "anchorY": round1((self.anchor_y - oy) * inv_dpi),
                "hopArcY": round1(self.hop_arc_y * inv_dpi),
                "chasing": self.is_chasing,
            },
            "target": {
                "x": round1((self.target_x - ox) * inv_dpi),
                "y": round1((self.target_y - oy) * inv_dpi),
                "kind": self.target_kind,
                "source": self.target_source,
            },
            "pointer": {
                "x": round1((ptr_x - ox) * inv_dpi),
                "y": round1((ptr_y - oy) * inv_dpi),
                "vx": round1(ptr_vx),
                "vy": round1(ptr_vy),
                "pressed": self.is_holding,
                "typingDimMul": round3(self.fx_pointer_opacity_mul),
                "visible": draw_fx_pointer_now,
            },
            "trail": trail_json,
            "ripples": ripples_json,
            "sparks": sparks_json,
            "hud": {
                "locks": hud_locks_json,
                "grid": hud_grid_json,
                "motionPlan": hud_motion_json,
                "verdicts": hud_verdicts_json,
                "safetyBanner": hud_safety_json,
            },
            "yield": self.yield_island.to_json(now),
            "config": self.cfg.to_view(),
        })
    }
}

pub fn dist(x0: f64, y0: f64, x1: f64, y1: f64) -> f64 {
    let dx = x1 - x0;
    let dy = y1 - y0;
    (dx * dx + dy * dy).sqrt()
}

pub fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

pub fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

pub fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

pub fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

pub fn val_as_bool(v: &Value) -> Option<bool> {
    if let Some(b) = v.as_bool() {
        return Some(b);
    }
    if let Some(n) = v.as_i64() {
        return Some(n != 0);
    }
    if let Some(s) = v.as_str() {
        if s.eq_ignore_ascii_case("true") || s == "1" {
            return Some(true);
        }
        if s.eq_ignore_ascii_case("false") || s == "0" {
            return Some(false);
        }
    }
    None
}

pub fn val_as_f64(v: &Value) -> Option<f64> {
    if let Some(f) = v.as_f64() {
        return Some(f);
    }
    v.as_str().and_then(|s| s.trim().parse::<f64>().ok())
}

pub fn is_config_patch_key(key: &str) -> bool {
    matches!(
        key,
        "variants"
            | "skin"
            | "character"
            | "variant"
            | "watchMode"
            | "injectedSourceFilter"
            | "allowedInjectedTags"
            | "aiOnlyAutoHide"
            | "aiIdleHideMs"
            | "followMode"
            | "cursorMode"
            | "cursorSkin"
            | "actorScale"
            | "standoffDx"
            | "standoffSidePolicy"
            | "typingPointerPolicy"
            | "actorFxPolicy"
            | "typingIdleHideMs"
            | "yieldMode"
            | "yieldQuietWaitMs"
            | "yieldMaxRetries"
            | "enabled"
            | "showActor"
            | "showBeamToTarget"
            | "showCursorTrail"
            | "showClickRipples"
            | "showEdgeAura"
            | "showKeySparks"
            | "showStatusPill"
            | "showAiBadge"
            | "subscribeCuaTelemetry"
            | "excludeFromCapture"
            | "opacity"
            | "customSpritePath"
            | "customAtlasPath"
            | "customAtlasCols"
            | "customAtlasRows"
    )
}

pub fn apply_patch_to_config(cfg: &mut StageConfig, map: &serde_json::Map<String, Value>) {
    if let Some(Value::Object(vm)) = map.get("variants") {
        for (k, val) in vm {
            if let Some(vs) = val.as_str() {
                if !vs.trim().is_empty() {
                    cfg.set_variant(k, vs.trim());
                }
            }
        }
    }
    let has_explicit_variant = map
        .get("variant")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if let Some(raw_skin) = map
        .get("skin")
        .or_else(|| map.get("character"))
        .and_then(|v| v.as_str())
    {
        let (norm, inferred) = normalize_skin_alias(raw_skin);
        cfg.skin = norm.clone();
        if !has_explicit_variant {
            if let Some(iv) = inferred {
                cfg.set_variant(&norm, &iv);
            }
        }
    }
    if let Some(raw_var) = map.get("variant").and_then(|v| v.as_str()) {
        let trimmed = raw_var.trim();
        if !trimmed.is_empty() && !cfg.skin.is_empty() {
            let sk = cfg.skin.clone();
            cfg.set_variant(&sk, trimmed);
        }
    }
    if let Some(wm) = map.get("watchMode").and_then(|v| v.as_str()) {
        if matches!(wm, "injected_only" | "all_inputs" | "api_only") {
            cfg.watch_mode = wm.to_string();
        }
    }
    if let Some(isf) = map.get("injectedSourceFilter").and_then(|v| v.as_str()) {
        if matches!(isf, "signed_or_api" | "mouse_gated_injected" | "any_injected") {
            cfg.injected_source_filter = isf.to_string();
        }
    }
    if let Some(Value::Array(arr)) = map.get("allowedInjectedTags") {
        let mut parsed: Vec<String> = Vec::new();
        for item in arr.iter().take(16) {
            let tag_opt = if let Some(s) = item.as_str() {
                parse_extra_info_tag(s)
            } else if let Some(n) = item.as_u64() {
                (n != 0).then_some(n as usize)
            } else {
                None
            };
            if let Some(tag) = tag_opt {
                let hex = format_extra_info_hex(tag);
                if !parsed.contains(&hex) {
                    parsed.push(hex);
                }
            }
        }
        if !parsed.is_empty() {
            cfg.allowed_injected_tags = parsed;
        }
    }
    if let Some(v) = map.get("aiOnlyAutoHide").and_then(val_as_bool) {
        cfg.ai_only_auto_hide = v;
    }
    if let Some(v) = map.get("aiIdleHideMs").and_then(val_as_i32) {
        cfg.ai_idle_hide_ms = v.clamp(400, 10000);
    }
    if let Some(fm) = map.get("followMode").and_then(|v| v.as_str()) {
        if matches!(fm, "chase_target" | "reticle_only") {
            cfg.follow_mode = fm.to_string();
        }
    }
    if let Some(cm) = map.get("cursorMode").and_then(|v| v.as_str()) {
        if matches!(cm, "native" | "fx_pointer" | "hidden") {
            cfg.cursor_mode = cm.to_string();
        }
    }
    if let Some(cs) = map.get("cursorSkin").and_then(|v| v.as_str()) {
        if matches!(cs, "prism_blade" | "star_wand" | "neon_paw" | "reticle_dot") {
            cfg.cursor_skin = cs.to_string();
        }
    }
    if let Some(v) = map.get("actorScale").and_then(val_as_f64) {
        cfg.actor_scale = v.clamp(0.65, 1.50);
    }
    if let Some(v) = map.get("standoffDx").and_then(val_as_i32) {
        cfg.standoff_dx = v.clamp(48, 120);
    }
    if let Some(sp) = map.get("standoffSidePolicy").and_then(|v| v.as_str()) {
        if matches!(
            sp,
            "auto_window_fit" | "prefer_right" | "prefer_left" | "auto_screen_fit"
        ) {
            cfg.standoff_side_policy = sp.to_string();
        }
    }
    if let Some(tp) = map.get("typingPointerPolicy").and_then(|v| v.as_str()) {
        if matches!(tp, "auto_dim" | "keep_visible" | "hide_during_typing") {
            cfg.typing_pointer_policy = tp.to_string();
        }
    }
    if let Some(afp) = map.get("actorFxPolicy").and_then(|v| v.as_str()) {
        if matches!(afp, "auto" | "character_only" | "stage_enhanced") {
            cfg.actor_fx_policy = afp.to_string();
        }
    }
    if let Some(v) = map.get("typingIdleHideMs").and_then(val_as_i32) {
        cfg.typing_idle_hide_ms = v.clamp(400, 5000);
    }
    if let Some(ym) = map.get("yieldMode").and_then(|v| v.as_str()) {
        if matches!(ym, "island_retry" | "immediate_cancel") {
            cfg.yield_mode = ym.to_string();
        }
    }
    if let Some(v) = map.get("yieldQuietWaitMs").and_then(val_as_i32) {
        cfg.yield_quiet_wait_ms = v.clamp(800, 10000);
    }
    if let Some(v) = map.get("yieldMaxRetries").and_then(val_as_i32) {
        cfg.yield_max_retries = v.clamp(1, 5);
    }
    if let Some(v) = map.get("enabled").and_then(val_as_bool) {
        cfg.enabled = v;
    }
    if let Some(v) = map.get("showActor").and_then(val_as_bool) {
        cfg.show_actor = v;
    }
    if let Some(v) = map.get("showBeamToTarget").and_then(val_as_bool) {
        cfg.show_beam_to_target = v;
    }
    if let Some(v) = map.get("showCursorTrail").and_then(val_as_bool) {
        cfg.show_cursor_trail = v;
    }
    if let Some(v) = map.get("showClickRipples").and_then(val_as_bool) {
        cfg.show_click_ripples = v;
    }
    if let Some(v) = map.get("showEdgeAura").and_then(val_as_bool) {
        cfg.show_edge_aura = v;
    }
    if let Some(v) = map.get("showKeySparks").and_then(val_as_bool) {
        cfg.show_key_sparks = v;
    }
    if let Some(v) = map.get("showStatusPill").and_then(val_as_bool) {
        cfg.show_status_pill = v;
    }
    if let Some(v) = map.get("showAiBadge").and_then(val_as_bool) {
        cfg.show_ai_badge = v;
    }
    if let Some(v) = map.get("subscribeCuaTelemetry").and_then(val_as_bool) {
        cfg.subscribe_cua_telemetry = v;
    }
    if let Some(v) = map.get("excludeFromCapture").and_then(val_as_bool) {
        cfg.exclude_from_capture = v;
    }
    if let Some(v) = map.get("opacity").and_then(val_as_f64) {
        cfg.opacity = v.clamp(0.15, 1.0);
    }
    if let Some(s) = map.get("customSpritePath").and_then(|v| v.as_str()) {
        cfg.custom_sprite_path = s.trim().to_string();
    }
    if let Some(s) = map.get("customAtlasPath").and_then(|v| v.as_str()) {
        cfg.custom_atlas_path = s.trim().to_string();
    }
    if let Some(v) = map.get("customAtlasCols").and_then(val_as_i32) {
        cfg.custom_atlas_cols = v.clamp(1, 32);
    }
    if let Some(v) = map.get("customAtlasRows").and_then(val_as_i32) {
        cfg.custom_atlas_rows = v.clamp(1, 32);
    }
}

pub fn val_as_i32(v: &Value) -> Option<i32> {
    if let Some(i) = v.as_i64() {
        return Some(i.clamp(i32::MIN as i64, i32::MAX as i64) as i32);
    }
    if let Some(f) = v.as_f64() {
        return Some(f.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32);
    }
    v.as_str().and_then(|s| s.trim().parse::<i32>().ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_test_state() -> (StageState, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "stage_fx_unit_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = fs::create_dir_all(&dir);
        let st = StageState::new(
            dir.clone(),
            dir.clone(),
            0,
            (0, 0, 1920, 1080),
            1.0,
            (960, 540),
            true,
            Some("sprite-hero"),
            Some("injected_only"),
            true,
            "dev".to_string(),
            1_700_000_000_000,
        );
        (st, dir)
    }

    #[test]
    fn volatile_overlay_never_contaminates_durable_cfg_and_auto_expires() {
        let (mut st, dir) = make_test_state();
        // Persist a durable baseline
        let mut base = serde_json::Map::new();
        base.insert("skin".to_string(), json!("sprite-hero"));
        base.insert("variant".to_string(), json!("gemini-neon"));
        base.insert("cursorMode".to_string(), json!("native"));
        st.apply_config_patch(&base, true);

        // Apply volatile preview with short TTL (persist: false)
        let mut vol = serde_json::Map::new();
        vol.insert("skin".to_string(), json!("arthropod"));
        vol.insert("variant".to_string(), json!("limbo"));
        vol.insert("cursorMode".to_string(), json!("hidden"));
        vol.insert("leaseId".to_string(), json!("preview-lease"));
        vol.insert("leaseTtlMs".to_string(), json!(300));
        st.apply_config_patch(&vol, false);

        assert_eq!(st.cfg.skin, "arthropod");
        assert_eq!(st.cfg.active_variant(&st.cfg.skin), "limbo");
        assert_eq!(st.cfg.cursor_mode, "hidden");
        // Durable cfg MUST remain completely uncontaminated!
        assert_eq!(st.durable_cfg.skin, "sprite-hero");
        assert_eq!(st.durable_cfg.cursor_mode, "native");

        // Trigger a durable save of an unrelated field (opacity) while volatile overlay is active
        let mut unrelated = serde_json::Map::new();
        unrelated.insert("opacity".to_string(), json!(0.88));
        st.apply_config_patch(&unrelated, true);

        // Disk settings.json MUST contain durable_cfg (sprite-hero / native), NEVER arthropod / hidden!
        let saved_raw = fs::read_to_string(&st.settings_file).expect("settings.json written");
        let saved: Value = serde_json::from_str(&saved_raw).expect("valid json");
        assert_eq!(saved["skin"], "sprite-hero");
        assert_eq!(saved["cursorMode"], "native");
        assert_eq!(saved["opacity"], 0.88);

        // Simulate TTL expiry
        let future_now = st.elapsed_sec() + 1.0;
        let (reaped, _, _) = st.reap_expired_overlays(future_now);
        assert!(reaped);
        assert_eq!(st.cfg.skin, "sprite-hero");
        assert_eq!(st.cfg.cursor_mode, "native");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cursor_polarity_never_suppresses_human_os_cursor_in_all_inputs_fx_pointer() {
        let (mut st, dir) = make_test_state();
        let mut cfg_patch = serde_json::Map::new();
        cfg_patch.insert("watchMode".to_string(), json!("all_inputs"));
        cfg_patch.insert("cursorMode".to_string(), json!("fx_pointer"));
        st.apply_config_patch(&cfg_patch, false);

        // Non-injected human physical mouse click in all_inputs + fx_pointer mode
        st.apply_cue("click", Some(500), Some(500), 0.0, "os_physical", "mouse_click", "", "human");
        st.master_fade = 0.96;
        let (_vis, suppress_human) = st.step_frame(0.016, Some((500, 500)), None);
        assert_eq!(
            suppress_human, false,
            "SFX-INV-12 polarity fix: NEVER suppress physical OS cursor on non-injected human events!"
        );

        // Injected AI mouse click in all_inputs + fx_pointer mode SHOULD suppress OS cursor
        st.last_injected_sec = st.elapsed_sec();
        st.apply_cue("click", Some(600), Some(600), 0.0, "os_injected", "mouse_click", "", "ai");
        st.master_fade = 0.96;
        let (_vis2, suppress_ai) = st.step_frame(0.016, Some((600, 600)), None);
        assert_eq!(
            suppress_ai, true,
            "Injected AI control in fx_pointer mode should suppress OS cursor"
        );

        // Subsequent non-injected human move immediately restores OS cursor
        st.apply_cue("move", Some(650), Some(650), 0.0, "os_physical", "mouse_move", "", "human");
        let (_vis3, suppress_after_human) = st.step_frame(0.016, Some((650, 650)), None);
        assert_eq!(suppress_after_human, false);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn release_lease_returns_immediately_ignoring_other_fields_and_no_zombie_lease() {
        let (mut st, dir) = make_test_state();
        let mut base = serde_json::Map::new();
        base.insert("skin".to_string(), json!("sprite-hero"));
        base.insert("opacity".to_string(), json!(0.96));
        st.apply_config_patch(&base, true);

        // Acquire a volatile lease
        let mut acq = serde_json::Map::new();
        acq.insert("leaseId".to_string(), json!("dir-lease-1"));
        acq.insert("leaseOwner".to_string(), json!("pet-director"));
        acq.insert("skin".to_string(), json!("arthropod"));
        acq.insert("opacity".to_string(), json!(0.50));
        acq.insert("leaseTtlMs".to_string(), json!(10000));
        st.apply_config_patch(&acq, false);
        assert_eq!(st.cfg.skin, "arthropod");
        assert_eq!(st.volatile_overlays.len(), 1);

        // Release lease WITH extra stale fields in the same payload (CONFIG-PATCH v2 B4)
        // Must delete lease and IMMEDIATELY return, ignoring extra fields and NOT creating a zombie lease!
        let mut rel = serde_json::Map::new();
        rel.insert("leaseId".to_string(), json!("dir-lease-1"));
        rel.insert("releaseLease".to_string(), json!(true));
        rel.insert("skin".to_string(), json!("stylized-craft"));
        rel.insert("opacity".to_string(), json!(0.40));
        st.apply_config_patch(&rel, false);

        assert_eq!(st.volatile_overlays.len(), 0, "releaseLease MUST NOT rebuild a zombie lease");
        assert_eq!(st.cfg.skin, "sprite-hero", "Effective skin must revert to durable");
        assert!((st.cfg.opacity - 0.96).abs() < 1e-4, "Effective opacity must revert to durable");
        assert_eq!(st.durable_cfg.skin, "sprite-hero", "Durable skin must remain untouched");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn virtual_screen_negative_coordinates_preserved_in_cue_and_frame() {
        let dir = std::env::temp_dir().join(format!("stage_fx_vscreen_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let mut st = StageState::new(
            dir.clone(),
            dir.clone(),
            0,
            (-1920, 0, 4800, 1620),
            2.0,
            (-960, 500),
            true,
            Some("sprite-hero"),
            Some("injected_only"),
            true,
            "test-build".to_string(),
            1_700_000_000_000,
        );
        st.apply_cue("click", Some(-1200), Some(400), 0.0, "os_injected", "mouse_click", "", "left-monitor");
        assert_eq!(st.target_x, -1200.0, "Negative left-monitor X must NOT be clamped to 0");
        assert_eq!(st.target_y, 400.0);
        let frame = st.build_stage_frame_json(false);
        // Window-local logical X = (-1200 - (-1920)) / 2.0 = 360.0
        assert_eq!(frame["target"]["x"], json!(360.0));
        assert_eq!(frame["target"]["y"], json!(200.0));
        assert_eq!(frame["screenX"], json!(-1920));
        let status = st.build_status_json(false);
        assert_eq!(status["buildId"], json!("test-build"));
        assert_eq!(status["startedAt"], json!(1_700_000_000_000u64));
        assert_eq!(status["screen"]["x"], json!(-1920));
        assert_eq!(status["screen"]["width"], json!(4800));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn custom_image_path_validation_enforces_a6() {
        let dir = std::env::temp_dir().join(format!("stage_fx_a6_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let ok_png = dir.join("ok.png");
        let bad_svg = dir.join("evil.svg");
        let bad_jpg = dir.join("bad.jpg");
        fs::write(&ok_png, b"\x89PNG\r\n\x1a\n").unwrap();
        fs::write(&bad_svg, b"<svg></svg>").unwrap();
        fs::write(&bad_jpg, b"\xff\xd8\xff").unwrap();

        assert!(crate::win32_ops::validate_custom_image_path(ok_png.to_str().unwrap()).is_ok());
        assert!(crate::win32_ops::validate_custom_image_path(bad_svg.to_str().unwrap()).is_err());
        assert!(crate::win32_ops::validate_custom_image_path(bad_jpg.to_str().unwrap()).is_err());
        assert!(crate::win32_ops::validate_custom_image_path(r"\\attacker\share\x.png").is_err());
        assert!(crate::win32_ops::validate_custom_image_path(r"\\?\C:\Windows\x.png").is_err());
        assert!(crate::win32_ops::validate_custom_image_path(r"\\.\PhysicalDrive0").is_err());
        assert!(crate::win32_ops::validate_custom_image_path("relative/ok.png").is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unsigned_ime_injected_key_and_physical_key_never_wake_or_open_yield_island() {
        let (mut st, dir) = make_test_state();
        assert_eq!(st.cfg.watch_mode, "injected_only");
        assert_eq!(st.cfg.injected_source_filter, "signed_or_api");
        assert_eq!(st.cfg.yield_mode, "island_retry");
        assert!(!st.ai_session_active);
        assert!(!st.yield_island.active);

        // Simulate Chinese IME commit sending LLKHF_INJECTED with extra_info = 0
        let r1 = st.handle_hook_event_at(
            HookEvent::KeyPulse {
                injected: true,
                extra_info: 0,
            },
            Some((400, 300)),
            10.0,
        );
        assert!(!r1.wake_render);
        assert!(!r1.need_restore_cursor);
        assert!(!st.ai_session_active, "Unsigned IME injection must NEVER wake AI session");
        assert!(st.last_injected_sec < 0.0, "Unsigned IME injection must NEVER stamp last_injected_sec");
        assert_eq!(st.hook_event_count, 0);
        assert!(!st.yield_island.active);

        // Follow-up physical keystroke from the user MUST stay 100% silent and NEVER pop Yield Island
        let r2 = st.handle_hook_event_at(
            HookEvent::KeyPulse {
                injected: false,
                extra_info: 0,
            },
            Some((400, 300)),
            10.1,
        );
        assert!(!r2.wake_render);
        assert!(!r2.need_restore_cursor);
        assert!(!st.ai_session_active);
        assert!(!st.yield_island.active, "Physical keystroke after IME commit must NEVER open yield_island");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn signed_tag_wakes_and_physical_preempt_silently_fades_without_opening_yield_island() {
        let (mut st, dir) = make_test_state();
        assert_eq!(st.cfg.injected_source_filter, "signed_or_api");
        assert_eq!(st.cfg.yield_mode, "island_retry");

        // Signed automated mouse click (AGYCUA01) wakes session cleanly
        let r_ai = st.handle_hook_event_at(
            HookEvent::Mouse {
                kind: MouseKind::LeftDown,
                x: 520,
                y: 340,
                injected: true,
                extra_info: DEFAULT_ALLOWED_INJECTED_TAG,
            },
            None,
            20.0,
        );
        assert!(r_ai.wake_render);
        assert!(!r_ai.need_restore_cursor);
        assert!(st.ai_session_active);
        assert_eq!(st.hook_event_count, 1);
        assert!((st.last_injected_sec - 20.0).abs() < 1e-6);

        // Physical human mouse click immediately preempts: silent fade + restore cursor, NEVER opens yield_island!
        let r_human_mouse = st.handle_hook_event_at(
            HookEvent::Mouse {
                kind: MouseKind::LeftDown,
                x: 600,
                y: 400,
                injected: false,
                extra_info: 0,
            },
            None,
            20.3,
        );
        assert!(r_human_mouse.wake_render);
        assert!(r_human_mouse.need_restore_cursor);
        assert_eq!(st.mood, "alert");
        assert_eq!(st.action_pose, "yield_step");
        assert!(st.last_injected_sec < 0.0);
        assert!(
            !st.yield_island.active,
            "Passive mouse hook preempt must NEVER spontaneously open yield_island"
        );

        // Re-wake with signed keyboard beat and preempt via physical keyboard: still NEVER opens yield_island!
        let r_ai_key = st.handle_hook_event_at(
            HookEvent::KeyPulse {
                injected: true,
                extra_info: DEFAULT_ALLOWED_INJECTED_TAG,
            },
            Some((520, 340)),
            25.0,
        );
        assert!(r_ai_key.wake_render);
        assert!(st.ai_session_active);

        let r_human_key = st.handle_hook_event_at(
            HookEvent::KeyPulse {
                injected: false,
                extra_info: 0,
            },
            None,
            25.2,
        );
        assert!(r_human_key.wake_render);
        assert!(r_human_key.need_restore_cursor);
        assert_eq!(st.action_pose, "yield_step");
        assert!(st.last_injected_sec < 0.0);
        assert!(
            !st.yield_island.active,
            "Passive keyboard hook preempt must NEVER spontaneously open yield_island"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn explicit_yield_island_prompt_works_and_debounces_external_human_activity() {
        let (mut st, dir) = make_test_state();

        // Explicit authenticated /api/yield-prompt opens yield_island
        let _waiter = st.yield_island.begin_prompt(
            "检测到真人操作 · 已礼让暂停".to_string(),
            1,
            3,
            3500,
            25000,
            30.0,
        );
        assert!(st.yield_island.active);
        let initial_deadline = st.yield_island.countdown_deadline_sec;
        assert!((initial_deadline - 33.5).abs() < 1e-6);

        // External physical mouse move outside the top-center island extends the countdown deadline
        let r_ext_mouse = st.handle_hook_event_at(
            HookEvent::Mouse {
                kind: MouseKind::Move,
                x: 200,
                y: 800,
                injected: false,
                extra_info: 0,
            },
            None,
            31.2,
        );
        assert!(r_ext_mouse.wake_render);
        assert!(st.yield_island.active);
        assert!(
            st.yield_island.countdown_deadline_sec > initial_deadline,
            "External human mouse activity should debounce active yield_island deadline"
        );

        // External physical keyboard beat also debounces the active yield_island
        let after_mouse_deadline = st.yield_island.countdown_deadline_sec;
        let r_ext_key = st.handle_hook_event_at(
            HookEvent::KeyPulse {
                injected: false,
                extra_info: 0,
            },
            None,
            32.0,
        );
        assert!(r_ext_key.wake_render);
        assert!(st.yield_island.countdown_deadline_sec > after_mouse_deadline);

        // Resolving explicitly closes yield_island cleanly
        assert!(st.yield_island.resolve("cancel", "user_button", 32.5));
        assert!(!st.yield_island.active);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mouse_gated_injected_rejects_isolated_unsigned_keyboard_but_accepts_after_injected_mouse() {
        let (mut st, dir) = make_test_state();
        let mut patch = serde_json::Map::new();
        patch.insert("injectedSourceFilter".to_string(), json!("mouse_gated_injected"));
        st.apply_config_patch(&patch, false);
        assert_eq!(st.cfg.injected_source_filter, "mouse_gated_injected");

        // Isolated unsigned injected keystroke (IME) MUST be rejected when no injected mouse occurred
        let r_iso = st.handle_hook_event_at(
            HookEvent::KeyPulse {
                injected: true,
                extra_info: 0,
            },
            Some((300, 300)),
            40.0,
        );
        assert!(!r_iso.wake_render);
        assert!(!st.ai_session_active);
        assert_eq!(st.hook_event_count, 0);

        // Unsigned injected mouse click opens session in mouse_gated_injected mode
        let r_ms = st.handle_hook_event_at(
            HookEvent::Mouse {
                kind: MouseKind::LeftDown,
                x: 420,
                y: 360,
                injected: true,
                extra_info: 0,
            },
            None,
            41.0,
        );
        assert!(r_ms.wake_render);
        assert!(st.ai_session_active);
        assert_eq!(st.hook_event_count, 1);

        // Unsigned injected keyboard within 1.8s of injected mouse IS accepted
        let r_kb_ok = st.handle_hook_event_at(
            HookEvent::KeyPulse {
                injected: true,
                extra_info: 0,
            },
            Some((420, 360)),
            41.6,
        );
        assert!(r_kb_ok.wake_render);
        assert_eq!(st.hook_event_count, 2);

        // After 1.8s window elapses without mouse activity, unsigned keyboard is rejected again
        let r_kb_late = st.handle_hook_event_at(
            HookEvent::KeyPulse {
                injected: true,
                extra_info: 0,
            },
            Some((420, 360)),
            43.2,
        );
        assert!(!r_kb_late.wake_render);
        assert_eq!(st.hook_event_count, 2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_settings_without_injected_source_filter_falls_back_to_signed_or_api() {
        let (mut st, dir) = make_test_state();
        // Write a legacy settings.json lacking injectedSourceFilter & allowedInjectedTags
        fs::write(
            &st.settings_file,
            r#"{"enabled":true,"watchMode":"injected_only","skin":"sprite-hero","opacity":0.92}"#,
        )
        .unwrap();

        st.load_settings();
        assert_eq!(st.cfg.injected_source_filter, "signed_or_api");
        assert_eq!(
            st.cfg.allowed_injected_tags,
            vec![DEFAULT_ALLOWED_INJECTED_TAG_HEX.to_string()]
        );
        assert!(st.cfg.is_allowed_extra_info(DEFAULT_ALLOWED_INJECTED_TAG));
        assert!(!st.cfg.is_allowed_extra_info(0));
        assert_eq!(parse_extra_info_tag("AGYCUA01"), Some(DEFAULT_ALLOWED_INJECTED_TAG));
        assert_eq!(
            parse_extra_info_tag("0x4147594355413031"),
            Some(DEFAULT_ALLOWED_INJECTED_TAG)
        );
        assert!((st.cfg.opacity - 0.92).abs() < 1e-4);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fencing_token_monotonic_per_owner_and_resets_on_new_boot() {
        let (mut st, dir) = make_test_state();

        // Monotonic increase succeeds
        assert!(st.check_and_record_fence("dir-a", Some(&json!({ "bootId": "boot-1", "seq": 10 }))).is_ok());
        assert!(st.check_and_record_fence("dir-a", Some(&json!({ "bootId": "boot-1", "seq": 10 }))).is_ok());
        assert!(st.check_and_record_fence("dir-a", Some(&json!({ "bootId": "boot-1", "seq": 12 }))).is_ok());

        // Stale seq on same bootId MUST be rejected
        assert!(st.check_and_record_fence("dir-a", Some(&json!({ "bootId": "boot-1", "seq": 11 }))).is_err());

        // Independent owner unaffected
        assert!(st.check_and_record_fence("dir-b", Some(&json!({ "bootId": "boot-1", "seq": 1 }))).is_ok());

        // New bootId resets monotonic window
        assert!(st.check_and_record_fence("dir-a", Some(&json!({ "bootId": "boot-2", "seq": 1 }))).is_ok());
        assert!(st.check_and_record_fence("dir-a", Some(&json!({ "bootId": "boot-2", "seq": 0 }))).is_err());

        // Backward compat: omitted fence always allowed
        assert!(st.check_and_record_fence("dir-a", None).is_ok());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_settings_json_backs_up_before_falling_back_to_defaults() {
        let (mut st, dir) = make_test_state();
        fs::write(&st.settings_file, "{not-valid-json").unwrap();
        st.load_settings();

        let backups: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|n| n.starts_with("settings.corrupt-") && n.ends_with(".json"))
            .collect();
        assert!(!backups.is_empty(), "Corrupt settings.json must be backed up before default fallback");
        assert_eq!(st.cfg.skin, "sprite-hero");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn volatile_overlays_capped_at_max_64() {
        let (mut st, dir) = make_test_state();
        for i in 0..80 {
            let mut m = serde_json::Map::new();
            m.insert("leaseId".to_string(), json!(format!("lease-{}", i)));
            m.insert("leaseTtlMs".to_string(), json!(30000));
            m.insert("opacity".to_string(), json!(0.9));
            st.apply_config_patch(&m, false);
        }
        assert!(
            st.volatile_overlays.len() <= MAX_VOLATILE_OVERLAYS,
            "volatile_overlays must stay bounded <= {}, got {}",
            MAX_VOLATILE_OVERLAYS,
            st.volatile_overlays.len()
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ai_typing_gate_skips_human_typing_and_polite_anchor_avoids_target_rect() {
        let (mut st, dir) = make_test_state();
        // Human non-injected keystroke MUST NOT trigger caret resolution
        assert!(!st.should_resolve_caret_for_hook(false, 0));
        // Unsigned injected keystroke (IME) in signed_or_api MUST NOT trigger caret resolution
        assert!(!st.should_resolve_caret_for_hook(true, 0));
        // Signed AI keystroke DOES trigger caret resolution
        assert!(st.should_resolve_caret_for_hook(true, DEFAULT_ALLOWED_INJECTED_TAG));

        // Dynamic sessionTag32 registered via telemetry (WoW64-safe 32-bit) is accepted; 0xFF515700 rejected
        st.register_session_tag32(0xFF51_5700);
        assert!(!st.should_resolve_caret_for_hook(true, 0xFF51_5700));
        st.register_session_tag32(0x4242_1337);
        assert!(st.should_resolve_caret_for_hook(true, 0x4242_1337));

        // Typing stance parks below typing line (dy > 0) and avoids active_target_rect
        st.mood = "typing".to_string();
        st.record_target_rect(480, 480, 620, 560, 5.0);
        let (ax, ay, _) = st.solve_polite_anchor(500.0, 500.0);
        assert!(ay > 500.0 || ax > 620.0 || ax < 480.0, "Actor must avoid targetRect & keep clear of typing line");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn handoff_2pc_cover_ramp_spring_convergence_and_cua_telemetry_hud() {
        let (mut st, dir) = make_test_state();
        st.prepare_handoff(
            "ho-unit-1".to_string(),
            (300.0, 260.0),
            Some((180.0, 200.0)),
            2400,
            "spring".to_string(),
            "homing".to_string(),
            None,
        );
        assert!(st.ai_session_active);
        assert!(st.handoff.is_some());
        assert!((st.actor_x - 300.0).abs() < 1e-3);
        assert!((st.actor_y - 260.0).abs() < 1e-3);

        // Step through initial cover ramp -> master_fade rises monotonically without dipping
        let (vis, _) = st.step_frame(0.03, None, None);
        assert!(vis);
        assert!(st.master_fade > 0.2);

        // CUA telemetry Tier 0 UIA focus lock wakes semantic HUD without suppressing OS cursor
        st.cfg.cursor_mode = "fx_pointer".to_string();
        let (wake, _) = st.apply_telemetry_event(
            "cua.uia_focus_lock",
            &json!({
                "rect": { "x": 320, "y": 240, "w": 110, "h": 34 },
                "controlType": "Button",
                "verbLabel": "发送",
                "tier": "tier0_uia"
            }),
        );
        assert!(wake);
        assert_eq!(st.hud_locks.len(), 1);
        let (_, sup_uia) = st.step_frame(0.016, None, None);
        assert!(!sup_uia, "Tier 0 UIA semantic lock MUST NOT suppress OS cursor");

        // CUA kill-switch receipt clears holding & asks to restore cursor
        st.is_holding = true;
        let (wake_ks, restore_ks) = st.apply_telemetry_event(
            "cua.safety_state",
            &json!({ "state": "KILL_SWITCH", "allReleased": true }),
        );
        assert!(wake_ks);
        assert!(restore_ks);
        assert!(!st.is_holding);
        assert!(st.hud_safety_banner.is_some());

        let _ = fs::remove_dir_all(&dir);
    }
}
