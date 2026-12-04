# Antigravity Pet Ecosystem

A modular, zero-source-coupling multi-plugin ecosystem for **Google Antigravity** on Windows, combining an IDE live canvas, a native desktop pet, a full-screen AI stage overlay, a multi-surface director, a Windows computer-control daemon, and a cross-repo governance suite.

> **Showcase Video (1080p, 1m50s)**: [`docs/showcase/antigravity-showcase.mp4`](docs/showcase/antigravity-showcase.mp4) (also attached as a GitHub Release asset on `v2.0.0`) · Storyboard: [`docs/showcase/storyboard.md`](docs/showcase/storyboard.md)

---

## Ecosystem Architecture

| Directory | Role | Runtime / Stack | Default Loopback Port |
|---|---|---|---|
| [`antigravity-live-canvas`](antigravity-live-canvas) | IDE sidecar live workspace canvas, data-driven subagent/swarm idle relay, zero-occlusion 3-zone layout & sticky auto-scroll | Node.js ESM + HTML/CSS/JS | Dynamic (`bridge.json`) |
| [`antigravity-desktop-pet`](antigravity-desktop-pet) | Standalone Win32/WebView2 desktop companion (`bin/desktop-pet.exe`), Per-Monitor V2 DPI, work-area anchor & 2-stage hide | Rust (`wry`/`tao`) + Node.js MCP | `:19530` (`runtime.json`) |
| [`antigravity-stage-fx`](antigravity-stage-fx) | Full-screen transparent Win32/WebView2 AI execution stage (`bin/stage-fx-overlay.exe`), 2PC handoff, virtual-screen PMv2 & CUA telemetry HUD | Rust (`wry`/`tao`) + Node.js MCP | `:19520` (`runtime.json`) |
| [`antigravity-pet-director`](antigravity-pet-director) | Multi-surface orchestration daemon, data-driven `attention-channels.json` focus stack, monotonic Fencing Tokens & SSE Informer | Node.js ESM + MCP | `:19540` (`runtime.json`) |
| [`antigravity-computer-control`](antigravity-computer-control) | Windows desktop automation engine (`bin/cua-engine.exe`), lock-free safety hook, MTA (`COINIT_MULTITHREADED`) UIA & read-only telemetry SSE | Rust + Node.js MCP | `:19550` / `:0` (`runtime.json`) |
| [`ecosystem-governance`](ecosystem-governance) | Cross-repo contract gate (`CG-01..11`), dual-gate relation auditor, visual QA gate, 11-mutation canary & transactional `graceful-upgrade.mjs` | Node.js ESM + PowerShell | Offline / CLI |

---

## Core Design Principles

- **Zero Cross-Plugin Source Coupling**: Plugins never import each other's source files. All runtime coordination happens strictly over authenticated loopback HTTP/SSE with dynamic port/token discovery via `%APPDATA%\antigravity-*\runtime.json`.
- **Negative-Freedom Defaults (`DIR-REDLINE-04`)**: Every surface starts in non-intrusive coexistence (`desktop.onPreempt.AMBIENT_MAY_DUCK = "coexist"`, `canvas.onPreempt.TRANSIENT_EXCLUSIVE = "coexist"`, `rosterSyncPolicy = "independent"`). Orchestration leases are reversible (`persist: false`) and never mutate durable user `settings.json`.
- **Loopback Security (`LOOPBACK-AUTH v2`)**: Every HTTP/SSE surface enforces exact bound-port `Host` allowlisting (`403 bad_host`), strict same-origin CORS (`403 forbidden_origin`, zero `Access-Control-Allow-Origin: *`), and constant-time session token verification (`401 unauthorized_token`).
- **Continuous Cross-Process Handoff (`Contract v3`)**: Monotonic Fencing Tokens (`409 stale_fence_token`) prevent out-of-order HTTP retries; 2PC `/api/handoff/prepare` + Porter-Duff overlap fade eliminates blank gaps; `GET /api/events` SSE Informer + 5s reconciliation replaces aggressive polling.
- **Privacy & Safety Redlines**: `stage-fx` never reads keystrokes/characters (`SFX-INV-05`) and never uses `GetPixel`; `live-canvas` blocks sensitive paths (`.env*`, `*.key`, `runtime.json`, etc.) and redacts secrets before writing; `computer-control` runs UIA on an isolated `COINIT_MULTITHREADED` (MTA) worker with a lock-free hardware preempt/kill-switch hook.

---

## Showcase Keyframes

| Chapter 1 · Overview | Chapter 2 · Live Canvas | Chapter 3 · Desktop Pet | Chapter 4 · 200% DPI Stage |
| :---: | :---: | :---: | :---: |
| ![Ch1 Intro](docs/showcase/keyframes/kf01-ch1-intro.png) | ![Ch2 Live Canvas](docs/showcase/keyframes/kf02-ch2-live-canvas.png) | ![Ch3 Desktop Pet](docs/showcase/keyframes/kf03-ch3-desktop-pet.png) | ![Ch4 Stage DPI](docs/showcase/keyframes/kf04-ch4-stage-dpi.png) |

| Chapter 5 · AI Input & CUA | Chapter 6 · Director Relay | Chapter 7 · Security & Gates | Chapter 8 · Ecosystem Outro |
| :---: | :---: | :---: | :---: |
| ![Ch5 AI Input](docs/showcase/keyframes/kf05-ch5-ai-input.png) | ![Ch6 Director Relay](docs/showcase/keyframes/kf06-ch6-director-relay.png) | ![Ch7 Security](docs/showcase/keyframes/kf07-ch7-security.png) | ![Ch8 Outro](docs/showcase/keyframes/kf08-ch8-outro.png) |

---

## Quick Start (Windows)

Prebuilt native Windows binaries are included for out-of-the-box evaluation:
- `antigravity-desktop-pet/bin/desktop-pet.exe`
- `antigravity-stage-fx/bin/stage-fx-overlay.exe`
- `antigravity-computer-control/bin/cua-engine.exe`

### 1. Prerequisites
- Windows 10/11 (x64) with Microsoft Edge WebView2 Runtime
- Node.js 20+ (24+ recommended)
- Rust toolchain (only needed if rebuilding native binaries from `native-host/` or `daemon-rs/`)

### 2. Run Cross-Repo Governance & Verification Gates
```powershell
# Cross-repo contract gate (CG-01 .. CG-11)
node ecosystem-governance/contract-gate.mjs

# Dual-gate relation & readiness auditor
node ecosystem-governance/audit-relations.mjs --strict-readiness

# 11-mutation anti-false-green canary suite
node ecosystem-governance/tools/canary.mjs

# Governance unit & transactional upgrade tests
node --test ecosystem-governance/tests/governance.test.mjs
```

### 3. Deploy / Upgrade Installed Antigravity Plugins
```powershell
# Preview 7-stage transactional upgrade plan (read-only)
node ecosystem-governance/graceful-upgrade.mjs --dry-run

# Execute transactional upgrade with strict manifest validation, backup & build-info.json
node ecosystem-governance/graceful-upgrade.mjs
```

---

## Notes on Public Repository Sanitization

Historical machine-generated governance snapshots inside `ecosystem-governance/` have had local workstation paths sanitized to `<USER_HOME>`, `<HOST>`, and `<WORKSPACE>` prior to publication.

## License

Licensed under the [Apache License 2.0](LICENSE).
