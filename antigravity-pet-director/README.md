# Antigravity Pet Director

Standalone 4th choreography and director plugin for the Antigravity Pet Ecosystem.

`pet-director` orchestrates **Live Canvas** (`live-canvas`), **Desktop Pet** (`desktop-pet`), and **Stage FX** (`stage-fx`) strictly through public loopback HTTP endpoints (`127.0.0.1`) and reversible ephemeral leases (`persist: false`), with zero source-level coupling to Pillars 1-3.

## Architectural Guarantees

- **DIR-REDLINE-01**: Zero edits, reads, or imports of source files inside `antigravity-live-canvas`, `antigravity-desktop-pet`, or `antigravity-stage-fx`.
- **DIR-REDLINE-02**: Zero OS input injection, Win32 FFI, mouse/keyboard hooks, or keylogging.
- **DIR-REDLINE-03**: All automated surface overrides are reversible ephemeral leases (`persist: false`) that record `preLeaseState` before mutating and restore it on release, disable, or shutdown.
- **DIR-REDLINE-04**: Negative-liberty default (`rosterSyncPolicy: "independent"`): surfaces remain autonomous unless the user explicitly opts into synchronized casting or scene presets.

## Quick Start

- **MCP Tool**: `pet_director` (configured via `mcp_config.json`)
- **Choreography Console**: `http://127.0.0.1:19540/console`
- **Daemon**: `npm run daemon`
- **Formal Verification**:
  - `npm run check:fsm` — Exhaustive BFS model checker across all 9 FSM states, 8 surface-online subsets (`0..7`), 8 invariants (`DIR-INV-01..08`), 6 presets, and canonical 5x22 cast + 14 legacy aliases.
  - `npm run check:kg` — Static redline audit (`DIR-REDLINE-01..04`) and UTF-8 (no BOM) JSON spec validation.
  - `npm test` — Integration and unit tests.
