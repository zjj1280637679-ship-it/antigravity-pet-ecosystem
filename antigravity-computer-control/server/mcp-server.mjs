#!/usr/bin/env node
/**
 * Antigravity Computer Control — Standalone Zero-Dep MCP Server & Runtime.
 *
 * Exposes 5 orthogonal MCP tools:
 *   1. desktop_session  — window inventory/binding, policy, approval, kill-switch, takeover, live probe
 *   2. desktop_observe  — UIA semantic tree, occluded-safe window capture, dsh-compound-eye 1:1 tiles, 4-frame diff
 *   3. desktop_act      — epoch-guarded semantic UIA & visual actions with expected_hwnd focus guard
 *   4. desktop_input    — MouseLatch orthogonal press/move/path/release/wheel & ref-counted modifiers / text / hotkey
 *   5. desktop_verify   — atomic assertions & TargetCheck receipt reporting
 *
 * Strictly obeys NEED-02: zero GUI/pet coupling; exports createComputerControlRuntime()
 * so it can be cleanly embedded or composed with other plugins via API later.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { loadSpecs, REPO_ROOT } from "../kernel/spec-loader.mjs";
import { ActionLifecycleFsm } from "../kernel/action-fsm.mjs";
import { evaluatePolicy, parseAndValidateHotkey, sanitizeUiText, validateHoldableModifier } from "../kernel/policy-engine.mjs";
import { compilePath, createSeededRng } from "../kernel/motion-compiler.mjs";
import {
  compileClickFrames,
  compileHotkeyFrames,
  compileTextFrames,
  compileTimeline,
  compileWheelFrames,
  resolveHumanizePreset,
} from "../kernel/timeline-compiler.mjs";
import { planCompoundEyeCuts } from "../kernel/compound-eye-planner.mjs";
import { YieldConvergenceController } from "../kernel/yield-controller.mjs";
import { NativeDaemonClient } from "./daemon-client.mjs";
import { TelemetryBus } from "./telemetry-bus.mjs";

export const SERVER_VERSION = "0.1.0";
const OWNER_ID = `mcp-${process.pid}-${crypto.randomBytes(8).toString("hex")}`;

export const TOOLS = [
  {
    name: "desktop_session",
    description:
      "管理桌面控制会话：列举/绑定真实窗口、启动或激活应用、切换策略模式、单次审批 Tier C 动作、全局急停/恢复、人工接管切换，以及读取实时微核心诊断探针 (probe)。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "status",
            "list_windows",
            "bind_window",
            "launch_app",
            "activate_window",
            "set_policy",
            "approve",
            "reject",
            "kill_switch",
            "resume",
            "takeover_begin",
            "takeover_end",
            "probe",
          ],
        },
        window_id: { type: "string", description: "由 list_windows 返回的窗口句柄 id，如 hwnd:12345" },
        title_contains: { type: "string", description: "bind_window 可选：按窗口标题子串匹配唯一窗口" },
        app_contains: { type: "string", description: "bind_window 可选：按进程名子串匹配唯一窗口，如 notepad" },
        exe: { type: "string", description: "launch_app 使用：可执行文件名或绝对路径" },
        args: { type: "array", items: { type: "string" }, description: "launch_app 可选命令行参数" },
        mode: { type: "string", enum: ["safe_mode", "trusted_workspace"] },
        approval_token: { type: "string", description: "approve 动作使用：由受拦动作返回的 apr_xxx 凭据" },
        reason: { type: "string", description: "kill_switch 或 takeover_begin 的可选说明" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "desktop_observe",
    description:
      "只读感知 Windows 桌面并签发新的观测纪元 obs_epoch：支持 UIA 语义树快照 (snapshot_uia)、抗遮挡单窗截图 (capture_window)、dsh-compound-eye 原生 1:1 目标避让复眼切块 (compound_eye)、4 帧去噪差分监听 (watch_diff_begin/finish/cancel) 以及光标/焦点查询。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "snapshot_uia",
            "capture_window",
            "compound_eye",
            "watch_diff_begin",
            "watch_diff_finish",
            "watch_diff_cancel",
            "cursor_and_focus",
            "wait_ms",
          ],
        },
        window_id: { type: "string", description: "已绑定的目标窗口 id" },
        max_nodes: { type: "integer", minimum: 10, maximum: 600 },
        max_depth: { type: "integer", minimum: 1, maximum: 20 },
        max_side: { type: "integer", minimum: 64, maximum: 3840 },
        depth: { type: "integer", minimum: 0, maximum: 4, description: "compound_eye 切分深度（0=1块，2=4块，4=16块）" },
        delivery_ceiling: { type: "integer", minimum: 256, maximum: 3840, description: "compound_eye 单块最大边上限（默认 1568）" },
        avoid_targets: {
          type: "array",
          description: "compound_eye 避让目标矩形列表（相对窗口原生像素），切缝会自动绕开",
          items: {
            type: "object",
            properties: {
              x: { type: "integer" },
              y: { type: "integer" },
              w: { type: "integer", minimum: 1 },
              h: { type: "integer", minimum: 1 },
              label: { type: "string" },
            },
            required: ["x", "y", "w", "h"],
          },
        },
        tile_indices: {
          type: "array",
          items: { type: "integer", minimum: 0 },
          description: "compound_eye 可选：只返回指定序号的高清图块，节省视觉上下文",
        },
        token: { type: "string", description: "watch_diff_finish / cancel 使用的观察凭据" },
        x: { type: "integer", description: "watch_diff 可选锚点物理 X" },
        y: { type: "integer", description: "watch_diff 可选锚点物理 Y" },
        ms: { type: "integer", minimum: 10, maximum: 10000, description: "wait_ms 等待毫秒数" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "desktop_act",
    description:
      "基于新鲜 obs_epoch 执行受控桌面动作：优先 Tier 0 原生 UIA 语义操作（invoke / set_value / toggle / select / scroll），也可通过 UIA 边界框或视觉坐标点击 (click_element / click_visual)。执行后自动作废旧 obs_epoch 并签发 target_check 核验凭据。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["invoke", "set_value", "toggle", "select", "scroll", "click_element", "click_visual"],
        },
        window_id: { type: "string" },
        obs_epoch: { type: "integer", minimum: 1, description: "最近一次 desktop_observe 返回的 obs_epoch" },
        element_ref: { type: "string", description: "UIA 元素短句柄，如 e3" },
        value: { type: "string", description: "set_value 的目标值" },
        direction: { type: "string", enum: ["up", "down", "left", "right", "page_up", "page_down"] },
        x: { type: "integer", description: "click_visual 的窗口相对 X 坐标（原生像素）" },
        y: { type: "integer", description: "click_visual 的窗口相对 Y 坐标（原生像素）" },
        button: { type: "string", enum: ["left", "right", "middle"], default: "left" },
        click_count: { type: "integer", minimum: 1, maximum: 3, default: 1 },
        intent: { type: "string", description: "可选语义意图标签，用于策略审计" },
        approval_token: { type: "string", description: "Tier C 动作经人工批准后传入的单次凭据" },
        allow_browser_pixel_fallback: { type: "boolean", default: false },
      },
      required: ["action", "window_id", "obs_epoch"],
      additionalProperties: false,
    },
  },
  {
    name: "desktop_input",
    description:
      "MouseLatch 正交与时间轴输入引擎：支持多轨道时间轴编排 (timeline)、可变加速度运动学 (accel_profile / accel_formula / velocity_keyframes)、有界相关过程噪音 (Ornstein-Uhlenbeck noise，端点零脱靶)、按键驻留时长 (dwell_ms)、惯性滚轮、节奏化打字，以及跨轮次持久化鼠标/修饰键持握。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "timeline",
            "pointer_press",
            "pointer_release",
            "pointer_move",
            "pointer_path",
            "pointer_click",
            "pointer_wheel",
            "key_text",
            "key_hotkey",
            "key_hold",
            "key_release",
          ],
        },
        window_id: { type: "string", description: "可选但推荐：绑定窗口以启用前台焦点守卫 expected_hwnd" },
        button: { type: "string", enum: ["left", "right", "middle", "x1", "x2"] },
        click_count: { type: "integer", minimum: 1, maximum: 3 },
        x: { type: "integer", description: "屏幕物理 X（若传 window_id 且 relative=true 则为窗口相对 X）" },
        y: { type: "integer", description: "屏幕物理 Y（若传 window_id 且 relative=true 则为窗口相对 Y）" },
        relative: { type: "boolean", default: false },
        points: {
          type: "array",
          description: "pointer_path 航点列表 [[x,y], ...]",
          items: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
        },
        interpolation: { type: "string", enum: ["catmull_rom", "bezier", "linear"] },
        accel_profile: {
          type: "string",
          enum: ["minimum_jerk", "ballistic_fitts", "sigmoid_ease", "ease_in_out_cubic", "linear"],
          description: "可变加速度运动学预设",
        },
        accel_formula: { type: "string", description: "自定义 AST 加速度公式 a(t)，自动二重积分并保证速度非负，如 sin(2*pi*t)" },
        initial_velocity: { type: "number", minimum: 0, description: "accel_formula 初始相对速度 v0 >= 0" },
        velocity_keyframes: {
          type: "array",
          description: "分段速度关键帧 [{t, v}]（t∈[0,1], v>=0），C1 平滑插值产生连续加速度变化",
          items: {
            type: "object",
            properties: { t: { type: "number" }, v: { type: "number" } },
            required: ["t", "v"],
          },
        },
        skew: { type: "number", minimum: 0.15, maximum: 0.85, description: "sigmoid_ease 偏斜系数" },
        power: { type: "number", minimum: 1.1, maximum: 8, description: "ballistic_fitts 制动指数" },
        curve: { type: "string", description: "单调位移公式，如 10*t^3-15*t^4+6*t^5" },
        speed_formula: { type: "string", description: "非负相对速度公式，如 sin(pi*t)" },
        lateral_formula: { type: "string", description: "端点为零的法向偏移公式，如 12*sin(pi*t)" },
        speed: { type: "number", exclusiveMinimum: 0, maximum: 100000 },
        duration_ms: { type: "integer", minimum: 1, maximum: 15000, description: "期望运动或滚轮惯性耗时 (ms)" },
        noise: {
          type: "object",
          description: "有界相关过程噪音（Ornstein-Uhlenbeck 平滑过程 + 端点零脱靶窗），可设 seed 精确复现",
          properties: {
            lateral_px: { type: "number", minimum: 0, maximum: 40 },
            speed_ratio: { type: "number", minimum: 0, maximum: 0.45 },
            tau_ms: { type: "number", minimum: 15, maximum: 1000 },
            seed: { type: "integer" },
          },
          additionalProperties: false,
        },
        humanize: {
          oneOf: [{ type: "boolean" }, { type: "string", enum: ["natural", "precise", "sketch"] }],
          description: "一键启用内置运动学+驻留+过程噪音预设（natural / precise / sketch）",
        },
        dwell_ms: { type: "integer", minimum: 0, maximum: 2000, description: "点击/按键按下到松开的驻留时长 (ms)" },
        dwell_jitter_ms: { type: "integer", minimum: 0, maximum: 120 },
        mod_lead_ms: { type: "integer", minimum: 0, maximum: 300, description: "组合键修饰键先行按下的提前量 (ms)" },
        jitter_ms: { type: "integer", minimum: 0, maximum: 120, description: "时间轴/打字/滚轮节奏抖动幅度 (ms)" },
        cadence: {
          type: "object",
          description: "key_text 节奏化打字配置（变速突击、标点微停顿、OU 时间噪音）",
          properties: {
            char_interval_ms: { type: "integer", minimum: 4, maximum: 500 },
            jitter_ms: { type: "integer", minimum: 0, maximum: 120 },
            word_pause_ms: { type: "integer", minimum: 0, maximum: 500 },
            burst_accel: { type: "number", minimum: 0, maximum: 0.45 },
            tau_ms: { type: "number", minimum: 15, maximum: 1000 },
            seed: { type: "integer" },
          },
          additionalProperties: false,
        },
        ticks: { type: "integer", minimum: 2, maximum: 40, description: "滚轮惯性分步脉冲数" },
        inertia_decay: { type: "number", minimum: 0.5, maximum: 5.0, description: "滚轮惯性衰减指数" },
        seed: { type: "integer", description: "可复现噪音随机种子" },
        events: {
          type: "array",
          description: "timeline 动作的事件轨道数组（支持 at_ms 绝对时间或 offset_ms 相对延迟，含 wait / move_path / mouse_press / mouse_release / mouse_click / wheel_inertia / key_text / key_hotkey / key_hold / key_release）",
          items: { type: "object" },
        },
        dx: { type: "integer" },
        dy: { type: "integer" },
        text: { type: "string", description: "key_text 字面文本（日志不落盘）" },
        keys: { type: "string", description: "key_hotkey 组合键，如 Ctrl+S 或 Enter（禁止仅修饰键、禁止 Win 键）" },
        key: { type: "string", description: "key_hold / key_release 使用：ctrl / shift / alt" },
        intent: { type: "string" },
        approval_token: { type: "string" },
        allow_browser_pixel_fallback: { type: "boolean", default: false },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "desktop_verify",
    description:
      "后置核验与因果闭合工具：校验目标窗口前台/标题、UIA 元素属性或提交 TargetCheck 凭据 (matched / mismatched / unknown)。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["assert_window", "assert_uia_contains", "report_target_check"],
        },
        window_id: { type: "string" },
        title_contains: { type: "string" },
        text_contains: { type: "string" },
        check_id: { type: "string", description: "最近一次动作返回的 target_check.check_id" },
        verdict: { type: "string", enum: ["matched", "mismatched", "unknown"] },
        evidence: { type: "string", enum: ["screenshot", "accessibility", "readback", "pixel_diff", "window_state"] },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
];

function readBuildInfoFile(buildInfoPath) {
  try {
    const st = fs.statSync(buildInfoPath);
    const raw = fs.readFileSync(buildInfoPath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    const buildId =
      typeof parsed?.buildId === "string" && parsed.buildId.trim().length > 0
        ? parsed.buildId.trim()
        : "dev";
    return {
      exists: true,
      mtimeMs: Math.round(st.mtimeMs),
      buildId,
      builtAt: parsed?.builtAt || null,
    };
  } catch {
    return { exists: false, mtimeMs: 0, buildId: "dev", builtAt: null };
  }
}

const UIA_VERB_LABELS = Object.freeze({
  invoke: "激活",
  set_value: "填写",
  toggle: "切换",
  select: "选择",
  scroll: "滚动",
  click_element: "点击",
});

function decimateMotionPoints(frames, maxPts = 12) {
  const movePts = [];
  for (const f of frames || []) {
    if (f && f.op === "mouse_move" && Number.isFinite(f.x) && Number.isFinite(f.y)) {
      movePts.push({ x: Math.round(f.x), y: Math.round(f.y) });
    }
  }
  if (movePts.length <= maxPts) return movePts;
  const out = [];
  const lastIdx = movePts.length - 1;
  for (let i = 0; i < maxPts; i += 1) {
    const idx = i === maxPts - 1 ? lastIdx : Math.round((i * lastIdx) / (maxPts - 1));
    out.push(movePts[idx]);
  }
  return out;
}

export function createComputerControlRuntime(options = {}) {
  const specs = loadSpecs();
  const buildInfoPath = options.buildInfoPath || path.join(REPO_ROOT, "build-info.json");
  const startedAt = new Date().toISOString();
  const initialBuild = readBuildInfoFile(buildInfoPath);
  const bootBuildId = initialBuild.buildId;
  let diskBuildId = initialBuild.buildId;
  let lastBuildInfoMtimeMs = initialBuild.mtimeMs;
  let lastBuildInfoExists = initialBuild.exists;
  let stale = false;
  let pendingDaemonRestart = false;
  let inFlightToolCalls = 0;

  const telemetry =
    options.telemetry ||
    new TelemetryBus({
      port: options.telemetryPort,
      writeRuntimeFile: options.writeRuntimeFile,
      maskUrl: options.maskUrl,
      maskUrls: options.maskUrls,
      maskTimeoutMs: options.maskTimeoutMs,
      circuitBreakerTtlMs: options.circuitBreakerTtlMs,
      appDataDir: options.appDataDir,
      maskTokens: options.maskTokens,
      buildInfoProvider: () => ({ buildId: bootBuildId, diskBuildId, startedAt, stale }),
    });
  const daemon =
    options.daemon ||
    new NativeDaemonClient({
      dryRun: options.dryRun,
      binaryPath: options.binaryPath,
      journalPath: options.journalPath,
      extraInfo: options.extraInfo || (options.useSessionTag32 ? telemetry.sessionTagHex : null),
    });
  const selfPids = new Set([process.pid, ...(options.selfPids || [])]);
  const fsm = new ActionLifecycleFsm(specs, {
    mode: options.mode,
    selfPids,
    epochTtlMs: options.epochTtlMs,
  });

  function isRuntimeIdle() {
    const pendingRpcCount = daemon.pending instanceof Map ? daemon.pending.size : 0;
    return (
      inFlightToolCalls === 0 &&
      fsm.state === "IDLE" &&
      !fsm.latch.hasAnyHeld() &&
      !fsm.latch.pendingReleaseRetry &&
      pendingRpcCount === 0
    );
  }

  function checkBuildStaleness() {
    // Cheap mtime check (#19 C3): only re-read JSON when file existence or mtime changes
    try {
      const st = fs.statSync(buildInfoPath);
      const curMtime = Math.round(st.mtimeMs);
      if (!lastBuildInfoExists || curMtime !== lastBuildInfoMtimeMs) {
        const fresh = readBuildInfoFile(buildInfoPath);
        lastBuildInfoExists = fresh.exists;
        lastBuildInfoMtimeMs = fresh.mtimeMs;
        diskBuildId = fresh.buildId;
      }
    } catch {
      if (lastBuildInfoExists) {
        lastBuildInfoExists = false;
        lastBuildInfoMtimeMs = 0;
        diskBuildId = "dev";
      }
    }
    stale = diskBuildId !== bootBuildId;
    if (typeof daemon.isBinaryChanged === "function" && daemon.isBinaryChanged()) {
      pendingDaemonRestart = true;
    }
    return { buildId: bootBuildId, diskBuildId, startedAt, stale };
  }

  async function maybeRestartDaemonIfIdle() {
    if (!pendingDaemonRestart) return false;
    if (!isRuntimeIdle()) return false;
    if (typeof daemon.restartForUpgrade !== "function") {
      pendingDaemonRestart = false;
      return false;
    }
    pendingDaemonRestart = false;
    try {
      const restarted = await daemon.restartForUpgrade();
      if (restarted) {
        telemetry.emit("cua.daemon_restarted", {
          reason: "binary_upgraded",
          pid: daemon.pid,
          restartCount: daemon.restartCount || 0,
        });
      }
      return restarted;
    } catch {
      pendingDaemonRestart = true;
      return false;
    }
  }

  const buildCheckIntervalMs =
    options.buildCheckIntervalMs !== undefined ? Number(options.buildCheckIntervalMs) : 30000;
  let buildWatchTimer = null;
  if (buildCheckIntervalMs > 0) {
    buildWatchTimer = setInterval(() => {
      checkBuildStaleness();
      void maybeRestartDaemonIfIdle();
    }, buildCheckIntervalMs);
    if (typeof buildWatchTimer.unref === "function") {
      buildWatchTimer.unref();
    }
  }

  /**
   * Authoritative OS-confirmed emergency release (#21 1c):
   * JS latch ownership is NEVER cleared optimistically; it is cleared ONLY when
   * the Rust daemon that owns the OS input state returns an explicit allReleased=true
   * receipt with empty held_buttons and held_modifiers.
   */
  async function applyDaemonEmergencyRelease(reason, releaseOps = []) {
    try {
      const res = await daemon.request("emergency_release", { reason, ops: releaseOps }, 5000);
      const remBtns = Array.isArray(res?.remainingButtons)
        ? res.remainingButtons
        : Array.isArray(res?.mirror?.held_buttons)
          ? res.mirror.held_buttons
          : [];
      const remMods = Array.isArray(res?.remainingModifiers)
        ? res.remainingModifiers
        : Array.isArray(res?.mirror?.held_modifiers)
          ? res.mirror.held_modifiers
          : [];
      const verifiedCleared = Boolean(
        res &&
          res.ok === true &&
          res.allReleased !== false &&
          remBtns.length === 0 &&
          remMods.length === 0
      );
      const confirmed = fsm.latch.confirmEmergencyReleaseApplied(verifiedCleared, reason);
      return { verifiedCleared, confirmed, receipt: res || null, remainingButtons: remBtns, remainingModifiers: remMods };
    } catch (err) {
      const confirmed = fsm.latch.confirmEmergencyReleaseApplied(false, reason);
      return { verifiedCleared: false, confirmed, error: err?.message || String(err), remainingButtons: [...fsm.latch.heldButtons], remainingModifiers: Object.entries(fsm.latch.modifierRefCounts).filter(([, c]) => c > 0).map(([k]) => k) };
    }
  }

  async function withVisualCaptureMask(label, fn, { ttlMs = 3000 } = {}) {
    const maskToken = `msk_${crypto.randomBytes(6).toString("hex")}`;
    const ack = await telemetry.requestOverlayMaskAll({ token: maskToken, ttlMs, label });
    if (!ack.acked) {
      throw new Error(`Mask-ACK 握手失败 [${label}] (${ack.reason})，已中止截屏以防画面污染 (V04-03b)`);
    }
    try {
      return await fn({ maskToken, maskAck: ack });
    } finally {
      const releaseTargets =
        Array.isArray(ack.activeTargets) && ack.activeTargets.length > 0
          ? ack.activeTargets
          : ack.activeEndpoints;
      if (releaseTargets && releaseTargets.length > 0) {
        await telemetry
          .releaseOverlayMaskAll({ token: maskToken, endpoints: releaseTargets, label })
          .catch(() => {});
      }
    }
  }

  async function resolveWindowMeta(windowId) {
    if (!windowId) return null;
    const cached = fsm.getBoundWindow(windowId);
    if (cached) return cached;
    const list = await daemon.request("list_windows");
    const found = (list.windows || []).find((w) => w.id === windowId);
    if (!found) {
      throw new Error(`找不到窗口 ${windowId}，请先调用 desktop_session(list_windows) 获取真实句柄`);
    }
    return fsm.registerWindow(found);
  }

  async function syncPreemptFromDaemon() {
    if (daemon.dryRun) return;
    try {
      const st = await daemon.request("get_status", {}, 3000);
      if (st.preempted && fsm.state !== "HUMAN_PREEMPT") {
        const trigger = st.isKillSwitch ? "KILL_SWITCH" : "HUMAN_PREEMPT";
        const pre = fsm.triggerPreempt(trigger);
        const mirrorBtns = Array.isArray(st.mirror?.held_buttons) ? st.mirror.held_buttons : [];
        const mirrorMods = Array.isArray(st.mirror?.held_modifiers) ? st.mirror.held_modifiers : [];
        if (mirrorBtns.length === 0 && mirrorMods.length === 0 && pre.emergencyReleaseOps.length === 0) {
          fsm.latch.confirmEmergencyReleaseApplied(true, trigger);
        } else {
          await applyDaemonEmergencyRelease(trigger, pre.emergencyReleaseOps);
        }
        telemetry.emit("cua.human_preempt", {
          reason: st.preemptReason || "hardware_override",
          isKillSwitch: Boolean(st.isKillSwitch),
        });
      }
    } catch {}
  }

  function buildReceiptEnvelope(base, { tool, action, policyTier, policyRuleId, fsmPath, startMs, extra = {} }) {
    const trace = fsm.recordTrace({
      tool,
      action,
      policy_tier: policyTier,
      policy_rule_id: policyRuleId,
      fsm_path: fsmPath,
      latency_ms: Date.now() - startMs,
      ...extra,
    });
    return {
      ...base,
      ledger_snapshot: fsm.latch.snapshot(),
      decision_trace: trace,
    };
  }

  async function callTool(name, args = {}) {
    const startMs = Date.now();
    checkBuildStaleness();
    await maybeRestartDaemonIfIdle();
    inFlightToolCalls += 1;
    try {
      await syncPreemptFromDaemon();

      if (name === "desktop_session") {
        return await handleSession(args, startMs);
      }
      if (name === "desktop_observe") {
        return await handleObserve(args, startMs);
      }
      if (name === "desktop_act") {
        return await handleAct(args, startMs);
      }
      if (name === "desktop_input") {
        return await executeInputWithYieldConvergence(args, startMs);
      }
      if (name === "desktop_verify") {
        return await handleVerify(args, startMs);
      }
      throw new Error(`未知工具：${name}`);
    } finally {
      inFlightToolCalls -= 1;
      checkBuildStaleness();
      await maybeRestartDaemonIfIdle();
    }
  }

  async function handleSession(args, startMs) {
    const { action } = args;
    if (action === "status") {
      const bi = checkBuildStaleness();
      const dStatus = await daemon.request("get_status");
      return {
        data: buildReceiptEnvelope(
          {
            ok: true,
            version: SERVER_VERSION,
            buildId: bi.buildId,
            diskBuildId: bi.diskBuildId,
            startedAt: bi.startedAt,
            stale: bi.stale,
            sessionTag32: telemetry.sessionTag32,
            sessionTagHex: telemetry.sessionTagHex,
            telemetryPort: telemetry.boundPort,
            daemonRestartCount: daemon.restartCount || 0,
            fsm_state: fsm.state,
            mode: fsm.mode,
            current_obs_epoch: fsm.currentEpoch,
            active_epoch_valid: fsm.activeEpochValid,
            daemon: dStatus,
          },
          { tool: "desktop_session", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-READONLY-OBSERVE", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "probe") {
      const bi = checkBuildStaleness();
      const dStatus = await daemon.request("get_status").catch((e) => ({ ok: false, error: e.message }));
      const snap = fsm.probeSnapshot();
      const osMirrorDrift =
        !daemon.dryRun &&
        dStatus?.mirror &&
        (JSON.stringify(snap.latch.heldButtons) !== JSON.stringify(dStatus.mirror.held_buttons || []) ||
          JSON.stringify(
            Object.entries(snap.latch.modifierRefCounts)
              .filter(([, c]) => c > 0)
              .map(([k]) => k)
              .sort()
          ) !== JSON.stringify([...(dStatus.mirror.held_modifiers || [])].sort()));
      return {
        data: {
          ok: true,
          buildId: bi.buildId,
          diskBuildId: bi.diskBuildId,
          startedAt: bi.startedAt,
          stale: bi.stale,
          probe: {
            version: SERVER_VERSION,
            buildId: bi.buildId,
            diskBuildId: bi.diskBuildId,
            startedAt: bi.startedAt,
            stale: bi.stale,
            sessionTag32: telemetry.sessionTag32,
            sessionTagHex: telemetry.sessionTagHex,
            dryRun: daemon.dryRun,
            daemonPid: daemon.pid,
            daemonRestartCount: daemon.restartCount || 0,
            telemetryPort: telemetry.boundPort,
            maskEndpointConfigured: telemetry.hasMaskEndpoint(),
            maskEndpoints: telemetry.getMaskEndpoints(),
            maskCircuitState: telemetry.getCircuitState(),
            ledgerOsDrift: Boolean(osMirrorDrift),
            kernel: snap,
            daemon: dStatus,
          },
        },
      };
    }

    if (action === "list_windows") {
      const res = await daemon.request("list_windows");
      const maxTitle = specs.policy.promptInjectionGuard.maxUiTitleLength || 240;
      const windows = (res.windows || []).map((w) => {
        const clean = { ...w, title: sanitizeUiText(w.title, maxTitle) };
        fsm.registerWindow(clean);
        return clean;
      });
      return {
        data: buildReceiptEnvelope(
          { ok: true, count: windows.length, windows, untrusted_ui_content: true },
          { tool: "desktop_session", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-READONLY-OBSERVE", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "bind_window") {
      const res = await daemon.request("list_windows");
      let candidates = res.windows || [];
      if (args.window_id) {
        candidates = candidates.filter((w) => w.id === args.window_id);
      }
      if (args.app_contains) {
        const q = args.app_contains.toLowerCase();
        candidates = candidates.filter((w) => (w.app || "").toLowerCase().includes(q));
      }
      if (args.title_contains) {
        const q = args.title_contains.toLowerCase();
        candidates = candidates.filter((w) => (w.title || "").toLowerCase().includes(q));
      }
      if (candidates.length !== 1) {
        return {
          data: buildReceiptEnvelope(
            {
              ok: false,
              error: `期望匹配唯一目标窗口，实际找到 ${candidates.length} 个`,
              candidates: candidates.map((w) => ({ id: w.id, app: w.app, title: sanitizeUiText(w.title) })),
              untrusted_ui_content: true,
            },
            { tool: "desktop_session", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "BIND-AMBIGUOUS", fsmPath: [fsm.state], startMs }
          ),
        };
      }
      const bound = fsm.registerWindow(candidates[0]);
      return {
        data: buildReceiptEnvelope(
          { ok: true, window: bound, untrusted_ui_content: true },
          { tool: "desktop_session", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-BIND-WINDOW", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "activate_window") {
      const win = await resolveWindowMeta(args.window_id);
      const adm = fsm.admitRequest({
        tool: "desktop_session",
        action,
        windowId: win.id,
        targetProcess: win.app,
        targetPid: win.pid,
        targetTitle: win.title,
        targetClassName: win.className,
        isReadOnly: false,
        allowBrowserFallback: true,
      });
      if (!adm.admitted) {
        return { data: buildReceiptEnvelope({ ok: false, blocked: true, ...adm }, { tool: "desktop_session", action, policyTier: adm.tier, policyRuleId: adm.ruleId, fsmPath: adm.fsmPath, startMs }) };
      }
      fsm.transition("SKIP_MASK");
      fsm.transition("FOCUS_OK");
      try {
        const res = await daemon.request("activate_window", { hwnd: win.hwnd });
        fsm.transition("TX_COMMITTED");
        fsm.invalidateCurrentEpoch();
        const check = fsm.attachReceipt({ action: "activate_window", windowId: win.id });
        fsm.transition("RECEIPT_ATTACHED");
        return {
          data: buildReceiptEnvelope(
            { ok: true, window: win, focused: res.focused, target_check: check },
            { tool: "desktop_session", action, policyTier: adm.tier, policyRuleId: adm.ruleId, fsmPath: [...adm.fsmPath, "FOCUS_GUARD", "EXECUTING", "VERIFYING", "IDLE"], startMs }
          ),
        };
      } catch (err) {
        fsm.transition("TX_ERROR");
        fsm.transition("ROLLBACK_DONE");
        throw err;
      }
    }

    if (action === "launch_app") {
      if (!args.exe) throw new Error("launch_app 需要 exe 参数");
      const exeBase = args.exe.split(/[\\/]/).pop() || args.exe;
      const adm = fsm.admitRequest({
        tool: "desktop_session",
        action,
        targetProcess: exeBase,
        isReadOnly: false,
        allowBrowserFallback: true,
      });
      if (!adm.admitted) {
        return { data: buildReceiptEnvelope({ ok: false, blocked: true, ...adm }, { tool: "desktop_session", action, policyTier: adm.tier, policyRuleId: adm.ruleId, fsmPath: adm.fsmPath, startMs }) };
      }
      fsm.transition("SKIP_MASK");
      fsm.transition("FOCUS_OK");
      try {
        const res = await daemon.request("launch_app", { exe: args.exe, args: args.args || [] });
        fsm.transition("TX_COMMITTED");
        const check = fsm.attachReceipt({ action: "launch_app" });
        fsm.transition("RECEIPT_ATTACHED");
        return {
          data: buildReceiptEnvelope(
            { ok: true, launched: res, target_check: check },
            { tool: "desktop_session", action, policyTier: adm.tier, policyRuleId: adm.ruleId, fsmPath: [...adm.fsmPath, "FOCUS_GUARD", "EXECUTING", "VERIFYING", "IDLE"], startMs }
          ),
        };
      } catch (err) {
        fsm.transition("TX_ERROR");
        fsm.transition("ROLLBACK_DONE");
        throw err;
      }
    }

    if (action === "set_policy") {
      const mode = fsm.setMode(args.mode);
      return {
        data: buildReceiptEnvelope(
          { ok: true, mode },
          { tool: "desktop_session", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "POLICY-MODE-UPDATE", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "approve") {
      const res = fsm.grantApproval(args.approval_token);
      return {
        data: buildReceiptEnvelope(
          { ok: true, ...res },
          { tool: "desktop_session", action, policyTier: "C_ALWAYS_CONFIRM", policyRuleId: "APPROVAL-GRANTED", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "reject") {
      const res = fsm.rejectApproval(args.approval_token);
      return {
        data: buildReceiptEnvelope(
          { ok: true, ...res },
          { tool: "desktop_session", action, policyTier: "C_ALWAYS_CONFIRM", policyRuleId: "APPROVAL-REJECTED", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "kill_switch") {
      const pre = fsm.triggerPreempt("KILL_SWITCH");
      const rel = await applyDaemonEmergencyRelease(args.reason || "KILL_SWITCH", pre.emergencyReleaseOps);
      telemetry.emit("cua.safety_state", {
        state: fsm.state,
        trigger: "KILL_SWITCH",
        isKillSwitch: true,
        allReleased: rel.verifiedCleared,
        heldButtonsCount: fsm.latch.heldButtons.size,
      });
      return {
        data: buildReceiptEnvelope(
          {
            ok: rel.verifiedCleared,
            state: fsm.state,
            releasedOps: pre.emergencyReleaseOps.length,
            allReleased: rel.verifiedCleared,
            remainingButtons: rel.remainingButtons,
            remainingModifiers: rel.remainingModifiers,
            ...(rel.error ? { error: rel.error } : {}),
          },
          { tool: "desktop_session", action, policyTier: "PREEMPTED", policyRuleId: "KILL-SWITCH", fsmPath: ["HUMAN_PREEMPT"], startMs }
        ),
      };
    }

    if (action === "resume") {
      if (fsm.latch.pendingReleaseRetry || fsm.latch.hasAnyHeld()) {
        const pre = fsm.latch.prepareEmergencyRelease("RESUME_RETRY");
        const rel = await applyDaemonEmergencyRelease("RESUME_RETRY", pre.releaseOps);
        if (!rel.verifiedCleared) {
          throw new Error(
            `尚有未完成释放的 OS 按键（buttons=${JSON.stringify(rel.remainingButtons)}, modifiers=${JSON.stringify(rel.remainingModifiers)}），禁止恢复执行`
          );
        }
      }
      await daemon.request("clear_preempt");
      const res = fsm.resumeFromPreempt();
      telemetry.emit("cua.safety_state", {
        state: fsm.state,
        trigger: "RESUME",
        isKillSwitch: false,
        allReleased: true,
        heldButtonsCount: 0,
      });
      return {
        data: buildReceiptEnvelope(
          { ok: true, ...res },
          { tool: "desktop_session", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RESUME-FROM-PREEMPT", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "takeover_begin") {
      const res = fsm.enterManualTakeover(args.reason || "manual_step");
      let allReleased = true;
      if (res.emergencyReleaseOps.length > 0) {
        const rel = await applyDaemonEmergencyRelease("MANUAL_TAKEOVER", res.emergencyReleaseOps);
        allReleased = rel.verifiedCleared;
      }
      telemetry.emit("cua.safety_state", {
        state: fsm.state,
        trigger: "MANUAL_TAKEOVER_BEGIN",
        allReleased,
      });
      return {
        data: buildReceiptEnvelope(
          { ok: allReleased, state: fsm.state, reason: res.reason, allReleased },
          { tool: "desktop_session", action, policyTier: "H_MANUAL_TAKEOVER", policyRuleId: "TAKEOVER-BEGIN", fsmPath: ["MANUAL_TAKEOVER"], startMs }
        ),
      };
    }

    if (action === "takeover_end") {
      const res = fsm.endManualTakeover();
      telemetry.emit("cua.safety_state", {
        state: fsm.state,
        trigger: "MANUAL_TAKEOVER_END",
        allReleased: true,
      });
      return {
        data: buildReceiptEnvelope(
          { ok: true, ...res },
          { tool: "desktop_session", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "TAKEOVER-END", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    throw new Error(`不支持的 session action: ${action}`);
  }

  async function handleObserve(args, startMs) {
    const { action } = args;

    if (action === "wait_ms") {
      const ms = Math.max(10, Math.min(10000, Number(args.ms || 250)));
      await new Promise((r) => setTimeout(r, ms));
      return {
        data: buildReceiptEnvelope(
          { ok: true, waited_ms: ms },
          { tool: "desktop_observe", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-READONLY-OBSERVE", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "cursor_and_focus") {
      const fg = await daemon.request("get_foreground");
      return {
        data: buildReceiptEnvelope(
          { ok: true, foreground: { ...fg, title: sanitizeUiText(fg.title) }, untrusted_ui_content: true },
          { tool: "desktop_observe", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-READONLY-OBSERVE", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "watch_diff_begin") {
      const win = args.window_id ? await resolveWindowMeta(args.window_id) : null;
      const res = await withVisualCaptureMask("watch_diff_begin", () =>
        daemon.request("diff_watch_begin", {
          expectedHwnd: win?.hwnd,
          x: args.x,
          y: args.y,
        })
      );
      return {
        data: buildReceiptEnvelope(
          { ok: true, ...res },
          { tool: "desktop_observe", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-READONLY-OBSERVE", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "watch_diff_finish") {
      const res = await withVisualCaptureMask("watch_diff_finish", () =>
        daemon.request("diff_watch_finish", { token: args.token, x: args.x, y: args.y })
      );
      return {
        data: buildReceiptEnvelope(
          { ok: true, diff: res },
          { tool: "desktop_observe", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-READONLY-OBSERVE", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "watch_diff_cancel") {
      const res = await daemon.request("diff_watch_cancel", { token: args.token });
      return {
        data: buildReceiptEnvelope(
          { ok: true, ...res },
          { tool: "desktop_observe", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-READONLY-OBSERVE", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    // Read-only policy check on target window (blocks X_HARD_DENY password managers / UAC even for capture!)
    // IMPORTANT (live benchmark fix): read-only observation MUST NOT enter PRE_DISPATCH_PREP or clear activeReceipt!
    const win = args.window_id ? await resolveWindowMeta(args.window_id) : null;
    if (win) {
      const verdict = evaluatePolicy(
        {
          tool: "desktop_observe",
          action,
          windowId: win.id,
          targetProcess: win.app,
          targetPid: win.pid,
          targetTitle: win.title,
          isReadOnly: true,
        },
        { mode: fsm.mode, selfPids: fsm.selfPids },
        specs
      );
      if (!verdict.allowed) {
        return {
          data: buildReceiptEnvelope(
            { ok: false, blocked: true, admitted: false, code: verdict.ruleId, tier: verdict.tier, ruleId: verdict.ruleId, reason: verdict.reason },
            { tool: "desktop_observe", action, policyTier: verdict.tier, policyRuleId: verdict.ruleId, fsmPath: [fsm.state], startMs }
          ),
        };
      }
    }

    if (action === "snapshot_uia") {
      if (!win) throw new Error("snapshot_uia 需要 window_id");
      const snap = await daemon.request("uia_snapshot", {
        hwnd: win.hwnd,
        maxNodes: args.max_nodes || 180,
        maxDepth: args.max_depth || 10,
      });
      const maxElem = specs.policy.promptInjectionGuard.maxUiElementNameLength || 200;
      const cleanElements = (snap.elements || []).map((e) => ({
        ...e,
        name: sanitizeUiText(e.name, maxElem),
      }));
      // Query live window title & rect for semantic obs_epoch binding
      let liveTitle = win.title || "";
      let liveRect = null;
      try {
        const fgLive = await daemon.request("get_foreground", {}, 1500);
        if (fgLive && fgLive.hwnd === win.hwnd) {
          if (typeof fgLive.title === "string") liveTitle = fgLive.title;
          if (fgLive.rect) liveRect = fgLive.rect;
        }
      } catch {}
      const ep = fsm.issueObservationEpoch({
        windowId: win.id,
        hwnd: win.hwnd,
        title: liveTitle,
        rect: liveRect,
        elements: cleanElements,
      });
      return {
        data: buildReceiptEnvelope(
          {
            ok: true,
            obs_epoch: ep.epoch,
            window: win,
            element_count: cleanElements.length,
            focused_element: snap.focusedElement || null,
            tree_text: snap.treeText || "",
            elements: cleanElements,
            untrusted_ui_content: true,
          },
          { tool: "desktop_observe", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-READONLY-OBSERVE", fsmPath: ["IDLE"], startMs }
        ),
      };
    }

    if (action === "capture_window") {
      // Unified Capture-Mask Pipeline (MM-04 / V04-03b): protects BOTH bound-window (gdi_window_fallback) AND full-screen capture!
      const cap = await withVisualCaptureMask("capture_window", () =>
        daemon.request("capture_window", {
          hwnd: win?.hwnd || 0,
          maxSide: args.max_side || 1440,
        })
      );
      const screenshotId = `shot_${crypto.randomBytes(5).toString("hex")}`;
      const capRect =
        Number.isFinite(cap.originX) && Number.isFinite(cap.sourceWidth)
          ? { x: cap.originX, y: cap.originY, w: cap.sourceWidth, h: cap.sourceHeight }
          : null;
      let liveTitle = win?.title || "";
      if (win) {
        try {
          const fgLive = await daemon.request("get_foreground", {}, 1500);
          if (fgLive && fgLive.hwnd === win.hwnd && typeof fgLive.title === "string") {
            liveTitle = fgLive.title;
          }
        } catch {}
      }
      const ep = fsm.issueObservationEpoch({
        windowId: win?.id || "virtual_desktop",
        hwnd: win?.hwnd || 0,
        title: liveTitle,
        rect: capRect,
        screenshotId,
      });
      return {
        data: buildReceiptEnvelope(
          {
            ok: true,
            obs_epoch: ep.epoch,
            screenshot_id: screenshotId,
            window: win,
            method: cap.method,
            origin: { x: cap.originX, y: cap.originY },
            source_size: { w: cap.sourceWidth, h: cap.sourceHeight },
            bitmap_size: cap.bitmapWidth && cap.bitmapHeight ? { w: cap.bitmapWidth, h: cap.bitmapHeight } : { w: cap.imageWidth, h: cap.imageHeight },
            image_size: { w: cap.imageWidth, h: cap.imageHeight },
            scale_x: cap.scaleX,
            scale_y: cap.scaleY,
            mapping: "screen_x = origin.x + image_x * scale_x; screen_y = origin.y + image_y * scale_y",
            untrusted_ui_content: true,
          },
          { tool: "desktop_observe", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-READONLY-OBSERVE", fsmPath: ["IDLE"], startMs }
        ),
        images: [{ mimeType: "image/png", data: cap.pngBase64 }],
      };
    }

    if (action === "compound_eye") {
      // First read exact native window rect (or virtual desktop) to plan cuts BEFORE capturing/scaling!
      let srcW;
      let srcH;
      let originX = 0;
      let originY = 0;
      let freshTitle = win?.title || "";
      if (win) {
        const list = await daemon.request("list_windows");
        const fresh = (list.windows || []).find((w) => w.hwnd === win.hwnd) || win;
        srcW = fresh.rect?.w || 1920;
        srcH = fresh.rect?.h || 1080;
        originX = fresh.rect?.x || 0;
        originY = fresh.rect?.y || 0;
        if (typeof fresh.title === "string") freshTitle = fresh.title;
      } else {
        const st = await daemon.request("get_status");
        const vs = st.virtualDesktop || { x: 0, y: 0, w: 1920, h: 1080 };
        srcW = vs.w;
        srcH = vs.h;
        originX = vs.x;
        originY = vs.y;
      }

      const plan = planCompoundEyeCuts({
        width: srcW,
        height: srcH,
        originX,
        originY,
        depth: args.depth ?? 2,
        deliveryCeiling: args.delivery_ceiling ?? 1568,
        avoidTargets: args.avoid_targets || [],
      });

      const selectedIndices = Array.isArray(args.tile_indices) && args.tile_indices.length > 0
        ? new Set(args.tile_indices)
        : null;
      const chosenTiles = selectedIndices
        ? plan.tiles.filter((t) => selectedIndices.has(t.index))
        : plan.tiles;

      const sliced = await withVisualCaptureMask("compound_eye", () =>
        daemon.request("compound_eye_slice", {
          hwnd: win?.hwnd || 0,
          crops: chosenTiles.map((t) => ({
            id: t.id,
            x: t.crop.x,
            y: t.crop.y,
            w: t.crop.w,
            h: t.crop.h,
            outW: t.outputSize.w,
            outH: t.outputSize.h,
          })),
        })
      );

      const screenshotId = `ce_${crypto.randomBytes(5).toString("hex")}`;
      const ep = fsm.issueObservationEpoch({
        windowId: win?.id || "virtual_desktop",
        hwnd: win?.hwnd || 0,
        title: freshTitle,
        rect: { x: originX, y: originY, w: srcW, h: srcH },
        screenshotId,
      });

      // Phase 5 DPI accuracy fix: use actual Rust-returned tile imageWidth/imageHeight to compute true scale_x/scale_y!
      const tileMetaMap = new Map((sliced.tiles || []).map((t) => [t.id, t]));
      const images = chosenTiles
        .filter((t) => tileMetaMap.has(t.id) && tileMetaMap.get(t.id).pngBase64)
        .map((t) => ({ mimeType: "image/png", data: tileMetaMap.get(t.id).pngBase64 }));

      const deliveredTiles = chosenTiles.map((t) => {
        const rustTile = tileMetaMap.get(t.id);
        const actualW =
          Number.isInteger(rustTile?.imageWidth) && rustTile.imageWidth > 0
            ? rustTile.imageWidth
            : t.outputSize.w;
        const actualH =
          Number.isInteger(rustTile?.imageHeight) && rustTile.imageHeight > 0
            ? rustTile.imageHeight
            : t.outputSize.h;
        const scaleX = Number((t.crop.w / actualW).toFixed(6));
        const scaleY = Number((t.crop.h / actualH).toFixed(6));
        const is1to1 = actualW === t.crop.w && actualH === t.crop.h;
        const deliveryScale = is1to1
          ? "source_px_1to1"
          : `scaled_${(actualW / t.crop.w).toFixed(3)}`;
        return {
          index: t.index,
          id: t.id,
          crop: t.crop,
          screen_rect: t.screenRect,
          output_size: { w: actualW, h: actualH },
          scale_x: scaleX,
          scale_y: scaleY,
          delivery_scale: deliveryScale,
          caption: `[tile ${t.index}] src=(${t.crop.x},${t.crop.y},${t.crop.w}x${t.crop.h}) out=(${actualW}x${actualH}) screen=(${t.screenRect.x},${t.screenRect.y}) scale=(${scaleX},${scaleY}) ${deliveryScale}`,
        };
      });

      // Emit sanitized compound-eye grid strictly AFTER capture-mask has been released (450ms HUD flash)
      telemetry.emit("cua.compound_eye_grid", {
        origin: plan.origin,
        sourceSize: plan.sourceSize,
        tileCount: plan.tileCount,
        durationMs: 450,
        tiles: deliveredTiles.map((t) => ({
          index: t.index,
          screenRect: t.screen_rect,
          deliveryScale: t.delivery_scale,
        })),
      });

      return {
        data: buildReceiptEnvelope(
          {
            ok: true,
            obs_epoch: ep.epoch,
            screenshot_id: screenshotId,
            method: sliced.method || "compound_eye_1to1",
            source_size: plan.sourceSize,
            origin: plan.origin,
            tile_count: plan.tileCount,
            delivered_tiles: deliveredTiles,
            report: plan.report,
            untrusted_ui_content: true,
          },
          { tool: "desktop_observe", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-COMPOUND-EYE-1TO1", fsmPath: ["IDLE"], startMs }
        ),
        images,
      };
    }

    throw new Error(`不支持的 observe action: ${action}`);
  }

  async function handleAct(args, startMs) {
    const win = await resolveWindowMeta(args.window_id);
    const snap = fsm.snapshots.get(args.obs_epoch);
    const elem = args.element_ref && snap?.elementMap ? snap.elementMap.get(args.element_ref) : null;

    // Cheap live semantic freshness probe for obs_epoch (hwnd + titleHash + rect)
    let liveWindow = null;
    try {
      const fgProbe = await daemon.request("get_foreground", {}, 1500);
      if (fgProbe && fgProbe.hwnd === win.hwnd) {
        liveWindow = { hwnd: fgProbe.hwnd, title: fgProbe.title, rect: fgProbe.rect };
      } else {
        const listProbe = await daemon.request("list_windows", {}, 2000);
        const match = (listProbe?.windows || []).find((w) => w.hwnd === win.hwnd);
        if (match) {
          liveWindow = { hwnd: match.hwnd, title: match.title, rect: match.rect };
        }
      }
    } catch {}

    const adm = fsm.admitRequest({
      tool: "desktop_act",
      action: args.action,
      windowId: win.id,
      obsEpoch: args.obs_epoch,
      liveWindow,
      targetProcess: win.app,
      targetPid: win.pid,
      targetTitle: liveWindow?.title || win.title,
      targetClassName: win.className,
      targetElementName: elem?.name || "",
      intent: args.intent,
      approvalToken: args.approval_token,
      allowBrowserFallback: Boolean(args.allow_browser_pixel_fallback),
      isReadOnly: false,
    });

    if (!adm.admitted) {
      if (adm.emergencyReleaseOps?.length) {
        await applyDaemonEmergencyRelease("MANUAL_TAKEOVER", adm.emergencyReleaseOps);
      }
      return {
        data: buildReceiptEnvelope(
          { ok: false, blocked: true, ...adm },
          { tool: "desktop_act", action: args.action, policyTier: adm.tier, policyRuleId: adm.ruleId, fsmPath: adm.fsmPath, startMs }
        ),
      };
    }

    const fsmPath = [...adm.fsmPath];
    fsm.transition("SKIP_MASK");
    fsmPath.push(fsm.state);

    // Focus Guard (INV-06): verify foreground HWND matches target window.
    // Pure Tier 0 COM UIA pattern actions (invoke/set_value/toggle/select/scroll) address the exact HWND
    // directly over COM without OS cursor/keyboard injection, so they still succeed even if Windows
    // foreground lock prevents stealing focus; pixel/mouse actions strictly require foreground match!
    const isPureUiaPattern = ["invoke", "set_value", "toggle", "select", "scroll"].includes(args.action);
    let fg = await daemon.request("get_foreground");
    if (fg.hwnd !== win.hwnd) {
      await daemon.request("activate_window", { hwnd: win.hwnd });
      fg = await daemon.request("get_foreground");
    }
    if (fg.hwnd !== win.hwnd && !isPureUiaPattern) {
      fsm.transition("FOCUS_MISMATCH");
      fsmPath.push(fsm.state);
      fsm.transition("ROLLBACK_DONE");
      fsmPath.push(fsm.state);
      return {
        data: buildReceiptEnvelope(
          {
            ok: false,
            error: `foreground_mismatch: 期望窗口 ${win.hwnd} (${win.app})，实际前台为 ${fg.hwnd} (${fg.app})，已中止执行`,
          },
          { tool: "desktop_act", action: args.action, policyTier: adm.tier, policyRuleId: "INV-06-FOCUS_GUARD", fsmPath, startMs }
        ),
      };
    }

    fsm.transition("FOCUS_OK");
    fsmPath.push(fsm.state);

    // Emit pure geometry Tier 0 UIA focus lock HUD event (never fakes mouse movement, zero text/value!)
    if (["invoke", "set_value", "toggle", "select", "scroll", "click_element"].includes(args.action) && elem?.rect) {
      telemetry.emit("cua.uia_focus_lock", {
        tier: args.action === "click_element" ? "tier0_uia_bbox" : "tier0_uia",
        action: args.action,
        rect: { x: elem.rect.x, y: elem.rect.y, w: elem.rect.w, h: elem.rect.h },
        verbLabel: UIA_VERB_LABELS[args.action] || args.action,
      });
    }

    try {
      let tierUsed = "tier0_uia";
      if (["invoke", "set_value", "toggle", "select", "scroll"].includes(args.action)) {
        if (!args.element_ref) throw new Error(`${args.action} 需要 element_ref`);
        const res = await daemon.request("uia_act", {
          hwnd: win.hwnd,
          expectedHwnd: win.hwnd,
          ref: args.element_ref,
          action: args.action,
          value: args.value,
          direction: args.direction,
        });
        tierUsed = res.tierUsed || "tier0_uia";
      } else if (args.action === "click_element") {
        if (!elem || !elem.rect || elem.rect.w <= 0) {
          throw new Error(`找不到元素 ${args.element_ref} 的有效边界框，请重新 snapshot_uia`);
        }
        const cx = elem.rect.x + Math.floor(elem.rect.w / 2);
        const cy = elem.rect.y + Math.floor(elem.rect.h / 2);
        const btn = args.button || "left";
        const count = args.click_count || 1;
        const ops = [{ op: "mouse_move", x: cx, y: cy }];
        for (let i = 0; i < count; i += 1) {
          ops.push({ op: "mouse_down", button: btn }, { op: "mouse_up", button: btn });
        }
        await daemon.request("send_input_ops", { ops, expectedHwnd: win.hwnd });
        tierUsed = "tier0_uia_bbox_click";
      } else if (args.action === "click_visual") {
        if (typeof args.x !== "number" || typeof args.y !== "number") {
          throw new Error("click_visual 需要窗口相对像素坐标 x, y");
        }
        const list = await daemon.request("list_windows");
        const fresh = (list.windows || []).find((w) => w.hwnd === win.hwnd) || win;
        const sx = (fresh.rect?.x || 0) + args.x;
        const sy = (fresh.rect?.y || 0) + args.y;
        const btn = args.button || "left";
        const count = args.click_count || 1;
        const ops = [{ op: "mouse_move", x: sx, y: sy }];
        for (let i = 0; i < count; i += 1) {
          ops.push({ op: "mouse_down", button: btn }, { op: "mouse_up", button: btn });
        }
        await daemon.request("send_input_ops", { ops, expectedHwnd: win.hwnd });
        tierUsed = "tier1_visual_click";
      }

      fsm.transition("TX_COMMITTED");
      fsmPath.push(fsm.state);
      fsm.invalidateCurrentEpoch();
      const targetCheck = fsm.attachReceipt({ action: args.action, windowId: win.id });
      fsm.transition("RECEIPT_ATTACHED");
      fsmPath.push(fsm.state);
      telemetry.emit("cua.action_done", { tool: "desktop_act", action: args.action, tierUsed, ok: true });

      return {
        data: buildReceiptEnvelope(
          {
            ok: true,
            window: win,
            obs_epoch_consumed: args.obs_epoch,
            obs_epoch_invalidated: true,
            tier_used: tierUsed,
            target_check: targetCheck,
          },
          { tool: "desktop_act", action: args.action, policyTier: adm.tier, policyRuleId: adm.ruleId, fsmPath, startMs }
        ),
      };
    } catch (err) {
      const errMsg = String(err?.message || "");
      if (errMsg.includes("HUMAN_PREEMPT")) {
        const trigger = /KILL_SWITCH|ESC_KILL|DOUBLE_ESC|OWNER_DEAD/i.test(errMsg) ? "KILL_SWITCH" : "HUMAN_PREEMPT";
        const pre = fsm.triggerPreempt(trigger);
        await applyDaemonEmergencyRelease(trigger, pre.emergencyReleaseOps);
      } else {
        fsm.transition("TX_ERROR");
        fsm.transition("ROLLBACK_DONE");
      }
      telemetry.emit("cua.action_error", { tool: "desktop_act", action: args.action, error: err.message });
      throw err;
    }
  }

  /**
   * Human-First Preempt Guard (#21 1b):
   * On ANY human preempt or kill-switch during desktop_input, NEVER auto-replay or
   * steal focus back — immediately cancel the in-flight action and return an explicit error.
   */
  async function executeInputWithYieldConvergence(args, startMs) {
    const yieldSpec = specs.yieldConvergence;
    const ctrl = new YieldConvergenceController(yieldSpec, {
      ...(options.yieldPolicy || {}),
      yieldMode: "immediate_cancel",
      maxAutoRetries: 0,
    });
    ctrl.reset(Date.now());

    try {
      const res = await handleInput(args, startMs);
      ctrl.onActionSucceeded(Date.now());
      return res;
    } catch (err) {
      const msg = String(err?.message || err || "");
      const isPreempt = msg.includes("HUMAN_PREEMPT");
      if (!isPreempt) throw err;

      const isKill = /KILL_SWITCH|ESC_KILL|DOUBLE_ESC|OWNER_DEAD/i.test(msg);
      const snap = ctrl.onPreempt({ reason: msg, isKillSwitch: isKill }, Date.now());
      const outcome = isKill ? "KILL_SWITCH_CANCELLED" : "HUMAN_PREEMPT_CANCELLED";
      telemetry.emit("cua.yield_pause", {
        attempt: 0,
        maxRetries: 0,
        state: snap.state,
        isKillSwitch: isKill,
        outcome,
        reason: msg,
      });

      return {
        data: buildReceiptEnvelope(
          {
            ok: false,
            cancelled: true,
            yield_cancelled: true,
            preempted: true,
            is_kill_switch: isKill,
            outcome,
            error: isKill
              ? `急停已触发，动作已立即终止（禁止自动重放）: ${msg}`
              : `检测到人类抢占，动作已立即取消（人类优先，禁止自动重放）: ${msg}`,
            yield_convergence: { ...ctrl.snapshot(Date.now()), outcome, retries: 0, decisions: [] },
          },
          {
            tool: "desktop_input",
            action: args.action,
            policyTier: "PREEMPTED",
            policyRuleId: isKill ? "KILL-SWITCH-CANCEL" : "HUMAN-PREEMPT-CANCEL",
            fsmPath: [fsm.state],
            startMs,
          }
        ),
      };
    }
  }

  async function handleInput(args, startMs) {
    const win = args.window_id ? await resolveWindowMeta(args.window_id) : null;
    const adm = fsm.admitRequest({
      tool: "desktop_input",
      action: args.action,
      windowId: win?.id || null,
      targetProcess: win?.app || "",
      targetPid: win?.pid || 0,
      targetTitle: win?.title || "",
      targetClassName: win?.className || "",
      keys: args.action === "key_hotkey" ? args.keys : undefined,
      holdKey: args.action === "key_hold" || args.action === "key_release" ? args.key : undefined,
      intent: args.intent,
      approvalToken: args.approval_token,
      allowBrowserFallback: Boolean(args.allow_browser_pixel_fallback),
      isReadOnly: false,
    });

    if (!adm.admitted) {
      if (adm.emergencyReleaseOps?.length) {
        await applyDaemonEmergencyRelease("MANUAL_TAKEOVER", adm.emergencyReleaseOps);
      }
      return {
        data: buildReceiptEnvelope(
          { ok: false, blocked: true, ...adm },
          { tool: "desktop_input", action: args.action, policyTier: adm.tier, policyRuleId: adm.ruleId, fsmPath: adm.fsmPath, startMs }
        ),
      };
    }

    const fsmPath = [...adm.fsmPath];
    fsm.transition("SKIP_MASK");
    fsmPath.push(fsm.state);

    // Optional expected_hwnd focus check
    let originX = 0;
    let originY = 0;
    if (win) {
      const fg = await daemon.request("get_foreground");
      if (fg.hwnd !== win.hwnd) {
        fsm.transition("FOCUS_MISMATCH");
        fsmPath.push(fsm.state);
        fsm.transition("ROLLBACK_DONE");
        fsmPath.push(fsm.state);
        return {
          data: buildReceiptEnvelope(
            { ok: false, error: `foreground_mismatch: 期望窗口 ${win.hwnd}，当前前台为 ${fg.hwnd}` },
            { tool: "desktop_input", action: args.action, policyTier: adm.tier, policyRuleId: "INV-06-FOCUS_GUARD", fsmPath, startMs }
          ),
        };
      }
      if (args.relative && fg.rect) {
        originX = fg.rect.x || 0;
        originY = fg.rect.y || 0;
      }
    }

    fsm.transition("FOCUS_OK");
    fsmPath.push(fsm.state);

    let activeTx = null;
    let motionStarted = false;

    try {
      let detail = {};
      const expectedHwnd = win?.hwnd || undefined;

      if (args.action === "timeline") {
        const compiled = compileTimeline(
          {
            events: args.events,
            originX,
            originY,
            seed: args.seed ?? null,
            humanize: args.humanize ?? null,
          },
          specs
        );
        fsm.latch.beginMotion();
        motionStarted = true;
        const previewPts = decimateMotionPoints(compiled.frames, 12);
        if (previewPts.length >= 2) {
          telemetry.emit("cua.motion_plan", {
            action: "timeline",
            points: previewPts,
            durationMs: compiled.totalDurationMs,
          });
        }
        const res = await daemon.request(
          "run_timeline",
          { frames: compiled.frames, expectedHwnd },
          Math.max(20000, compiled.totalDurationMs + 10000)
        );
        fsm.latch.endMotion();
        motionStarted = false;
        // Synchronize any intentional unclosed MouseLatch holds from timeline
        for (const btn of compiled.unclosedButtons) {
          if (!fsm.latch.heldButtons.has(btn)) {
            const tx = fsm.latch.preparePressButton(btn, OWNER_ID);
            fsm.latch.commitTx(tx);
          }
        }
        for (const mod of compiled.unclosedModifiers) {
          const tx = fsm.latch.prepareHoldModifier(mod, OWNER_ID);
          fsm.latch.commitTx(tx);
        }
        detail = {
          timeline_summary: compiled.summary,
          unclosed_buttons: compiled.unclosedButtons,
          unclosed_modifiers: compiled.unclosedModifiers,
          exec_stats: res.stats || null,
        };
      } else if (args.action === "pointer_press") {
        const btn = args.button || "left";
        activeTx = fsm.latch.preparePressButton(btn, OWNER_ID);
        const ops = [];
        if (typeof args.x === "number" && typeof args.y === "number") {
          ops.push({ op: "mouse_move", x: originX + args.x, y: originY + args.y });
        }
        ops.push(...activeTx.osOps);
        if (ops.length > 0) await daemon.request("send_input_ops", { ops, expectedHwnd });
        fsm.latch.commitTx(activeTx);
        activeTx = null;
        detail = { button: btn, held: true };
      } else if (args.action === "pointer_release") {
        const btn = args.button || "left";
        activeTx = fsm.latch.prepareReleaseButton(btn, OWNER_ID);
        const ops = [];
        if (typeof args.x === "number" && typeof args.y === "number") {
          ops.push({ op: "mouse_move", x: originX + args.x, y: originY + args.y });
        }
        ops.push(...activeTx.osOps);
        if (ops.length > 0) await daemon.request("send_input_ops", { ops, expectedHwnd });
        fsm.latch.commitTx(activeTx);
        activeTx = null;
        detail = { button: btn, held: false };
      } else if (args.action === "pointer_move") {
        if (typeof args.x !== "number" || typeof args.y !== "number") {
          throw new Error("pointer_move 需要 x, y");
        }
        const txPt = [originX + args.x, originY + args.y];
        const preset = resolveHumanizePreset(args.humanize, specs.motion);
        const wantsKinematics = Boolean(
          preset ||
            args.accel_profile ||
            args.accel_formula ||
            args.velocity_keyframes ||
            args.curve ||
            args.speed_formula ||
            args.lateral_formula ||
            args.noise ||
            args.speed ||
            args.duration_ms
        );
        fsm.latch.beginMotion();
        motionStarted = true;
        if (wantsKinematics) {
          const fgCur = await daemon.request("get_foreground");
          const startPt = fgCur.cursor ? [fgCur.cursor.x, fgCur.cursor.y] : txPt;
          const compiled = compilePath(
            {
              points: [startPt, txPt],
              interpolation: "linear",
              accel_profile:
                args.accel_profile ??
                (!args.curve && !args.speed_formula && !args.accel_formula && !args.velocity_keyframes
                  ? preset?.accel_profile || specs.motion.defaultAccelProfile
                  : null),
              accel_formula: args.accel_formula ?? null,
              velocity_keyframes: args.velocity_keyframes ?? null,
              initial_velocity: args.initial_velocity ?? 0,
              skew: args.skew ?? null,
              power: args.power ?? null,
              curve: args.curve ?? null,
              speed_formula: args.speed_formula ?? null,
              lateral_formula: args.lateral_formula ?? null,
              noise: args.noise ?? (preset?.noise ? { ...preset.noise, seed: args.seed } : null),
              speed: args.speed ?? preset?.speed ?? null,
              duration_ms: args.duration_ms ?? null,
            },
            specs.motion
          );
          const frames = compiled.frames.map((f) => ({ t_ms: f.t_ms, op: "mouse_move", x: f.x, y: f.y }));
          const previewPts = decimateMotionPoints(frames, 12);
          if (previewPts.length >= 2) {
            telemetry.emit("cua.motion_plan", {
              action: "pointer_move",
              points: previewPts,
              durationMs: compiled.durationMs,
            });
          }
          const res = await daemon.request("run_timeline", { frames, expectedHwnd });
          detail = {
            x: txPt[0],
            y: txPt[1],
            arc_length_px: compiled.arcLengthPx,
            duration_ms: compiled.durationMs,
            kinematics: compiled.kinematics,
            exec_stats: res.stats || null,
          };
        } else {
          await daemon.request("send_input_ops", {
            ops: [{ op: "mouse_move", x: txPt[0], y: txPt[1] }],
            expectedHwnd,
          });
          detail = { x: txPt[0], y: txPt[1], mode: "instant" };
        }
        fsm.latch.endMotion();
        motionStarted = false;
      } else if (args.action === "pointer_path") {
        const preset = resolveHumanizePreset(args.humanize, specs.motion);
        const rawPts = (args.points || []).map(([px, py]) => [originX + px, originY + py]);
        const compiled = compilePath(
          {
            points: rawPts,
            interpolation: args.interpolation,
            accel_profile:
              args.accel_profile ??
              (!args.curve && !args.speed_formula && !args.accel_formula && !args.velocity_keyframes
                ? preset?.accel_profile || specs.motion.defaultAccelProfile
                : null),
            accel_formula: args.accel_formula ?? null,
            velocity_keyframes: args.velocity_keyframes ?? null,
            initial_velocity: args.initial_velocity ?? 0,
            skew: args.skew ?? null,
            power: args.power ?? null,
            curve: args.curve ?? null,
            speed_formula: args.speed_formula ?? null,
            lateral_formula: args.lateral_formula ?? null,
            noise: args.noise ?? (preset?.noise ? { ...preset.noise, seed: args.seed } : null),
            speed: args.speed ?? preset?.speed ?? null,
            duration_ms: args.duration_ms ?? null,
          },
          specs.motion
        );
        const frames = compiled.frames.map((f) => ({ t_ms: f.t_ms, op: "mouse_move", x: f.x, y: f.y }));
        fsm.latch.beginMotion();
        motionStarted = true;
        const previewPts = decimateMotionPoints(frames, 12);
        if (previewPts.length >= 2) {
          telemetry.emit("cua.motion_plan", {
            action: "pointer_path",
            points: previewPts,
            durationMs: compiled.durationMs,
          });
        }
        const res = await daemon.request("run_timeline", { frames, expectedHwnd });
        fsm.latch.endMotion();
        motionStarted = false;
        detail = {
          steps: res.stats?.executedFrames ?? frames.length,
          arc_length_px: compiled.arcLengthPx,
          duration_ms: compiled.durationMs,
          max_curvature_lateral: compiled.maxCurvatureLateral,
          kinematics: compiled.kinematics,
          exec_stats: res.stats || null,
        };
      } else if (args.action === "pointer_click") {
        const btn = args.button || "left";
        const preset = resolveHumanizePreset(args.humanize, specs.motion);
        const wantsTimed = Boolean(
          preset ||
            args.dwell_ms !== undefined ||
            args.dwell_jitter_ms !== undefined ||
            args.accel_profile ||
            args.speed ||
            args.noise ||
            (args.click_count && args.click_count > 1)
        );
        if (wantsTimed) {
          const rng = createSeededRng(args.seed ?? args.noise?.seed);
          const fgCur = await daemon.request("get_foreground");
          const from = fgCur.cursor ? [fgCur.cursor.x, fgCur.cursor.y] : null;
          const to =
            typeof args.x === "number" && typeof args.y === "number"
              ? [originX + args.x, originY + args.y]
              : null;
          const clickRes = compileClickFrames(
            {
              from,
              to,
              button: btn,
              click_count: args.click_count || 1,
              dwell_ms: args.dwell_ms ?? preset?.click_dwell_ms ?? 55,
              dwell_jitter_ms: args.dwell_jitter_ms ?? preset?.click_dwell_jitter_ms ?? 0,
              accel_profile: args.accel_profile ?? preset?.accel_profile ?? null,
              speed: args.speed ?? preset?.speed ?? null,
              noise: args.noise ?? (preset?.noise ? { ...preset.noise, seed: rng.seed } : null),
              rng,
            },
            specs
          );
          const res = await daemon.request("run_timeline", { frames: clickRes.frames, expectedHwnd });
          detail = {
            button: btn,
            seed: rng.seed,
            duration_ms: clickRes.endTimeMs,
            path_kinematics: clickRes.pathSummary,
            exec_stats: res.stats || null,
          };
        } else {
          const ops = [];
          if (typeof args.x === "number" && typeof args.y === "number") {
            ops.push({ op: "mouse_move", x: originX + args.x, y: originY + args.y });
          }
          ops.push({ op: "mouse_down", button: btn }, { op: "mouse_up", button: btn });
          await daemon.request("send_input_ops", { ops, expectedHwnd });
          detail = { button: btn };
        }
      } else if (args.action === "pointer_wheel") {
        const preset = resolveHumanizePreset(args.humanize, specs.motion);
        const dur = args.duration_ms ?? (preset ? 240 : 0);
        if (dur > 0) {
          const rng = createSeededRng(args.seed);
          const wRes = compileWheelFrames(
            {
              dx: args.dx || 0,
              dy: args.dy || 0,
              duration_ms: dur,
              ticks: args.ticks ?? null,
              inertia_decay: args.inertia_decay ?? 2.0,
              jitter_ms: args.jitter_ms ?? (preset ? 10 : 0),
              rng,
            },
            specs
          );
          const res = await daemon.request("run_timeline", { frames: wRes.frames, expectedHwnd });
          detail = { dx: args.dx || 0, dy: args.dy || 0, duration_ms: wRes.endTimeMs, ticks: wRes.frames.length, seed: rng.seed, exec_stats: res.stats || null };
        } else {
          await daemon.request("send_input_ops", {
            ops: [{ op: "mouse_wheel", dx: args.dx || 0, dy: args.dy || 0 }],
            expectedHwnd,
          });
          detail = { dx: args.dx || 0, dy: args.dy || 0 };
        }
      } else if (args.action === "key_hold") {
        const parsed = validateHoldableModifier(args.key, specs.inputLatch, specs.policy);
        if (!parsed.ok) throw new Error(parsed.reason);
        activeTx = fsm.latch.prepareHoldModifier(parsed.modifier, OWNER_ID);
        if (activeTx.osOps.length > 0) {
          await daemon.request("send_input_ops", { ops: activeTx.osOps, expectedHwnd });
        }
        fsm.latch.commitTx(activeTx);
        activeTx = null;
        detail = { modifier: parsed.modifier, refCount: fsm.latch.modifierRefCounts[parsed.modifier] };
      } else if (args.action === "key_release") {
        const parsed = validateHoldableModifier(args.key, specs.inputLatch, specs.policy);
        if (!parsed.ok) throw new Error(parsed.reason);
        activeTx = fsm.latch.prepareReleaseModifier(parsed.modifier, OWNER_ID);
        if (activeTx.osOps.length > 0) {
          await daemon.request("send_input_ops", { ops: activeTx.osOps, expectedHwnd });
        }
        fsm.latch.commitTx(activeTx);
        activeTx = null;
        detail = { modifier: parsed.modifier, refCount: fsm.latch.modifierRefCounts[parsed.modifier] };
      } else if (args.action === "key_hotkey") {
        const preset = resolveHumanizePreset(args.humanize, specs.motion);
        if (preset || args.mod_lead_ms !== undefined || args.dwell_ms !== undefined || args.jitter_ms !== undefined) {
          const rng = createSeededRng(args.seed);
          const hRes = compileHotkeyFrames(
            {
              keys: args.keys,
              mod_lead_ms: args.mod_lead_ms ?? preset?.mod_lead_ms ?? 30,
              dwell_ms: args.dwell_ms ?? preset?.key_dwell_ms ?? 42,
              jitter_ms: args.jitter_ms ?? preset?.key_jitter_ms ?? 10,
              rng,
            },
            specs
          );
          const res = await daemon.request("run_timeline", { frames: hRes.frames, expectedHwnd });
          detail = { normalized: hRes.normalized, duration_ms: hRes.endTimeMs, seed: rng.seed, exec_stats: res.stats || null };
        } else {
          const parsed = parseAndValidateHotkey(args.keys, specs.inputLatch, specs.policy);
          if (!parsed.ok) throw new Error(parsed.reason);
          const res = await daemon.request("send_hotkey", {
            modifiers: parsed.modifiers,
            primary: parsed.primary,
            expectedHwnd,
          });
          detail = { normalized: parsed.normalized, sent: res.sent };
        }
      } else if (args.action === "key_text") {
        if (typeof args.text !== "string" || args.text.length > (specs.inputLatch.maxTextLength || 8192)) {
          throw new Error("key_text 需要合法字符串（长度 <= 8192）");
        }
        const preset = resolveHumanizePreset(args.humanize, specs.motion);
        if (preset || args.cadence) {
          const rng = createSeededRng(args.cadence?.seed ?? args.seed);
          const tRes = compileTextFrames(
            {
              text: args.text,
              char_interval_ms: args.cadence?.char_interval_ms ?? preset?.key_interval_ms ?? 45,
              jitter_ms: args.cadence?.jitter_ms ?? preset?.key_jitter_ms ?? 14,
              word_pause_ms: args.cadence?.word_pause_ms ?? preset?.word_pause_ms ?? 30,
              burst_accel: args.cadence?.burst_accel ?? 0.2,
              tau_ms: args.cadence?.tau_ms ?? 180,
              rng,
            },
            specs
          );
          const res = await daemon.request(
            "run_timeline",
            { frames: tRes.frames, expectedHwnd },
            Math.max(20000, tRes.endTimeMs + 10000)
          );
          // Privacy rule: NEVER log literal text content into trace!
          detail = {
            char_count: args.text.length,
            seed: rng.seed,
            cadence_stats: tRes.cadenceStats,
            exec_stats: res.stats || null,
          };
        } else {
          const res = await daemon.request("send_text", { text: args.text, expectedHwnd });
          detail = { char_count: args.text.length, sent: res.sent };
        }
      }

      fsm.transition("TX_COMMITTED");
      fsmPath.push(fsm.state);
      fsm.invalidateCurrentEpoch();
      const targetCheck = fsm.attachReceipt({ action: args.action, windowId: win?.id || null });
      fsm.transition("RECEIPT_ATTACHED");
      fsmPath.push(fsm.state);

      return {
        data: buildReceiptEnvelope(
          { ok: true, action: args.action, ...detail, target_check: targetCheck },
          { tool: "desktop_input", action: args.action, policyTier: adm.tier, policyRuleId: adm.ruleId, fsmPath, startMs }
        ),
      };
    } catch (err) {
      if (motionStarted) fsm.latch.endMotion();
      if (activeTx) fsm.latch.rollbackTx(activeTx, 0);
      const errMsg = String(err?.message || "");
      if (errMsg.includes("HUMAN_PREEMPT")) {
        const trigger = /KILL_SWITCH|ESC_KILL|DOUBLE_ESC|OWNER_DEAD/i.test(errMsg) ? "KILL_SWITCH" : "HUMAN_PREEMPT";
        const pre = fsm.triggerPreempt(trigger);
        await applyDaemonEmergencyRelease(trigger, pre.emergencyReleaseOps);
      } else {
        fsm.transition("TX_ERROR");
        fsm.transition("ROLLBACK_DONE");
      }
      throw err;
    }
  }

  async function handleVerify(args, startMs) {
    const { action } = args;
    if (action === "report_target_check") {
      const { receipt, notifyEvent } = fsm.reportTargetCheck({
        checkId: args.check_id,
        verdict: args.verdict,
        evidence: args.evidence,
      });
      // V04-04b guarantee: dispatch telemetry strictly AFTER pure state update (lock-free!)
      if (notifyEvent) {
        telemetry.emit("cua.verify_verdict", {
          action: "report_target_check",
          check_id: notifyEvent.check_id,
          verdict: notifyEvent.verdict,
          evidence: notifyEvent.evidence,
          matched: notifyEvent.verdict === "matched",
        });
      }
      return {
        data: buildReceiptEnvelope(
          { ok: true, target_check: receipt },
          { tool: "desktop_verify", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-TARGET-CHECK", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "assert_window") {
      const fg = await daemon.request("get_foreground");
      const win = args.window_id ? await resolveWindowMeta(args.window_id) : null;
      const hwndOk = !win || fg.hwnd === win.hwnd;
      const titleOk = !args.title_contains || (fg.title || "").toLowerCase().includes(args.title_contains.toLowerCase());
      return {
        data: buildReceiptEnvelope(
          {
            ok: hwndOk && titleOk,
            matched: hwndOk && titleOk,
            foreground: { hwnd: fg.hwnd, app: fg.app, title: sanitizeUiText(fg.title) },
            untrusted_ui_content: true,
          },
          { tool: "desktop_verify", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-VERIFY-WINDOW", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    if (action === "assert_uia_contains") {
      const win = await resolveWindowMeta(args.window_id);
      const snap = await daemon.request("uia_snapshot", { hwnd: win.hwnd, maxNodes: 200, maxDepth: 10 });
      const needle = String(args.text_contains || "").toLowerCase();
      const hit = (snap.elements || []).find(
        (e) =>
          (e.name || "").toLowerCase().includes(needle) ||
          (e.value || "").toLowerCase().includes(needle)
      );
      return {
        data: buildReceiptEnvelope(
          {
            ok: Boolean(hit),
            matched: Boolean(hit),
            matched_element: hit ? { ref: hit.ref, role: hit.role, name: sanitizeUiText(hit.name) } : null,
            untrusted_ui_content: true,
          },
          { tool: "desktop_verify", action, policyTier: "A_AUTO_ALLOWED", policyRuleId: "RULE-VERIFY-UIA", fsmPath: [fsm.state], startMs }
        ),
      };
    }

    throw new Error(`不支持的 verify action: ${action}`);
  }

  async function shutdown() {
    if (buildWatchTimer) {
      clearInterval(buildWatchTimer);
      buildWatchTimer = null;
    }
    try {
      const pre = fsm.latch.prepareEmergencyRelease("SHUTDOWN");
      if (pre.releaseOps.length > 0) {
        await applyDaemonEmergencyRelease("SHUTDOWN", pre.releaseOps);
      }
    } catch {}
    await daemon.close();
    await telemetry.close();
  }

  return {
    specs,
    fsm,
    daemon,
    telemetry,
    callTool,
    checkBuildStaleness,
    maybeRestartDaemonIfIdle,
    shutdown,
  };
}

// =============================================================================
// MCP JSON-RPC 2.0 Stdio Server Entrypoint
// =============================================================================
async function runStdioServer() {
  const dryRun = process.argv.includes("--dry-run") || process.env.AGY_CUA_DRY_RUN === "1";
  const hasEnvMask =
    process.env.AGY_CUA_MASK_URLS !== undefined || process.env.AGY_CUA_MASK_URL !== undefined;
  const hasEnvTel = process.env.AGY_CUA_TELEMETRY_PORT !== undefined;
  const runtime = createComputerControlRuntime({
    dryRun,
    ...(dryRun && !hasEnvMask ? { maskUrls: "none" } : {}),
    ...(dryRun && !hasEnvTel ? { telemetryPort: "off", writeRuntimeFile: false } : {}),
  });
  await runtime.telemetry.start().catch(() => {});

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const write = (obj) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  };

  let closed = false;
  const cleanup = async () => {
    if (closed) return;
    closed = true;
    await runtime.shutdown();
  };

  process.on("SIGINT", async () => {
    await cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", async () => {
    await cleanup();
    process.exit(0);
  });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      continue;
    }
    if (!msg || typeof msg !== "object" || !("id" in msg)) {
      // Notification (e.g. notifications/initialized) — no reply required
      continue;
    }

    const { id, method, params = {} } = msg;
    if (method === "initialize") {
      const requested = params.protocolVersion;
      const version = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].includes(requested)
        ? requested
        : "2025-11-25";
      write({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: version,
          capabilities: { tools: {} },
          serverInfo: { name: "antigravity-computer-control", version: SERVER_VERSION },
        },
      });
    } else if (method === "ping") {
      write({ jsonrpc: "2.0", id, result: {} });
    } else if (method === "tools/list") {
      write({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    } else if (method === "tools/call") {
      try {
        const res = await runtime.callTool(params.name, params.arguments || {});
        const content = [{ type: "text", text: JSON.stringify(res.data) }];
        for (const img of res.images || []) {
          content.push({ type: "image", mimeType: img.mimeType, data: img.data });
        }
        write({ jsonrpc: "2.0", id, result: { content } });
      } catch (err) {
        write({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ ok: false, error: err?.message || String(err) }) }],
            isError: true,
          },
        });
      }
    } else {
      write({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  }

  await cleanup();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runStdioServer().catch((err) => {
    process.stderr.write(`[cua-mcp] fatal: ${err?.stack || err}\n`);
    process.exit(1);
  });
}
