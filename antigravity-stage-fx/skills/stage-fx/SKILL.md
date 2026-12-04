---
name: stage-fx
description: Launch, configure, and inspect the standalone AI-only computer-control chasing avatar (`gemini-neon`, `gemini`, `spider` with 5 variants, `whale`, `angel`, `cat`, `skeleton`, `odm`, `minimal-reticle`, and `custom` Codex atlas / PNG sprites) via self-contained local assets (zero cross-plugin coupling), staying 100% invisible during human PC use and waking only on AI computer control to chase clicks, drags, and real text carets with WDA_EXCLUDEFROMCAPTURE screenshot immunity.
---

# Stage FX — Standalone AI-Only Computer-Control Avatar Engine

Use `stage_fx` when the user wants the independent AI computer-control avatar engine armed on Windows (`watchMode: "injected_only"`, `aiOnlyAutoHide: true` — completely invisible during normal human mouse/keyboard use, automatically summoning ONLY when AI controls the PC and dismissing back to `alpha = 0` as soon as AI stops or human takes over).

## Aligned 8+1 Avatar Roster & Variants

- **Starlight (`starlight`)**:
  - `gemini-neon` — variants: `neon` (霓虹猫耳娘), `blackcat` (霓虹异瞳黑猫)
  - `gemini` — classic Gemini starlight avatar
- **Arthropod Swarm (`arthropod`)**:
  - `spider` — 5 variants: `prism` (棱镜玻璃蛛), `carbon` (碳纤机甲蛛), `centipede` (机械蜈蚣), `walknet` (全息步态蛛), `limbo` (暗影潜行蛛)
- **Creatures (`creature`)**:
  - `whale` (字符画巨鲸), `angel` (神圣天使), `cat` (可爱橘猫), `skeleton` (幽灵骷髅), `odm` (立体机动斥候)
- **Precision (`precision`)**:
  - `minimal-reticle` — reticle-only mode (no actor)
- **Custom (`custom`)**:
  - Pass `skin: "custom"` with `customAtlasPath` (Codex 1536×2288 / 1536×1872 sprite atlas) or `customSpritePath` (transparent PNG).
- **Backward-Compatible Legacy Aliases**:
  - `gemini-classic` → `gemini`, `gemini-blackcat` → `gemini-neon` (`variant: "blackcat"`), `cyber-cat` → `cat`, `prism-spirit` → `angel`.

## Core Actions

- **Open Settings Page**: `stage_fx({ action: "open_settings" })` (returns live settings URL `http://127.0.0.1:<port>/settings` and stage URL `http://127.0.0.1:<port>/stage`).
- **Arm AI-Only Avatar**: `stage_fx({ action: "show", skin: "gemini-neon", variant: "neon", watchMode: "injected_only", aiOnlyAutoHide: true })`
- **Switch Avatar, Variant & Pointer Mode**: `stage_fx({ action: "set_config", skin: "spider", variant: "centipede", cursorMode: "native" | "fx_pointer" | "hidden", cursorSkin: "prism_blade" | "star_wand" | "neon_paw" | "reticle_dot" })`
- **Custom Atlas / Sprite**: `stage_fx({ action: "set_config", skin: "custom", customAtlasPath: "D:/path/to/atlas.png" })`
- **Preview / Safety Restore / Diagnostics**: `stage_fx({ action: "preview" })`, `stage_fx({ action: "restore_cursor" })`, `stage_fx({ action: "status" })`, `stage_fx({ action: "probe" })`, `stage_fx({ action: "stop" })`.

## Native Antigravity Sidecar Canvas (`AUX_PANE`)

- When the user asks to open the Stage FX settings/avatar canvas inside Antigravity's side pane, first check `%USERPROFILE%\.gemini\antigravity\sidecar_data\stage-fx\canvas\logs\sidecar.log` to verify that the `stage-fx/canvas` sidecar is running.
- Once confirmed running, output the clickable native sidecar pill `[电脑化身画布](sidecar://stage-fx/canvas/)` so the user can open/toggle the side pane directly (emit at most one pill per reply).
- If the log is missing or the sidecar is not running yet, ask the user to enable or reload the `stage-fx` plugin in Antigravity Customizations, or offer `stage_fx({ action: "open_settings" })` as the browser fallback.
