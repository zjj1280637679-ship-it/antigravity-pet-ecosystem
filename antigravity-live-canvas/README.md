<div align="center">

<img src="assets/logo.png" alt="Antigravity Live Canvas Logo" width="108" height="108" />

# Antigravity Live Canvas

**Zero-dependency upward reverse-waterfall attention sliding-window sidecar canvas for Google Antigravity — with full tool-action capture and a decoupled plugin-of-a-plugin extension host.**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![CI](https://github.com/zjj1280637679-ship-it/antigravity-live-canvas/actions/workflows/ci.yml/badge.svg)](https://github.com/zjj1280637679-ship-it/antigravity-live-canvas/actions/workflows/ci.yml)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933.svg)](package.json)

**English** | [简体中文](README.zh-CN.md) | [Extension API Guide](docs/EXTENSION_API.md) | [Changelog](CHANGELOG.md)

</div>

---

## Showcase

<p align="center">
  <img src="docs/images/pet-stage-showcase.png" alt="Live Canvas + Pet Stage FX 7-Character Showcase" width="100%" />
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/standby-dark.png" alt="Live Canvas Standby Gemini Braille Cat" width="320" /><br />
      <sub><b>Standby Mode</b> — High-resolution Unicode Braille Star-Cat art with dark/light theme sync</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/fx-gen-dark.png" alt="Live Code Generation Playback" width="320" /><br />
      <sub><b>Live Playback</b> — Two-stage character-by-character edit stream inside an upward sliding window</sub>
    </td>
  </tr>
</table>

---

## Highlights

- **Pure Full-Bleed Upward Sliding Window**: Displays AI code and document edits in a calm, fixed-sample reverse-waterfall viewport with slow two-stage character-by-character playback (deletion sweep followed by typed insertion).
- **Full Agent Action Capture**: Hooks into `PreInvocation`, `PostToolUse` (`*`), `PostInvocation`, and `Stop` to capture file edits, file reads/inspections, searches, terminal commands, web lookups, and subagent delegations — using cross-process directory locks and `O_APPEND` writes so parallel tool calls never collide.
- **Fast Stage Director (`server/stage-director.mjs`)**: $O(N \log N)$ Patience diff distills large edits into bounded, readable theatrical slices while automatically filtering lockfiles and binary artifacts.
- **Zero-Coupling "Plugin-of-a-Plugin" Host (`window.LiveCanvasHost`)**: The parent canvas knows **nothing** about pets or visual effects. Sub-plugins are dynamically discovered via `/api/extensions` and served through a sandboxed `/api/ext-asset` endpoint. Delete or disable any sub-plugin and the host falls back to a clean minimal canvas with zero errors.
- **Bundled Showcase Extension (`extensions/pet-stage-fx`)**: Ships with 7 procedural HTML5 Canvas 2D avatars inspired by `codespider-studio` — zero external images, zero third-party packages.
- **Zero Dependencies & Zero Build Step**: Pure Node.js standard library + Antigravity built-in `sidecar_sdk` + Vanilla HTML/CSS/JS. Clone and install immediately without `npm install`.

---

## Architecture

```mermaid
flowchart LR
  subgraph AGY["Google Antigravity Lifecycle"]
    H["hooks.json<br/>PreInvocation / PostToolUse(*) / PostInvocation / Stop"]
  end

  subgraph CORE["Live Canvas Parent Plugin (Zero-Coupling Host)"]
    CAP["hooks/capture.mjs<br/>Lock-Safe O_APPEND Collector"]
    DIR["server/stage-director.mjs<br/>O(N log N) Patience Diff"]
    DATA[("PLUGIN_DATA<br/>scenes.jsonl &amp; turn_state.json")]
    MAIN["sidecars/canvas/main.mjs<br/>SidecarApp + /api/scenes + /api/extensions"]
    UI["sidecars/canvas/{index.html,styles.css,app.js}<br/>Upward Sliding Window + window.LiveCanvasHost"]
  end

  subgraph EXT["Decoupled Sub-Plugins (Optional)"]
    P1["extensions/pet-stage-fx/<br/>7 Procedural Canvas 2D Avatars"]
    P2["~/.gemini/config/live-canvas-extensions/&lt;id&gt;/<br/>Community / User Extensions"]
  end

  H --> CAP
  CAP --> DIR
  CAP --> DATA
  DATA --> MAIN
  MAIN --> UI
  P1 -. "Discovered via extension.json" .-> MAIN
  P2 -. "Discovered via extension.json" .-> MAIN
  MAIN -. "Sandboxed /api/ext-asset" .-> UI
```

---

## Quick Installation

> **Prerequisite**: Google Antigravity (Desktop App or CLI) with Node.js >= 20.

### Option 1: Install via Antigravity CLI (Recommended)

```bash
git clone https://github.com/zjj1280637679-ship-it/antigravity-live-canvas.git
agy plugin install ./antigravity-live-canvas
```

### Option 2: Manual Install (No CLI Needed)

Clone or copy the repository directly into your global Antigravity plugins directory:

- **macOS / Linux**:
  ```bash
  git clone https://github.com/zjj1280637679-ship-it/antigravity-live-canvas.git ~/.gemini/config/plugins/live-canvas
  ```
- **Windows (PowerShell)**:
  ```powershell
  git clone https://github.com/zjj1280637679-ship-it/antigravity-live-canvas.git "$env:USERPROFILE\.gemini\config\plugins\live-canvas"
  ```

### Opening the Canvas

In any Antigravity conversation, type:

```text
/live-canvas
```

Click the rendered **`Live Canvas`** sidecar pill to open or toggle the auxiliary side pane.

---

## Bundled Zero-Coupling Sub-Plugin: `pet-stage-fx`

`extensions/pet-stage-fx` is a completely decoupled reference extension demonstrating the `window.LiveCanvasHost` API. It ships **8 selectable avatars** (7 procedural Canvas 2D pets + the flagship 4-state transparent sprite **Gemini Neon** pet) choreographed to live agent events (typing, deleting, scanning files, thinking, and running tools):

| # | Character | ID | Signature Choreography |
| :-: | :--- | :--- | :--- |
| 1 | **Gemini · 双子星芒** | `gemini` | Floating starlight familiar, beam casting, cat/star-gate teleportation |
| 2 | **Gemini Neon · 双子星 Neon** | `gemini-neon` | 4-state transparent sprite (`sideA`/`work`/`sideB`/`blackcat`), twin side-array Bézier rune beams, 2.5D voxel sparks, cyber black-cat leap & twin star-portals |
| 3 | **ASCII Whale · 字符巨鲸** | `whale` | Wormhole breach jumps and cascading character water spouts |
| 4 | **Mech Spider · 机械蜘蛛 IK** | `spider` | 8-leg 2-bone inverse kinematics with suspended silk weaving |
| 5 | **Seraph · 神圣天使** | `angel` | Gliding wings with radiant halo inscription trails |
| 6 | **Tabby Cat · 可爱橘猫** | `cat` | Parabolic desktop-pet hops with squash-and-stretch paw kneading |
| 7 | **Wraith · 幽灵骷髅** | `skeleton` | Phase-blinking wraith with spectral bone-claw carving |
| 8 | **ODM Scout · 立体机动斥候** | `odm` | Dual-anchor grapple wires with high-speed twin-blade slashes |

### Running Pure Live Canvas (Without Pets)

Because `pet-stage-fx` has **zero coupling** to the parent host, you have three clean ways to run a pure minimalist canvas:

1. **In the UI**: Open the top-right character switcher and select **休眠关闭 (Sleep / Off)**.
2. **Disable via manifest**: Set `"enabled": false` in `extensions/pet-stage-fx/extension.json`.
3. **Remove completely**: Delete the `extensions/pet-stage-fx/` folder — the parent plugin continues running cleanly with zero errors.

### Installing External Community Extensions

Place any compatible sub-plugin folder (containing `extension.json`) into:

```text
~/.gemini/config/live-canvas-extensions/<your-extension-id>/
```

Or point `LIVE_CANVAS_EXTENSIONS_DIR` to a custom directory. See [docs/EXTENSION_API.md](docs/EXTENSION_API.md) for the complete host API, all 14 lifecycle events, and a starter template.

---

## Gemini Refined Module Asset Pack (`materials/gemini-refined-module/`)

Looking to build a sprite-backed or hybrid Live2D extension? This repository also includes the standalone **[Gemini Refined Module Asset Pack](materials/gemini-refined-module/README.md)** from `codespider-studio` (strictly decoupled from the plugin runtime):

- **Classic & Gemini Neon Editions**: Transparent PNGs, looping GIFs, emotional takeover portraits, and 3-layer Live2D eye-tracking rigs (`sclera` + `iris` + `socket_mask`).
- **Reference TypeScript Engine & Chroma-Key Pipeline**: `geminiEditions.ts`, `geminiSprites.ts`, `spriteChromaKey.ts`, `neonConceptDirector.ts`, `neonConceptRenderer.ts`, and automated sprite/GIF builders.
- **Tech Specs & Prompt Guides**: Complete architectural write-up ([`GEMINI_NEON_CONCEPT_TECH_SPEC.md`](materials/gemini-refined-module/docs/GEMINI_NEON_CONCEPT_TECH_SPEC.md)) and visual-lock reference frames.

> See [`materials/gemini-refined-module/ATTRIBUTION.md`](materials/gemini-refined-module/ATTRIBUTION.md) for the clear dual-license boundary (code/specs under Apache-2.0; community fan-art character assets under CC BY-NC-SA 4.0).

---

## Verification & Testing

Run the zero-dependency built-in Node test suite (syntax checks, manifest schema checks, zero-coupling guard, privacy leak guard, Patience diff verification, and 6-way parallel hook stress test):

```bash
npm test
```

Validate Antigravity plugin compliance strictly:

```bash
agy plugin validate . --strict
```

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for attribution details.
