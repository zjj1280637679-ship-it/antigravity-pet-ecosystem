---
name: computer-control
description: Control native Windows desktop applications cleanly via standalone data-driven microkernel + Rust Win32/UIA/Compound-Eye engine. Use when the user asks to inspect, click, type into, drag inside, or verify native Windows desktop apps.
---

# Computer Control Skill

Use the 5 orthogonal MCP tools provided by `computer-control`:

| Tool | Responsibility |
| :--- | :--- |
| `desktop_session` | `list_windows`, `bind_window`, `launch_app`, `activate_window`, `status`, `probe`, `set_policy`, `approve`, `kill_switch`, `resume`, `takeover_begin`, `takeover_end` |
| `desktop_observe` | `snapshot_uia` (Tier 0 tree + `eN` refs), `capture_window` (occluded-safe DWM capture), `compound_eye` (native 1:1 target-avoiding facets), `watch_diff_begin/finish/cancel` (4-frame denoised diff), `cursor_and_focus`, `wait_ms` |
| `desktop_act` | Epoch-guarded `invoke`, `set_value`, `toggle`, `select`, `scroll`, `click_element`, `click_visual` (requires fresh `obs_epoch` + target `window_id`) |
| `desktop_input` | MouseLatch orthogonal `pointer_press`, `pointer_move`, `pointer_path` (120Hz safe spline), `pointer_release`, `pointer_click`, `pointer_wheel`, `key_text`, `key_hotkey`, `key_hold`, `key_release` |
| `desktop_verify` | `assert_window`, `assert_uia_contains`, `report_target_check` |

## Standard Two-Phase Loop

1. **Discover & Bind**: Call `desktop_session({ action: "list_windows" })` or `desktop_session({ action: "bind_window", app_contains: "notepad" })`.
2. **Observe**:
   - Prefer `desktop_observe({ action: "snapshot_uia", window_id })` first.
   - If custom-drawn or UIA is sparse, call `desktop_observe({ action: "capture_window", window_id })` or `desktop_observe({ action: "compound_eye", window_id, depth: 2, avoid_targets: [...] })`.
3. **Act**: Call `desktop_act({ action: "invoke", window_id, obs_epoch, element_ref: "e2" })`. Every mutating action automatically invalidates the previous `obs_epoch` and returns a fresh `target_check.check_id`.
4. **Verify**: Re-observe or call `desktop_verify({ action: "assert_uia_contains", ... })`, then close the loop with `desktop_verify({ action: "report_target_check", check_id, verdict: "matched", evidence: "accessibility" })`.

## MouseLatch, Timeline & Variable-Acceleration Kinematics

For smooth brushwork, timeline scrubbing, sliders, inertia scrolling, or rhythmic typing:
- **Choreographed Timeline (`desktop_input({ action: "timeline", events: [...] })`)**:
  - Combine `move_path`, `mouse_press`, `mouse_release`, `mouse_click`, `wheel_inertia`, `key_text`, `key_hotkey`, `key_hold`, `key_release`, and `wait` on one unified `t_ms` clock (explicit `at_ms` or relative `offset_ms`).
- **Variable Acceleration (`accel_profile` / `accel_formula` / `velocity_keyframes`)**:
  - Presets: `minimum_jerk` (quintic zero-jerk), `ballistic_fitts` (fast launch + smooth target braking), `sigmoid_ease` (tunable `skew`), `ease_in_out_cubic`, `linear`.
  - Custom acceleration formula: `accel_formula: "sin(2*pi*t)"` (double-integrated safely with non-negative speed guarantee) or `velocity_keyframes: [{t:0, v:0}, {t:0.3, v:2.2}, {t:1, v:0}]`.
- **Bounded Correlated Process Noise (`noise` / `humanize`)**:
  - Smooth Ornstein-Uhlenbeck spatial & speed noise (`noise: { lateral_px: 4.5, speed_ratio: 0.14, tau_ms: 85, seed: 42 }`) with endpoint-pinning window $W(0)=W(1)=0$ (guaranteed 0px target miss & 100% reproducible by `seed`).
  - Quick presets via `humanize: "natural" | "precise" | "sketch"` on `pointer_move`, `pointer_path`, `pointer_click`, `pointer_wheel`, `key_text`, `key_hotkey`, or `timeline`.

## MouseLatch Closed-Loop Dragging

For sliders, timelines, or precision dragging across multiple observations:
1. `desktop_input({ action: "pointer_press", button: "left", x, y, window_id })`
2. `desktop_input({ action: "pointer_move", x: x1, y: y1, window_id })` (button stays held!)
3. `desktop_observe({ action: "capture_window", window_id })` (inspect visual feedback!)
4. `desktop_input({ action: "pointer_move", x: x2, y: y2, window_id })` (correct error!)
5. `desktop_input({ action: "pointer_release", button: "left", window_id })`

## Human Emergency Preemption & Manual Takeover

- Physical human mouse movement (`>= 48px`), physical clicks/keys during execution, or `Esc` double-tap / `Ctrl+Shift+Esc` immediately halts input, releases all held keys/buttons, and enters `HUMAN_PREEMPT`. Resume only after user confirmation via `desktop_session({ action: "resume" })`.
- If a step hits Tier H (login/password/payment/CAPTCHA), stop acting, tell the user clearly, and wait until the user finishes before calling `desktop_session({ action: "takeover_end" })`.
