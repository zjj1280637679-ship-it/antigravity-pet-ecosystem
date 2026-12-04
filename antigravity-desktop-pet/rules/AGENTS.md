# Desktop Pet Safety, Three-Pillar Separation & Negative-Liberty Rules

1. **Three-Pillar Strict Separation (`DPET-INV-02`)**: Desktop Pet (`desktop-pet`), Canvas Code Pet (`live-canvas`), and Computer-Control Avatar (`stage-fx`) MUST remain three completely independent plugins with zero shared runtime, zero shared preferences, zero cross-plugin imports, and zero glue code.
2. **Stage-Bounded Desktop FX (`DPET-INV-01`)**: All Desktop Pet ambient FX (ground glow, halo ring, orbital stars, ripples) MUST stay strictly inside the Desktop Pet's own stage margins — never shoot beams outside the Desktop Pet window.
3. **Zero OS Input Injection & Zero Keylogging (`DPET-INV-07` / `REDLINE-04`)**: Never inject OS keyboard/mouse input and never hook global keyboard events; only observe standard Antigravity plugin hooks and native user interaction directly on the pet window.
4. **Data-Driven & Negative Liberty (`DPET-INV-08`)**: Every character, ambient FX style, patrol toggle, bubble theme, and capture-exclusion toggle is declared in `specs/*.json` and freely user-overridable in `http://127.0.0.1:19530/settings` or right-click/tray menus without coercive prohibitions.
