#!/usr/bin/env node
/**
 * Standalone Zero-Dependency MCP Server for antigravity-stage-fx (plugin: stage-fx).
 * Independent Full-Body Chasing Avatar FX Engine — 100% standalone, zero cross-plugin coupling.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { loadSpecs, readBuildInfo, REPO_ROOT } from "../kernel/spec-loader.mjs";
import { StageFxFsm } from "../kernel/stage-fsm.mjs";
import { OverlayClient } from "./overlay-client.mjs";
import { StageControlApi } from "./control-api.mjs";

const DRY_RUN = process.argv.includes("--dry-run") || process.env.STAGE_FX_DRY_RUN === "1";
const HTTP_PORT = Number(process.env.AGY_STAGE_FX_PORT || 0);
const BUILD_INFO_DIR = process.env.STAGE_FX_BUILD_INFO_DIR
  ? path.resolve(process.env.STAGE_FX_BUILD_INFO_DIR)
  : REPO_ROOT;

// BUILD-ID (C2/C3): Read build-info.json at startup and cheaply poll mtime every 30s to detect stale disk upgrades.
const STARTED_AT = Date.now();
const INITIAL_BUILD = readBuildInfo(BUILD_INFO_DIR);
const RUNNING_BUILD_ID = INITIAL_BUILD.buildId;
let cachedBuildMtimeMs = INITIAL_BUILD.mtimeMs;
let cachedBuildExists = INITIAL_BUILD.exists;
let diskBuildId = RUNNING_BUILD_ID;
let buildStale = false;

function refreshBuildStaleStatus() {
  const infoPath = INITIAL_BUILD.path;
  try {
    const stat = fs.statSync(infoPath);
    if (!cachedBuildExists || stat.mtimeMs !== cachedBuildMtimeMs) {
      const latest = readBuildInfo(BUILD_INFO_DIR);
      cachedBuildExists = latest.exists;
      cachedBuildMtimeMs = latest.mtimeMs;
      diskBuildId = latest.buildId;
      buildStale = diskBuildId !== RUNNING_BUILD_ID;
    }
  } catch {
    if (cachedBuildExists) {
      cachedBuildExists = false;
      cachedBuildMtimeMs = 0;
      diskBuildId = "dev";
      buildStale = diskBuildId !== RUNNING_BUILD_ID;
    }
  }
  return {
    buildId: RUNNING_BUILD_ID,
    diskBuildId,
    startedAt: STARTED_AT,
    stale: buildStale,
  };
}

const buildStaleTimer = setInterval(() => {
  refreshBuildStaleStatus();
}, 30_000);
buildStaleTimer.unref();

const specs = loadSpecs();
const fsm = new StageFxFsm(specs);
const overlay = new OverlayClient({ dryRun: DRY_RUN });
const api = new StageControlApi({ fsm, overlay, getBuildStatus: refreshBuildStaleStatus });

let apiReadyPromise = api.start(HTTP_PORT).catch(() => null);

const idleTimer = setInterval(() => {
  fsm.tickIdle(Date.now());
}, 500);
idleTimer.unref();

const CONFIG_KEYS = [
  "skin",
  "variant",
  "variants",
  "watchMode",
  "injectedSourceFilter",
  "allowedInjectedTags",
  "aiOnlyAutoHide",
  "aiIdleHideMs",
  "followMode",
  "cursorMode",
  "cursorSkin",
  "actorScale",
  "standoffDx",
  "standoffSidePolicy",
  "typingPointerPolicy",
  "actorFxPolicy",
  "typingIdleHideMs",
  "yieldMode",
  "yieldQuietWaitMs",
  "yieldMaxRetries",
  "opacity",
  "showActor",
  "showBeamToTarget",
  "showCursorTrail",
  "showClickRipples",
  "showEdgeAura",
  "showKeySparks",
  "showStatusPill",
  "excludeFromCapture",
  "customSpritePath",
  "customAtlasPath",
];

const TOOLS = [
  {
    name: "stage_fx",
    description:
      "独立 AI 电脑控制化身与指针特效引擎（内置可视化设置页、5 大艺术类 × 22 种活体对象 + 极简准星 + 自定义 Codex 图集/透明立绘、三种指针模式：原指针 native / 特效指针 fx_pointer / 隐藏指针 hidden；零引擎复用、零跨插件耦合、严格仅在 AI 操控电脑时自动现身并在结束或真人接管时瞬时恢复原指针与隐藏特效，WDA_EXCLUDEFROMCAPTURE 原生截屏免疫）。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "show",
            "hide",
            "stop",
            "status",
            "probe",
            "set_config",
            "open_settings",
            "preview",
            "restore_cursor",
            "trigger",
            "mask_begin",
            "mask_end",
            "subscribe_sse",
            "unsubscribe_sse",
          ],
          description: "要执行的独立化身特效操作（open_settings 可返回并打开可视化设置页面）",
        },
        skin: {
          type: "string",
          enum: [
            "sprite-hero",
            "arthropod",
            "glyph-blueprint",
            "fantasy-actor",
            "stylized-craft",
            "minimal-reticle",
            "custom",
            "gemini-neon",
            "gemini-blackcat",
            "gemini-classic",
            "gemini",
            "warrior",
            "ironclad-warrior",
            "spider",
            "whale",
            "braille-cat",
            "blueprint-line",
            "odm",
            "angel",
            "prism-spirit",
            "cat",
            "cyber-cat",
            "skeleton",
            "gemini-star",
            "ink",
            "pixel",
            "poly3d",
            "hologram",
            "origami",
          ],
          description:
            "set_config/show 可选：5 大艺术类（sprite-hero / arthropod / glyph-blueprint / fantasy-actor / stylized-craft）、minimal-reticle 极简准星、custom 自定义图集/立绘，并全面兼容全部旧角色别名",
        },
        variant: {
          type: "string",
          description:
            "set_config/show 可选：当前艺术类下的扩展对象（sprite-hero: gemini-neon/blackcat/gemini-classic/warrior；arthropod: prism/carbon/centipede/walknet/limbo；glyph-blueprint: whale/braille-cat/blueprint-line；fantasy-actor: odm/angel/cat/skeleton/gemini-star；stylized-craft: ink/pixel/poly3d/hologram/origami）",
        },
        variants: {
          type: "object",
          description:
            "set_config 可选：按艺术类 ID 保存的扩展对象映射表，例如 {\"sprite-hero\": \"warrior\", \"arthropod\": \"limbo\", \"stylized-craft\": \"poly3d\"}",
        },
        cursorMode: {
          type: "string",
          enum: ["native", "fx_pointer", "hidden"],
          description: "指针模式：native 原指针 / fx_pointer 特效指针 / hidden 隐藏指针（AI 结束或真人接管瞬间自动恢复原系统指针）",
        },
        cursorSkin: {
          type: "string",
          enum: ["prism_blade", "star_wand", "neon_paw", "reticle_dot"],
          description: "当 cursorMode=fx_pointer 时的定制特效指针造型",
        },
        actorScale: { type: "number", description: "角色尺寸缩放 (0.65 ~ 1.50)" },
        standoffDx: { type: "number", description: "角色距离点击/光标点位的礼让间距 (48 ~ 120 px)" },
        standoffSidePolicy: {
          type: "string",
          enum: ["auto_window_fit", "prefer_right", "prefer_left", "auto_screen_fit"],
          description: "化身停靠侧策略（默认 auto_window_fit 智能贴窗）",
        },
        typingPointerPolicy: {
          type: "string",
          enum: ["auto_dim", "keep_visible", "hide_during_typing"],
          description: "打字追击光标时特效指针策略（默认 auto_dim 柔暗）",
        },
        actorFxPolicy: {
          type: "string",
          enum: ["auto", "character_only", "stage_enhanced"],
          description: "化身特效分层策略（默认 auto 智能防叠加 / character_only 纯角色原生 / stage_enhanced 强制叠加星光）",
        },
        typingIdleHideMs: { type: "number", description: "打字结束后退场延迟 ms (400 ~ 5000)" },
        yieldMode: { type: "string", enum: ["island_retry", "immediate_cancel"] },
        yieldQuietWaitMs: { type: "number" },
        yieldMaxRetries: { type: "number" },
        showClickRipples: { type: "boolean" },
        watchMode: {
          type: "string",
          enum: ["injected_only", "all_inputs", "api_only"],
          description: "默认 injected_only：严格仅在 AI 注入键鼠时启动特效，人类操作电脑时完全静默不启动",
        },
        injectedSourceFilter: {
          type: "string",
          enum: ["signed_or_api", "mouse_gated_injected", "any_injected"],
          description: "默认 signed_or_api：仅响应带可信 dwExtraInfo 签名的注入键鼠与显式 API 触发，防止输入法上屏误唤醒",
        },
        allowedInjectedTags: {
          type: "array",
          items: { type: "string" },
          description: "允许的注入 dwExtraInfo 签名标签列表（十六进制或 ≤8 字节 ASCII，默认 [\"0x4147594355413031\"]）",
        },
        aiOnlyAutoHide: {
          type: "boolean",
          description: "默认 true：无 AI 操控或人类接管后自动淡出至 alpha=0 完全隐藏",
        },
        aiIdleHideMs: {
          type: "number",
          description: "AI 停止操控后自动退场延迟毫秒数（默认 1800ms）",
        },
        followMode: {
          type: "string",
          enum: ["chase_target", "reticle_only"],
          description: "set_config 可选：chase_target 全身全屏追逐点击/输入点位；reticle_only 仅保留准星与拖尾",
        },
        opacity: { type: "number", description: "set_config 可选：透明度 (0.15 ~ 1.0)" },
        showActor: { type: "boolean" },
        showBeamToTarget: { type: "boolean" },
        showCursorTrail: { type: "boolean" },
        showEdgeAura: { type: "boolean" },
        showKeySparks: { type: "boolean" },
        showStatusPill: { type: "boolean" },
        excludeFromCapture: {
          type: "boolean",
          description: "默认 true：启用 Windows WDA_EXCLUDEFROMCAPTURE，人眼享受全量高燃特效的同时截屏天然免疫零遮挡",
        },
        customSpritePath: { type: "string", description: "set_config 可选：自定义独立透明 PNG 角色图路径" },
        customAtlasPath: {
          type: "string",
          description: "set_config 可选：自定义 Codex 1536x2288 / 1536x1872 精灵图集 PNG 路径（配合 skin='custom' 使用）",
        },
        persist: {
          type: "boolean",
          description: "set_config 可选：是否持久化写入 settings.json（用户主动设置默认 true，临时覆盖传 false）",
        },
        kind: {
          type: "string",
          enum: [
            "move",
            "down",
            "up",
            "click",
            "wheel",
            "key_pulse",
            "success",
            "error",
            "preempt",
            "takeover",
            "takeover_end",
          ],
          description: "trigger 使用：触发的表演事件类型",
        },
        x: { type: "number", description: "trigger 可选：目标点屏幕物理 X" },
        y: { type: "number", description: "trigger 可选：目标点屏幕物理 Y" },
        delta: { type: "number", description: "trigger(wheel) 可选：滚轮增量" },
        banner: { type: "string", description: "trigger 可选：自定义顶部胶囊文案" },
        token: { type: "string", description: "mask_begin / mask_end 凭据" },
        ttlMs: { type: "number", description: "mask_begin 最大安全超时 (<= 8000ms)" },
        sseUrl: { type: "string", description: "subscribe_sse 使用：本机 loopback SSE 地址" },
      },
      required: ["action"],
    },
  },
];

async function handleStageFxTool(args = {}) {
  const action = args.action;
  await apiReadyPromise;

  if (!DRY_RUN && !overlay.isRunning()) {
    await overlay.tryConnectExisting(500).catch(() => null);
  }

  if (action === "show") {
    const patch = {};
    for (const k of CONFIG_KEYS) if (args[k] !== undefined) patch[k] = args[k];
    if (Object.keys(patch).length > 0) fsm.setConfig(patch);
    const fsmRes = fsm.show();
    const ready = await overlay.ensureStarted(fsm.config);
    if (Object.keys(patch).length > 0) {
      const persist = typeof args.persist === "boolean" ? args.persist : false;
      await overlay.send("config", { ...patch, persist });
    }
    const ovRes = await overlay.send("show");
    return {
      ok: true,
      action: "show",
      state: fsmRes.state,
      alpha: fsmRes.alpha,
      config: fsm.config,
      reusedDaemon: Boolean(ready?.reused),
      daemonUrl: overlay.baseUrl,
      httpControlUrl: overlay.baseUrl || api.baseUrl,
      maskAckEndpoint: (overlay.baseUrl || api.baseUrl) ? `${overlay.baseUrl || api.baseUrl}/api/capture-mask` : null,
      renderer: ovRes,
    };
  }

  if (action === "hide") {
    const fsmRes = fsm.hide();
    const ovRes = overlay.isRunning() ? await overlay.send("hide") : { ok: true, visible: false };
    return { ok: true, action: "hide", state: fsmRes.state, alpha: fsmRes.alpha, renderer: ovRes };
  }

  if (action === "stop") {
    const fsmRes = fsm.hide();
    const ovRes = await overlay.stop();
    return { ok: true, action: "stop", state: fsmRes.state, alpha: fsmRes.alpha, renderer: ovRes };
  }

  if (action === "set_config") {
    // CONFIG-PATCH v2 (B1/B2): Send ONLY incremental caller-provided fields + explicit persist!
    // NEVER forward the cached full fsm.config object.
    const patch = {};
    for (const k of CONFIG_KEYS) if (args[k] !== undefined) patch[k] = args[k];
    const persist = typeof args.persist === "boolean" ? args.persist : true;
    const cfgRes = fsm.setConfig(patch);
    const outboundPatch = { ...patch, persist };
    let ovRes = null;
    if (overlay.isRunning()) ovRes = await overlay.send("config", outboundPatch);
    return {
      ok: true,
      action: "set_config",
      state: fsm.state,
      patch: outboundPatch,
      config: ovRes?.config || cfgRes.config,
      renderer: ovRes,
    };
  }

  if (action === "open_settings") {
    if (!overlay.isRunning() && !DRY_RUN) {
      await overlay.ensureStarted(fsm.config);
    }
    const base = overlay.baseUrl || api.baseUrl;
    const settingsUrl = base ? `${base}/settings` : null;
    const stageUrl = base ? `${base}/stage` : null;
    return {
      ok: true,
      action: "open_settings",
      settingsUrl,
      stageUrl,
      config: fsm.config,
      categories: specs.skins.categories,
      availableSkins: Object.keys(specs.skins.skins),
      legacyAliases: specs.skins.legacyAliases,
      cursorModes: specs.skins.cursorModes,
      cursorSkins: specs.skins.cursorSkins,
      actorFxPolicies: specs.skins.actorFxPolicies || specs.choreography.actorFxPolicies,
    };
  }

  if (action === "preview") {
    if (!overlay.isRunning()) {
      await overlay.ensureStarted(fsm.config);
    }
    const ovRes = await overlay.send("preview");
    return { ok: true, action: "preview", renderer: ovRes };
  }

  if (action === "restore_cursor") {
    const ovRes = overlay.isRunning() ? await overlay.send("restore_cursor") : { ok: true, restored: true };
    return { ok: true, action: "restore_cursor", renderer: ovRes };
  }

  if (action === "trigger") {
    if (!overlay.isRunning() && fsm.config.enabled) {
      await overlay.ensureStarted(fsm.config);
    }
    const res = await api.handleCue(args, "mcp");
    return { ok: true, action: "trigger", ...res };
  }

  if (action === "mask_begin") {
    const fsmRes = fsm.beginMask(args.token || null, args.ttlMs || 8000);
    const ovRes = overlay.isRunning()
      ? await overlay.send("mask_begin", { token: fsmRes.token, ttlMs: args.ttlMs || 8000 })
      : { ok: true, acked: true, masked: true, mask_ms: 0 };
    return {
      ok: true,
      action: "mask_begin",
      acked: Boolean(ovRes.acked !== false),
      token: fsmRes.token,
      state: fsmRes.state,
      alpha: fsmRes.alpha,
      mask_ms: ovRes.mask_ms ?? 0,
    };
  }

  if (action === "mask_end") {
    const fsmRes = fsm.endMask(args.token || null);
    const ovRes = overlay.isRunning()
      ? await overlay.send("mask_end", { token: args.token || "" })
      : { ok: true, acked: true, masked: false };
    return { ok: true, action: "mask_end", acked: true, ended: fsmRes.ended, state: fsmRes.state, alpha: fsmRes.alpha, renderer: ovRes };
  }

  if (action === "subscribe_sse") {
    if (!args.sseUrl) throw new Error("subscribe_sse 需要提供 sseUrl");
    return { ok: true, action: "subscribe_sse", ...api.subscribeSse(args.sseUrl) };
  }

  if (action === "unsubscribe_sse") {
    return { ok: true, action: "unsubscribe_sse", ...api.unsubscribeSse() };
  }

  if (action === "status") {
    const ovRes = overlay.isRunning() ? await overlay.send("status").catch(() => null) : null;
    const buildMeta = refreshBuildStaleStatus();
    return {
      ok: true,
      action: "status",
      buildId: buildMeta.buildId,
      diskBuildId: buildMeta.diskBuildId,
      startedAt: buildMeta.startedAt,
      stale: buildMeta.stale,
      state: fsm.state,
      mood: fsm.mood,
      held: fsm.held,
      effectiveAlpha: fsm.effectiveAlpha(),
      overlayRunning: overlay.isRunning(),
      httpControlUrl: api.baseUrl,
      maskAckEndpoint: api.baseUrl ? `${api.baseUrl}/api/capture-mask` : null,
      sseUrl: api.sseUrl,
      config: ovRes?.config || fsm.config,
      availableSkins: Object.keys(specs.skins.skins),
      renderer: ovRes,
    };
  }

  if (action === "probe") {
    const ovRes = overlay.isRunning() ? await overlay.send("status").catch(() => null) : null;
    const buildMeta = refreshBuildStaleStatus();
    return {
      ok: true,
      action: "probe",
      buildId: buildMeta.buildId,
      diskBuildId: buildMeta.diskBuildId,
      startedAt: buildMeta.startedAt,
      stale: buildMeta.stale,
      invariants: specs.fsm.invariants,
      fsm: fsm.probeSnapshot(),
      httpControlUrl: api.baseUrl,
      renderer: ovRes,
    };
  }

  throw new Error(`未知 stage_fx action: ${action}`);
}

function writeMsg(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handleRpc(req) {
  const { id, method, params } = req;
  if (method === "notifications/initialized") return;

  if (method === "initialize") {
    return writeMsg({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "stage-fx", version: "0.2.0" },
      },
    });
  }

  if (method === "tools/list") {
    return writeMsg({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    const args = params?.arguments || {};
    if (toolName !== "stage_fx") {
      return writeMsg({
        jsonrpc: "2.0",
        id,
        result: { isError: true, content: [{ type: "text", text: JSON.stringify({ ok: false, error: `Unknown tool: ${toolName}` }) }] },
      });
    }
    try {
      const data = await handleStageFxTool(args);
      return writeMsg({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] } });
    } catch (err) {
      return writeMsg({
        jsonrpc: "2.0",
        id,
        result: { isError: true, content: [{ type: "text", text: JSON.stringify({ ok: false, error: err?.message || String(err) }) }] },
      });
    }
  }

  if (id !== undefined) {
    writeMsg({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

async function cleanupAndExit(code = 0) {
  clearInterval(idleTimer);
  clearInterval(buildStaleTimer);
  await api.close().catch(() => {});
  // WR-04 / MM-03: NEVER kill the detached standalone :19520 overlay daemon when ephemeral MCP stdio exits!
  overlay.detach();
  process.exit(code);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    handleRpc(req).catch((err) => {
      if (req?.id !== undefined) writeMsg({ jsonrpc: "2.0", id: req.id, error: { code: -32603, message: err?.message || String(err) } });
    });
  } catch {}
});
rl.on("close", () => cleanupAndExit(0));
process.on("SIGINT", () => cleanupAndExit(0));
process.on("SIGTERM", () => cleanupAndExit(0));
