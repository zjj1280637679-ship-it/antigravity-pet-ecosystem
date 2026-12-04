#!/usr/bin/env node
/**
 * Standalone Stdio JSON-RPC 2.0 MCP Server for pet-director.
 * Exposes a single eager tool `pet_director` that orchestrates live-canvas,
 * desktop-pet, and stage-fx strictly via public loopback HTTP/bridge endpoints.
 */
import readline from "node:readline";
import { loadSpecs, readBuildInfo, getBuildInfoMtimeMs } from "../kernel/spec-loader.mjs";
import { DirectorClient, DEFAULT_HTTP_PORT } from "./director-client.mjs";

const specs = loadSpecs();
const port = Number(process.env.PET_DIRECTOR_PORT) || specs.fsm.defaultConfig.httpPort || DEFAULT_HTTP_PORT;
const client = new DirectorClient({ port });

const startedAt = Date.now();
const bootBuildInfo = readBuildInfo();
let lastCheckedMtimeMs = bootBuildInfo.mtimeMs;
let diskBuildId = bootBuildInfo.buildId;

function refreshBuildStaleness() {
  const mtime = getBuildInfoMtimeMs();
  if (mtime !== lastCheckedMtimeMs) {
    lastCheckedMtimeMs = mtime;
    diskBuildId = readBuildInfo().buildId;
  }
  return diskBuildId !== bootBuildInfo.buildId;
}

const staleCheckTimer = setInterval(() => {
  refreshBuildStaleness();
}, 30_000);
if (typeof staleCheckTimer.unref === "function") {
  staleCheckTimer.unref();
}

export const TOOL_SCHEMA = {
  name: "pet_director",
  description:
    "Pet Director 三端编排导演台（独立第四插件、零源耦合、可逆临时租约 persist:false、默认负自由独立选角）：支持状态探针 (status / probe)、打开可视化导演台 (open_console)、更新编排与负自由策略 (set_config: enabled / rosterSyncPolicy / aiControlDesktopPolicy / canvasOpenDesktopPolicy / batonReturnCue)、一键应用场景预设 (apply_preset)、统一 5x22 跨端选角 (cast: scope / classId / variant / persist)、4.5s 非破坏性跨端接力排练 (rehearse_relay)、紧急释放全部临时租约 (release_leases) 以及安全退出守护进程 (stop)。",
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "status",
          "probe",
          "open_console",
          "set_config",
          "apply_preset",
          "cast",
          "rehearse_relay",
          "release_leases",
          "stop"
        ]
      },
      enabled: { type: "boolean" },
      rosterSyncPolicy: { type: "string", enum: specs.fsm.policyEnums.rosterSyncPolicy },
      aiControlDesktopPolicy: { type: "string", enum: specs.fsm.policyEnums.aiControlDesktopPolicy },
      canvasOpenDesktopPolicy: { type: "string", enum: specs.fsm.policyEnums.canvasOpenDesktopPolicy },
      batonReturnCue: { type: "string", enum: specs.fsm.policyEnums.batonReturnCue },
      presetId: { type: "string" },
      scope: { type: "string", enum: ["all", "desktop_stage", "canvas", "desktop", "stage"] },
      classId: { type: "string" },
      variant: { type: "string" },
      persist: { type: "boolean" },
      phase1Ms: { type: "number" },
      phase2Ms: { type: "number" }
    },
    required: ["action"]
  }
};

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

async function handleToolCall(args = {}) {
  const action = String(args.action || "status");

  if (action === "status" || action === "probe") {
    const alive = await client.isAlive();
    const live = alive ? await client.status() : null;
    const stale = refreshBuildStaleness();
    return {
      ok: true,
      action,
      running: alive,
      buildId: bootBuildInfo.buildId,
      startedAt,
      stale,
      consoleUrl: client.consoleUrl,
      invariants: action === "probe" ? specs.fsm.invariants : undefined,
      live
    };
  }

  if (action === "open_console") {
    return client.openConsole();
  }

  if (action === "stop") {
    return client.stop();
  }

  const ensured = await client.ensureDaemon();
  if (!ensured.ok) {
    return ensured;
  }

  if (action === "set_config") {
    const patch = {};
    for (const key of [
      "enabled",
      "rosterSyncPolicy",
      "aiControlDesktopPolicy",
      "canvasOpenDesktopPolicy",
      "batonReturnCue"
    ]) {
      if (args[key] !== undefined) patch[key] = args[key];
    }
    return client.setConfig(patch);
  }

  if (action === "apply_preset") {
    return client.applyPreset(String(args.presetId || ""), args.persist !== false);
  }

  if (action === "cast") {
    return client.cast({
      scope: String(args.scope || "all"),
      classId: String(args.classId || ""),
      variant: args.variant ? String(args.variant) : null,
      persist: args.persist !== false
    });
  }

  if (action === "rehearse_relay") {
    const opts = {};
    if (typeof args.phase1Ms === "number") opts.phase1Ms = args.phase1Ms;
    if (typeof args.phase2Ms === "number") opts.phase2Ms = args.phase2Ms;
    return client.rehearseRelay(opts);
  }

  if (action === "release_leases") {
    return client.releaseLeases();
  }

  return { ok: false, error: `Unknown action: ${action}` };
}

if (process.argv.includes("--dry-run")) {
  console.log(JSON.stringify({ ok: true, serverInfo: { name: "pet-director", version: "1.0.0" }, tools: [TOOL_SCHEMA] }, null, 2));
  process.exit(0);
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
          serverInfo: { name: "pet-director", version: "1.0.0" }
        }
      });
    } else if (req.method === "notifications/initialized") {
      // no-op
    } else if (req.method === "ping") {
      send({ jsonrpc: "2.0", id, result: {} });
    } else if (req.method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: [TOOL_SCHEMA] } });
    } else if (req.method === "tools/call") {
      const out = await handleToolCall(req.params?.arguments || {});
      send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] }
      });
    } else if (id !== undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${req.method}` } });
    }
  } catch (err) {
    if (id !== undefined) {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: err?.message || String(err) }) }]
        }
      });
    }
  }
});
