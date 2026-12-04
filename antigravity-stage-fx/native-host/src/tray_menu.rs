//! Procedural 32x32 RGBA system tray icon + native `muda` tray menu for standalone Stage FX daemon.

use muda::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tray_icon::Icon;

use crate::config::StageConfig;

/// Synthesizes a 32x32 RGBA tray icon (obsidian badge + electric cyan/violet/pink targeting reticle star).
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

            let bg_a = ((15.2 - dist) * 1.4).clamp(0.0, 1.0);
            let mut r = 10.0f32;
            let mut g = 16.0f32;
            let mut b = 32.0f32;

            // Luminous cyan/pink split ring
            if (dist - 12.2).abs() < 1.5 {
                let ring = (1.0 - (dist - 12.2).abs() / 1.5).clamp(0.0, 1.0) * 0.85;
                let mix = ((dx / 15.0) * 0.5 + 0.5).clamp(0.0, 1.0);
                let rr = 34.0 * (1.0 - mix) + 244.0 * mix;
                let gg = 211.0 * (1.0 - mix) + 114.0 * mix;
                let bb = 238.0 * (1.0 - mix) + 182.0 * mix;
                r = r * (1.0 - ring) + rr * ring;
                g = g * (1.0 - ring) + gg * ring;
                b = b * (1.0 - ring) + bb * ring;
            }

            // Sharp 4-point cyan spell star
            let s1 = dx.abs().powf(0.58) + dy.abs().powf(0.58);
            let r1 = 9.8f32.powf(0.58);
            if s1 < r1 + 0.5 {
                let t = ((r1 + 0.5 - s1) / 0.8).clamp(0.0, 1.0);
                r = r * (1.0 - t) + 34.0 * t;
                g = g * (1.0 - t) + 211.0 * t;
                b = b * (1.0 - t) + 238.0 * t;
            }

            // Rotated violet-pink diamond core
            let rx = (dx + dy) * 0.70710678;
            let ry = (dy - dx) * 0.70710678;
            let s2 = rx.abs().powf(0.65) + ry.abs().powf(0.65);
            let r2 = 5.4f32.powf(0.65);
            if s2 < r2 + 0.4 {
                let t = ((r2 + 0.4 - s2) / 0.7).clamp(0.0, 1.0);
                r = r * (1.0 - t) + 244.0 * t;
                g = g * (1.0 - t) + 114.0 * t;
                b = b * (1.0 - t) + 182.0 * t;
            }

            // White precision core
            if dist < 2.2 {
                let t = ((2.2 - dist) / 2.2).clamp(0.0, 1.0) * 0.9;
                r = r * (1.0 - t) + 248.0 * t;
                g = g * (1.0 - t) + 250.0 * t;
                b = b * (1.0 - t) + 252.0 * t;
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

pub struct TrayMenuHandles {
    pub menu: Menu,
    pub skin_items: Vec<(String, Option<String>, CheckMenuItem)>,
    pub cursor_items: Vec<(String, CheckMenuItem)>,
    pub capture_item: CheckMenuItem,
    pub ai_only_item: CheckMenuItem,
}

impl TrayMenuHandles {
    pub fn build(cfg: &StageConfig) -> Self {
        let menu = Menu::new();

        let open_settings = MenuItem::with_id(
            "open_settings",
            "🎨 打开 Stage FX 设置与选角页…",
            true,
            None,
        );
        let preview_item = MenuItem::with_id("preview", "▶ 试演 4 秒效果", true, None);
        let restore_cursor =
            MenuItem::with_id("restore_cursor", "↺ 立即恢复系统原指针", true, None);

        let _ = menu.append(&open_settings);
        let _ = menu.append(&preview_item);
        let _ = menu.append(&restore_cursor);
        let _ = menu.append(&PredefinedMenuItem::separator());

        let mut skin_items: Vec<(String, Option<String>, CheckMenuItem)> = Vec::new();
        let active_sk = cfg.skin.as_str();
        let active_var = cfg.active_variant(active_sk);

        let char_menu = Submenu::new("🐾 切换 AI 化身（5 大艺术类 · 22 对象）", true);

        let art_classes: [(&str, &str, &[(&str, &str)]); 5] = [
            (
                "sprite-hero",
                "精修精灵图 · Sprite Hero (4)",
                &[
                    ("gemini-neon", "霓虹猫耳娘"),
                    ("blackcat", "霓虹异瞳黑猫"),
                    ("gemini-classic", "双子星芒 · 经典"),
                    ("warrior", "铁壁狂战 · 肌肉男战士"),
                ],
            ),
            (
                "arthropod",
                "节肢机械虫群 · Arthropod IK (5)",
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
                "字符与工程线 · Glyph & Blueprint (3)",
                &[
                    ("whale", "字符画巨鲸"),
                    ("braille-cat", "盲文点阵星猫"),
                    ("blueprint-line", "建筑蓝图线灵"),
                ],
            ),
            (
                "fantasy-actor",
                "幻想物理剧场 · Fantasy Actor (5)",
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
                "风格化工艺材质 · Stylized Craft (5)",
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
            let sub = Submenu::new(class_title, true);
            for (vid, label) in variants {
                let checked = active_sk.eq_ignore_ascii_case(cid)
                    && active_var.eq_ignore_ascii_case(vid);
                let item = CheckMenuItem::with_id(
                    format!("skin:{}:{}", cid, vid),
                    label,
                    true,
                    checked,
                    None,
                );
                let _ = sub.append(&item);
                skin_items.push((cid.to_string(), Some((*vid).to_string()), item));
            }
            let _ = char_menu.append(&sub);
        }

        let reticle_item = CheckMenuItem::with_id(
            "skin:minimal-reticle",
            "极简精密准星 · Minimal Reticle",
            true,
            active_sk.eq_ignore_ascii_case("minimal-reticle"),
            None,
        );
        let _ = char_menu.append(&reticle_item);
        skin_items.push(("minimal-reticle".to_string(), None, reticle_item));

        if cfg.atlas_exists() || cfg.custom_sprite_exists() {
            let custom_item = CheckMenuItem::with_id(
                "skin:custom",
                "自定义角色图集 / PNG",
                true,
                active_sk.eq_ignore_ascii_case("custom"),
                None,
            );
            let _ = char_menu.append(&custom_item);
            skin_items.push(("custom".to_string(), None, custom_item));
        }
        let _ = menu.append(&char_menu);

        // Pointer mode submenu
        let cursor_menu = Submenu::new("🖱 指针模式 (SFX-INV-12)", true);
        let mut cursor_items = Vec::new();
        for (cm, label) in [
            ("native", "原指针 (native)"),
            ("fx_pointer", "特效指针 (fx_pointer)"),
            ("hidden", "隐藏指针 (hidden)"),
        ] {
            let item = CheckMenuItem::with_id(
                format!("cursor:{}", cm),
                label,
                true,
                cfg.cursor_mode.eq_ignore_ascii_case(cm),
                None,
            );
            let _ = cursor_menu.append(&item);
            cursor_items.push((cm.to_string(), item));
        }
        let _ = menu.append(&cursor_menu);

        let capture_item = CheckMenuItem::with_id(
            "toggle_capture",
            "🛡 截屏免疫 (WDA)",
            true,
            cfg.exclude_from_capture,
            None,
        );
        let ai_only_item = CheckMenuItem::with_id(
            "toggle_ai_only",
            "🤖 仅 AI 操控时现身",
            true,
            cfg.watch_mode == "injected_only" && cfg.ai_only_auto_hide,
            None,
        );
        let _ = menu.append(&capture_item);
        let _ = menu.append(&ai_only_item);
        let _ = menu.append(&PredefinedMenuItem::separator());

        let quit_item = MenuItem::with_id("quit", "✖ 退出 Stage FX 化身引擎", true, None);
        let _ = menu.append(&quit_item);

        Self {
            menu,
            skin_items,
            cursor_items,
            capture_item,
            ai_only_item,
        }
    }

    pub fn sync(&self, cfg: &StageConfig) {
        let active_sk = cfg.skin.as_str();
        let active_var = cfg.active_variant(active_sk);
        for (sid, vid, item) in &self.skin_items {
            let checked = if let Some(v) = vid {
                active_sk.eq_ignore_ascii_case(sid) && active_var.eq_ignore_ascii_case(v)
            } else {
                active_sk.eq_ignore_ascii_case(sid)
            };
            item.set_checked(checked);
        }
        for (cm, item) in &self.cursor_items {
            item.set_checked(cfg.cursor_mode.eq_ignore_ascii_case(cm));
        }
        self.capture_item.set_checked(cfg.exclude_from_capture);
        self.ai_only_item
            .set_checked(cfg.watch_mode == "injected_only" && cfg.ai_only_auto_hide);
    }
}
