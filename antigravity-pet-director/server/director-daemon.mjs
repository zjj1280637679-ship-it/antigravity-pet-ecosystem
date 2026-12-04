#!/usr/bin/env node
import http from "node:http";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  loadSpecs,
  readBuildInfo,
  resolveCanonicalCast,
  listPresets,
  getPreset,
  validateConfig
} from "../kernel/spec-loader.mjs";
import { createDirectorFsm, computeSurfaceMask } from "../kernel/director-fsm.mjs";
import { createSurfaceAdapters, expandEnvPath, writeJsonAtomicNoBom } from "./surface-adapters.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, "..");
const CONSOLE_HTML_PATH = join(ROOT_DIR, "ui", "console.html");
const PLUGIN_JSON_PATH = join(ROOT_DIR, "plugin.json");

const MAX_TRACES = 50;
const DEFAULT_LEASE_TTL_MS = 5000;
const LEASE_HEARTBEAT_MS = 2000;
const MAX_REHEARSAL_PHASE_MS = 30000;
const SLOW_RECONCILE_INTERVAL_MS = 5000;
const MAX_SSE_CLIENTS = 16;
const SSE_HEARTBEAT_MS = 15000;
const HANDOFF_PREPARE_TIMEOUT_MS = 160;

function getDefaultDataDir() {
  if (process.platform === "win32" && process.env.APPDATA) {
    return join(process.env.APPDATA, "antigravity-pet-director");
  }
  return join(homedir(), ".config", "antigravity-pet-director");
}

function getDefaultConfigPath() {
  return join(getDefaultDataDir(), "settings.json");
}

function getDefaultRuntimePath() {
  return join(getDefaultDataDir(), "runtime.json");
}

function constantTimeTokenMatch(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || !provided || !expected) {
    return false;
  }
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isAllowedHostHeader(hostHeader, boundPort) {
  if (typeof hostHeader !== "string" || !hostHeader.trim()) return false;
  const h = hostHeader.trim().toLowerCase();
  return (
    h === `127.0.0.1:${boundPort}` ||
    h === `localhost:${boundPort}` ||
    h === `[::1]:${boundPort}`
  );
}

function isAllowedSameOrigin(origin, boundPort) {
  if (typeof origin !== "string" || !origin.trim()) return false;
  const o = origin.trim().toLowerCase();
  return (
    o === `http://127.0.0.1:${boundPort}` ||
    o === `http://localhost:${boundPort}` ||
    o === `http://[::1]:${boundPort}`
  );
}

function buildCorsHeaders(origin, boundPort) {
  if (isAllowedSameOrigin(origin, boundPort)) {
    return {
      "Access-Control-Allow-Origin": origin.trim(),
      "Vary": "Origin"
    };
  }
  return {};
}

function readJsonNoBomSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    const raw = readFileSync(filePath);
    const text = (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf)
      ? raw.subarray(3).toString("utf8")
      : raw.toString("utf8");
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Read settings JSON and atomically back up corrupted files to `settings.corrupt-<ts>.json`
 * before falling back to defaults (#114 item 4 / C7).
 */
function readJsonNoBomWithBackup(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath);
    const text = (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf)
      ? raw.subarray(3).toString("utf8")
      : raw.toString("utf8");
    return JSON.parse(text);
  } catch {
    try {
      const dir = dirname(filePath);
      const base = filePath.slice(dir.length + 1);
      const stem = base.endsWith(".json") ? base.slice(0, -5) : base;
      const backupPath = join(dir, `${stem}.corrupt-${Date.now()}.json`);
      renameSync(filePath, backupPath);
    } catch {
      // ignore backup rename errors on read-only filesystem
    }
    return null;
  }
}

function parseCliArgs(argv) {
  const opts = {
    httpPort: null,
    configPath: null,
    runtimePath: null,
    desktopUrl: null,
    stageUrl: null,
    canvasBridgePath: null,
    canvasDataDir: null,
    rehearsalPhase1Ms: 3000,
    rehearsalPhase2Ms: 1500
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--http-port" && next) {
      opts.httpPort = Number(next);
      i += 1;
    } else if (arg === "--config-path" && next) {
      opts.configPath = next;
      i += 1;
    } else if (arg === "--runtime-path" && next) {
      opts.runtimePath = next;
      i += 1;
    } else if (arg === "--desktop-url" && next) {
      opts.desktopUrl = next;
      i += 1;
    } else if (arg === "--stage-url" && next) {
      opts.stageUrl = next;
      i += 1;
    } else if (arg === "--canvas-bridge-path" && next) {
      opts.canvasBridgePath = next;
      i += 1;
    } else if (arg === "--canvas-data-dir" && next) {
      opts.canvasDataDir = next;
      i += 1;
    } else if (arg === "--rehearsal-phase1-ms" && next) {
      opts.rehearsalPhase1Ms = Math.max(100, Number(next) || 3000);
      i += 1;
    } else if (arg === "--rehearsal-phase2-ms" && next) {
      opts.rehearsalPhase2Ms = Math.max(100, Number(next) || 1500);
      i += 1;
    }
  }
  return opts;
}

export function computeSuppressMirrorWindowMs(config) {
  const pollIntervalMs = Number(config?.pollIntervalMs || 600);
  return Math.max(2500, pollIntervalMs * 2 + 500);
}

function normalizeLeaseSnapshot(leases) {
  const out = {};
  for (const surf of ["desktop", "stage", "canvas"]) {
    const entry = leases && leases[surf];
    if (entry && (entry.active || entry.releasePending)) {
      out[surf] = entry;
    } else {
      out[surf] = { active: false, releasePending: false, surface: surf };
    }
  }
  return out;
}

function buildCatalogPayload(specs) {
  const classes = specs.presets.artClasses.map((cls) => ({
    id: cls.id,
    label: cls.label,
    objects: [...cls.objects],
    stageOnly: false
  }));
  const objects = [];
  for (const cls of specs.presets.artClasses) {
    for (const variant of cls.objects) {
      objects.push({
        classId: cls.id,
        variant,
        label: variant,
        stageOnly: false
      });
    }
  }
  for (const stObj of specs.presets.stageOnlyObjects || []) {
    classes.push({
      id: stObj.classId,
      label: stObj.label,
      objects: [stObj.variant],
      stageOnly: true
    });
    objects.push({
      classId: stObj.classId,
      variant: stObj.variant,
      label: stObj.label,
      stageOnly: true
    });
  }
  const aliases = Object.entries(specs.presets.legacyAliases || {}).map(([alias, target]) => ({
    alias,
    classId: target.classId,
    defaultVariant: target.defaultVariant
  }));
  return {
    ok: true,
    classes,
    objects,
    aliases,
    legacyAliases: specs.presets.legacyAliases,
    presets: listPresets(specs),
    policies: specs.fsm.policyEnums
  };
}

function readBodyJson(req, maxBytes = 256 * 1024) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        rejectPromise(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolvePromise({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolvePromise(text ? JSON.parse(text) : {});
      } catch (err) {
        rejectPromise(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on("error", rejectPromise);
  });
}

function sendJson(res, statusCode, payload, origin = null, boundPort = 0) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(boundPort ? buildCorsHeaders(origin, boundPort) : {})
  });
  res.end(body);
}

async function probeExistingServiceOnPort(port, timeoutMs = 700) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      method: "GET",
      signal: controller.signal
    });
    if (!res.ok) return { isPetDirector: false, data: null };
    const data = await res.json().catch(() => null);
    const isPetDirector = Boolean(
      data && data.ok === true && (data.service === "pet-director" || data.plugin === "pet-director")
    );
    return { isPetDirector, data };
  } catch {
    return { isPetDirector: false, data: null };
  } finally {
    clearTimeout(timer);
  }
}

