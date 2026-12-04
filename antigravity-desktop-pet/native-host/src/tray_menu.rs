//! Procedural 32x32 RGBA system tray icon + native `muda` tray & right-click context menu.

use muda::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tray_icon::Icon;

use crate::config::PetConfig;

/// Synthesizes a crisp 32x32 RGBA tray icon (dark navy circle + cyan & magenta 4-point stars)
/// with zero image-decoding crate dependencies.
pub fn build_tray_icon() -> Option<Icon> {
    const W: usize = 32;
    const H: usize = 32;
    let mut rgba = vec![0u8; W * H * 4];
    let cx = 15.5f32;
    let cy = 15.5f32;

    for y in 0..H {
        for x in 0..W {
            let dx = x as f32 - cx;
            let dy = y as f32 - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist > 15.2 {
                continue;
            }

            // Anti-aliased outer circle alpha
            let bg_a = ((15.2 - dist) * 1.4).clamp(0.0, 1.0);
            let mut r = 15.0f32;
            let mut g = 23.0f32;
            let mut b = 42.0f32;

            // Subtle cyan rim
            if dist > 12.8 {
                let rim = ((dist - 12.8) / 2.2).clamp(0.0, 1.0) * 0.55;
                r = r * (1.0 - rim) + 56.0 * rim;
                g = g * (1.0 - rim) + 189.0 * rim;
                b = b * (1.0 - rim) + 248.0 * rim;
            }

            // Outer 4-point cyan star (astroid SDF: |dx|^0.62 + |dy|^0.62 <= R^0.62)
            let s1 = dx.abs().powf(0.62) + dy.abs().powf(0.62);
            let r1 = 11.4f32.powf(0.62);
            if s1 < r1 + 0.55 {
                let t = ((r1 + 0.55 - s1) / 0.85).clamp(0.0, 1.0);
                r = r * (1.0 - t) + 56.0 * t;
                g = g * (1.0 - t) + 189.0 * t;
                b = b * (1.0 - t) + 248.0 * t;
            }

            // Inner 45-deg rotated 4-point magenta star
            let rx = (dx + dy) * 0.70710678;
            let ry = (dy - dx) * 0.70710678;
            let s2 = rx.abs().powf(0.65) + ry.abs().powf(0.65);
            let r2 = 6.2f32.powf(0.65);
            if s2 < r2 + 0.45 {
                let t = ((r2 + 0.45 - s2) / 0.75).clamp(0.0, 1.0);
                r = r * (1.0 - t) + 244.0 * t;
                g = g * (1.0 - t) + 114.0 * t;
                b = b * (1.0 - t) + 182.0 * t;
            }

            // White core sparkle
            if dist < 2.2 {
                let t = ((2.2 - dist) / 2.2).clamp(0.0, 1.0) * 0.85;
                r = r * (1.0 - t) + 240.0 * t;
                g = g * (1.0 - t) + 249.0 * t;
                b = b * (1.0 - t) + 255.0 * t;
            }

            let idx = (y * W + x) * 4;
            rgba[idx] = r.round().clamp(0.0, 255.0) as u8;
            rgba[idx + 1] = g.round().clamp(0.0, 255.0) as u8;
            rgba[idx + 2] = b.round().clamp(0.0, 255.0) as u8;
            rgba[idx + 3] = (bg_a * 255.0).round().clamp(0.0, 255.0) as u8;
        }
    }

    Icon::from_rgba(rgba, W as u32, H as u32).ok()
}

/// Live handles to menu items so checkmarks & Show/Hide text stay synced with `PetConfig`.
pub struct MenuHandles {
    pub menu: Menu,
    pub vis_item: MenuItem,
    pub char_items: Vec<(String, Option<String>, CheckMenuItem)>,
    pub fx_items: Vec<(String, CheckMenuItem)>,
    pub shadow_items: Vec<(String, CheckMenuItem)>,
    pub patrol_item: CheckMenuItem,
    pub bubble_item: CheckMenuItem,
    pub capture_item: CheckMenuItem,
}

