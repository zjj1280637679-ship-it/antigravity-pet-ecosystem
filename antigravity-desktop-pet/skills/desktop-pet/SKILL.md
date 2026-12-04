---
name: desktop-pet
description: Launch, configure, pick characters for, and inspect the 100% standalone Windows Desktop Pet plugin (independent from Live Canvas Code Pet and Stage FX Computer-Control Avatar), with its own visual Settings Page (http://127.0.0.1:19530/settings), System Tray menu, and stage-bounded desktop ambient FX.
---

# Desktop Pet (Standalone Companion Plugin)

This plugin runs a **100% standalone Windows Desktop Pet** (`bin/desktop-pet.exe`) with its own config (`%APPDATA%\antigravity-desktop-pet\settings.json`), its own Settings & Character Picker UI (`http://127.0.0.1:19530/settings`), its own Antigravity activity hooks, and its own stage-bounded FX renderer.

## When to Use
- User asks to show, hide, configure, or choose a character for the **Desktop Pet (桌宠)**.
- User asks to open the Desktop Pet Settings page (`http://127.0.0.1:19530/settings`), switch characters across the canonical **5 Art Classes · 22 Living Objects** (`sprite-hero` [`gemini-neon` | `blackcat` | `gemini-classic` | `warrior`], `arthropod` [`prism` | `carbon` | `centipede` | `walknet` | `limbo`], `glyph-blueprint` [`whale` | `braille-cat` | `blueprint-line`], `fantasy-actor` [`odm` | `angel` | `cat` | `skeleton` | `gemini-star`], `stylized-craft` [`ink` | `pixel` | `poly3d` | `hologram` | `origami`], plus all legacy aliases or a custom `1536×2288` Codex sprite atlas), or adjust true 3D-layered ambient FX (`aura_orbit`, `prism_halo`, `minimal`), shadow layering (`auto`, `character_only`, `stage_pedestal`), patrol, or thought bubbles.

## Key Commands via `desktop_pet` MCP Tool
- `desktop_pet(action="show")` — Start & show the Desktop Pet.
- `desktop_pet(action="open_settings")` — Open the dedicated visual Settings & Character Picker page (`http://127.0.0.1:19530/settings`).
- `desktop_pet(action="set_config", character="sprite-hero", variant="warrior", ambientStyle="aura_orbit")` — Switch Art Class, living object variant, or ambient style independently.
- `desktop_pet(action="trigger", kind="jump", text="任务完成！")`.
- `desktop_pet(action="probe")` — Inspect runtime invariants & status.

## Native Antigravity Sidecar Canvas (`AUX_PANE`)
- This plugin provides a native Antigravity side-pane canvas (`sidecars/canvas/sidecar.json`) for real-time character switching (5 Art Classes × 22 Living Objects), ambient FX / shadow / bubble configuration, and one-click pet launch without leaving Antigravity.
- When the user asks to open the Desktop Pet sidecar canvas (侧边栏设置画布 / 桌宠设置画布), check `%USERPROFILE%\.gemini\antigravity\sidecar_data\desktop-pet\canvas\logs\sidecar.log` to verify the sidecar is running, then surface a single clickable pill in your reply: `[桌宠设置画布](sidecar://desktop-pet/canvas/)`.
- If the standalone `desktop-pet.exe` daemon (`http://127.0.0.1:19530`) is not yet running, the canvas still previews all 22 living objects and shows a one-click **「🚀 启动独立桌宠」** button (`POST /api/sidecar-launch`).
