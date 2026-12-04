# Gemini Refined Module · Asset & Concept Pack

**双子星芒（Classic）& Gemini Neon 特供版 · 精致模组素材与参考引擎包**

This standalone material pack archives the high-craft **Gemini Refined Module** from `codespider-studio` as open reference assets for building custom sprite-backed or hybrid Canvas 2D extensions on top of [Antigravity Live Canvas](../../README.md) via [`window.LiveCanvasHost`](../../docs/EXTENSION_API.md).

> **Zero Coupling Guarantee**: This directory is a standalone reference & material pack (`materials/`). It is **not** loaded by the Live Canvas parent plugin unless you explicitly build or mount a sub-plugin using these assets.

---

## Visual Preview

<table>
  <tr>
    <td align="center" width="25%">
      <img src="sprites/classic/gemini_showcase_cycle.gif" alt="Classic Gemini Cycle" width="160" /><br />
      <sub><b>Classic · Showcase Cycle</b></sub>
    </td>
    <td align="center" width="25%">
      <img src="sprites/neon/neon_sideA_idle.png" alt="Gemini Neon Side A" width="160" /><br />
      <sub><b>Neon · Side A Idle</b></sub>
    </td>
    <td align="center" width="25%">
      <img src="sprites/neon/neon_work_cast.png" alt="Gemini Neon Work Cast" width="160" /><br />
      <sub><b>Neon · Prism Casting</b></sub>
    </td>
    <td align="center" width="25%">
      <img src="sprites/neon/neon_blackcat_idle.png" alt="Gemini Neon Black Cat" width="160" /><br />
      <sub><b>Neon · Companion Cat</b></sub>
    </td>
  </tr>
</table>

---

## Directory Structure

| Directory | Files | Contents |
| :--- | :---: | :--- |
| `sprites/classic/` | 12 | Transparent PNGs (`sideA`, `work`, `sideB`, `blackcat`), looping state GIFs, `gemini_showcase_cycle.gif`, and 3-layer Live2D eye-tracking rig (`sclera`, `iris`, `socket_mask`). |
| `sprites/neon/` | 9 | **Gemini Neon Special Edition** transparent PNGs (`sideA`, `work`, `sideB`, `blackcat`), 3-layer cyan eye-tracking rig, and emotional takeover portraits (`hit`, `apology`). |
| `raw/` | 9 | Green-screen (`#00FF00`) raw sprite renders & eye-aim source sheets for re-keying or custom post-processing. |
| `references/` | 7 | Visual-lock reference frames (`01_ref_*` to `07_ref_*`) documenting character proportions, star hairpin, heterochromatic eyes, and Side A / Side B expressions. |
| `engine/` | 5 | Reference TypeScript modules (`geminiEditions.ts`, `geminiSprites.ts`, `spriteChromaKey.ts`, `neonConceptDirector.ts`, `neonConceptRenderer.ts`). |
| `scripts/` | 3 | Automated sprite chroma-key & GIF synthesis pipelines (`buildGeminiAssets.ts`, `build_gemini_gifs.py`, `gifenc.d.ts`). |
| `docs/` | 4 | Full [Neon Concept Tech Spec](docs/GEMINI_NEON_CONCEPT_TECH_SPEC.md) (3-stage distance phase transitions, zero-occlusion emitters, Live2D `tanh` gaze tracking) and AI Studio prompt guides (`00_*` – `02_*`). |
| `manifest.json` | 1 | Complete state mapping, strict separation rule (pure character sprite × math-formula VFX), and attribution metadata. |

---

## Core Design Principle: Pure Sprite × Math VFX

As specified in [`manifest.json`](manifest.json) and [`docs/01_visual_lock_and_chromakey_spec.md`](docs/01_visual_lock_and_chromakey_spec.md):
- **Sprites (`sprites/`)** contain only clean character artwork on transparent backgrounds — no baked stars, halos, shadows, or beams.
- **VFX (`engine/`)** computes antigravity bobbing, twin-side Bézier spell beams (`±0.58·S` forehead avoidance), 2.5D isometric voxel ripples, portal warps, and Live2D `tanh(1.15·Δ)` eye tracking purely in real-time Canvas 2D math.

---

## Licensing & Attribution Boundary

Please review [`ATTRIBUTION.md`](ATTRIBUTION.md) before redistributing assets from this folder:
- **Code, scripts, and technical documentation** (`engine/`, `scripts/`, `docs/`) are licensed under **Apache License 2.0**.
- **Character fan-art reference frames and derivative character artwork** (`references/`, `raw/`, `sprites/`) draw inspiration from *THE STAR / THE TWIN / THE CAT* (`ZipZipPipe` et al.) and are provided under **CC BY-NC-SA 4.0** (non-commercial open-source prototyping & community skin reference, attribution required).
