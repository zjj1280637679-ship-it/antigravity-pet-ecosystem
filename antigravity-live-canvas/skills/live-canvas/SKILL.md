---
name: live-canvas
description: Open or toggle the Live Canvas upward attention sliding-window side pane via a one-click sidecar pill button. Use when the user invokes /live-canvas or asks to open Live Canvas.
---

# Live Canvas Launcher

Keep this fast (do NOT write scripts or run multi-step diagnostics):

1. Quickly check that `~/.gemini/antigravity/sidecar_data/live-canvas/canvas/logs/sidecar.log` (on Windows: `%USERPROFILE%\.gemini\antigravity\sidecar_data\live-canvas\canvas\logs\sidecar.log`) shows `[sidecar] listening on 127.0.0.1:` (a single `read_file` of the last 20 lines is enough).
2. If running, immediately reply concisely with the single native toggle pill:
   `[Live Canvas](sidecar://live-canvas/canvas/)`
3. Only if the log is missing or indicates the sidecar is not running, guide the user to `[live-canvas](customization://live-canvas)` so they can enable/start it in Customizations.
