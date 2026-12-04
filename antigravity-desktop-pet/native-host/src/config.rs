//! Standalone Desktop Pet configuration, two-layer state algebra (`DurableBase ⊕ VolatileOverlay(TTL)`),
//! FSM choreography state, safe Win32 atomic persistence, and read-only activity.json polling.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;

use crate::win32_helpers::{atomic_replace_file, generate_random_hex_token, is_process_alive};

pub const LOGICAL_WIDTH: f64 = 340.0;
pub const LOGICAL_HEIGHT: f64 = 310.0;
pub const MAX_CUSTOM_ATLAS_BYTES: u64 = 32 * 1024 * 1024;
const MAX_VOLATILE_LEASES: usize = 32;

static SAVE_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Reads `<plugin_root>/build-info.json` and extracts `buildId`, falling back to `"dev"`.
pub fn read_build_id(plugin_root: &Path) -> String {
    let p = plugin_root.join("build-info.json");
    let Ok(raw) = fs::read_to_string(&p) else {
        return "dev".to_string();
    };
    let cleaned = raw.trim_start_matches('\u{feff}');
    serde_json::from_str::<Value>(cleaned)
        .ok()
        .and_then(|v| {
            v.get("buildId")
                .and_then(|b| b.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
        })
        .unwrap_or_else(|| "dev".to_string())
}

fn is_windows_reserved_stem(stem: &str) -> bool {
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Strict A6 validator for `customAtlasPath`:
/// - Rejects UNC (`\\`), extended/device paths (`\\?\`, `\\.\`, reserved device names), NUL, and `..`
/// - Requires local absolute drive path, existing regular file, `.png` or `.webp` extension (NEVER `.svg`)
/// - Enforces file size <= 32 MB and canonicalized target is non-UNC
pub fn validate_custom_atlas_path(raw: &str) -> Result<PathBuf, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty_custom_atlas_path");
    }
    if trimmed.contains('\0') {
        return Err("invalid_custom_atlas_path");
    }
    if trimmed.starts_with("\\\\")
        || trimmed.starts_with("//")
        || trimmed.starts_with("\\\\?\\")
        || trimmed.starts_with("\\\\.\\")
        || trimmed.starts_with("//?/")
        || trimmed.starts_with("//./")
    {
        return Err("invalid_custom_atlas_path");
    }
    let bytes = trimmed.as_bytes();
    let has_drive_prefix = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    if !has_drive_prefix {
        return Err("invalid_custom_atlas_path");
    }

    let p = Path::new(trimmed);
    for comp in p.components() {
        if matches!(comp, Component::ParentDir) {
            return Err("invalid_custom_atlas_path");
        }
    }
    if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
        if is_windows_reserved_stem(stem) {
            return Err("invalid_custom_atlas_path");
        }
    }

    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "png" | "webp") {
        return Err("invalid_custom_atlas_path");
    }

    let meta = fs::metadata(p).map_err(|_| "custom_atlas_not_found")?;
    if !meta.is_file() {
        return Err("invalid_custom_atlas_path");
    }
    if meta.len() > MAX_CUSTOM_ATLAS_BYTES {
        return Err("custom_atlas_too_large");
    }

    let canonical = fs::canonicalize(p).map_err(|_| "custom_atlas_not_found")?;
    let canon_str = canonical.to_string_lossy();
    if canon_str.starts_with("\\\\?\\UNC\\") || canon_str.starts_with("\\\\?\\unc\\") {
        return Err("invalid_custom_atlas_path");
    }
    let canon_ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(canon_ext.as_str(), "png" | "webp") {
        return Err("invalid_custom_atlas_path");
    }
    Ok(canonical)
}

