#!/usr/bin/env node
/**
 * Standalone Stdio MCP Server for antigravity-desktop-pet.
 * Exposes `desktop_pet` tool — 100% decoupled from other plugins.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { PLUGIN_ROOT, loadSpecs } from "../kernel/spec-loader.mjs";
import { DesktopPetFsm } from "../kernel/desktop-pet-fsm.mjs";
import { DesktopPetClient } from "./pet-client.mjs";

const specs = loadSpecs();
const fsm = new DesktopPetFsm(specs);
const explicitPort = process.env.DESKTOP_PET_PORT ? Number(process.env.DESKTOP_PET_PORT) : undefined;
const client = new DesktopPetClient(explicitPort ? { port: explicitPort } : {});

const BUILD_INFO_PATH = path.join(PLUGIN_ROOT, "build-info.json");
const startedAt = Date.now();

function readDiskBuildInfo() {
  try {
    const stat = fs.statSync(BUILD_INFO_PATH);
    const raw = fs.readFileSync(BUILD_INFO_PATH, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    const buildId =
      parsed && typeof parsed.buildId === "string" && parsed.buildId.trim()
        ? parsed.buildId.trim()
        : "dev";
    return { buildId, mtimeMs: stat.mtimeMs };
  } catch {
    return { buildId: "dev", mtimeMs: -1 };
  }
}

const initialBuildInfo = readDiskBuildInfo();
const bootBuildId = initialBuildInfo.buildId;
let lastBuildInfoMtimeMs = initialBuildInfo.mtimeMs;
let latestDiskBuildId = initialBuildInfo.buildId;

function refreshBuildStaleness() {
  try {
    const stat = fs.statSync(BUILD_INFO_PATH);
    if (stat.mtimeMs !== lastBuildInfoMtimeMs) {
      lastBuildInfoMtimeMs = stat.mtimeMs;
      const info = readDiskBuildInfo();
      latestDiskBuildId = info.buildId;
    }
  } catch {
    if (lastBuildInfoMtimeMs !== -1) {
      lastBuildInfoMtimeMs = -1;
      latestDiskBuildId = "dev";
    }
  }
  return {
    buildId: bootBuildId,
    diskBuildId: latestDiskBuildId,
    startedAt,
    stale: latestDiskBuildId !== bootBuildId,
  };
}

// BUILD-ID C3: cheap 30s mtime check without self-termination
const buildCheckTimer = setInterval(refreshBuildStaleness, 30_000);
if (typeof buildCheckTimer.unref === "function") {
  buildCheckTimer.unref();
}

const TOOL_SCHEMA = {
  name: "desktop_pet",
  description:
    "独立桌面宠物控制引擎（100% 独立插件、零跨插件耦合）：支持显示/隐藏/退出 (show/hide/stop)、打开独立可视化选角与设置页 (open_settings)、切换 5 大艺术类 · 22 种活体对象 (set_config: sprite-hero[gemini-neon|blackcat|gemini-classic|warrior] / arthropod[prism|carbon|centipede|walknet|limbo] / glyph-blueprint[whale|braille-cat|blueprint-line] / fantasy-actor[odm|angel|cat|skeleton|gemini-star] / stylized-craft[ink|pixel|poly3d|hologram|origami] / 全部旧别名无缝兼容 / custom Codex 1536x2288 atlas; ambientStyle: aura_orbit / prism_halo / minimal; shadowMode: auto / character_only / stage_pedestal)、触发互动动作 (trigger: wave / jump / work / review / wait / error / reset_position)，以及读取微核心探针 (status / probe)。",
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["show", "hide", "stop", "status", "probe", "set_config", "trigger", "open_settings", "reset_position"],
      },
      character: { type: "string" },
      variant: { type: "string" },
      variants: { type: "object" },
      ambientStyle: { type: "string", enum: ["aura_orbit", "prism_halo", "minimal"] },
      shadowMode: { type: "string", enum: ["auto", "character_only", "stage_pedestal"] },
      bubbleTheme: { type: "string", enum: ["dark", "light"] },
      patrolEnabled: { type: "boolean" },
      thoughtBubble: { type: "boolean" },
      alwaysOnTop: { type: "boolean" },
      excludeFromCapture: { type: "boolean" },
      petScale: { type: "number" },
      opacity: { type: "number" },
      customAtlasPath: { type: "string" },
      persist: { type: "boolean" },
      leaseId: { type: "string" },
      leaseOwner: { type: "string" },
      leaseTtlMs: { type: "number" },
      releaseLease: { type: "boolean" },
      kind: { type: "string", enum: ["wave", "jump", "work", "review", "wait", "error", "idle", "celebrate", "greeting", "notice"] },
      text: { type: "string" },
      toolSummary: { type: "string" },
    },
    required: ["action"],
  },
};

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function getSettingsUrl() {
  return `http://127.0.0.1:${client.getActivePort()}/settings`;
}

async function handleToolCall(args = {}) {
  const action = String(args.action || "status");
  if (action === "probe") {
    const buildMeta = refreshBuildStaleness();
    const alive = await client.isAlive();
    const liveStatus = alive ? await client.status().catch(() => null) : null;
    return {
      ok: true,
      action: "probe",
      ...buildMeta,
      invariants: specs.fsm.invariants,
      settingsUrl: getSettingsUrl(),
      running: alive,
      liveStatus,
      fsm: { state: fsm.state, codexState: fsm.codexState(), config: fsm.config, traces: fsm.traces.slice(-10) },
    };
  }
  if (action === "status") {
    const buildMeta = refreshBuildStaleness();
    const alive = await client.isAlive();
    const live = alive ? await client.status().catch(() => null) : null;
    return { ok: true, ...buildMeta, running: alive, settingsUrl: getSettingsUrl(), live };
  }
  if (action === "show") {
    await client.ensureStarted();
    fsm.dispatch("SHOW");
    const persist = args.persist !== undefined ? Boolean(args.persist) : true;
    const res = await client.setConfig({ visible: true, enabled: true, persist });
    return { ok: true, action: "show", settingsUrl: getSettingsUrl(), live: res };
  }
  if (action === "hide") {
    fsm.dispatch("HIDE");
    const alive = await client.isAlive();
    const persist = args.persist !== undefined ? Boolean(args.persist) : true;
    const res = alive ? await client.setConfig({ visible: false, persist }) : { ok: true };
    return { ok: true, action: "hide", live: res };
  }
  if (action === "stop") {
    fsm.dispatch("HIDE");
    return await client.stop();
  }
  if (action === "open_settings") {
    const res = await client.openSettings();
    return { ok: true, action: "open_settings", settingsUrl: getSettingsUrl(), live: res };
  }
  if (action === "reset_position") {
    const res = await client.resetPosition();
    return { ok: true, action: "reset_position", live: res };
  }
  if (action === "set_config") {
    // CONFIG-PATCH v2 B1/B2: incremental patch ONLY, explicit persist boolean
    const patch = {};
    for (const k of [
      "character", "variant", "variants", "ambientStyle", "shadowMode", "bubbleTheme", "patrolEnabled",
      "thoughtBubble", "alwaysOnTop", "excludeFromCapture",
      "petScale", "opacity", "customAtlasPath",
      "leaseId", "leaseOwner", "leaseTtlMs", "releaseLease",
    ]) {
      if (args[k] !== undefined) patch[k] = args[k];
    }
    patch.persist = args.persist !== undefined ? Boolean(args.persist) : true;
    if (patch.persist) {
      fsm.setConfig(patch);
    }
    const res = await client.setConfig(patch);
    return { ok: true, action: "set_config", settingsUrl: getSettingsUrl(), live: res };
  }
  if (action === "trigger") {
    const kind = String(args.kind || "wave");
    const text = String(args.text || "");
    const res = await client.trigger(kind, text);
    return { ok: true, action: "trigger", kind, live: res };
  }
  return { ok: false, error: `未知 action: ${action}` };
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }
  const id = req.id;
  try {
    if (req.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: req.params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "desktop-pet", version: "3.0.0" },
        },
      });
    } else if (req.method === "notifications/initialized") {
      // no-op
    } else if (req.method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: [TOOL_SCHEMA] } });
    } else if (req.method === "tools/call") {
      const out = await handleToolCall(req.params?.arguments || {});
      send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] },
      });
    } else if (id !== undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${req.method}` } });
    }
  } catch (err) {
    if (id !== undefined) {
      send({
        jsonrpc: "2.0",
        id,
        result: { isError: true, content: [{ type: "text", text: JSON.stringify({ ok: false, error: err?.message || String(err) }) }] },
      });
    }
  }
});
