---
name: pet-director
description: Launch, configure, cast, and rehearse cross-surface choreography across Live Canvas, Desktop Pet, and Stage FX using the standalone Pet Director plugin.
---

# Pet Director Skill

Use the `pet_director` MCP tool and the local Choreography Console (`http://127.0.0.1:19540/console`) to orchestrate **Live Canvas**, **Desktop Pet**, and **Stage FX** without modifying any of the three pillar plugins.

## Capabilities

1. **Status & Health**: Inspect online/offline status across all 3 surfaces (supports all 8 partial-online subsets `0..7`), current FSM state, and active ephemeral leases.
2. **Scene Presets**: Apply any of the 6 curated one-click presets (`prism-orchestra`, `ironclad-vanguard`, `limbo-arthropod`, `blueprint-atelier`, `origami-craft`, `stealth-minimal`) across available surfaces.
3. **Canonical Cast Resolution**: Resolve any of the canonical **5 Art Classes x 22 Objects** (plus `minimal-reticle` for Stage FX and 14 legacy aliases) while preserving explicit variant names.
4. **Choreography Policies**: Configure:
   - `rosterSyncPolicy`: `independent` (default), `mirror_all`, `desktop_stage_pair`, `theme_only`
   - `aiControlDesktopPolicy`: `auto_yield_hide` (default), `gentle_dim`, `coexist`
   - `canvasOpenDesktopPolicy`: `keep_both` (default), `auto_tuck_hide`, `gentle_dim`
   - `batonReturnCue`: `wave` (default), `jump`, `work`, `none`
5. **Rehearsal & Emergency Release**: Trigger a simulated baton relay (`ai_control_active` -> `STAGE_CHASING_RELAY` -> `ai_control_idle` -> `RELAY_CELEBRATION`) or immediately release all ephemeral leases and restore pre-lease surface state.

## Native Antigravity Sidecar Canvas

`pet-director` ships a native Antigravity `AUX_PANE` UI sidecar (`sidecars/canvas/`) that wraps the Choreography Console inside the Antigravity side pane and proxies loopback calls to `http://127.0.0.1:19540` (with one-click **"🚀 启动导演台服务"** daemon launch when offline).

- When the user asks to open the sidecar canvas / 三端编排导演台 inside Antigravity, first verify the sidecar is running by checking `%USERPROFILE%\.gemini\antigravity\sidecar_data\pet-director\canvas\logs\sidecar.log`, then surface the one-click pill:
  `[三端编排导演台](sidecar://pet-director/canvas/)`
- If the sidecar is not enabled/running, fall back to opening the standalone console at `http://127.0.0.1:19540/console` via `pet_director(action="open_console")`.

## Usage Guidelines

- Always respect `DIR-REDLINE-01..04` (see `rules/AGENTS.md`).
- When the user wants visual controls inside Antigravity, offer `[三端编排导演台](sidecar://pet-director/canvas/)` (when running) or direct them to `http://127.0.0.1:19540/console`.
- When disabling or shutting down the director, verify all ephemeral leases are released (`persist: false` restoration).
