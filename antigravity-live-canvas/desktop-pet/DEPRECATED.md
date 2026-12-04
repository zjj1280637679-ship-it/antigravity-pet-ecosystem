# Deprecated Legacy Tauri Shell

This `desktop-pet/` directory is **deprecated** and is no longer launched or managed by `live-canvas`.

The standalone desktop companion runtime has been decoupled into Pillar 2 (`antigravity-desktop-pet`), which communicates with `live-canvas` exclusively over the authenticated `127.0.0.1` loopback bridge (`X-LC-Token`).

`desktop-pet/src-tauri/src/main.rs` is retained solely as a legacy reference node in `extensions/pet-stage-fx/specs/architecture-kg.json` to preserve backward-compatible KG parity. Do not build or spawn binaries from this folder.
