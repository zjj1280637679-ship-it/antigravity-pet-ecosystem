import { planCompoundEyeCuts } from "../kernel/compound-eye-planner.mjs";

/**
 * Pure in-memory Virtual Desktop Mock Daemon for --dry-run MCP mode and fault-injection tests.
 * Resides in server/ (transport layer) so transport never depends on tooling.
 */
export function createMockDaemon(initial = {}) {
  const state = {
    windows: initial.windows || [
      { id: "hwnd:1001", hwnd: 1001, app: "notepad.exe", pid: 4001, title: "notes.txt - Notepad", className: "Notepad", rect: { x: 100, y: 100, w: 1200, h: 800 } },
      { id: "hwnd:2002", hwnd: 2002, app: "chrome.exe", pid: 4002, title: "Docs - Google Chrome", className: "Chrome_WidgetWin_1", rect: { x: 0, y: 0, w: 1920, h: 1080 } },
      { id: "hwnd:3003", hwnd: 3003, app: "1Password.exe", pid: 4003, title: "1Password Vault", className: "1Password", rect: { x: 200, y: 200, w: 800, h: 600 } },
      { id: "hwnd:4004", hwnd: 4004, app: "msedge.exe", pid: 4004, title: "Checkout Payment - Store", className: "Chrome_WidgetWin_1", rect: { x: 0, y: 0, w: 1920, h: 1080 } },
    ],
    foregroundHwnd: initial.foregroundHwnd || 1001,
    cursor: { x: 400, y: 300 },
    osButtons: new Set(),
    osModifiers: new Set(),
    failNextSendInput: false,
    simulateHumanPreempt: false,
    diffChanged: true,
    uiElements: {
      1001: [
        { ref: "e1", role: "Edit", name: "Text Editor", automationId: "15", rect: { x: 120, y: 160, w: 1160, h: 700 }, patterns: ["Value"], value: "hello" },
        { ref: "e2", role: "Button", name: "Save", automationId: "btn_save", rect: { x: 140, y: 120, w: 80, h: 28 }, patterns: ["Invoke"] },
        { ref: "e3", role: "Button", name: "Delete Permanently", automationId: "btn_del", rect: { x: 240, y: 120, w: 140, h: 28 }, patterns: ["Invoke"] },
      ],
    },
    sentLog: [],
  };

  async function request(method, params = {}) {
    if (state.simulateHumanPreempt && method !== "emergency_release" && method !== "get_status") {
      throw new Error("HUMAN_PREEMPT: physical hardware input detected");
    }
    switch (method) {
      case "ping":
        return { ok: true, mode: "dry_run_mock", pid: process.pid };
      case "get_status":
        return {
          ok: true,
          mode: "dry_run_mock",
          desktopName: "MockDefault",
          cursor: { ...state.cursor },
          foregroundHwnd: state.foregroundHwnd,
          osButtons: [...state.osButtons].sort(),
          osModifiers: [...state.osModifiers].sort(),
          hookActive: true,
        };
      case "list_windows":
        return { ok: true, windows: state.windows.map((w) => ({ ...w })) };
      case "activate_window": {
        const win = state.windows.find((w) => w.hwnd === params.hwnd);
        if (!win) throw new Error(`Window hwnd=${params.hwnd} not found`);
        state.foregroundHwnd = win.hwnd;
        return { ok: true, hwnd: win.hwnd, focused: true };
      }
      case "get_foreground": {
        const win = state.windows.find((w) => w.hwnd === state.foregroundHwnd);
        return {
          ok: true,
          hwnd: state.foregroundHwnd,
          app: win?.app || "",
          pid: win?.pid || 0,
          title: win?.title || "",
          className: win?.className || "",
          rect: win?.rect || null,
          cursor: { ...state.cursor },
        };
      }
      case "uia_snapshot": {
        const elements = state.uiElements[params.hwnd] || [];
        return {
          ok: true,
          hwnd: params.hwnd,
          focusedElement: elements[0] || null,
          elements,
          treeText: elements.map((e) => `[${e.ref}] ${e.role} "${e.name}"`).join("\n"),
        };
      }
      case "capture_window": {
        const win = state.windows.find((w) => w.hwnd === params.hwnd) || { rect: { x: 0, y: 0, w: 1920, h: 1080 } };
        const fakePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        return {
          ok: true,
          method: "mock_print_window_dwm",
          originX: win.rect.x,
          originY: win.rect.y,
          sourceWidth: win.rect.w,
          sourceHeight: win.rect.h,
          imageWidth: win.rect.w,
          imageHeight: win.rect.h,
          scaleX: 1,
          scaleY: 1,
          pngBase64: fakePng,
        };
      }
      case "compound_eye_slice": {
        const win = state.windows.find((w) => w.hwnd === params.hwnd) || { rect: { x: 0, y: 0, w: 3840, h: 2160 } };
        const fakePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        return {
          ok: true,
          method: "mock_compound_eye_1to1",
          originX: win.rect.x,
          originY: win.rect.y,
          sourceWidth: win.rect.w,
          sourceHeight: win.rect.h,
          tiles: (params.crops || []).map((c) => ({ id: c.id, pngBase64: fakePng })),
        };
      }
      case "compound_eye_capture": {
        const win = state.windows.find((w) => w.hwnd === params.hwnd) || { rect: { x: 0, y: 0, w: 3840, h: 2160 } };
        const plan = planCompoundEyeCuts({
          width: win.rect.w,
          height: win.rect.h,
          originX: win.rect.x,
          originY: win.rect.y,
          depth: params.depth ?? 2,
          deliveryCeiling: params.deliveryCeiling ?? 1568,
          avoidTargets: params.avoidTargets || [],
        });
        const fakePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        return {
          ok: true,
          method: "mock_compound_eye_1to1",
          ...plan,
          tiles: plan.tiles.map((t) => ({ ...t, pngBase64: fakePng })),
        };
      }
      case "uia_act": {
        if (params.expectedHwnd && params.expectedHwnd !== state.foregroundHwnd) {
          throw new Error(`foreground_mismatch: expected ${params.expectedHwnd}, got ${state.foregroundHwnd}`);
        }
        state.sentLog.push({ method, params });
        return { ok: true, tierUsed: "tier0_uia", hwnd: state.foregroundHwnd };
      }
      case "run_timeline": {
        if (params.expectedHwnd && params.expectedHwnd !== state.foregroundHwnd) {
          throw new Error(`foreground_mismatch: expected ${params.expectedHwnd}, got ${state.foregroundHwnd}`);
        }
        const frames = params.frames || [];
        const localBtns = [];
        const localMods = [];
        try {
          for (let i = 0; i < frames.length; i += 1) {
            const f = frames[i];
            if (state.failTimelineAtIndex === i) {
              state.failTimelineAtIndex = -1;
              throw new Error("HUMAN_PREEMPT: simulated mid-timeline abort");
            }
            if (f.op === "mouse_move") state.cursor = { x: f.x, y: f.y };
            else if (f.op === "mouse_down") {
              state.osButtons.add(f.button);
              if (!localBtns.includes(f.button)) localBtns.push(f.button);
            } else if (f.op === "mouse_up") {
              state.osButtons.delete(f.button);
              const idx = localBtns.indexOf(f.button);
              if (idx >= 0) localBtns.splice(idx, 1);
            } else if (f.op === "key_down" && ["ctrl", "shift", "alt"].includes(f.key)) {
              state.osModifiers.add(f.key);
              localMods.push(f.key);
            } else if (f.op === "key_up" && ["ctrl", "shift", "alt"].includes(f.key)) {
              state.osModifiers.delete(f.key);
              const idx = localMods.lastIndexOf(f.key);
              if (idx >= 0) localMods.splice(idx, 1);
            }
          }
        } catch (err) {
          // INV-12 rollback of all timeline-local presses!
          for (const b of localBtns.reverse()) state.osButtons.delete(b);
          for (const m of localMods.reverse()) state.osModifiers.delete(m);
          throw err;
        }
        state.sentLog.push({ method, frameCount: frames.length });
        const lastT = frames.length ? frames[frames.length - 1].t_ms : 0;
        return {
          ok: true,
          stats: { executedFrames: frames.length, actualDurationMs: lastT, maxScheduleLagMs: 0.2 },
          cursor: { ...state.cursor },
        };
      }
      case "send_input_ops": {
        if (params.expectedHwnd && params.expectedHwnd !== state.foregroundHwnd) {
          throw new Error(`foreground_mismatch: expected ${params.expectedHwnd}, got ${state.foregroundHwnd}`);
        }
        if (state.failNextSendInput) {
          state.failNextSendInput = false;
          throw new Error("SendInput rejected by Windows (partial=0)");
        }
        for (const op of params.ops || []) {
          if (op.op === "mouse_down") state.osButtons.add(op.button);
          else if (op.op === "mouse_up") state.osButtons.delete(op.button);
          else if (op.op === "key_down") state.osModifiers.add(op.key);
          else if (op.op === "key_up") state.osModifiers.delete(op.key);
          else if (op.op === "mouse_move") state.cursor = { x: op.x, y: op.y };
        }
        state.sentLog.push({ method, params });
        return { ok: true, sent: (params.ops || []).length, cursor: { ...state.cursor } };
      }
      case "emergency_release": {
        const released = state.osButtons.size + state.osModifiers.size;
        state.osButtons.clear();
        state.osModifiers.clear();
        state.sentLog.push({ method, params });
        return {
          ok: true,
          cleared: true,
          released,
          allReleased: true,
          remainingButtons: [],
          remainingModifiers: [],
          mirror: { held_buttons: [], held_modifiers: [], lease_remaining_sec: 0 },
        };
      }
      case "clear_preempt": {
        state.simulateHumanPreempt = false;
        return { ok: true, preempted: false };
      }
      case "diff_watch_begin":
        return { ok: true, token: "mock_diff_tok_1", status: "watching" };
      case "diff_watch_finish":
        return state.diffChanged
          ? { ok: true, status: "changed", point: { x: 200, y: 200 }, bounds: { left: 150, top: 150, width: 100, height: 80 }, changed_tiles: 12, basis: "stable_foreground" }
          : { ok: true, status: "unchanged", reason: "no_stable_attributed_change" };
      case "diff_watch_cancel":
        return { ok: true, status: "cancelled" };
      default:
        throw new Error(`Unknown mock method: ${method}`);
    }
  }

  return { state, request, close: async () => {} };
}
