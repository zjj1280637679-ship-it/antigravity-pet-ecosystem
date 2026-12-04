# Changelog

All notable changes to **Antigravity Live Canvas** are documented in this file.

## [1.1.0] - 2026-12-02

### Added
- **New Flagship Pet: `Gemini Neon` (`extensions/pet-stage-fx/pets/gemini-neon.js`, `v1.2.1`)**: Self-contained 4-state transparent sprite pet (`sideA`, `work`, `sideB`, `blackcat`) paired with pure Canvas 2D Neon math VFX — zero-occlusion polite perch, twin side-array forehead-avoiding Bézier rune beams, 2.5D isometric voxel sparks, mid-range cyber black-cat parabolic leap, and far-range twin star-portal warp.
- **Gemini Neon Cartoon Plugin Icon (`assets/logo.png`)**: 256×256 transparent PNG plugin icon optimized for both dark and light Antigravity themes.
- **Standalone Gemini Refined Module Archive (`materials/gemini-refined-module/`)**: Classic & Neon sprites, Live2D 3-layer eye-tracking rigs, reference TypeScript renderers, chroma-key scripts, and technical specs with explicit Apache-2.0 / CC BY-NC-SA 4.0 attribution boundaries.
- **Expanded Regression Test Suite (`tests/smoke.test.mjs`, 8/8 passing)**: Added tests guarding root-conversation ownership vs child subagents, literal `$&/$1/$$` diff reconstruction, `call_mcp_tool` activity labeling, blank inspect filtering, and cross-module `activityPhase` contract alignment.

### Fixed
- **Fixed Agent-to-Canvas Disconnect (`hooks/capture.mjs`)**: Conversations starting with `USER_INPUT` / `USER_EXPLICIT` are now authoritatively treated as root conversations and can never be misattributed to their own child subagents via incoming `messages/*.json` replies.
- **Fixed Fast-Edit Drops & Polling Lag (`sidecars/canvas/main.mjs`, `sidecars/canvas/app.js`)**: Preserved recently captured unplayed scenes for 15s even if `Stop` fires between polls, sped up polling (`350ms` active / `750ms` idle), prevented `Stop` from aborting in-flight edit playback, and synced `state.snappedSeq` on `playScene` completion to eliminate redundant finale flicker.
- **Code Audit Hardening**: Fixed `String.prototype.replace` `$&` expansion hazard in `reconstructBeforeText`, guarded `scenes.jsonl` compaction to lock holders only, added readable `call_mcp_tool` activity labels, added a 2s TTL cache & cross-platform `path.relative()` traversal guard in `main.mjs`, and surfaced extension mount errors via `console.warn`.

## [1.0.0] - 2026-12-01

### Added
- **Zero-Dependency Native Antigravity Sidecar Plugin**: Full-bleed upward reverse-waterfall attention sliding window with two-stage character-by-character playback, high-resolution Unicode Braille standby Star-Cat art, and automatic dark/light theme sync.
- **Full Tool-Action Lifecycle Capture (`hooks/capture.mjs`)**: Captures `PreInvocation`, `PostToolUse(*)`, `PostInvocation`, and `Stop` events across file edits, reads/inspections, searches, terminal commands, web lookups, and subagent delegations with cross-process directory locks and `O_APPEND` writes.
- **Patience Diff Stage Director (`server/stage-director.mjs`)**: $O(N \log N)$ diffing and bounded theatrical slice generation with lockfile/binary filtering.
- **Zero-Coupling Extension Host (`window.LiveCanvasHost`)**: Dynamic discovery via `/api/extensions` (supporting bundled `extensions/`, `~/.gemini/config/live-canvas-extensions/`, and `LIVE_CANVAS_EXTENSIONS_DIR`) and path-sandboxed `/api/ext-asset` serving.
- **Bundled Showcase Extension (`extensions/pet-stage-fx`)**: 7 procedural Canvas 2D avatars (`gemini`, `whale`, `spider`, `angel`, `cat`, `skeleton`, `odm`) with live event choreography and an in-canvas switcher popover.
- **Automated Test Suite & CI**: Zero-dependency Node.js smoke tests (`tests/smoke.test.mjs`) guarding JS syntax, manifest compliance, zero parent-to-extension coupling, privacy hygiene, Patience diff slicing, and 6-way parallel hook concurrency on Ubuntu and Windows.
