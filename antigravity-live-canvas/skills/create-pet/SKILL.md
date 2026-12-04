---
name: create-pet
description: Create, validate, import, and install custom companion sprite atlases (1536x2288 9-state + 16-direction gaze, compatible with Codex work-pets format) for both Live Canvas and the Desktop Companion. Use when the user asks to create a custom pet, design a sprite sheet companion, or import an existing 1536x2288 / 1536x1872 pet atlas.
---

# Create Companion Pet (Codex-Compatible Atlas Pipeline)

Build or import a custom transparent sprite-sheet companion that works identically in **both** the Live Canvas sidecar stage and the standalone Desktop Companion window.

Read [atlas-contract.md](references/atlas-contract.md) for the exact `8x11` (`1536x2288`, `192x208` cells) and `8x9` (`1536x1872`) grid layout.

## Fast Path: Import an Existing Atlas

If the user already has a valid `1536x2288` (`8x11`) or `1536x1872` (`8x9`) transparent PNG/WebP sprite sheet (for example, exported from Codex Work Pets):

```bash
python skills/create-pet/scripts/install_pet_bundle.py \
  --atlas /path/to/atlas.webp \
  --id my-companion \
  --name "My Companion" \
  --short-name "Companion" \
  --description "Custom 9-state + 16-direction companion" \
  --accent "#38bdf8"
```

The script validates dimensions, cell occupancy, alpha cleanliness, and edge bleed, then installs the bundle into Live Canvas `custom-bundles/`. Both Live Canvas and the Desktop Companion discover it immediately under **CUSTOM** without restarting.

## Full Creation Workflow (From Scratch)

### 1. Align Character Concept
Confirm the character silhouette, palette, props, and visual style (pixel art, chibi vector, cel-shaded illustration, watercolor, etc.). Keep proportions compact so the character stays crisp at `64–140px` height with a clear grounded baseline.

### 2. Generate Consistent Art via `image-generator`
Use the built-in `image-generator` subagent with a clean solid chroma background (e.g. flat `#00FF00` or `#FF00FF` that does not appear on the character) and pass the approved hero image as reference for subsequent strips:
1. **Hero Idle + Cardinal Anchors**: Generate `idle` (6 frames) and the 4 cardinal gaze anchors (`000°` up, `090°` right, `180°` down, `270°` left) first to lock identity, scale, and foot baseline.
2. **Core 9 State Rows**:
   - `idle` (6 frames): gentle breathing / blinking loop (frame 0 is also reduced-motion fallback).
   - `running-right` (8 frames): directional patrol cycle facing right (can mirror cleanly into `running-left` with `--derive-left` for symmetric designs).
   - `waving` (4 frames): friendly greeting / attention wave.
   - `jumping` (5 frames): anticipation -> lift -> apex -> descent -> settle on baseline.
   - `failed` (8 frames): readable error / slump reaction.
   - `waiting` (6 frames): expectant pose waiting for user input or approval.
   - `running` (6 frames): **active AI work pose** (focused crafting / typing / channeling in place, not foot-running).
   - `review` (6 frames): inspecting completed output.
3. **16 Clockwise Look Directions (Rows 9–10, optional v2 upgrade)**:
   - `000°` (up) through `337.5°` in `22.5°` clockwise increments, keeping body grounded while eyes/head smoothly track the angle.

### 3. Compose, Clean & Visually Inspect
Assemble and clean the frames into a strict lossless atlas and labeled QA contact sheet:

```bash
python skills/create-pet/scripts/build_pet_atlas.py \
  --frames-root ./pet-work/frames \
  --output ./pet-work/atlas.png \
  --webp-output ./pet-work/atlas.webp \
  --contact-sheet ./pet-work/qa-contact.png \
  --chroma-key "#00FF00" \
  --threshold 72 \
  --despill \
  --derive-left
```

Inspect `./pet-work/qa-contact.png` with `read_file` before installing:
- Verify zero clipped ears/limbs against cell borders (margin >= 4px).
- Verify consistent character scale and foot baseline across all 9 rows.
- Verify all 16 gaze cells point toward their labeled clock angles without flipped left/right orientation.

### 4. Validate & Install Bundle
Run the installer, which runs strict geometry and alpha quality gates before publishing:

```bash
python skills/create-pet/scripts/install_pet_bundle.py \
  --atlas ./pet-work/atlas.webp \
  --id my-companion \
  --name "My Companion" \
  --short-name "Companion" \
  --description "Custom companion atlas" \
  --accent "#60a5fa"
```

After installation, prompt the user to open Live Canvas or right-click the Desktop Companion to select the newly added character under **自制精灵 · CUSTOM** — selecting it in either window automatically syncs to the other.