impl MenuHandles {
    pub fn build(cfg: &PetConfig) -> Self {
        let menu = Menu::new();

        let open_settings = MenuItem::with_id(
            "open_settings",
            "🎨 打开独立桌宠选角与设置页…",
            true,
            None,
        );
        let _ = menu.append(&open_settings);
        let _ = menu.append(&PredefinedMenuItem::separator());

        let mut char_items: Vec<(String, Option<String>, CheckMenuItem)> = Vec::new();
        let active_ch = cfg.character.as_str();
        let active_var = cfg.active_variant(active_ch);

        // Character Submenu organized into the canonical 5 Art Classes -> 22 Living Objects
        let char_menu = Submenu::new("🐾 切换桌宠角色（5 大艺术类 · 22 对象）", true);

        let art_classes: &[(&str, &str, &[(&str, &str)])] = &[
            (
                "sprite-hero",
                "✨ 精修精灵图 · Sprite Hero (4)",
                &[
                    ("gemini-neon", "霓虹猫耳娘"),
                    ("blackcat", "霓虹异瞳黑猫"),
                    ("gemini-classic", "双子星芒 · 经典"),
                    ("warrior", "铁壁狂战 · 肌肉男战士"),
                ],
            ),
            (
                "arthropod",
                "🕷 节肢机械虫群 · Arthropod IK (5)",
                &[
                    ("prism", "棱镜玻璃蛛"),
                    ("carbon", "碳纤机甲蛛"),
                    ("centipede", "机械蜈蚣"),
                    ("walknet", "全息步态蛛"),
                    ("limbo", "暗影潜行蛛"),
                ],
            ),
            (
                "glyph-blueprint",
                "⣿ 字符与工程线 · Glyph & Blueprint (3)",
                &[
                    ("whale", "字符画巨鲸"),
                    ("braille-cat", "盲文点阵星猫"),
                    ("blueprint-line", "建筑蓝图线灵"),
                ],
            ),
            (
                "fantasy-actor",
                "⚔ 幻想物理剧场 · Fantasy Actor (5)",
                &[
                    ("odm", "立体机动斥候"),
                    ("angel", "神圣天使"),
                    ("cat", "可爱橘猫"),
                    ("skeleton", "幽灵骷髅"),
                    ("gemini-star", "星浮双子矢量"),
                ],
            ),
            (
                "stylized-craft",
                "◈ 风格化工艺材质 · Stylized Craft (5)",
                &[
                    ("ink", "水墨剪影浮雕"),
                    ("pixel", "8-bit 像素侠"),
                    ("poly3d", "实时真 3D 辅助机"),
                    ("hologram", "光学全息流体"),
                    ("origami", "12fps 折纸定格"),
                ],
            ),
        ];

        for (cid, class_title, variants) in art_classes {
            let sub = Submenu::new(*class_title, true);
            for (vid, label) in *variants {
                let checked =
                    active_ch.eq_ignore_ascii_case(cid) && active_var.eq_ignore_ascii_case(vid);
                let item = CheckMenuItem::with_id(
                    format!("char:{}:{}", cid, vid),
                    *label,
                    true,
                    checked,
                    None,
                );
                let _ = sub.append(&item);
                char_items.push(((*cid).to_string(), Some((*vid).to_string()), item));
            }
            let _ = char_menu.append(&sub);
        }

        if cfg.atlas_exists() {
            let custom_item = CheckMenuItem::with_id(
                "char:custom",
                "自制 Codex 精灵图集",
                true,
                active_ch.eq_ignore_ascii_case("custom"),
                None,
            );
            let _ = char_menu.append(&custom_item);
            char_items.push(("custom".to_string(), None, custom_item));
        }
        let _ = menu.append(&char_menu);

        // Ambient FX Submenu
        let fx_menu = Submenu::new("✨ 桌面 3D 环境特效风格", true);
        let mut fx_items = Vec::new();
        for (sid, label) in [
            ("aura_orbit", "星环伴行 (3D 前后分层)"),
            ("prism_halo", "柔光光环"),
            ("minimal", "纯净极简"),
        ] {
            let item = CheckMenuItem::with_id(
                format!("fx:{}", sid),
                label,
                true,
                cfg.ambient_style.eq_ignore_ascii_case(sid),
                None,
            );
            let _ = fx_menu.append(&item);
            fx_items.push((sid.to_string(), item));
        }
        let _ = menu.append(&fx_menu);

        // Shadow & Floor Layering Submenu (Negative Liberty)
        let shadow_menu = Submenu::new("🌑 阴影与底座分层（防叠加）", true);
        let mut shadow_items = Vec::new();
        for (smid, label) in [
            ("auto", "智能防叠加（尊重角色原生投影）"),
            ("character_only", "仅角色自带"),
            ("stage_pedestal", "强制星环底座"),
        ] {
            let item = CheckMenuItem::with_id(
                format!("shadow:{}", smid),
                label,
                true,
                cfg.shadow_mode.eq_ignore_ascii_case(smid),
                None,
            );
            let _ = shadow_menu.append(&item);
            shadow_items.push((smid.to_string(), item));
        }
        let _ = menu.append(&shadow_menu);

        let patrol_item = CheckMenuItem::with_id(
            "toggle_patrol",
            "🚶 底部巡游踱步",
            true,
            cfg.patrol_enabled,
            None,
        );
        let bubble_item = CheckMenuItem::with_id(
            "toggle_bubble",
            "💬 任务进度气泡",
            true,
            cfg.thought_bubble,
            None,
        );
        let capture_item = CheckMenuItem::with_id(
            "toggle_capture",
            "🛡 截屏免疫 (WDA)",
            true,
            cfg.exclude_from_capture,
            None,
        );
        let _ = menu.append(&patrol_item);
        let _ = menu.append(&bubble_item);
        let _ = menu.append(&capture_item);

        let _ = menu.append(&PredefinedMenuItem::separator());

        let vis_item = MenuItem::with_id(
            "toggle_visible",
            if cfg.visible {
                "👁 暂时隐藏桌宠"
            } else {
                "👁 显示桌宠"
            },
            true,
            None,
        );
        let reset_item = MenuItem::with_id("reset_position", "📍 重置到桌面右下角", true, None);
        let quit_item = MenuItem::with_id("quit", "✖ 退出独立桌宠", true, None);
        let _ = menu.append(&vis_item);
        let _ = menu.append(&reset_item);
        let _ = menu.append(&quit_item);

        Self {
            menu,
            vis_item,
            char_items,
            fx_items,
            shadow_items,
            patrol_item,
            bubble_item,
            capture_item,
        }
    }

    pub fn sync(&self, cfg: &PetConfig) {
        let active_ch = cfg.character.as_str();
        let active_var = cfg.active_variant(active_ch);
        for (cid, vid, item) in &self.char_items {
            let checked = if let Some(v) = vid {
                active_ch.eq_ignore_ascii_case(cid) && active_var.eq_ignore_ascii_case(v)
            } else {
                active_ch.eq_ignore_ascii_case(cid)
            };
            item.set_checked(checked);
        }
        for (sid, item) in &self.fx_items {
            item.set_checked(cfg.ambient_style.eq_ignore_ascii_case(sid));
        }
        for (smid, item) in &self.shadow_items {
            item.set_checked(cfg.shadow_mode.eq_ignore_ascii_case(smid));
        }
        self.patrol_item.set_checked(cfg.patrol_enabled);
        self.bubble_item.set_checked(cfg.thought_bubble);
        self.capture_item.set_checked(cfg.exclude_from_capture);
        self.vis_item.set_text(if cfg.visible {
            "👁 暂时隐藏桌宠"
        } else {
            "👁 显示桌宠"
        });
    }
}