export function createDirectorDaemon(options = {}) {
  const specs = loadSpecs();
  const pluginMeta = readJsonNoBomSafe(PLUGIN_JSON_PATH) || { version: "1.0.0" };
  const version = pluginMeta.version || "1.0.0";
  const buildInfo = readBuildInfo(ROOT_DIR);
  const startedAt = Date.now();

  const configPath = options.configPath || getDefaultConfigPath();
  const runtimePath = options.runtimePath || (options.configPath ? join(dirname(options.configPath), "runtime.json") : getDefaultRuntimePath());
  const sessionToken = typeof options.token === "string" && options.token.trim()
    ? options.token.trim()
    : randomBytes(32).toString("hex");
  const savedCfg = readJsonNoBomWithBackup(configPath) || {};
  const { config: initialConfig } = validateConfig(savedCfg, specs);
  const configuredPort = options.httpPort !== undefined && options.httpPort !== null
    ? Number(options.httpPort)
    : Number(process.env.PET_DIRECTOR_PORT || initialConfig.httpPort || 19540);
  let port = Number.isInteger(configuredPort) && configuredPort >= 0 ? configuredPort : 19540;
  initialConfig.httpPort = port > 0 ? port : 19540;

  const leaseTtlMs =
    typeof options.leaseTtlMs === "number" && options.leaseTtlMs > 0
      ? options.leaseTtlMs
      : DEFAULT_LEASE_TTL_MS;
  const leaseHeartbeatMs =
    typeof options.leaseHeartbeatMs === "number" && options.leaseHeartbeatMs > 0
      ? options.leaseHeartbeatMs
      : LEASE_HEARTBEAT_MS;

  const fsm = createDirectorFsm(specs, initialConfig, {
    twoPhaseRelease: true,
    focusHysteresis: options.focusHysteresis ?? true,
    defaultLeaseTtlMs: leaseTtlMs,
    bootId: options.bootId || randomUUID(),
    exitHoldMs: options.exitHoldMs,
    minDwellMs: options.minDwellMs,
    manualOverrideQuietReleaseMs: options.manualOverrideQuietReleaseMs,
    manualOverrideMaxMs: options.manualOverrideMaxMs
  });
  const adapters = createSurfaceAdapters(specs.endpoints, {
    desktopUrl: options.desktopUrl,
    stageUrl: options.stageUrl,
    desktopRuntimePath: options.desktopRuntimePath,
    stageRuntimePath: options.stageRuntimePath,
    canvasBridgePath: options.canvasBridgePath,
    canvasDataDir: options.canvasDataDir
  });

  const traces = [];
  let lastSurfaces = {
    canvas: { ok: false, online: false, open: false, classId: "", variant: "", visible: false, opacity: 0 },
    desktop: { ok: false, online: false, classId: "", variant: "", visible: null, opacity: null },
    stage: { ok: false, online: false, classId: "", variant: "", visible: null, opacity: null, aiControlActive: false }
  };
  const lastObservedCast = {
    canvas: null,
    desktop: null,
    stage: null
  };
  const offlineHysteresisPolls = Math.max(1, Number(options.offlineHysteresisPolls ?? 2));
  const effectiveOnline = { canvas: false, desktop: false, stage: false };
  const offlineStreaks = { canvas: 0, desktop: 0, stage: 0 };
  let suppressMirrorUntilMs = 0;

  let pollTimer = null;
  let tickTimer = null;
  let sseHeartbeatTimer = null;
  let sseDebouncedPollTimer = null;
  const sseClients = new Set();
  let sseSeq = 0;
  const upstreamSseEnabled = options.disableUpstreamSse !== true;
  let pollingInFlight = false;
  let maintenanceInFlight = false;
  let presetInFlight = false;
  let rehearsalInFlight = false;
  let rehearsalRunId = 0;
  let rehearsalPhase = 0; // 0=none, 1=STAGE_CHASING_RELAY, 2=RELAY_CELEBRATION
  let rehearsalTimer1 = null;
  let rehearsalTimer2 = null;
  let shuttingDown = false;
  let server = null;

  function pushTrace({ prevState, nextState, event, decision, effects = [], summary = "" }) {
    const entry = {
      ts: new Date().toISOString(),
      prevState,
      nextState,
      event,
      decision,
      leaseAction: summary || decision,
      effects: effects.map((e) => ({ type: e.type, surface: e.surface, reason: e.reason, cue: e.cue }))
    };
    traces.push(entry);
    if (traces.length > MAX_TRACES) {
      traces.splice(0, traces.length - MAX_TRACES);
    }
  }

  function persistConfig(cfg) {
    try {
      writeJsonAtomicNoBom(configPath, cfg);
    } catch {
      // non-fatal if filesystem is read-only
    }
  }

  function writeRuntimeFile() {
    try {
      writeJsonAtomicNoBom(runtimePath, {
        pid: process.pid,
        port,
        token: sessionToken,
        startedAt: Date.now()
      });
    } catch {
      // non-fatal if filesystem is read-only
    }
  }

  function removeRuntimeFile() {
    try {
      if (!existsSync(runtimePath)) return;
      const current = readJsonNoBomSafe(runtimePath);
      if (!current || current.pid === process.pid) {
        unlinkSync(runtimePath);
      }
    } catch {
      // ignore cleanup errors
    }
  }

  async function launchOfflinePillars(reqBody = {}) {
    const allowed = ["desktop", "stage"];
    const requested = Array.isArray(reqBody?.pillars) && reqBody.pillars.length > 0
      ? reqBody.pillars.filter((p) => allowed.includes(String(p)))
      : allowed;
    const waitMs = Math.min(10000, Math.max(200, Number(reqBody?.waitMs) || 4000));
    const results = {};

    await Promise.all(
      requested.map(async (pillar) => {
        const before = await adapters[pillar].poll();
        if (before && before.online) {
          results[pillar] = { ok: true, alreadyOnline: true, launched: false, online: true };
          return;
        }

        const specLaunch = options.pillarLaunchSpecs?.[pillar] || specs.endpoints?.surfaces?.[pillar]?.launch;
        const exePath = expandEnvPath(specLaunch?.executable || "");
        const args = Array.isArray(specLaunch?.args) ? specLaunch.args.map((a) => expandEnvPath(String(a))) : [];

        if (!exePath || !existsSync(exePath)) {
          results[pillar] = {
            ok: false,
            alreadyOnline: false,
            launched: false,
            online: false,
            error: "executable_not_found",
            executable: exePath
          };
          return;
        }

        let pid = null;
        try {
          const child = spawn(exePath, args, {
            detached: true,
            stdio: "ignore",
            windowsHide: true
          });
          pid = child.pid ?? null;
          child.unref();
        } catch (err) {
          results[pillar] = {
            ok: false,
            alreadyOnline: false,
            launched: false,
            online: false,
            error: err?.message || String(err)
          };
          return;
        }

        let online = false;
        const deadline = Date.now() + waitMs;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 250));
          const probe = await adapters[pillar].poll();
          if (probe && probe.online) {
            online = true;
            break;
          }
        }

        results[pillar] = {
          ok: online,
          alreadyOnline: false,
          launched: true,
          online,
          pid
        };
      })
    );

    await pollOnce().catch(() => {});
    const allOk = Object.keys(results).length > 0 && Object.values(results).every((r) => r.ok);
    const snap = fsm.getState();
    pushTrace({
      prevState: snap.state,
      nextState: snap.state,
      event: "launch_pillars",
      decision: Object.entries(results)
        .map(([k, v]) => `${k}:${v.alreadyOnline ? "online" : (v.online ? "launched" : "offline")}`)
        .join(",")
    });
    return {
      ok: allOk,
      pillars: results,
      surfaces: lastSurfaces
    };
  }

  function setMirrorSuppressWindow(cfg = fsm.getState().config) {
    suppressMirrorUntilMs = Date.now() + computeSuppressMirrorWindowMs(cfg);
  }

  function getReconcileIntervalMs() {
    const cfgPoll = Math.max(150, fsm.getState().config.pollIntervalMs || 600);
    if (typeof options.reconcileIntervalMs === "number" && options.reconcileIntervalMs >= 150) {
      return options.reconcileIntervalMs;
    }
    return upstreamSseEnabled ? Math.max(SLOW_RECONCILE_INTERVAL_MS, cfgPoll) : cfgPoll;
  }

  function broadcastSseDelta(reason = "state_change") {
    if (sseClients.size === 0 || shuttingDown) return;
    sseSeq += 1;
    const payload = buildStatusPayload();
    const frame = `id: ${fsm.bootId}:${sseSeq}\nevent: state_delta\ndata: ${JSON.stringify({ reason, ...payload })}\n\n`;
    for (const res of [...sseClients]) {
      try {
        if (res.destroyed || res.writableEnded || res.writableLength > 64 * 1024) {
          sseClients.delete(res);
          try { res.end(); } catch {}
          continue;
        }
        res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function startSseHeartbeat() {
    if (sseHeartbeatTimer) {
      clearInterval(sseHeartbeatTimer);
      sseHeartbeatTimer = null;
    }
    if (shuttingDown || !server) return;
    sseHeartbeatTimer = setInterval(() => {
      for (const res of [...sseClients]) {
        try {
          if (res.destroyed || res.writableEnded) {
            sseClients.delete(res);
            continue;
          }
          res.write(": heartbeat\n\n");
        } catch {
          sseClients.delete(res);
        }
      }
    }, SSE_HEARTBEAT_MS);
    if (typeof sseHeartbeatTimer.unref === "function") {
      sseHeartbeatTimer.unref();
    }
  }

  function scheduleDebouncedPoll() {
    if (shuttingDown || sseDebouncedPollTimer) return;
    sseDebouncedPollTimer = setTimeout(() => {
      sseDebouncedPollTimer = null;
      pollOnce().catch(() => {});
    }, 35);
    if (typeof sseDebouncedPollTimer.unref === "function") {
      sseDebouncedPollTimer.unref();
    }
  }

  function startUpstreamSse() {
    if (!upstreamSseEnabled || shuttingDown) return;
    const onUpstreamEvent = () => {
      scheduleDebouncedPoll();
    };
    adapters.canvas.startSse(onUpstreamEvent);
    adapters.desktop.startSse(onUpstreamEvent);
    adapters.stage.startSse(onUpstreamEvent);
  }

  function stopUpstreamSse() {
    if (sseDebouncedPollTimer) {
      clearTimeout(sseDebouncedPollTimer);
      sseDebouncedPollTimer = null;
    }
    adapters.canvas.stopSse();
    adapters.desktop.stopSse();
    adapters.stage.stopSse();
  }

  function restartPollTimer() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (shuttingDown || !server) return;
    const intervalMs = getReconcileIntervalMs();
    pollTimer = setInterval(() => {
      pollOnce().catch(() => {});
    }, intervalMs);
    if (typeof pollTimer.unref === "function") {
      pollTimer.unref();
    }
  }

  function startTickTimer() {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (shuttingDown || !server) return;
    const tickIntervalMs = Math.min(1000, Math.max(150, Math.floor(leaseHeartbeatMs / 2)));
    tickTimer = setInterval(() => {
      runLeaseMaintenance(Date.now()).catch(() => {});
    }, tickIntervalMs);
    if (typeof tickTimer.unref === "function") {
      tickTimer.unref();
    }
  }

  function extractDesktopAnchor(polledDesktop) {
    if (!polledDesktop) return { x: 0, y: 0, facing: 1 };
    const a = polledDesktop.anchor;
    if (a && typeof a.x === "number" && typeof a.y === "number") {
      return { x: a.x, y: a.y, facing: typeof a.facing === "number" ? a.facing : 1 };
    }
    const st = polledDesktop.status;
    if (st && typeof st.x === "number" && typeof st.y === "number") {
      return { x: st.x, y: st.y, facing: typeof st.facing === "number" ? st.facing : 1 };
    }
    return { x: 0, y: 0, facing: 1 };
  }

  async function prepareStageHandoff(polledDesktop, { durationMs = 3000, enterFx = "arc_leap" } = {}) {
    const fromAnchor = extractDesktopAnchor(polledDesktop);
    const returnAnchor = { x: fromAnchor.x, y: fromAnchor.y };
    const handoffId = `ho-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    const prepRes = await adapters.stage.handoffPrepare(
      {
        handoffId,
        fence: fsm.nextFence(),
        fromAnchor,
        returnAnchor,
        durationMs,
        enterFx
      },
      { timeoutMs: HANDOFF_PREPARE_TIMEOUT_MS }
    );
    const prepared = Boolean(prepRes && prepRes.ok && prepRes.status?.ready !== false);
    return {
      prepared,
      handoffId,
      fromAnchor,
      returnAnchor,
      // Porter-Duff no-dip overlap: 40ms overlap when stage-fx is ready, else immediate graceful soft fade
      transition: prepared
        ? { fx: "soft_fade", delayMs: 40, fadeMs: 80 }
        : { fx: "soft_fade", delayMs: 0, fadeMs: 80 }
    };
  }

  function attachDesktopHideTransition(effects, transition) {
    if (!Array.isArray(effects) || !transition) return effects;
    return effects.map((ef) => {
      if (ef.type === "surface_patch" && ef.surface === "desktop" && !ef.isRestore && ef.patch?.visible === false) {
        return {
          ...ef,
          patch: { ...ef.patch, transition }
        };
      }
      return ef;
    });
  }

  /**
   * Execute FSM effects in parallel across independent surfaces while preserving
   * strict sequential ordering within each surface:
   * - SC-01: Restore patches ONLY commit ledger deletion when HTTP res.ok === true (or 409 stale_fence_token).
   * - SC-02: Baton return desktop_trigger ONLY fires AFTER restore res.ok === true.
   * - DIR-REDLINE-03: Every surface_patch forces persist: false.
   * - v3-A2: 409 stale_fence_token is safely ignored without retrying/overwriting.
   */
  async function executeEffects(effects) {
    if (!Array.isArray(effects) || effects.length === 0) return [];

    const bySurface = new Map();
    for (const ef of effects) {
      const key = ef.surface || "__other__";
      if (!bySurface.has(key)) bySurface.set(key, []);
      bySurface.get(key).push(ef);
    }

    const perSurfaceResults = await Promise.all(
      [...bySurface.entries()].map(async ([surface, list]) => {
        const localResults = [];
        let restoreAcked = null; // null = no restore in batch, true = acked, false = failed

        for (const ef of list) {
          if (ef.type === "surface_patch") {
            const ephemeralPatch = { ...ef.patch, persist: false };
            let r = { ok: false, error: "unsupported_surface" };
            if (surface === "desktop") {
              r = await adapters.desktop.applyPatch(ephemeralPatch);
            } else if (surface === "stage") {
              r = await adapters.stage.applyPatch(ephemeralPatch);
            }
            const isStaleFence = Boolean(
              r && r.httpStatus === 409 && (r.error === "stale_fence_token" || r.status?.error === "stale_fence_token")
            );
            if (isStaleFence) {
              if (ef.isRestore) {
                fsm.ackLeaseRelease(surface, ef.leaseId ?? null);
                restoreAcked = false;
              }
              localResults.push({ effect: ef, result: { ...r, ignoredStaleFence: true } });
              continue;
            }
            if (ef.isRestore) {
              if (r && r.ok === true) {
                fsm.ackLeaseRelease(surface, ef.leaseId ?? null);
                restoreAcked = true;
              } else {
                restoreAcked = false;
              }
            }
            localResults.push({ effect: ef, result: r });
          } else if (ef.type === "desktop_trigger" && surface === "desktop") {
            // SC-02: Restore-Before-Wave — skip trigger if restore did NOT get HTTP 200 ACK
            if (ef.requiresRestoreAck && restoreAcked !== true) {
              localResults.push({
                effect: ef,
                result: { ok: false, skipped: true, reason: "restore_not_acked" }
              });
              continue;
            }
            // #109 v3-B3: Always send localized Chinese short text + celebrate/greeting kind (NEVER raw "baton_return_celebration")
            const triggerKind = ef.triggerKind || "celebrate";
            const triggerText = ef.text || "交棒回来啦";
            const r = await adapters.desktop.trigger(triggerKind, triggerText, {
              preserveVisibility: true
            });
            localResults.push({ effect: ef, result: r });
          }
        }
        return localResults;
      })
    );

    return perSurfaceResults.flat();
  }

  async function runLeaseMaintenance(nowMs = Date.now()) {
    if (maintenanceInFlight || shuttingDown) return;
    maintenanceInFlight = true;
    try {
      // 1. Retry any releasePending leases until HTTP 200 ACK commits them (SC-01)
      const pendingEffects = fsm.getPendingReleaseEffects();
      if (pendingEffects.length > 0) {
        await executeEffects(pendingEffects);
      }

      // 2. Renew active leases via TTL heartbeat (~every 2000ms)
      const heartbeatEffects = fsm.getLeaseHeartbeatEffects(nowMs, leaseHeartbeatMs, leaseTtlMs);
      if (heartbeatEffects.length > 0) {
        await executeEffects(heartbeatEffects);
      }

      // 3. Dispatch tick into FSM so findExpiredLeases() and celebrationUntilMs stay live
      const tickRes = fsm.step({ type: "tick" }, nowMs);
      if (tickRes.effects.length > 0) {
        await executeEffects(tickRes.effects);
      }
      if (tickRes.prevState !== tickRes.state || tickRes.effects.length > 0) {
        pushTrace({
          prevState: tickRes.prevState,
          nextState: tickRes.state,
          event: "tick",
          decision: tickRes.decision,
          effects: tickRes.effects
        });
      }
    } finally {
      maintenanceInFlight = false;
    }
  }

  async function castSurfaces(scope, classId, variant, persist = true) {
    const resolved = resolveCanonicalCast(classId, variant, specs);
    if (!resolved) {
      return { ok: false, error: `Unknown class/alias '${classId}'` };
    }
    if (resolved.validInClass === false) {
      return {
        ok: false,
        error: "invalid_variant_for_class",
        classId: resolved.classId,
        variant: resolved.variant
      };
    }
    const scopeMap = {
      all: ["canvas", "desktop", "stage"],
      desktop_stage: ["desktop", "stage"],
      canvas: ["canvas"],
      desktop: ["desktop"],
      stage: ["stage"]
    };
    const targets = scopeMap[scope];
    if (!targets) {
      return { ok: false, error: `Invalid scope '${scope}'` };
    }

    setMirrorSuppressWindow(fsm.getState().config);
    const results = {};
    await Promise.all(targets.map(async (surf) => {
      if (resolved.stageOnly && surf !== "stage") {
        results[surf] = { ok: true, skipped: true, reason: "stage_only_object" };
        return;
      }
      if (surf === "canvas") {
        results.canvas = await adapters.canvas.cast(resolved.classId, resolved.variant);
      } else if (surf === "desktop") {
        results.desktop = await adapters.desktop.cast(resolved.classId, resolved.variant, { persist });
      } else if (surf === "stage") {
        results.stage = await adapters.stage.cast(resolved.classId, resolved.variant, { persist });
      }
    }));

    const attempted = Object.values(results).filter((r) => r && !r.skipped);
    const succeeded = attempted.filter((r) => r.ok === true);
    if (attempted.length > 0 && succeeded.length === 0) {
      return { ok: false, error: "all_targets_failed", scope, resolved, results };
    }

    return { ok: true, scope, resolved, results };
  }

  function resolveThemeOnlyVariant(polled, target, classId, fallbackVariant) {
    const cls = specs.presets.artClasses.find((c) => c.id === classId);
    const targetPoll = polled[target];
    const remembered =
      targetPoll?.status?.config?.variants?.[classId] ||
      targetPoll?.status?.variants?.[classId] ||
      targetPoll?.status?.prefs?.variants?.[classId] ||
      targetPoll?.status?.offlinePrefs?.variants?.[classId] ||
      null;
    if (remembered && cls && cls.objects.includes(remembered)) {
      return remembered;
    }
    if (targetPoll?.classId === classId && targetPoll?.variant && cls && cls.objects.includes(targetPoll.variant)) {
      return targetPoll.variant;
    }
    if (cls && Array.isArray(cls.objects) && cls.objects.length > 0) {
      return cls.objects[0];
    }
    return fallbackVariant;
  }

  async function handleRosterSyncMirroring(polled, cfg) {
    const policy = cfg.rosterSyncPolicy;
    if (!cfg.enabled || policy === "independent") {
      for (const s of ["canvas", "desktop", "stage"]) {
        if (polled[s].online && polled[s].classId) {
          lastObservedCast[s] = `${polled[s].classId}/${polled[s].variant}`;
        }
      }
      return;
    }

    const now = Date.now();
    let changedSurface = null;
    for (const s of ["canvas", "desktop", "stage"]) {
      if (!polled[s].online || !polled[s].classId) continue;
      const sig = `${polled[s].classId}/${polled[s].variant}`;
      if (lastObservedCast[s] && lastObservedCast[s] !== sig && now >= suppressMirrorUntilMs) {
        changedSurface = s;
      }
      lastObservedCast[s] = sig;
    }

    if (!changedSurface) return;
    const src = polled[changedSurface];
    const resolved = resolveCanonicalCast(src.classId, src.variant, specs);
    if (!resolved || resolved.stageOnly || !resolved.validInClass) return;

    let targets = [];
    if (policy === "mirror_all" || policy === "theme_only") {
      targets = ["canvas", "desktop", "stage"].filter((s) => s !== changedSurface);
    } else if (policy === "desktop_stage_pair") {
      if (changedSurface === "desktop") targets = ["stage"];
      else if (changedSurface === "stage") targets = ["desktop"];
    }

    if (targets.length === 0) return;
    setMirrorSuppressWindow(cfg);

    // Parallelize mirror fan-out AND ONLY commit lastObservedCast[target] on res.ok === true (SC-03)
    const mirrorResults = await Promise.allSettled(
      targets.map(async (target) => {
        const targetVariant =
          policy === "theme_only"
            ? resolveThemeOnlyVariant(polled, target, resolved.classId, resolved.variant)
            : resolved.variant;

        let res = { ok: false, skipped: true };
        if (target === "canvas") {
          res = await adapters.canvas.cast(resolved.classId, targetVariant);
        } else if (target === "desktop" && polled.desktop.online) {
          res = await adapters.desktop.cast(resolved.classId, targetVariant, { persist: true });
        } else if (target === "stage" && polled.stage.online) {
          res = await adapters.stage.cast(resolved.classId, targetVariant, { persist: true });
        }

        if (res && res.ok === true) {
          lastObservedCast[target] = `${resolved.classId}/${targetVariant}`;
        }
        return { target, targetVariant, ok: Boolean(res && res.ok === true) };
      })
    );

    const syncedSummary = mirrorResults
      .map((r) => (r.status === "fulfilled" && r.value.ok ? `${r.value.target}(${resolved.classId}/${r.value.targetVariant})` : null))
      .filter(Boolean)
      .join(",");

    const snap = fsm.getState();
    pushTrace({
      prevState: snap.state,
      nextState: snap.state,
      event: `roster_sync:${changedSurface}`,
      decision: `${policy}->${syncedSummary || "none"}`
    });
  }

  function extractDesktopPreLeaseSnapshot(polledDesktop) {
    if (!polledDesktop || !polledDesktop.online) return null;
    const vis = typeof polledDesktop.durableVisible === "boolean"
      ? polledDesktop.durableVisible
      : (typeof polledDesktop.visible === "boolean" ? polledDesktop.visible : true);
    const op = typeof polledDesktop.durableOpacity === "number"
      ? polledDesktop.durableOpacity
      : (typeof polledDesktop.opacity === "number" ? polledDesktop.opacity : 1);
    return { visible: vis, opacity: op };
  }

  function applyOfflineHysteresis(polled) {
    for (const s of ["canvas", "desktop", "stage"]) {
      if (polled[s]?.online) {
        offlineStreaks[s] = 0;
        effectiveOnline[s] = true;
      } else if (effectiveOnline[s]) {
        offlineStreaks[s] += 1;
        if (offlineStreaks[s] >= offlineHysteresisPolls) {
          effectiveOnline[s] = false;
        }
      } else {
        effectiveOnline[s] = false;
      }
    }
    return computeSurfaceMask(effectiveOnline);
  }

  async function pollOnce() {
    if (pollingInFlight || shuttingDown) return lastSurfaces;
    pollingInFlight = true;
    try {
      const nowMs = Date.now();
      const polled = await adapters.pollAll();
      lastSurfaces = polled;
      const mask = applyOfflineHysteresis(polled);
      const aiActive = rehearsalPhase === 1 ? true : (rehearsalPhase === 2 ? false : Boolean(polled.stage.aiControlActive));
      const desktopSnapshot = extractDesktopPreLeaseSnapshot(polled.desktop);

      const stepRes = fsm.step(
        {
          type: "surface_poll",
          surfaceMask: mask,
          canvasOpen: Boolean(polled.canvas.online && polled.canvas.open),
          aiControlActive: aiActive,
          desktopState: desktopSnapshot
        },
        nowMs
      );

      if (stepRes.effects.length > 0) {
        let effectsToRun = stepRes.effects;
        const enteringRelayWithHide =
          stepRes.prevState !== "STAGE_CHASING_RELAY" &&
          stepRes.state === "STAGE_CHASING_RELAY" &&
          polled.stage.online &&
          effectsToRun.some((e) => e.type === "surface_patch" && e.surface === "desktop" && !e.isRestore && e.patch?.visible === false);
        if (enteringRelayWithHide) {
          const handoff = await prepareStageHandoff(polled.desktop, { durationMs: leaseTtlMs });
          effectsToRun = attachDesktopHideTransition(effectsToRun, handoff.transition);
        }
        await executeEffects(effectsToRun);
      }
      if (stepRes.prevState !== stepRes.state || stepRes.effects.length > 0) {
        pushTrace({
          prevState: stepRes.prevState,
          nextState: stepRes.state,
          event: "surface_poll",
          decision: stepRes.decision,
          effects: stepRes.effects
        });
        broadcastSseDelta("surface_poll");
      }

      // Retry any un-ACKed pending releases + heartbeat renewal + tick TTL check
      await runLeaseMaintenance(Date.now());

      await handleRosterSyncMirroring(polled, fsm.getState().config);
      return polled;
    } finally {
      pollingInFlight = false;
    }
  }

  function clearRehearsalTimers() {
    rehearsalRunId += 1;
    if (rehearsalTimer1) {
      clearTimeout(rehearsalTimer1);
      rehearsalTimer1 = null;
    }
    if (rehearsalTimer2) {
      clearTimeout(rehearsalTimer2);
      rehearsalTimer2 = null;
    }
    rehearsalPhase = 0;
    rehearsalInFlight = false;
  }

  async function releaseAllLeasesNow(reason = "manual_release", opts = {}) {
    clearRehearsalTimers();
    const now = Date.now();
    const active = opts?.active !== false;
    const locked = Boolean(opts?.locked);
    const desktopSnapshot = extractDesktopPreLeaseSnapshot(lastSurfaces.desktop);
    // Fix A-01 + #109 v3-A: Keep MANUAL_OVERRIDE active (bounded auto-release after 5s quiet / 15s max,
    // or explicitly locked when locked:true) so steady-state policies do NOT immediately re-acquire 1ms later.
    const s1 = fsm.step(
      { type: "manual_override", active, locked, reason, aiControlActive: false, desktopState: desktopSnapshot },
      now
    );
    if (s1.effects.length > 0) {
      await executeEffects(s1.effects);
    }
    // Also flush any previously pending releases
    const remainingPending = fsm.getPendingReleaseEffects();
    if (remainingPending.length > 0) {
      await executeEffects(remainingPending);
    }
    pushTrace({
      prevState: s1.prevState,
      nextState: s1.state,
      event: active ? "release_leases" : "manual_override_unlock",
      decision: locked ? `${reason}:locked` : reason,
      effects: s1.effects
    });
    broadcastSseDelta("release_leases");
    return {
      ok: true,
      fsmState: s1.state,
      manualOverrideLocked: fsm.getState().manualOverrideLocked,
      releasedEffects: s1.effects.length,
      leases: normalizeLeaseSnapshot(fsm.getState().leases)
    };
  }

  async function startRehearseRelay(reqBody = {}) {
    // SC-04: Concurrency mutex guard prevents overlapping rehearsals & timer zombies
    if (rehearsalInFlight || rehearsalPhase > 0) {
      return {
        ok: false,
        busy: true,
        error: "rehearsal_already_in_progress",
        fsmState: fsm.getState().state
      };
    }

    rehearsalInFlight = true;
    const myRunId = ++rehearsalRunId;
    const phase1Ms = Math.min(MAX_REHEARSAL_PHASE_MS, Math.max(100, Number(reqBody.phase1Ms) || options.rehearsalPhase1Ms || 3000));
    const phase2Ms = Math.min(MAX_REHEARSAL_PHASE_MS, Math.max(100, Number(reqBody.phase2Ms) || options.rehearsalPhase2Ms || 1500));
    const durationMs = phase1Ms + phase2Ms;

    try {
      // Fresh snapshot of surfaces before acquiring lease
      const polled = await adapters.pollAll();
      if (shuttingDown || rehearsalRunId !== myRunId) {
        rehearsalInFlight = false;
        return { ok: false, error: "rehearsal_cancelled", fsmState: fsm.getState().state };
      }

      lastSurfaces = polled;
      const mask = applyOfflineHysteresis(polled);
      const desktopSnapshot = extractDesktopPreLeaseSnapshot(polled.desktop) || { visible: true, opacity: 1 };

      // Explicit user-triggered rehearsal exits MANUAL_OVERRIDE so rehearsal can proceed;
      // preserve exitStep.effects so leases acquired during evaluateSteadyState are never dropped.
      let exitEffects = [];
      if (fsm.getState().state === "MANUAL_OVERRIDE") {
        const exitStep = fsm.step(
          { type: "manual_override_end", surfaceMask: mask, desktopState: desktopSnapshot },
          Date.now()
        );
        exitEffects = exitStep.effects || [];
      }

      rehearsalPhase = 1;
      const step1 = fsm.step(
        {
          type: "ai_control_active",
          surfaceMask: mask,
          desktopState: desktopSnapshot
        },
        Date.now()
      );
      const combinedStartEffects = [...exitEffects, ...step1.effects];
      let handoff = null;
      if (polled.stage.online) {
        handoff = await prepareStageHandoff(polled.desktop, {
          durationMs: phase1Ms,
          enterFx: typeof reqBody.enterFx === "string" && reqBody.enterFx.trim() ? reqBody.enterFx.trim() : "arc_leap"
        });
      }

      if (shuttingDown || rehearsalRunId !== myRunId) {
        rehearsalInFlight = false;
        return { ok: false, error: "rehearsal_cancelled", fsmState: fsm.getState().state };
      }

      if (polled.stage.online) {
        await adapters.stage.preview({
          kind: "relay_rehearsal",
          durationMs: phase1Ms,
          nonDestructive: true,
          ...(handoff
            ? {
                handoffId: handoff.handoffId,
                fromAnchor: handoff.fromAnchor,
                returnAnchor: handoff.returnAnchor,
                enterFx: typeof reqBody.enterFx === "string" && reqBody.enterFx.trim() ? reqBody.enterFx.trim() : "arc_leap",
                exitFx: "return_leap"
              }
            : {})
        });
      }

      if (shuttingDown || rehearsalRunId !== myRunId) {
        rehearsalInFlight = false;
        return { ok: false, error: "rehearsal_cancelled", fsmState: fsm.getState().state };
      }

      const startEffectsWithTransition = handoff
        ? attachDesktopHideTransition(combinedStartEffects, handoff.transition)
        : combinedStartEffects;
      await executeEffects(startEffectsWithTransition);

      if (shuttingDown || rehearsalRunId !== myRunId) {
        rehearsalInFlight = false;
        return { ok: false, error: "rehearsal_cancelled", fsmState: fsm.getState().state };
      }

      pushTrace({
        prevState: step1.prevState,
        nextState: step1.state,
        event: "rehearse_relay_start",
        decision: step1.decision,
        effects: startEffectsWithTransition
      });
      broadcastSseDelta("rehearse_relay_start");

      rehearsalTimer1 = setTimeout(async () => {
        rehearsalTimer1 = null;
        if (shuttingDown || rehearsalRunId !== myRunId || rehearsalPhase !== 1) return;
        try {
          rehearsalPhase = 2;
          const step2 = fsm.step(
            {
              type: "ai_control_idle",
              surfaceMask: fsm.getState().surfaceMask
            },
            Date.now()
          );
          await executeEffects(step2.effects);
          pushTrace({
            prevState: step2.prevState,
            nextState: step2.state,
            event: "rehearse_relay_baton_return",
            decision: step2.decision,
            effects: step2.effects
          });

          // Re-check before scheduling rehearsalTimer2 to prevent post-cancel/shutdown zombies
          if (shuttingDown || rehearsalRunId !== myRunId || rehearsalPhase !== 2) return;

          rehearsalTimer2 = setTimeout(async () => {
            rehearsalTimer2 = null;
            if (shuttingDown || rehearsalRunId !== myRunId || rehearsalPhase !== 2) return;
            try {
              rehearsalPhase = 0;
              rehearsalInFlight = false;
              const step3 = fsm.step(
                {
                  type: "celebration_complete",
                  surfaceMask: fsm.getState().surfaceMask
                },
                Date.now()
              );
              await executeEffects(step3.effects);
              pushTrace({
                prevState: step3.prevState,
                nextState: step3.state,
                event: "rehearse_relay_complete",
                decision: step3.decision,
                effects: step3.effects
              });
            } catch {
              if (rehearsalRunId === myRunId) {
                rehearsalPhase = 0;
                rehearsalInFlight = false;
              }
            }
          }, phase2Ms);
          if (typeof rehearsalTimer2.unref === "function") {
            rehearsalTimer2.unref();
          }
        } catch {
          if (rehearsalRunId === myRunId) {
            rehearsalPhase = 0;
            rehearsalInFlight = false;
          }
        }
      }, phase1Ms);
      if (typeof rehearsalTimer1.unref === "function") {
        rehearsalTimer1.unref();
      }

      return {
        ok: true,
        rehearsing: true,
        durationMs,
        phase1Ms,
        phase2Ms,
        fsmState: step1.state,
        leases: normalizeLeaseSnapshot(fsm.getState().leases)
      };
    } catch (err) {
      if (rehearsalRunId === myRunId) {
        rehearsalPhase = 0;
        rehearsalInFlight = false;
      }
      throw err;
    }
  }

  const STATE_LABELS_ZH = Object.freeze({
    BOOTING: "正在启动",
    IDLE_MONITORING: "空闲守望",
    CANVAS_FOCUS_TUCK: "专注编码收拢",
    STAGE_CHASING_RELAY: "AI 接力执勤中",
    RELAY_CELEBRATION: "交棒归位庆祝",
    PRESET_TRANSITION: "场景切换中",
    MANUAL_OVERRIDE: "人工临时接管",
    DEGRADED_PARTIAL: "部分终端离线",
    SHUTTING_DOWN: "正在安全退出"
  });

  function buildDisplaySummary(snap) {
    const stateLabel = STATE_LABELS_ZH[snap.state] || snap.state;
    const onlineCount = (snap.online.canvas ? 1 : 0) + (snap.online.desktop ? 1 : 0) + (snap.online.stage ? 1 : 0);
    const deskCast = lastSurfaces.desktop?.classId
      ? `${lastSurfaces.desktop.classId}/${lastSurfaces.desktop.variant || ""}`
      : (lastSurfaces.canvas?.classId ? `${lastSurfaces.canvas.classId}/${lastSurfaces.canvas.variant || ""}` : "未就绪");
    let storyLine = `三端在线 ${onlineCount}/3，各自独立陪伴中。`;
    if (snap.state === "STAGE_CHASING_RELAY") {
      storyLine = "AI 化身正在桌面执勤，桌宠已按策略礼貌让位。";
    } else if (snap.state === "RELAY_CELEBRATION") {
      storyLine = "AI 执勤结束，桌宠已接棒回归并致意。";
    } else if (snap.state === "CANVAS_FOCUS_TUCK") {
      storyLine = "IDE 画布聚焦中，桌宠已按策略柔和收拢。";
    } else if (snap.state === "MANUAL_OVERRIDE") {
      storyLine = snap.manualOverrideLocked
        ? "已开启人工持久锁定，自动让位暂停。"
        : "已释放全部临时租约，静默冷却后自动恢复守望。";
    } else if (snap.state === "DEGRADED_PARTIAL") {
      storyLine = `当前仅 ${onlineCount}/3 终端在线，在线终端正常协同。`;
    } else if (!snap.config.enabled) {
      storyLine = "自动编排已暂停，三端保持自由独立状态。";
    }
    return {
      stateLabel,
      storyLine,
      castDisplayName: deskCast
    };
  }

  function buildHealthPayload() {
    const snap = fsm.getState();
    return {
      ok: true,
      plugin: "pet-director",
      service: "pet-director",
      version,
      buildId: buildInfo.buildId,
      bootId: fsm.bootId,
      startedAt,
      pid: process.pid,
      port,
      fsmState: snap.state
    };
  }

  function buildStatusPayload() {
    const snap = fsm.getState();
    return {
      ok: true,
      plugin: "pet-director",
      service: "pet-director",
      version,
      buildId: buildInfo.buildId,
      bootId: fsm.bootId,
      startedAt,
      pid: process.pid,
      port,
      fsmState: snap.state,
      onlineMask: snap.surfaceMask,
      rehearsing: rehearsalPhase > 0 || rehearsalInFlight,
      reconcileIntervalMs: getReconcileIntervalMs(),
      manualOverrideLocked: snap.manualOverrideLocked,
      focusStack: snap.focusStack,
      display: buildDisplaySummary(snap),
      suppressMirrorWindowMs: computeSuppressMirrorWindowMs(snap.config),
      config: snap.config,
      surfaces: lastSurfaces,
      leases: normalizeLeaseSnapshot(snap.leases),
      traces: traces.slice(-MAX_TRACES)
    };
  }

  async function shutdownCleanly(reason = "shutdown") {
    if (shuttingDown) return;
    shuttingDown = true;
    clearRehearsalTimers();
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (sseHeartbeatTimer) {
      clearInterval(sseHeartbeatTimer);
      sseHeartbeatTimer = null;
    }
    stopUpstreamSse();
    for (const res of [...sseClients]) {
      try { res.end(); } catch {}
    }
    sseClients.clear();

    const stepRes = fsm.step({ type: "shutdown", reason }, Date.now());
    if (stepRes.effects.length > 0) {
      await executeEffects(stepRes.effects).catch(() => {});
    }
    const pendingEffects = fsm.getPendingReleaseEffects();
    if (pendingEffects.length > 0) {
      await executeEffects(pendingEffects).catch(() => {});
    }
    pushTrace({
      prevState: stepRes.prevState,
      nextState: stepRes.state,
      event: "shutdown",
      decision: stepRes.decision,
      effects: stepRes.effects
    });

    if (server) {
      await new Promise((res) => server.close(() => res()));
    }
    removeRuntimeFile();
  }

  function hasValidSessionToken(req, urlObj = null, { allowQuery = false } = {}) {
    const headerTok = typeof req.headers["x-dir-token"] === "string" ? req.headers["x-dir-token"].trim() : "";
    if (constantTimeTokenMatch(headerTok, sessionToken)) return true;
    if (allowQuery && urlObj) {
      const queryTok = (urlObj.searchParams.get("token") || "").trim();
      return constantTimeTokenMatch(queryTok, sessionToken);
    }
    return false;
  }

  function injectConsoleTokenHtml(rawHtml) {
    const scriptTag = `<script id="pet-director-token-bootstrap">window.__PET_DIRECTOR_TOKEN__=${JSON.stringify(sessionToken)};</script>`;
    return rawHtml.includes("</head>")
      ? rawHtml.replace("</head>", `  ${scriptTag}\n</head>`)
      : `${scriptTag}\n${rawHtml}`;
  }

  async function handleRequest(req, res) {
    const urlObj = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    const pathname = urlObj.pathname;
    const method = (req.method || "GET").toUpperCase();
    const hostHeader = typeof req.headers.host === "string" ? req.headers.host : "";
    const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    const secFetchSite = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();

    // #19 A1: Strict Host header validation bound to actual listening port (blocks DNS rebinding)
    if (!isAllowedHostHeader(hostHeader, port)) {
      sendJson(res, 403, { ok: false, error: "bad_host" }, null, 0);
      return;
    }

    // #19 A2: Strict exact same-origin validation (ZERO wildcard, ZERO arbitrary loopback port reflection)
    if ((origin && !isAllowedSameOrigin(origin, port)) || secFetchSite === "cross-site") {
      sendJson(res, 403, { ok: false, error: "forbidden_origin" }, null, 0);
      return;
    }

    if (method === "OPTIONS") {
      res.writeHead(204, {
        ...buildCorsHeaders(origin, port),
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-DIR-Token"
      });
      res.end();
      return;
    }

    // #19 A3: ALL non-GET/HEAD requests MUST carry valid X-DIR-Token regardless of Origin presence
    if (method !== "GET" && method !== "HEAD" && !hasValidSessionToken(req)) {
      sendJson(res, 401, { ok: false, error: "unauthorized_token" }, origin, port);
      return;
    }

    try {
      if (method === "GET" && (pathname === "/" || pathname === "/console")) {
        if (!existsSync(CONSOLE_HTML_PATH)) {
          sendJson(res, 404, { ok: false, error: "ui/console.html not found" }, origin, port);
          return;
        }
        const html = injectConsoleTokenHtml(readFileSync(CONSOLE_HTML_PATH, "utf8"));
        // #19 A2/A3: Never emit Access-Control-Allow-Origin on token-bearing HTML; enforce Cache-Control: no-store
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store"
        });
        res.end(html);
        return;
      }

      if (method === "GET" && pathname === "/health") {
        sendJson(res, 200, buildHealthPayload(), origin, port);
        return;
      }

      if (method === "GET" && pathname === "/api/events") {
        // #109 v3-C: Authenticated SSE stream (LOOPBACK-AUTH v2: Host + same-origin + X-DIR-Token or ?token=)
        if (!hasValidSessionToken(req, urlObj, { allowQuery: true })) {
          sendJson(res, 401, { ok: false, error: "unauthorized_token" }, origin, port);
          return;
        }
        if (sseClients.size >= MAX_SSE_CLIENTS) {
          sendJson(res, 429, { ok: false, error: "too_many_sse_clients" }, origin, port);
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          "Connection": "keep-alive",
          ...buildCorsHeaders(origin, port)
        });
        sseClients.add(res);
        sseSeq += 1;
        const snapshot = buildStatusPayload();
        res.write(`id: ${fsm.bootId}:${sseSeq}\nevent: state_snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
        req.on("close", () => {
          sseClients.delete(res);
        });
        return;
      }

      if (method === "GET" && (pathname === "/status" || pathname === "/probe")) {
        sendJson(res, 200, buildStatusPayload(), origin, port);
        return;
      }

      if (method === "GET" && pathname === "/api/catalog") {
        sendJson(res, 200, buildCatalogPayload(specs), origin, port);
        return;
      }

      if (method === "GET" && pathname === "/api/presets") {
        sendJson(res, 200, { ok: true, presets: listPresets(specs) }, origin, port);
        return;
      }

      if (method === "GET" && pathname === "/api/config") {
        sendJson(res, 200, { ok: true, config: fsm.getState().config }, origin, port);
        return;
      }

      if (method === "POST" && pathname === "/api/config") {
        const body = await readBodyJson(req);
        const prevPollIntervalMs = fsm.getState().config.pollIntervalMs;
        const merged = { ...fsm.getState().config, ...body };
        const { config: nextConfig, errors } = validateConfig(merged, specs);
        if (errors.length > 0) {
          sendJson(res, 400, { ok: false, error: errors.join("; "), errors }, origin, port);
          return;
        }
        if (nextConfig.enabled === false) {
          clearRehearsalTimers();
        }
        const stepRes = fsm.step({ type: "config_update", config: nextConfig }, Date.now());
        if (stepRes.effects.length > 0) {
          await executeEffects(stepRes.effects);
        }
        const updatedCfg = fsm.getState().config;
        persistConfig(updatedCfg);
        if (updatedCfg.pollIntervalMs !== prevPollIntervalMs) {
          restartPollTimer();
        }
        pushTrace({
          prevState: stepRes.prevState,
          nextState: stepRes.state,
          event: "config_update",
          decision: stepRes.decision,
          effects: stepRes.effects
        });
        broadcastSseDelta("config_update");
        sendJson(res, 200, {
          ok: true,
          config: updatedCfg,
          fsmState: stepRes.state,
          leases: normalizeLeaseSnapshot(fsm.getState().leases)
        }, origin, port);
        return;
      }

      if (method === "POST" && pathname === "/api/apply-preset") {
        const body = await readBodyJson(req);
        const presetId = String(body.presetId || "").trim();
        const persist = body.persist !== false;
        const preset = getPreset(presetId, specs);
        if (!preset) {
          sendJson(res, 400, { ok: false, error: `Unknown preset '${presetId}'` }, origin, port);
          return;
        }
        if (presetInFlight) {
          sendJson(res, 409, { ok: false, busy: true, error: "preset_transition_in_progress", fsmState: fsm.getState().state }, origin, port);
          return;
        }
        presetInFlight = true;
        const sBegin = fsm.step({ type: "preset_begin", presetId }, Date.now());
        setMirrorSuppressWindow(fsm.getState().config);
        const results = {};
        let sEnd = null;
        try {
          await Promise.all([
            (async () => {
              results.canvas = await adapters.canvas.cast(preset.canvas.classId, preset.canvas.variant);
            })(),
            (async () => {
              results.desktop = await adapters.desktop.cast(preset.desktop.classId, preset.desktop.variant, {
                persist,
                ambientStyle: preset.desktop.ambientStyle,
                shadowMode: preset.desktop.shadowMode
              });
            })(),
            (async () => {
              results.stage = await adapters.stage.cast(preset.stage.classId, preset.stage.variant, {
                persist,
                cursorMode: preset.stage.cursorMode,
                actorFxPolicy: preset.stage.actorFxPolicy
              });
            })()
          ]);
        } finally {
          // Fix A-03: Always exit PRESET_TRANSITION even if an adapter rejects
          sEnd = fsm.step({ type: "preset_end" }, Date.now());
          if (sEnd.effects.length > 0) {
            await executeEffects(sEnd.effects).catch(() => {});
          }
          presetInFlight = false;
        }
        pushTrace({
          prevState: sBegin.prevState,
          nextState: sEnd.state,
          event: `apply_preset:${presetId}`,
          decision: "preset_applied"
        });
        broadcastSseDelta("apply_preset");
        await pollOnce().catch(() => {});
        const attempted = Object.values(results).filter((r) => r && !r.skipped);
        const succeeded = attempted.filter((r) => r.ok === true);
        if (attempted.length > 0 && succeeded.length === 0) {
          sendJson(res, 502, { ok: false, error: "all_targets_failed", preset, results, fsmState: sEnd.state }, origin, port);
          return;
        }
        sendJson(res, 200, { ok: true, preset, results, fsmState: sEnd.state }, origin, port);
        return;
      }

      if (method === "POST" && pathname === "/api/cast") {
        const body = await readBodyJson(req);
        const scope = String(body.scope || "all");
        const classId = String(body.classId || body.character || body.skin || "");
        const variant = body.variant ? String(body.variant) : null;
        const persist = body.persist !== false;
        const castRes = await castSurfaces(scope, classId, variant, persist);
        if (!castRes.ok) {
          const status = castRes.error === "all_targets_failed" ? 502 : 400;
          sendJson(res, status, castRes, origin, port);
          return;
        }
        const snap = fsm.getState();
        pushTrace({
          prevState: snap.state,
          nextState: snap.state,
          event: `cast:${scope}`,
          decision: `${castRes.resolved.classId}/${castRes.resolved.variant}`
        });
        broadcastSseDelta("cast");
        await pollOnce().catch(() => {});
        sendJson(res, 200, castRes, origin, port);
        return;
      }

      if (method === "POST" && pathname === "/api/rehearse-relay") {
        const body = await readBodyJson(req);
        const out = await startRehearseRelay(body);
        sendJson(res, out.ok ? 200 : (out.busy ? 409 : 400), out, origin, port);
        return;
      }

      if (method === "POST" && pathname === "/api/release-leases") {
        const body = await readBodyJson(req);
        const out = await releaseAllLeasesNow("api_release_leases", {
          locked: Boolean(body?.locked),
          active: body?.active !== false
        });
        sendJson(res, 200, out, origin, port);
        return;
      }

      if (method === "POST" && pathname === "/api/launch-pillars") {
        const body = await readBodyJson(req);
        const out = await launchOfflinePillars(body);
        sendJson(res, 200, out, origin, port);
        return;
      }

      if (method === "POST" && (pathname === "/api/quit" || pathname === "/api/shutdown")) {
        sendJson(res, 200, { ok: true, message: "shutting_down" }, origin, port);
        setImmediate(async () => {
          await shutdownCleanly(pathname === "/api/shutdown" ? "api_shutdown" : "api_quit");
          if (options.exitOnQuit !== false) {
            process.exit(0);
          }
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${method} ${pathname}` }, origin, port);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || String(err) }, origin, port);
    }
  }

  async function start() {
    await pollOnce().catch(() => {});
    return new Promise((resolvePromise, rejectPromise) => {
      server = http.createServer((req, res) => {
        handleRequest(req, res);
      });

      server.on("error", async (err) => {
        if (err && err.code === "EADDRINUSE") {
          const probe = await probeExistingServiceOnPort(port);
          if (probe.isPetDirector) {
            if (options.exitOnAlreadyRunning !== false) {
              console.log(`[pet-director] already running on http://127.0.0.1:${port} (pid=${probe.data?.pid ?? "?"}, buildId=${probe.data?.buildId ?? "?"})`);
              process.exit(0);
            } else {
              rejectPromise(err);
            }
            return;
          }
          const conflictErr = new Error(`Port ${port} is occupied by a non-pet-director service`);
          conflictErr.code = "EADDRINUSE_CONFLICT";
          rejectPromise(conflictErr);
          return;
        }
        rejectPromise(err);
      });

      server.listen(port, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object" && typeof addr.port === "number") {
          port = addr.port;
        }
        writeRuntimeFile();
        restartPollTimer();
        startTickTimer();
        startSseHeartbeat();
        startUpstreamSse();
        resolvePromise({ port, server, token: sessionToken, runtimePath, buildId: buildInfo.buildId, bootId: fsm.bootId, startedAt });
      });
    });
  }

  return {
    get port() {
      return port;
    },
    token: sessionToken,
    runtimePath,
    buildId: buildInfo.buildId,
    startedAt,
    start,
    shutdownCleanly,
    pollOnce,
    buildHealthPayload,
    buildStatusPayload,
    releaseAllLeasesNow,
    launchOfflinePillars
  };
}