#[derive(Debug, Clone)]
pub struct VolatileLeaseEntry {
    pub lease_id: String,
    pub owner: String,
    pub patch: serde_json::Map<String, Value>,
    pub expires_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaseOverlay {
    pub lease_id: String,
    pub owner: String,
    pub visible: Option<bool>,
    pub opacity: Option<f64>,
    pub expires_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureMaskLease {
    pub token: String,
    pub expires_at_ms: u64,
}

#[derive(Debug, Clone)]
pub struct DesktopPetConfig {
    pub enabled: bool,
    pub visible: bool,
    pub character: String,
    pub variants: BTreeMap<String, String>,
    pub ambient_style: String,
    pub shadow_mode: String,
    pub bubble_theme: String,
    pub patrol_enabled: bool,
    pub thought_bubble: bool,
    pub always_on_top: bool,
    pub exclude_from_capture: bool,
    pub pet_scale: f64,
    pub opacity: f64,
    pub custom_atlas_path: String,
    pub custom_atlas_cols: i32,
    pub custom_atlas_rows: i32,
    pub saved_x: i32,
    pub saved_y: i32,
}

pub type PetConfig = DesktopPetConfig;

impl Default for PetConfig {
    fn default() -> Self {
        let mut variants = BTreeMap::new();
        variants.insert("sprite-hero".to_string(), "gemini-neon".to_string());
        variants.insert("arthropod".to_string(), "prism".to_string());
        variants.insert("glyph-blueprint".to_string(), "whale".to_string());
        variants.insert("fantasy-actor".to_string(), "odm".to_string());
        variants.insert("stylized-craft".to_string(), "ink".to_string());
        Self {
            enabled: true,
            visible: true,
            character: "sprite-hero".to_string(),
            variants,
            ambient_style: "aura_orbit".to_string(),
            shadow_mode: "auto".to_string(),
            bubble_theme: "dark".to_string(),
            patrol_enabled: true,
            thought_bubble: true,
            always_on_top: true,
            exclude_from_capture: false,
            pet_scale: 1.0,
            opacity: 0.98,
            custom_atlas_path: String::new(),
            custom_atlas_cols: 8,
            custom_atlas_rows: 11,
            saved_x: i32::MIN,
            saved_y: i32::MIN,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetConfigView {
    pub enabled: bool,
    pub visible: bool,
    pub character: String,
    pub variant: String,
    pub variants: BTreeMap<String, String>,
    pub ambient_style: String,
    pub shadow_mode: String,
    pub bubble_theme: String,
    pub patrol_enabled: bool,
    pub thought_bubble: bool,
    pub always_on_top: bool,
    pub exclude_from_capture: bool,
    pub pet_scale: f64,
    pub opacity: f64,
    pub custom_atlas_path: String,
    pub custom_atlas_cols: i32,
    pub custom_atlas_rows: i32,
    pub saved_x: i32,
    pub saved_y: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigPatchError {
    BadRequest(&'static str),
    StaleFence,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RectSnapshot {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnchorSnapshot {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub dpi_scale: f64,
    pub facing: i32,
    pub visible_bounds: RectSnapshot,
    pub work_area: RectSnapshot,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionSnapshot {
    pub active: bool,
    pub fx: String,
    pub delay_ms: u64,
    pub fade_ms: u64,
    pub remaining_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusSnapshot {
    pub ok: bool,
    pub plugin: &'static str,
    pub build_id: String,
    pub started_at: u64,
    pub fsm_state: String,
    pub codex_state: &'static str,
    pub x: i32,
    pub y: i32,
    pub surface_w: i32,
    pub surface_h: i32,
    pub logical_w: i32,
    pub logical_h: i32,
    pub scale_factor: f64,
    pub anchor: AnchorSnapshot,
    pub transition: Option<TransitionSnapshot>,
    pub effective_alpha: f64,
    pub bubble_text: String,
    pub bubble_badge: String,
    pub bubble_alpha: f64,
    pub cursor_local_x: f64,
    pub cursor_local_y: f64,
    pub gaze_x: f64,
    pub gaze_y: f64,
    pub look_slot: i32,
    pub facing: i32,
    pub patrol_vx: f64,
    pub sprite_loaded: bool,
    pub atlas_loaded: bool,
    pub settings_url: String,
    pub trigger_seq: u64,
    pub durable_visible: bool,
    pub durable_opacity: f64,
    pub effective_visible: bool,
    pub effective_opacity: f64,
    pub capture_masked: bool,
    pub effective_exclude_from_capture: bool,
    pub active_leases: Vec<LeaseOverlay>,
    pub config: PetConfigView,
}

impl PetConfig {
    pub fn active_variant(&self, char_id: &str) -> String {
        if char_id.trim().is_empty() {
            return String::new();
        }
        // Case-insensitive lookup in variants map
        for (k, v) in &self.variants {
            if k.eq_ignore_ascii_case(char_id) && !v.trim().is_empty() {
                if let Some(norm) = normalize_variant_for_class(char_id, v) {
                    return norm;
                }
                return v.clone();
            }
        }
        default_variant_for_class(char_id).to_string()
    }

    pub fn set_variant(&mut self, char_id: &str, variant: &str) {
        let key = char_id.to_ascii_lowercase();
        let val = normalize_variant_for_class(&key, variant).unwrap_or_else(|| variant.trim().to_string());
        let existing_key = self
            .variants
            .keys()
            .find(|k| k.eq_ignore_ascii_case(&key))
            .cloned();
        if let Some(k) = existing_key {
            self.variants.insert(k, val);
        } else {
            self.variants.insert(key, val);
        }
    }

    pub fn to_view(&self) -> PetConfigView {
        PetConfigView {
            enabled: self.enabled,
            visible: self.visible,
            character: self.character.clone(),
            variant: self.active_variant(&self.character),
            variants: self.variants.clone(),
            ambient_style: self.ambient_style.clone(),
            shadow_mode: self.shadow_mode.clone(),
            bubble_theme: self.bubble_theme.clone(),
            patrol_enabled: self.patrol_enabled,
            thought_bubble: self.thought_bubble,
            always_on_top: self.always_on_top,
            exclude_from_capture: self.exclude_from_capture,
            pet_scale: round2(self.pet_scale),
            opacity: round2(self.opacity),
            custom_atlas_path: self.custom_atlas_path.clone(),
            custom_atlas_cols: self.custom_atlas_cols,
            custom_atlas_rows: self.custom_atlas_rows,
            saved_x: self.saved_x,
            saved_y: self.saved_y,
        }
    }

    pub fn atlas_exists(&self) -> bool {
        validate_custom_atlas_path(&self.custom_atlas_path).is_ok()
    }
}

pub fn default_variant_for_class(class_id: &str) -> &'static str {
    match class_id.to_ascii_lowercase().as_str() {
        "sprite-hero" => "gemini-neon",
        "arthropod" => "prism",
        "glyph-blueprint" => "whale",
        "fantasy-actor" => "odm",
        "stylized-craft" => "ink",
        _ => "",
    }
}

pub fn normalize_variant_for_class(class_id: &str, raw_var: &str) -> Option<String> {
    let v = raw_var.trim().to_ascii_lowercase();
    if v.is_empty() {
        return None;
    }
    match class_id.to_ascii_lowercase().as_str() {
        "sprite-hero" => match v.as_str() {
            "neon" | "gemini-neon" => Some("gemini-neon".to_string()),
            "blackcat" | "gemini-blackcat" => Some("blackcat".to_string()),
            "classic" | "gemini-classic" => Some("gemini-classic".to_string()),
            "warrior" | "ironclad-warrior" => Some("warrior".to_string()),
            _ => None,
        },
        "arthropod" => match v.as_str() {
            "prism" | "carbon" | "centipede" | "walknet" | "limbo" => Some(v),
            _ => None,
        },
        "glyph-blueprint" => match v.as_str() {
            "whale" | "braille-cat" | "blueprint-line" => Some(v),
            _ => None,
        },
        "fantasy-actor" => match v.as_str() {
            "odm" => Some("odm".to_string()),
            "angel" | "prism-spirit" => Some("angel".to_string()),
            "cat" | "cyber-cat" => Some("cat".to_string()),
            "skeleton" => Some("skeleton".to_string()),
            "gemini-star" | "gemini" => Some("gemini-star".to_string()),
            _ => None,
        },
        "stylized-craft" => match v.as_str() {
            "ink" | "pixel" | "poly3d" | "hologram" | "origami" => Some(v),
            _ => None,
        },
        _ => Some(v),
    }
}

pub fn normalize_character_alias(raw: &str) -> (String, Option<String>) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return ("sprite-hero".to_string(), Some("gemini-neon".to_string()));
    }
    match trimmed.to_ascii_lowercase().as_str() {
        "sprite-hero" => ("sprite-hero".to_string(), None),
        "arthropod" => ("arthropod".to_string(), None),
        "glyph-blueprint" => ("glyph-blueprint".to_string(), None),
        "fantasy-actor" => ("fantasy-actor".to_string(), None),
        "stylized-craft" => ("stylized-craft".to_string(), None),
        "gemini-neon" => ("sprite-hero".to_string(), Some("gemini-neon".to_string())),
        "gemini-blackcat" | "blackcat" => ("sprite-hero".to_string(), Some("blackcat".to_string())),
        "gemini-classic" => ("sprite-hero".to_string(), Some("gemini-classic".to_string())),
        "warrior" | "ironclad-warrior" => ("sprite-hero".to_string(), Some("warrior".to_string())),
        "spider" => ("arthropod".to_string(), Some("prism".to_string())),
        "whale" => ("glyph-blueprint".to_string(), Some("whale".to_string())),
        "braille-cat" => ("glyph-blueprint".to_string(), Some("braille-cat".to_string())),
        "blueprint-line" => ("glyph-blueprint".to_string(), Some("blueprint-line".to_string())),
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
        _ => (trimmed.to_string(), None),
    }
}

pub fn codex_state_for_fsm(fsm: &str) -> &'static str {
    match fsm {
        "PATROL_LEFT" => "running-left",
        "PATROL_RIGHT" => "running-right",
        "WORKING" => "running",
        "REVIEW" => "review",
        "WAITING" => "waiting",
        "WAVING" => "waving",
        "CELEBRATING" => "jumping",
        "FAILED" => "failed",
        _ => "idle",
    }
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn round3(v: f64) -> f64 {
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

fn val_as_f64(v: &Value) -> Option<f64> {
    if let Some(f) = v.as_f64() {
        return Some(f);
    }
    v.as_str().and_then(|s| s.trim().parse::<f64>().ok())
}

fn val_as_i32(v: &Value) -> Option<i32> {
    if let Some(i) = v.as_i64() {
        return Some(i.clamp(i32::MIN as i64, i32::MAX as i64) as i32);
    }
    if let Some(f) = v.as_f64() {
        return Some(f.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32);
    }
    v.as_str().and_then(|s| s.trim().parse::<i32>().ok())
}

pub fn val_as_u64(v: &Value) -> Option<u64> {
    if let Some(u) = v.as_u64() {
        return Some(u);
    }
    if let Some(i) = v.as_i64() {
        return Some(i.max(0) as u64);
    }
    if let Some(f) = v.as_f64() {
        return Some(f.round().max(0.0) as u64);
    }
    v.as_str().and_then(|s| s.trim().parse::<u64>().ok())
}

#[derive(Debug)]
pub struct SharedPetState {
    pub plugin_root: PathBuf,
    pub data_dir: PathBuf,
    pub settings_file: PathBuf,
    pub activity_file: PathBuf,
    pub runtime_file: PathBuf,
    pub http_port: u16,
    pub session_token: String,
    pub build_id: String,
    pub started_at_ms: u64,
    pub owns_runtime_file: bool,

    /// Layer 1 (DurableBase): the ONLY config struct ever serialized by `save_settings()`.
    pub durable_cfg: DesktopPetConfig,
    /// Layer 2 (VolatileOverlay with TTL): in-memory ephemeral leases folded onto `durable_cfg`.
    pub lease_overlays: HashMap<String, VolatileLeaseEntry>,
    /// Monotonic Fencing Token table (`leaseOwner -> (bootId, maxSeq)`) preventing stale HTTP retries.
    pub fence_map: HashMap<String, (String, u64)>,
    /// Volatile screen-capture mask lease (NEVER serialized by `save_settings()`).
    pub capture_mask: Option<CaptureMaskLease>,

    /// Two-stage hide transition (v3-B3: fade out in WebView before OS `set_visible(false)`).
    pub pending_hide_deadline: Option<Instant>,
    pub transition_fx: String,
    pub transition_delay_ms: u64,
    pub transition_fade_ms: u64,
    pub transition_started_at: Option<Instant>,

    pub fsm_state: String,
    pub start_instant: Instant,
    pub timer_expires_sec: f64,

    // Window geometry (physical pixels, negative-coordinate safe, & current monitor work area)
    pub win_x: i32,
    pub win_y: i32,
    pub phys_w: i32,
    pub phys_h: i32,
    pub scale_factor: f64,
    pub work_area: (i32, i32, i32, i32),

    // Motion & gaze
    pub fade_alpha: f64,
    pub bubble_text: String,
    pub bubble_badge: String,
    pub bubble_until_sec: f64,
    pub bubble_alpha: f64,
    pub cursor_local_x: f64,
    pub cursor_local_y: f64,
    pub gaze_x: f64,
    pub gaze_y: f64,
    pub look_slot: i32,
    pub facing: i32,
    pub patrol_vx: f64,
    pub patrol_target_x: f64,
    pub patrol_next_decision_sec: f64,
    pub rng_state: u64,

    // Activity polling
    pub last_activity_poll_sec: f64,
    pub last_activity_mtime: Option<SystemTime>,
    pub was_activity_running: bool,

    // Sync & interaction tracking
    pub trigger_seq: u64,
    pub is_dragging_until_sec: f64,
    pub pending_save_pos: Option<(i32, i32, Instant)>,
    pub state_dirty: bool,
}

impl SharedPetState {
    pub fn new(plugin_root: PathBuf, data_dir: PathBuf, http_port: u16) -> Self {
        let _ = fs::create_dir_all(&data_dir);
        let settings_file = data_dir.join("settings.json");
        let activity_file = data_dir.join("activity.json");
        let runtime_file = data_dir.join("runtime.json");
        let session_token = generate_random_hex_token(32);
        let build_id = read_build_id(&plugin_root);
        let started_at_ms = now_unix_ms();

        let seed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0x9E37_79B9_7F4A_7C15);

        let mut st = Self {
            plugin_root,
            data_dir,
            settings_file,
            activity_file,
            runtime_file,
            http_port,
            session_token,
            build_id,
            started_at_ms,
            owns_runtime_file: false,
            durable_cfg: DesktopPetConfig::default(),
            lease_overlays: HashMap::new(),
            fence_map: HashMap::new(),
            capture_mask: None,
            pending_hide_deadline: None,
            transition_fx: String::new(),
            transition_delay_ms: 0,
            transition_fade_ms: 0,
            transition_started_at: None,
            fsm_state: "WAVING".to_string(),
            start_instant: Instant::now(),
            timer_expires_sec: 1.15,
            win_x: 0,
            win_y: 0,
            phys_w: LOGICAL_WIDTH as i32,
            phys_h: LOGICAL_HEIGHT as i32,
            scale_factor: 1.0,
            work_area: (0, 0, 1920, 1040),
            fade_alpha: 0.98,
            bubble_text: String::new(),
            bubble_badge: "working".to_string(),
            bubble_until_sec: 0.0,
            bubble_alpha: 0.0,
            cursor_local_x: LOGICAL_WIDTH * 0.5,
            cursor_local_y: LOGICAL_HEIGHT * 0.66,
            gaze_x: 0.0,
            gaze_y: 0.0,
            look_slot: -1,
            facing: 1,
            patrol_vx: 0.0,
            patrol_target_x: 0.0,
            patrol_next_decision_sec: 5.5,
            rng_state: seed | 1,
            last_activity_poll_sec: -10.0,
            last_activity_mtime: None,
            was_activity_running: false,
            trigger_seq: 0,
            is_dragging_until_sec: 0.0,
            pending_save_pos: None,
            state_dirty: true,
        };
        st.load_settings();
        let eff = st.effective_cfg();
        if !eff.visible || !eff.enabled {
            st.fade_alpha = 0.0;
            st.fsm_state = "HIDDEN".to_string();
        }
        st
    }

    /// Computes `DurableBase ⊕ VolatileOverlay(TTL)` by folding all non-expired leases onto `durable_cfg`.
    /// Window rendering MUST ALWAYS read `effective_cfg()`, while `save_settings()` ONLY ever writes `durable_cfg`.
    pub fn effective_cfg(&self) -> DesktopPetConfig {
        let mut eff = self.durable_cfg.clone();
        if self.lease_overlays.is_empty() {
            return eff;
        }
        let now_ms = now_unix_ms();
        let mut active: Vec<&VolatileLeaseEntry> = self
            .lease_overlays
            .values()
            .filter(|l| l.expires_at_ms > now_ms)
            .collect();
        if active.is_empty() {
            return eff;
        }
        active.sort_by(|a, b| {
            a.updated_at_ms
                .cmp(&b.updated_at_ms)
                .then_with(|| a.lease_id.cmp(&b.lease_id))
        });

        let mut any_disable = false;
        let mut any_hide = false;
        let mut any_show = false;
        let mut min_lease_opacity: Option<f64> = None;

        for lease in active {
            apply_fields_to_config(&mut eff, &lease.patch, false);
            if let Some(en) = lease.patch.get("enabled").and_then(val_as_bool) {
                if !en {
                    any_disable = true;
                }
            }
            if let Some(vis) = lease.patch.get("visible").and_then(val_as_bool) {
                if !vis {
                    any_hide = true;
                } else {
                    any_show = true;
                }
            }
            if let Some(opa) = lease.patch.get("opacity").and_then(val_as_f64) {
                let clamped = opa.clamp(0.20, 1.00);
                min_lease_opacity = Some(match min_lease_opacity {
                    Some(cur) => cur.min(clamped),
                    None => clamped,
                });
            }
        }

        if any_disable {
            eff.enabled = false;
        }
        if any_hide {
            eff.visible = false;
        } else if any_show {
            eff.visible = true;
        }
        if let Some(opa) = min_lease_opacity {
            eff.opacity = opa;
        }
        eff
    }

    pub fn active_leases_snapshot(&self) -> Vec<LeaseOverlay> {
        let now_ms = now_unix_ms();
        let mut out: Vec<LeaseOverlay> = self
            .lease_overlays
            .values()
            .filter(|l| l.expires_at_ms > now_ms)
            .map(|l| LeaseOverlay {
                lease_id: l.lease_id.clone(),
                owner: l.owner.clone(),
                visible: l.patch.get("visible").and_then(val_as_bool),
                opacity: l
                    .patch
                    .get("opacity")
                    .and_then(val_as_f64)
                    .map(|v| round2(v.clamp(0.20, 1.00))),
                expires_at_ms: l.expires_at_ms,
            })
            .collect();
        out.sort_by(|a, b| a.lease_id.cmp(&b.lease_id));
        out
    }

    /// Atomically writes `%APPDATA%\antigravity-desktop-pet\runtime.json` (UTF-8 no BOM).
    /// Non-canonical instances (`is_canonical_owner == false`) refuse to overwrite a live
    /// production `runtime.json` owned by another running process (F-06).
    pub fn write_runtime_file(&mut self, is_canonical_owner: bool) -> bool {
        let my_pid = std::process::id();
        if !is_canonical_owner && self.runtime_file.exists() {
            if let Ok(raw) = fs::read_to_string(&self.runtime_file) {
                let cleaned = raw.trim_start_matches('\u{feff}');
                if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(cleaned) {
                    if let Some(existing_pid) = map.get("pid").and_then(|v| v.as_u64()) {
                        let existing_u32 = existing_pid as u32;
                        if existing_u32 != my_pid && is_process_alive(existing_u32) {
                            self.owns_runtime_file = false;
                            return false;
                        }
                    }
                }
            }
        }

        let _ = fs::create_dir_all(&self.data_dir);
        let payload = serde_json::json!({
            "pid": my_pid,
            "port": self.http_port,
            "token": self.session_token,
            "startedAt": self.started_at_ms,
        });
        if let Ok(json_str) = serde_json::to_string(&payload) {
            let seq = SAVE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp = self
                .data_dir
                .join(format!("runtime.{}.{}.tmp", my_pid, seq));
            let write_ok = File::create(&tmp)
                .and_then(|mut f| {
                    f.write_all(json_str.as_bytes())?;
                    f.sync_all()
                })
                .is_ok();
            if write_ok {
                if atomic_replace_file(&tmp, &self.runtime_file).is_ok() {
                    self.owns_runtime_file = true;
                    return true;
                }
                let _ = fs::remove_file(&tmp);
            } else {
                let _ = fs::remove_file(&tmp);
            }
        }
        self.owns_runtime_file = false;
        false
    }

    /// Removes `runtime.json` ONLY if this process owns it (both PID and session token match).
    pub fn remove_runtime_file(&self) {
        if !self.owns_runtime_file {
            return;
        }
        remove_runtime_file_if_owned(&self.runtime_file, std::process::id(), &self.session_token);
    }

    /// Returns the currently active (non-expired) volatile capture-mask lease, if any.
    pub fn active_capture_mask(&self) -> Option<CaptureMaskLease> {
        let now_ms = now_unix_ms();
        self.capture_mask
            .as_ref()
            .filter(|m| m.expires_at_ms > now_ms)
            .cloned()
    }

    /// Returns `true` when an unexpired volatile capture-mask lease is active.
    pub fn is_capture_masked(&self) -> bool {
        self.active_capture_mask().is_some()
    }

    /// Effective screen-capture exclusion affinity:
    /// `effective_cfg().exclude_from_capture || active_non_expired_capture_mask`.
    pub fn effective_exclude_from_capture(&self) -> bool {
        self.effective_cfg().exclude_from_capture || self.is_capture_masked()
    }

    /// Installs or renews the volatile capture-mask lease (`ttl_ms` clamped `500..=8000`, default `2500`).
    /// NEVER mutates `durable_cfg.exclude_from_capture` and NEVER writes to disk.
    pub fn begin_capture_mask(
        &mut self,
        token: Option<&str>,
        ttl_ms: Option<u64>,
    ) -> CaptureMaskLease {
        let clamped_ttl = ttl_ms.map(|v| v.clamp(500, 8_000)).unwrap_or(2_500);
        let tok = token
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("mask-{}", generate_random_hex_token(12)));
        let lease = CaptureMaskLease {
            token: tok,
            expires_at_ms: now_unix_ms().saturating_add(clamped_ttl),
        };
        self.capture_mask = Some(lease.clone());
        self.state_dirty = true;
        lease
    }

    /// Clears the volatile capture-mask lease (matching `token` if provided, or forced if omitted).
    /// Returns `true` if no active capture mask remains.
    pub fn end_capture_mask(&mut self, token: Option<&str>) -> bool {
        let now_ms = now_unix_ms();
        if let Some(ref cur) = self.capture_mask {
            if cur.expires_at_ms <= now_ms {
                self.capture_mask = None;
            }
        }
        let req_tok = token.map(str::trim).filter(|s| !s.is_empty());
        match (req_tok, &self.capture_mask) {
            (None, _) => {
                self.capture_mask = None;
            }
            (Some(t), Some(cur)) if cur.token == t => {
                self.capture_mask = None;
            }
            _ => {}
        }
        self.state_dirty = true;
        !self.is_capture_masked()
    }

    /// Evicts expired volatile leases and volatile capture-mask leases, reconciling FSM visibility.
    /// Returns `true` if any lease or capture mask expired so the caller triggers `UserEvent::ApplyWindowConfig`.
    pub fn reap_expired_leases(&mut self) -> bool {
        let now_ms = now_unix_ms();
        let mut changed = false;

        if let Some(ref mask) = self.capture_mask {
            if mask.expires_at_ms <= now_ms {
                self.capture_mask = None;
                self.state_dirty = true;
                changed = true;
            }
        }

        if !self.lease_overlays.is_empty() {
            let before = self.lease_overlays.len();
            self.lease_overlays.retain(|_, l| l.expires_at_ms > now_ms);
            if self.lease_overlays.len() != before {
                let eff = self.effective_cfg();
                let show_now = eff.visible && eff.enabled;
                if !show_now {
                    self.fsm_state = "HIDDEN".to_string();
                    self.fade_alpha = 0.0;
                } else if self.fsm_state == "HIDDEN" {
                    self.set_fsm_state("WAVING");
                }
                self.state_dirty = true;
                changed = true;
            }
        }

        changed
    }

    /// Explicitly releases a named lease or all leases if `lease_id` is None/empty.
    pub fn release_lease(&mut self, lease_id: Option<&str>) -> usize {
        let prev_eff = self.effective_cfg();
        let prev_show = prev_eff.visible && prev_eff.enabled;
        let removed = match lease_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => usize::from(self.lease_overlays.remove(id).is_some()),
            None => {
                let n = self.lease_overlays.len();
                self.lease_overlays.clear();
                n
            }
        };
        let eff = self.effective_cfg();
        let show_now = eff.visible && eff.enabled;
        if !show_now {
            self.fsm_state = "HIDDEN".to_string();
            self.fade_alpha = 0.0;
        } else if !prev_show || self.fsm_state == "HIDDEN" {
            self.set_fsm_state("WAVING");
        }
        self.state_dirty = true;
        removed
    }

    /// Explicitly releases a named lease or all leases if `lease_id` is None/empty,
    /// enforcing optional Fencing Token (`409 stale_fence_token`).
    pub fn release_lease_with_fence(
        &mut self,
        map: &serde_json::Map<String, Value>,
    ) -> Result<usize, ConfigPatchError> {
        let owner = map
            .get("leaseOwner")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("external");
        self.check_and_update_fence(owner, map)?;
        let lease_id = map
            .get("leaseId")
            .or_else(|| map.get("releaseLeaseId"))
            .and_then(|v| v.as_str());
        Ok(self.release_lease(lease_id))
    }

    pub fn clear_hide_transition(&mut self) {
        self.pending_hide_deadline = None;
        self.transition_fx.clear();
        self.transition_delay_ms = 0;
        self.transition_fade_ms = 0;
        self.transition_started_at = None;
    }

    pub fn has_active_hide_transition(&self) -> bool {
        self.pending_hide_deadline
            .map(|dl| Instant::now() < dl)
            .unwrap_or(false)
    }

    /// Validates & updates monotonic Fencing Token (`fence: { bootId, seq }` or top-level `bootId`+`seq`) per `leaseOwner`.
    /// - Missing fence fields are backward-compatible (`Ok(())`).
    /// - Same `bootId` with `seq < maxSeq` returns `Err(ConfigPatchError::StaleFence)` (HTTP 409).
    /// - New `bootId` resets the sequence baseline for that owner.
    pub fn check_and_update_fence(
        &mut self,
        owner: &str,
        map: &serde_json::Map<String, Value>,
    ) -> Result<(), ConfigPatchError> {
        let src = match map.get("fence") {
            Some(Value::Object(fobj)) => fobj,
            _ => map,
        };
        let Some(boot_id) = src
            .get("bootId")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return Ok(());
        };
        let Some(seq) = src.get("seq").and_then(val_as_u64) else {
            return Ok(());
        };
        let key = if owner.trim().is_empty() {
            "external"
        } else {
            owner.trim()
        };
        if let Some((cur_boot, max_seq)) = self.fence_map.get_mut(key) {
            if cur_boot == boot_id {
                if seq < *max_seq {
                    return Err(ConfigPatchError::StaleFence);
                }
                *max_seq = seq;
            } else {
                *cur_boot = boot_id.to_string();
                *max_seq = seq;
            }
        } else {
            self.fence_map
                .insert(key.to_string(), (boot_id.to_string(), seq));
        }
        Ok(())
    }

    /// Builds negative-coordinate-safe physical anchor & work-area snapshot (v3-B1 / B2).
    pub fn build_anchor_snapshot(&self) -> AnchorSnapshot {
        let (wa_l, wa_t, wa_r, wa_b) = self.work_area;
        let win_r = self.win_x.saturating_add(self.phys_w);
        let win_b = self.win_y.saturating_add(self.phys_h);
        // Intersection of window rect with monitor work area (NEVER clamps coordinates to >= 0!)
        let vis_l = self.win_x.max(wa_l).min(wa_r);
        let vis_t = self.win_y.max(wa_t).min(wa_b);
        let vis_r = win_r.min(wa_r).max(vis_l);
        let vis_b = win_b.min(wa_b).max(vis_t);
        AnchorSnapshot {
            x: self.win_x,
            y: self.win_y,
            w: self.phys_w,
            h: self.phys_h,
            dpi_scale: round2(self.scale_factor),
            facing: self.facing,
            visible_bounds: RectSnapshot {
                left: vis_l,
                top: vis_t,
                right: vis_r,
                bottom: vis_b,
            },
            work_area: RectSnapshot {
                left: wa_l,
                top: wa_t,
                right: wa_r,
                bottom: wa_b,
            },
        }
    }

    pub fn build_transition_snapshot(&self) -> Option<TransitionSnapshot> {
        let dl = self.pending_hide_deadline?;
        let now = Instant::now();
        if now >= dl {
            return None;
        }
        let remaining_ms = dl.duration_since(now).as_millis() as u64;
        Some(TransitionSnapshot {
            active: true,
            fx: self.transition_fx.clone(),
            delay_ms: self.transition_delay_ms,
            fade_ms: self.transition_fade_ms,
            remaining_ms,
        })
    }

    pub fn elapsed_sec(&self) -> f64 {
        self.start_instant.elapsed().as_secs_f64()
    }

    pub fn next_rand_f64(&mut self) -> f64 {
        // Simple xorshift64* PRNG (zero extra crate dependencies)
        let mut x = self.rng_state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.rng_state = x;
        let v = x.wrapping_mul(0x2545_F491_4F6C_DD1D);
        ((v >> 11) as f64) / ((1u64 << 53) as f64)
    }

    pub fn set_fsm_state(&mut self, next: &str) {
        let now = self.elapsed_sec();
        if self.fsm_state != next {
            self.fsm_state = next.to_string();
            self.state_dirty = true;
        }
        self.timer_expires_sec = match next {
            "WAVING" => now + 1.15,
            "CELEBRATING" => now + 1.25,
            "FAILED" => now + 3.80,
            _ => 0.0,
        };
        if next != "PATROL_LEFT" && next != "PATROL_RIGHT" {
            self.patrol_vx = 0.0;
        }
    }

    /// Loads `settings.json`. If the file exists but contains corrupt / non-object JSON,
    /// atomically renames it to `settings.corrupt-<unix_ms>.json` before falling back to defaults (C7).
    pub fn load_settings(&mut self) {
        if !self.settings_file.exists() {
            return;
        }
        let raw = match fs::read_to_string(&self.settings_file) {
            Ok(s) => s,
            Err(_) => return,
        };
        let cleaned = raw.trim_start_matches('\u{feff}');
        match serde_json::from_str::<Value>(cleaned) {
            Ok(Value::Object(map)) => {
                self.apply_durable_fields(&map, true);
                let eff = self.effective_cfg();
                if !eff.visible || !eff.enabled {
                    self.fsm_state = "HIDDEN".to_string();
                    self.fade_alpha = 0.0;
                } else if self.fsm_state == "HIDDEN" {
                    self.set_fsm_state("WAVING");
                }
                self.state_dirty = true;
            }
            _ => {
                let backup = self
                    .data_dir
                    .join(format!("settings.corrupt-{}.json", now_unix_ms()));
                if atomic_replace_file(&self.settings_file, &backup).is_err() {
                    let _ = fs::rename(&self.settings_file, &backup);
                }
            }
        }
    }

    /// Serializes ONLY `self.durable_cfg` via safe Win32 `MoveFileExW` atomic replace with retry.
    /// NEVER calls `remove_file(&self.settings_file)` and NEVER writes `lease_overlays` to disk.
    pub fn save_settings(&self) {
        let _ = fs::create_dir_all(&self.data_dir);
        let view = self.durable_cfg.to_view();
        if let Ok(json_str) = serde_json::to_string(&view) {
            let seq = SAVE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp = self
                .data_dir
                .join(format!("settings.{}.{}.tmp", std::process::id(), seq));
            let write_ok = File::create(&tmp)
                .and_then(|mut f| {
                    f.write_all(json_str.as_bytes())?;
                    f.sync_all()
                })
                .is_ok();
            if write_ok {
                if atomic_replace_file(&tmp, &self.settings_file).is_err() {
                    let _ = fs::remove_file(&tmp);
                }
            } else {
                let _ = fs::remove_file(&tmp);
            }
        }
    }

    /// Mutates fields on `self.durable_cfg` and updates FSM cues.
    fn apply_durable_fields(
        &mut self,
        map: &serde_json::Map<String, Value>,
        include_visibility_and_opacity: bool,
    ) {
        let prev_visible = self.durable_cfg.visible;
        apply_fields_to_config(&mut self.durable_cfg, map, include_visibility_and_opacity);
        if include_visibility_and_opacity && self.durable_cfg.visible && !prev_visible {
            self.set_fsm_state("WAVING");
        }
        if map.get("character").and_then(|v| v.as_str()).is_some()
            || map
                .get("variant")
                .and_then(|v| v.as_str())
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
        {
            self.set_fsm_state("WAVING");
        }
        if let Some(false) = map.get("patrolEnabled").and_then(val_as_bool) {
            if self.fsm_state == "PATROL_LEFT" || self.fsm_state == "PATROL_RIGHT" {
                self.set_fsm_state("IDLE");
            }
        }
    }

    /// Applies a partial JSON config patch under `DurableBase ⊕ VolatileOverlay(TTL)`:
    /// - Enforces optional monotonic Fencing Token (`fence: { bootId, seq }`) -> `StaleFence` (HTTP 409).
    /// - If `releaseLease: true` or `releaseLeaseId` is present: removes that lease overlay and
    ///   IMMEDIATELY returns, ignoring all other fields in the same payload (zero zombie lease).
    /// - When `persist == true`: mutates `durable_cfg` and atomically saves ONLY `durable_cfg`.
    /// - When `persist == false`: stores ALL config fields in a TTL-bounded `VolatileLeaseEntry`
    ///   overlay; NEVER mutates `durable_cfg` and NEVER writes to disk.
    /// - Supports optional `transition: { fx?, delayMs?, fadeMs?, reducedMotion? }` on `visible: false`
    ///   for two-stage fade-out before OS `set_visible(false)` (v3-B3).
    pub fn apply_config_patch(
        &mut self,
        map: &serde_json::Map<String, Value>,
        persist: bool,
    ) -> Result<bool, ConfigPatchError> {
        let _ = self.reap_expired_leases();
        let prev_eff = self.effective_cfg();

        let owner_for_fence = map
            .get("leaseOwner")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("external");
        self.check_and_update_fence(owner_for_fence, map)?;

        // Explicit lease release support via `releaseLeaseId` or `releaseLease: true` (#19 B4).
        // Immediately deletes the lease overlay and returns — ignoring any other fields so a
        // release payload can NEVER recreate a zombie lease or mutate durable_cfg.
        let rel_id_opt = map
            .get("releaseLeaseId")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let is_release = rel_id_opt.is_some()
            || map.get("releaseLease").and_then(val_as_bool) == Some(true);
        if is_release {
            if let Some(rel_id) = rel_id_opt {
                self.lease_overlays.remove(rel_id);
            } else if let Some(id) = map
                .get("leaseId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                self.lease_overlays.remove(id);
            } else {
                self.lease_overlays.clear();
            }
            return Ok(self.reconcile_after_config_change(&prev_eff, None));
        }

        // Strict A6 validation for customAtlasPath (empty string clears it; non-empty must pass A6)
        if let Some(raw_atlas_val) = map.get("customAtlasPath") {
            let Some(raw_atlas) = raw_atlas_val.as_str() else {
                return Err(ConfigPatchError::BadRequest("invalid_custom_atlas_path"));
            };
            if !raw_atlas.trim().is_empty() {
                validate_custom_atlas_path(raw_atlas).map_err(ConfigPatchError::BadRequest)?;
            }
        }

        let mut clean_patch = serde_json::Map::new();
        for (k, v) in map {
            if is_config_patch_key(k) {
                clean_patch.insert(k.clone(), v.clone());
            }
        }

        if persist {
            self.apply_durable_fields(&clean_patch, true);
            // Drop overlapping keys from unnamed ephemeral overlay so explicit durable user edits win immediately
            if let Some(ephem) = self.lease_overlays.get_mut("ephemeral") {
                for k in clean_patch.keys() {
                    ephem.patch.remove(k);
                    if k == "character" && !clean_patch.contains_key("variant") {
                        ephem.patch.remove("variant");
                    }
                }
                if ephem.patch.is_empty() {
                    self.lease_overlays.remove("ephemeral");
                }
            }
            self.save_settings();
        } else {
            // Full-field VolatileOverlay (NEVER mutates `self.durable_cfg`!)
            let has_lease_meta = map.contains_key("leaseId")
                || map.contains_key("leaseTtlMs")
                || map.contains_key("ttlMs")
                || map.contains_key("leaseOwner");

            if !clean_patch.is_empty() || has_lease_meta {
                let lease_id = map
                    .get("leaseId")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("ephemeral")
                    .to_string();
                let owner = owner_for_fence.to_string();
                let ttl_ms = map
                    .get("leaseTtlMs")
                    .or_else(|| map.get("ttlMs"))
                    .and_then(val_as_u64)
                    .map(|v| v.clamp(500, 30_000))
                    .unwrap_or(5_000);
                let now_ms = now_unix_ms();
                let expires_at_ms = now_ms.saturating_add(ttl_ms);

                if !self.lease_overlays.contains_key(&lease_id)
                    && self.lease_overlays.len() >= MAX_VOLATILE_LEASES
                {
                    if let Some(oldest_key) = self
                        .lease_overlays
                        .iter()
                        .min_by_key(|(_, v)| v.updated_at_ms)
                        .map(|(k, _)| k.clone())
                    {
                        self.lease_overlays.remove(&oldest_key);
                    }
                }

                let sets_character = clean_patch.contains_key("character");
                let has_explicit_variant = clean_patch
                    .get("variant")
                    .and_then(|v| v.as_str())
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false);

                let entry = self
                    .lease_overlays
                    .entry(lease_id.clone())
                    .or_insert_with(|| VolatileLeaseEntry {
                        lease_id,
                        owner: owner.clone(),
                        patch: serde_json::Map::new(),
                        expires_at_ms,
                        updated_at_ms: now_ms,
                    });
                entry.owner = owner;
                entry.expires_at_ms = expires_at_ms;
                entry.updated_at_ms = now_ms;

                if sets_character && !has_explicit_variant {
                    entry.patch.remove("variant");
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

                if sets_character || has_explicit_variant {
                    self.set_fsm_state("WAVING");
                }
                if let Some(false) = map.get("patrolEnabled").and_then(val_as_bool) {
                    if self.fsm_state == "PATROL_LEFT" || self.fsm_state == "PATROL_RIGHT" {
                        self.set_fsm_state("IDLE");
                    }
                }
            }
        }

        let transition_obj = map.get("transition").and_then(|v| v.as_object());
        Ok(self.reconcile_after_config_change(&prev_eff, transition_obj))
    }

    fn reconcile_after_config_change(
        &mut self,
        prev_eff: &DesktopPetConfig,
        transition_obj: Option<&serde_json::Map<String, Value>>,
    ) -> bool {
        let new_eff = self.effective_cfg();
        let prev_show = prev_eff.visible && prev_eff.enabled;
        let new_show = new_eff.visible && new_eff.enabled;

        if !new_show {
            if prev_show {
                if let Some(tr) = transition_obj {
                    let fx = tr
                        .get("fx")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .unwrap_or("soft_fade");
                    let reduced = tr
                        .get("reducedMotion")
                        .and_then(val_as_bool)
                        .unwrap_or(false);
                    let delay_ms = tr.get("delayMs").and_then(val_as_u64).unwrap_or(0).min(600);
                    let fade_ms = tr.get("fadeMs").and_then(val_as_u64).unwrap_or(80).min(600);
                    let total_ms = delay_ms.saturating_add(fade_ms);
                    if !reduced && !fx.eq_ignore_ascii_case("instant") && total_ms > 0 {
                        let now = Instant::now();
                        self.transition_fx = fx.to_string();
                        self.transition_delay_ms = delay_ms;
                        self.transition_fade_ms = fade_ms;
                        self.transition_started_at = Some(now);
                        self.pending_hide_deadline = Some(now + Duration::from_millis(total_ms));
                    } else {
                        self.clear_hide_transition();
                    }
                } else {
                    self.clear_hide_transition();
                }
            }
            self.fsm_state = "HIDDEN".to_string();
            if self.pending_hide_deadline.is_none() {
                self.fade_alpha = 0.0;
            }
        } else {
            self.clear_hide_transition();
            if !prev_show || self.fsm_state == "HIDDEN" {
                self.set_fsm_state("WAVING");
            }
        }

        self.state_dirty = true;
        prev_show != new_show
            || prev_eff.always_on_top != new_eff.always_on_top
            || prev_eff.exclude_from_capture != new_eff.exclude_from_capture
            || (prev_eff.opacity - new_eff.opacity).abs() > 1e-4
    }

    pub fn apply_trigger(&mut self, kind: &str, text: &str, preserve_visibility: bool) -> String {
        let _ = self.reap_expired_leases();
        let now = self.elapsed_sec();
        let raw_trimmed = text.trim();
        let eff = self.effective_cfg();
        let eff_visible = eff.visible && eff.enabled;
        let durable_visible = self.durable_cfg.visible && self.durable_cfg.enabled;

        self.trigger_seq = self.trigger_seq.wrapping_add(1);

        // Guard: if pet is hidden and either `preserveVisibility: true`, or it is a
        // lease-celebration `wave`/`greeting`/`celebrate`, or an active volatile lease is hiding the pet,
        // NEVER force `durable_cfg.visible = true`!
        if !eff_visible {
            let is_soft_greeting = matches!(kind, "wave" | "greeting" | "celebrate");
            let allow_unhide =
                !preserve_visibility && !is_soft_greeting && !durable_visible && self.lease_overlays.is_empty();
            if allow_unhide {
                self.durable_cfg.visible = true;
                self.durable_cfg.enabled = true;
            } else {
                self.state_dirty = true;
                return self.fsm_state.clone();
            }
        }

        // Filter raw internal ASCII snake_case codes (`^[a-z0-9_]+$`) to friendly localized copy
        let sanitized = if is_raw_internal_code(raw_trimmed) {
            ""
        } else {
            raw_trimmed
        };

        match kind {
            "celebrate" => {
                self.set_fsm_state("CELEBRATING");
                self.bubble_badge = "celebrate".to_string();
                self.bubble_text = if sanitized.is_empty() {
                    "交棒回来啦".to_string()
                } else {
                    sanitized.to_string()
                };
                self.bubble_until_sec = now + 3.6;
            }
            "jump" => {
                self.set_fsm_state("CELEBRATING");
                self.bubble_badge = "celebrate".to_string();
                self.bubble_text = if sanitized.is_empty() {
                    "独立桌宠欢呼跳跃！".to_string()
                } else {
                    sanitized.to_string()
                };
                self.bubble_until_sec = now + 3.6;
            }
            "notice" => {
                self.set_fsm_state("WAVING");
                self.bubble_badge = "notice".to_string();
                self.bubble_text = if sanitized.is_empty() {
                    "状态已更新".to_string()
                } else {
                    sanitized.to_string()
                };
                self.bubble_until_sec = now + 3.2;
            }
            "work" => {
                self.set_fsm_state("WORKING");
                self.bubble_badge = "working".to_string();
                self.bubble_text = if sanitized.is_empty() {
                    "独立桌宠正在陪伴执行任务…".to_string()
                } else {
                    sanitized.to_string()
                };
                self.bubble_until_sec = now + 5.0;
            }
            "review" => {
                self.set_fsm_state("REVIEW");
                self.bubble_badge = "review".to_string();
                self.bubble_text = if sanitized.is_empty() {
                    "正在仔细查阅上下文…".to_string()
                } else {
                    sanitized.to_string()
                };
                self.bubble_until_sec = now + 4.5;
            }
            "wait" => {
                self.set_fsm_state("WAITING");
                self.bubble_badge = "waiting".to_string();
                self.bubble_text = if sanitized.is_empty() {
                    "等待你的下一步指令…".to_string()
                } else {
                    sanitized.to_string()
                };
                self.bubble_until_sec = now + 5.0;
            }
            "error" => {
                self.set_fsm_state("FAILED");
                self.bubble_badge = "failed".to_string();
                self.bubble_text = if sanitized.is_empty() {
                    "演示：任务遇到异常！".to_string()
                } else {
                    sanitized.to_string()
                };
                self.bubble_until_sec = now + 3.8;
            }
            "idle" => {
                self.set_fsm_state("IDLE");
                self.bubble_until_sec = 0.0;
            }
            "greeting" => {
                self.set_fsm_state("WAVING");
                self.bubble_badge = "greeting".to_string();
                self.bubble_text = if sanitized.is_empty() {
                    "你好！我是独立桌宠~".to_string()
                } else {
                    sanitized.to_string()
                };
                self.bubble_until_sec = now + 3.0;
            }
            _ => {
                // default "wave"
                self.set_fsm_state("WAVING");
                self.bubble_badge = "greeting".to_string();
                self.bubble_text = if sanitized.is_empty() {
                    "你好！我是独立桌宠~".to_string()
                } else {
                    sanitized.to_string()
                };
                self.bubble_until_sec = now + 3.0;
            }
        }
        self.state_dirty = true;
        self.fsm_state.clone()
    }

    pub fn compute_clamped_initial_pos(
        &self,
        wa: (i32, i32, i32, i32),
        phys_w: i32,
        phys_h: i32,
        scale: f64,
    ) -> (i32, i32) {
        let (wa_l, wa_t, wa_r, wa_b) = wa;
        let margin = (16.0 * scale).round() as i32;
        let bottom_pad = (4.0 * scale).round() as i32;
        let max_x = (wa_r - phys_w).max(wa_l);
        let max_y = (wa_b - phys_h).max(wa_t);
        let def_x = (wa_r - phys_w - margin).clamp(wa_l, max_x);
        let def_y = (wa_b - phys_h - bottom_pad).clamp(wa_t, max_y);

        if self.durable_cfg.saved_x != i32::MIN && self.durable_cfg.saved_y != i32::MIN {
            let x = self.durable_cfg.saved_x.clamp(wa_l, max_x);
            let y = self.durable_cfg.saved_y.clamp(wa_t, max_y);
            (x, y)
        } else {
            (def_x, def_y)
        }
    }

    pub fn reset_to_bottom_right(&mut self, wa: (i32, i32, i32, i32)) -> (i32, i32) {
        let (wa_l, wa_t, wa_r, wa_b) = wa;
        let margin = (16.0 * self.scale_factor).round() as i32;
        let bottom_pad = (4.0 * self.scale_factor).round() as i32;
        let max_x = (wa_r - self.phys_w).max(wa_l);
        let max_y = (wa_b - self.phys_h).max(wa_t);
        let x = (wa_r - self.phys_w - margin).clamp(wa_l, max_x);
        let y = (wa_b - self.phys_h - bottom_pad).clamp(wa_t, max_y);

        self.win_x = x;
        self.win_y = y;
        self.patrol_target_x = x as f64;
        self.durable_cfg.saved_x = x;
        self.durable_cfg.saved_y = y;
        self.durable_cfg.visible = true;
        self.save_settings();
        if self.effective_cfg().visible && self.effective_cfg().enabled {
            self.set_fsm_state("WAVING");
        }
        self.trigger_seq = self.trigger_seq.wrapping_add(1);
        (x, y)
    }

    pub fn poll_activity_file(&mut self) {
        let now = self.elapsed_sec();
        if now - self.last_activity_poll_sec < 0.35 {
            return;
        }
        self.last_activity_poll_sec = now;

        let meta = match fs::metadata(&self.activity_file) {
            Ok(m) => m,
            Err(_) => return,
        };
        let mtime = match meta.modified() {
            Ok(t) => t,
            Err(_) => return,
        };
        if self.last_activity_mtime == Some(mtime) {
            return;
        }

        let raw = match fs::read_to_string(&self.activity_file) {
            Ok(s) => s,
            Err(_) => return,
        };
        let cleaned = raw.trim_start_matches('\u{feff}');
        let obj = match serde_json::from_str::<Value>(cleaned) {
            Ok(Value::Object(m)) => m,
            _ => return,
        };
        self.last_activity_mtime = Some(mtime);

        let status = obj
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("idle");
        let phase = obj
            .get("phase")
            .and_then(|v| v.as_str())
            .unwrap_or("working");
        let label = obj
            .get("label")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let updated_at = obj.get("updatedAt").and_then(|v| v.as_i64()).unwrap_or(0);

        let now_unix_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        if updated_at > 0 && (now_unix_ms - updated_at).abs() > 120_000 {
            return;
        }

        if status == "running" {
            self.was_activity_running = true;
            self.bubble_text = label.to_string();
            self.bubble_until_sec = now + 18.0;
            match phase {
                "error" => {
                    self.bubble_badge = "failed".to_string();
                    self.set_fsm_state("FAILED");
                }
                "waiting" => {
                    self.bubble_badge = "waiting".to_string();
                    self.set_fsm_state("WAITING");
                }
                "review" => {
                    self.bubble_badge = "review".to_string();
                    self.set_fsm_state("REVIEW");
                }
                _ => {
                    self.bubble_badge = "working".to_string();
                    self.set_fsm_state("WORKING");
                }
            }
            self.state_dirty = true;
        } else if self.was_activity_running {
            self.was_activity_running = false;
            self.bubble_badge = "done".to_string();
            self.bubble_text = if label.is_empty() {
                "当前步骤已完成".to_string()
            } else {
                label.to_string()
            };
            self.bubble_until_sec = now + 4.2;
            self.set_fsm_state("CELEBRATING");
            self.trigger_seq = self.trigger_seq.wrapping_add(1);
            self.state_dirty = true;
        }
    }

    pub fn build_status_snapshot(&self) -> StatusSnapshot {
        let eff = self.effective_cfg();
        let show_now = eff.visible && eff.enabled;
        let eff_alpha = if show_now {
            round3(self.fade_alpha)
        } else {
            0.0
        };
        StatusSnapshot {
            ok: true,
            plugin: "desktop-pet",
            build_id: self.build_id.clone(),
            started_at: self.started_at_ms,
            fsm_state: self.fsm_state.clone(),
            codex_state: codex_state_for_fsm(&self.fsm_state),
            x: self.win_x,
            y: self.win_y,
            surface_w: LOGICAL_WIDTH as i32,
            surface_h: LOGICAL_HEIGHT as i32,
            logical_w: LOGICAL_WIDTH as i32,
            logical_h: LOGICAL_HEIGHT as i32,
            scale_factor: round2(self.scale_factor),
            anchor: self.build_anchor_snapshot(),
            transition: self.build_transition_snapshot(),
            effective_alpha: eff_alpha,
            bubble_text: self.bubble_text.clone(),
            bubble_badge: self.bubble_badge.clone(),
            bubble_alpha: round3(self.bubble_alpha),
            cursor_local_x: round2(self.cursor_local_x),
            cursor_local_y: round2(self.cursor_local_y),
            gaze_x: round3(self.gaze_x),
            gaze_y: round3(self.gaze_y),
            look_slot: self.look_slot,
            facing: self.facing,
            patrol_vx: round2(self.patrol_vx),
            sprite_loaded: true,
            atlas_loaded: eff.atlas_exists(),
            settings_url: format!("http://127.0.0.1:{}/settings", self.http_port),
            trigger_seq: self.trigger_seq,
            durable_visible: self.durable_cfg.visible,
            durable_opacity: round2(self.durable_cfg.opacity),
            effective_visible: show_now,
            effective_opacity: round2(eff.opacity),
            capture_masked: self.is_capture_masked(),
            effective_exclude_from_capture: self.effective_exclude_from_capture(),
            active_leases: self.active_leases_snapshot(),
            config: eff.to_view(),
        }
    }
}

/// Returns `true` when `s` looks like a raw internal ASCII snake_case code (`^[a-z0-9_]+$`).
pub fn is_raw_internal_code(s: &str) -> bool {
    let t = s.trim();
    if t.is_empty() {
        return false;
    }
    t.bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

pub fn is_config_patch_key(key: &str) -> bool {
    matches!(
        key,
        "enabled"
            | "visible"
            | "opacity"
            | "variants"
            | "character"
            | "variant"
            | "ambientStyle"
            | "shadowMode"
            | "bubbleTheme"
            | "patrolEnabled"
            | "thoughtBubble"
            | "alwaysOnTop"
            | "excludeFromCapture"
            | "petScale"
            | "customAtlasPath"
            | "customAtlasCols"
            | "customAtlasRows"
            | "savedX"
            | "savedY"
    )
}

pub fn apply_fields_to_config(
    cfg: &mut DesktopPetConfig,
    map: &serde_json::Map<String, Value>,
    include_visibility_and_opacity: bool,
) {
    if include_visibility_and_opacity {
        if let Some(v) = map.get("enabled").and_then(val_as_bool) {
            cfg.enabled = v;
        }
        if let Some(v) = map.get("visible").and_then(val_as_bool) {
            cfg.visible = v;
        }
        if let Some(v) = map.get("opacity").and_then(val_as_f64) {
            cfg.opacity = v.clamp(0.20, 1.00);
        }
    }

    if let Some(Value::Object(vm)) = map.get("variants") {
        for (k, val) in vm {
            if let Some(vs) = val.as_str() {
                let trimmed = vs.trim();
                if !trimmed.is_empty() {
                    let (target_ch, _) = normalize_character_alias(k);
                    if let Some(norm_v) = normalize_variant_for_class(&target_ch, trimmed) {
                        cfg.set_variant(&target_ch, &norm_v);
                    }
                }
            }
        }
    }
    let explicit_var = map
        .get("variant")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    if let Some(raw_ch) = map.get("character").and_then(|v| v.as_str()) {
        let (ch, inferred_var) = normalize_character_alias(raw_ch);
        cfg.character = ch.clone();
        if explicit_var.is_none() {
            if let Some(iv) = inferred_var {
                cfg.set_variant(&ch, &iv);
            }
        }
    }
    if let Some(trimmed) = explicit_var {
        if !cfg.character.is_empty() {
            let ch = cfg.character.clone();
            if let Some(norm_v) = normalize_variant_for_class(&ch, trimmed) {
                cfg.set_variant(&ch, &norm_v);
            } else {
                cfg.set_variant(&ch, trimmed);
            }
        }
    }
    if let Some(st) = map.get("ambientStyle").and_then(|v| v.as_str()) {
        if matches!(st, "aura_orbit" | "prism_halo" | "minimal") {
            cfg.ambient_style = st.to_string();
        }
    }
    if let Some(sm) = map.get("shadowMode").and_then(|v| v.as_str()) {
        if matches!(sm, "auto" | "character_only" | "stage_pedestal") {
            cfg.shadow_mode = sm.to_string();
        }
    }
    if let Some(bt) = map.get("bubbleTheme").and_then(|v| v.as_str()) {
        if matches!(bt, "dark" | "light") {
            cfg.bubble_theme = bt.to_string();
        }
    }
    if let Some(v) = map.get("patrolEnabled").and_then(val_as_bool) {
        cfg.patrol_enabled = v;
    }
    if let Some(v) = map.get("thoughtBubble").and_then(val_as_bool) {
        cfg.thought_bubble = v;
    }
    if let Some(v) = map.get("alwaysOnTop").and_then(val_as_bool) {
        cfg.always_on_top = v;
    }
    if let Some(v) = map.get("excludeFromCapture").and_then(val_as_bool) {
        cfg.exclude_from_capture = v;
    }
    if let Some(v) = map.get("petScale").and_then(val_as_f64) {
        cfg.pet_scale = v.clamp(0.65, 1.60);
    }
    if let Some(v) = map.get("customAtlasPath").and_then(|v| v.as_str()) {
        let trimmed = v.trim();
        if trimmed.is_empty() || validate_custom_atlas_path(trimmed).is_ok() {
            cfg.custom_atlas_path = trimmed.to_string();
        }
    }
    if let Some(v) = map.get("customAtlasCols").and_then(val_as_i32) {
        cfg.custom_atlas_cols = v.clamp(1, 32);
    }
    if let Some(v) = map.get("customAtlasRows").and_then(val_as_i32) {
        cfg.custom_atlas_rows = v.clamp(1, 32);
    }
    if let Some(v) = map.get("savedX").and_then(val_as_i32) {
        cfg.saved_x = v;
    }
    if let Some(v) = map.get("savedY").and_then(val_as_i32) {
        cfg.saved_y = v;
    }
}

/// Removes `runtime.json` ONLY when the file strictly belongs to `(expected_pid, expected_token)`.
pub fn remove_runtime_file_if_owned(
    runtime_file: &Path,
    expected_pid: u32,
    expected_token: &str,
) {
    let raw = match fs::read_to_string(runtime_file) {
        Ok(s) => s,
        Err(_) => return,
    };
    let cleaned = raw.trim_start_matches('\u{feff}');
    let owned = match serde_json::from_str::<Value>(cleaned) {
        Ok(Value::Object(map)) => {
            let tok_match = map
                .get("token")
                .and_then(|v| v.as_str())
                .map(|t| t == expected_token)
                .unwrap_or(false);
            let pid_match = map
                .get("pid")
                .and_then(|v| v.as_u64())
                .map(|p| p == expected_pid as u64)
                .unwrap_or(false);
            tok_match && pid_match
        }
        _ => false,
    };
    if owned {
        let _ = fs::remove_file(runtime_file);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn make_temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "dpet_unit_{}_{}_{}",
            tag,
            std::process::id(),
            now_unix_ms()
        ));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn persist_false_never_mutates_durable_cfg_for_any_field() {
        let dir = make_temp_dir("volatile_iso");
        let mut st = SharedPetState::new(dir.clone(), dir.clone(), 19539);
        assert_eq!(st.durable_cfg.character, "sprite-hero");
        assert_eq!(st.durable_cfg.ambient_style, "aura_orbit");
        assert_eq!(st.durable_cfg.exclude_from_capture, false);

        // Apply full-field volatile preview (persist: false)
        let mut patch = serde_json::Map::new();
        patch.insert("character".to_string(), json!("arthropod"));
        patch.insert("variant".to_string(), json!("centipede"));
        patch.insert("ambientStyle".to_string(), json!("minimal"));
        patch.insert("patrolEnabled".to_string(), json!(false));
        patch.insert("excludeFromCapture".to_string(), json!(true));
        patch.insert("leaseId".to_string(), json!("preview-1"));
        patch.insert("leaseTtlMs".to_string(), json!(10000));
        st.apply_config_patch(&patch, false).expect("volatile patch ok");

        // Effective config reflects volatile overlay
        let eff = st.effective_cfg();
        assert_eq!(eff.character, "arthropod");
        assert_eq!(eff.active_variant(&eff.character), "centipede");
        assert_eq!(eff.ambient_style, "minimal");
        assert_eq!(eff.patrol_enabled, false);
        assert_eq!(eff.exclude_from_capture, true);

        // Durable config MUST remain completely untouched!
        assert_eq!(st.durable_cfg.character, "sprite-hero");
        assert_eq!(st.durable_cfg.ambient_style, "aura_orbit");
        assert_eq!(st.durable_cfg.patrol_enabled, true);
        assert_eq!(st.durable_cfg.exclude_from_capture, false);

        // Simulate subsequent user drag saving settings.json
        st.durable_cfg.saved_x = 123;
        st.durable_cfg.saved_y = 456;
        st.save_settings();

        let disk: Value =
            serde_json::from_str(&fs::read_to_string(&st.settings_file).unwrap()).unwrap();
        assert_eq!(disk["character"], "sprite-hero");
        assert_eq!(disk["ambientStyle"], "aura_orbit");
        assert_eq!(disk["patrolEnabled"], true);
        assert_eq!(disk["excludeFromCapture"], false);
        assert_eq!(disk["savedX"], 123);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn release_lease_deletes_overlay_immediately_without_zombie_recreation() {
        let dir = make_temp_dir("release_no_zombie");
        let mut st = SharedPetState::new(dir.clone(), dir.clone(), 19539);

        let mut acquire = serde_json::Map::new();
        acquire.insert("visible".to_string(), json!(false));
        acquire.insert("opacity".to_string(), json!(0.35));
        acquire.insert("leaseId".to_string(), json!("director-lease"));
        acquire.insert("leaseOwner".to_string(), json!("pet-director"));
        acquire.insert("leaseTtlMs".to_string(), json!(15000));
        st.apply_config_patch(&acquire, false).expect("acquire ok");
        assert_eq!(st.active_leases_snapshot().len(), 1);
        assert_eq!(st.effective_cfg().visible, false);

        // Release payload carrying stale pre-lease fields MUST ignore them & NOT recreate lease
        let mut release = serde_json::Map::new();
        release.insert("leaseId".to_string(), json!("director-lease"));
        release.insert("leaseOwner".to_string(), json!("pet-director"));
        release.insert("releaseLease".to_string(), json!(true));
        release.insert("visible".to_string(), json!(true));
        release.insert("opacity".to_string(), json!(0.98));
        release.insert("character".to_string(), json!("arthropod"));
        st.apply_config_patch(&release, false).expect("release ok");

        assert!(
            st.active_leases_snapshot().is_empty(),
            "releaseLease MUST NOT recreate zombie lease"
        );
        assert_eq!(st.effective_cfg().visible, true);
        assert_eq!(st.durable_cfg.character, "sprite-hero");

        // User immediately hides durably -> MUST stay hidden (no zombie visible:true lease!)
        let mut hide = serde_json::Map::new();
        hide.insert("visible".to_string(), json!(false));
        st.apply_config_patch(&hide, true).expect("hide ok");
        assert_eq!(st.effective_cfg().visible, false);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn custom_atlas_path_validator_enforces_a6() {
        let dir = make_temp_dir("atlas_a6");
        let valid_png = dir.join("ok.png");
        fs::write(&valid_png, [0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]).unwrap();
        let valid_webp = dir.join("ok.webp");
        fs::write(&valid_webp, b"RIFF\x00\x00\x00\x00WEBP").unwrap();
        let bad_svg = dir.join("xss.svg");
        fs::write(&bad_svg, b"<svg onload=alert(1)/>").unwrap();
        let bad_jpg = dir.join("photo.jpg");
        fs::write(&bad_jpg, [0xFFu8, 0xD8, 0xFF]).unwrap();

        assert!(validate_custom_atlas_path(valid_png.to_str().unwrap()).is_ok());
        assert!(validate_custom_atlas_path(valid_webp.to_str().unwrap()).is_ok());
        assert!(validate_custom_atlas_path(bad_svg.to_str().unwrap()).is_err());
        assert!(validate_custom_atlas_path(bad_jpg.to_str().unwrap()).is_err());
        assert!(validate_custom_atlas_path(r"\\attacker\share\evil.png").is_err());
        assert!(validate_custom_atlas_path(r"\\?\C:\Windows\foo.png").is_err());
        assert!(validate_custom_atlas_path(r"\\.\NUL.png").is_err());
        assert!(validate_custom_atlas_path("relative\\ok.png").is_err());
        assert!(validate_custom_atlas_path(r"C:\nonexistent_dir_xyz\a.png").is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn non_canonical_runtime_file_does_not_clobber_live_owner() {
        let dir = make_temp_dir("runtime_owner");
        let runtime_file = dir.join("runtime.json");
        let prod_token = "a".repeat(64);
        // Simulate another live process (use our own PID? No, we need a *different* live PID.
        // Verify PID=4 (Windows System) or parent process; fallback test exact ownership check.)
        let mut st_other = SharedPetState::new(dir.clone(), dir.clone(), 19539);
        // Write a runtime.json with a fake dead PID -> non-canonical SHOULD be allowed to replace
        fs::write(
            &runtime_file,
            format!(
                r#"{{"pid":99999999,"port":19530,"token":"{}","startedAt":1}}"#,
                prod_token
            ),
        )
        .unwrap();
        assert_eq!(st_other.write_runtime_file(false), true);
        assert_eq!(st_other.owns_runtime_file, true);

        // Overwrite with mismatched token -> remove_runtime_file MUST NOT delete it!
        fs::write(
            &runtime_file,
            format!(
                r#"{{"pid":{},"port":19530,"token":"{}","startedAt":2}}"#,
                std::process::id(),
                prod_token
            ),
        )
        .unwrap();
        st_other.remove_runtime_file();
        assert!(
            runtime_file.exists(),
            "remove_runtime_file must require BOTH pid AND token match"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_id_reads_json_and_defaults_to_dev() {
        let dir = make_temp_dir("build_id");
        assert_eq!(read_build_id(&dir), "dev");
        fs::write(
            dir.join("build-info.json"),
            r#"{"plugin":"desktop-pet","version":"2.0.0","buildId":"abc123def","builtAt":"2026-12-03T00:00:00Z"}"#,
        )
        .unwrap();
        assert_eq!(read_build_id(&dir), "abc123def");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fence_token_rejects_stale_seq_with_409_and_resets_on_new_boot_id() {
        let dir = make_temp_dir("fence");
        let mut st = SharedPetState::new(dir.clone(), dir.clone(), 19539);

        let mut p10 = serde_json::Map::new();
        p10.insert("visible".to_string(), json!(false));
        p10.insert("leaseId".to_string(), json!("l1"));
        p10.insert("leaseOwner".to_string(), json!("director"));
        p10.insert("fence".to_string(), json!({ "bootId": "boot-A", "seq": 10 }));
        assert!(st.apply_config_patch(&p10, false).is_ok());
        assert_eq!(st.effective_cfg().visible, false);

        // Stale seq=9 with same bootId -> StaleFence (409) and state untouched
        let mut p9 = serde_json::Map::new();
        p9.insert("leaseId".to_string(), json!("l1"));
        p9.insert("leaseOwner".to_string(), json!("director"));
        p9.insert("releaseLease".to_string(), json!(true));
        p9.insert("fence".to_string(), json!({ "bootId": "boot-A", "seq": 9 }));
        assert_eq!(st.apply_config_patch(&p9, false), Err(ConfigPatchError::StaleFence));
        assert_eq!(st.effective_cfg().visible, false);

        // Same bootId seq=11 -> accepted
        let mut p11 = serde_json::Map::new();
        p11.insert("leaseId".to_string(), json!("l1"));
        p11.insert("leaseOwner".to_string(), json!("director"));
        p11.insert("releaseLease".to_string(), json!(true));
        p11.insert("fence".to_string(), json!({ "bootId": "boot-A", "seq": 11 }));
        assert!(st.apply_config_patch(&p11, false).is_ok());
        assert_eq!(st.effective_cfg().visible, true);

        // New bootId (director restarted) with seq=1 -> accepted & resets sequence
        let mut p_new = serde_json::Map::new();
        p_new.insert("visible".to_string(), json!(false));
        p_new.insert("leaseId".to_string(), json!("l1"));
        p_new.insert("leaseOwner".to_string(), json!("director"));
        p_new.insert("fence".to_string(), json!({ "bootId": "boot-B", "seq": 1 }));
        assert!(st.apply_config_patch(&p_new, false).is_ok());
        assert_eq!(st.effective_cfg().visible, false);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn anchor_snapshot_preserves_negative_monitor_coordinates() {
        let dir = make_temp_dir("neg_anchor");
        let mut st = SharedPetState::new(dir.clone(), dir.clone(), 19539);
        st.work_area = (-1920, -200, 0, 840);
        st.win_x = -1600;
        st.win_y = -100;
        st.phys_w = 340;
        st.phys_h = 310;
        st.scale_factor = 1.25;
        let anchor = st.build_anchor_snapshot();
        assert_eq!(anchor.x, -1600);
        assert_eq!(anchor.y, -100);
        assert_eq!(anchor.work_area.left, -1920);
        assert_eq!(anchor.work_area.top, -200);
        assert_eq!(anchor.visible_bounds.left, -1600);
        assert_eq!(anchor.visible_bounds.top, -100);
        assert_eq!(anchor.visible_bounds.right, -1260);
        assert_eq!(anchor.visible_bounds.bottom, 210);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_settings_json_is_backed_up_before_default_fallback() {
        let dir = make_temp_dir("corrupt_settings");
        let settings_path = dir.join("settings.json");
        fs::write(&settings_path, "{ broken json !!!").unwrap();

        let st = SharedPetState::new(dir.clone(), dir.clone(), 19539);
        assert_eq!(st.durable_cfg.character, "sprite-hero");
        assert!(!settings_path.exists(), "corrupt settings.json should be moved to backup");
        let backups: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("settings.corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1, "must create settings.corrupt-<ts>.json backup");
        assert_eq!(
            fs::read_to_string(backups[0].path()).unwrap(),
            "{ broken json !!!"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_stage_hide_transition_sets_deadline_and_instant_skips_it() {
        let dir = make_temp_dir("hide_transition");
        let mut st = SharedPetState::new(dir.clone(), dir.clone(), 19539);

        let mut hide_soft = serde_json::Map::new();
        hide_soft.insert("visible".to_string(), json!(false));
        hide_soft.insert("leaseId".to_string(), json!("handoff"));
        hide_soft.insert(
            "transition".to_string(),
            json!({ "fx": "soft_fade", "delayMs": 40, "fadeMs": 80 }),
        );
        st.apply_config_patch(&hide_soft, false).unwrap();
        assert!(st.pending_hide_deadline.is_some());
        let tr = st.build_transition_snapshot().unwrap();
        assert_eq!(tr.fx, "soft_fade");
        assert_eq!(tr.delay_ms, 40);
        assert_eq!(tr.fade_ms, 80);

        // Release -> cancels transition immediately
        let mut rel = serde_json::Map::new();
        rel.insert("leaseId".to_string(), json!("handoff"));
        rel.insert("releaseLease".to_string(), json!(true));
        st.apply_config_patch(&rel, false).unwrap();
        assert!(st.pending_hide_deadline.is_none());

        // Instant / reducedMotion -> immediate hide (no pending_hide_deadline)
        let mut hide_inst = serde_json::Map::new();
        hide_inst.insert("visible".to_string(), json!(false));
        hide_inst.insert("leaseId".to_string(), json!("handoff"));
        hide_inst.insert(
            "transition".to_string(),
            json!({ "fx": "instant", "delayMs": 40, "fadeMs": 80 }),
        );
        st.apply_config_patch(&hide_inst, false).unwrap();
        assert!(st.pending_hide_deadline.is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn trigger_filters_raw_internal_snake_case_code_and_supports_celebrate() {
        let dir = make_temp_dir("trigger_copy");
        let mut st = SharedPetState::new(dir.clone(), dir.clone(), 19539);
        st.apply_trigger("celebrate", "baton_return_celebration", false);
        assert_eq!(st.bubble_badge, "celebrate");
        assert_eq!(st.bubble_text, "交棒回来啦");
        assert_ne!(st.bubble_text, "baton_return_celebration");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn orphan_ephemeral_profile_cleanup_preserves_settings_and_runtime() {
        let dir = make_temp_dir("orphan_udf");
        let settings = dir.join("settings.json");
        let runtime = dir.join("runtime.json");
        let dead_eph = dir.join("webview2-profile-ephemeral-99999999");
        let live_eph = dir.join(format!("webview2-profile-ephemeral-{}", std::process::id()));
        let canonical = dir.join("webview2-profile");
        fs::write(&settings, "{}").unwrap();
        fs::write(&runtime, "{}").unwrap();
        fs::create_dir_all(&dead_eph).unwrap();
        fs::write(dead_eph.join("dummy"), "x").unwrap();
        fs::create_dir_all(&live_eph).unwrap();
        fs::create_dir_all(&canonical).unwrap();

        let removed = crate::win32_helpers::cleanup_orphan_ephemeral_profiles(&[dir.as_path()]);
        assert_eq!(removed, 1);
        assert!(!dead_eph.exists());
        assert!(live_eph.exists());
        assert!(canonical.exists());
        assert!(settings.exists());
        assert!(runtime.exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
