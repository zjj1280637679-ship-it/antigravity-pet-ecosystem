# Pet Director Rules (`DIR-REDLINE-01..04`)

These rules are mandatory for every module, tool, test, and agent operating inside `antigravity-pet-director`.

## DIR-REDLINE-01: Zero Source Coupling to Pillars 1-3
- NEVER read, modify, copy, or import any source file inside `antigravity-live-canvas`, `antigravity-desktop-pet`, or `antigravity-stage-fx`.
- All cross-plugin choreography MUST flow strictly as one-way loopback morphisms over the declared public HTTP endpoints in `specs/surface-endpoints.json` (plus read-only discovery of the Live Canvas `bridge.json` token file and offline fallback `ext_prefs_pet-stage-fx.json`).

## DIR-REDLINE-02: Zero OS Input Injection or Keylogging
- NEVER inject OS mouse/keyboard input, hook global keyboard/mouse events, call Win32 `SendInput` / `SetWindowsHookEx` / `GetAsyncKeyState`, or load native FFI bindings.
- `pet-director` is pure Node.js (`>= 20`, ESM) with zero external npm dependencies.

## DIR-REDLINE-03: Reversible Ephemeral Leases (`persist: false`)
- Every automated override applied by the director (e.g., hiding or dimming Desktop Pet during Stage FX relay or Canvas focus tuck) MUST be tracked by `kernel/lease-ledger.mjs` and sent with `persist: false`.
- `acquireLease()` MUST NEVER overwrite `preLeaseState` while a lease is already active (idempotent re-entry).
- `releaseLease()` and `releaseAllLeases()` MUST restore the exact recorded `preLeaseState` with `persist: false`, including on `disable`, `quit`, or daemon shutdown.

## DIR-REDLINE-04: Negative-Liberty Default
- Default `rosterSyncPolicy` MUST be `"independent"`.
- Default `canvasOpenDesktopPolicy` MUST be `"keep_both"`.
- The director MUST NOT silently mutate a user's cast or persisted preferences unless the user explicitly enables a sync policy or invokes a one-click scene preset.