// Direct CLI entrypoint
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cli = parseCliArgs(process.argv.slice(2));
  const daemon = createDirectorDaemon(cli);

  let fatalExiting = false;
  const handleFatal = async (label, err) => {
    if (fatalExiting) return;
    fatalExiting = true;
    console.error(`[pet-director] fatal ${label}: ${err?.stack || err?.message || err}`);
    await Promise.race([
      daemon.shutdownCleanly(label).catch(() => {}),
      new Promise((r) => setTimeout(r, 1500))
    ]);
    process.exit(1);
  };

  const handleSignal = async (sig) => {
    await daemon.shutdownCleanly(sig);
    process.exit(0);
  };
  process.on("SIGINT", () => handleSignal("SIGINT"));
  process.on("SIGTERM", () => handleSignal("SIGTERM"));
  process.on("uncaughtException", (err) => handleFatal("uncaughtException", err));
  process.on("unhandledRejection", (reason) => handleFatal("unhandledRejection", reason));
  process.on("beforeExit", () => {
    daemon.shutdownCleanly("beforeExit").catch(() => {});
  });

  daemon
    .start()
    .then(({ port }) => {
      console.log(`[pet-director] listening on http://127.0.0.1:${port}/console (pid=${process.pid})`);
    })
    .catch((err) => {
      console.error(`[pet-director] fatal startup error: ${err?.message || err}`);
      process.exit(1);
    });
}
