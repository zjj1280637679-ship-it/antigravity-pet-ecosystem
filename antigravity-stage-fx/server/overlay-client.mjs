/**
 * Single-Control-Plane Loopback Overlay Client (MM-03 / PYF-03 / WR-04 / M-19).
 *
 * - Eliminates split-brain `--parent-pid` spawning on ephemeral port `:0`.
 * - Reads `%APPDATA%\antigravity-stage-fx\runtime.json` (verifying PID liveness via `process.kill(pid, 0)`)
 *   and probes `GET http://127.0.0.1:19520/healthz` before spawning.
 * - Reuses any running live daemon via loopback HTTP with `X-SFX-Token` from `runtime.json`.
 * - When offline, launches `bin/stage-fx-overlay.exe --standalone --http-port 19520` detached
 *   (`detached: true`, `stdio: 'ignore'`, `child.unref()`), decoupling overlay lifetime from MCP stdio.
 * - Always attempts graceful `POST /api/restore-cursor` + `POST /api/shutdown` before any process kill.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../kernel/spec-loader.mjs";

export const DEFAULT_DAEMON_PORT = 19520;

export function resolveStageFxDataDir(overrideDir = null) {
  if (overrideDir) return path.resolve(overrideDir);
  if (process.env.APPDATA && process.env.APPDATA.trim()) {
    return path.join(process.env.APPDATA, "antigravity-stage-fx");
  }
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir() || ".";
  return path.join(home, ".config", "antigravity-stage-fx");
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function readStageFxRuntime(dataDir = resolveStageFxDataDir()) {
  const runtimePath = path.join(dataDir, "runtime.json");
  try {
    if (!fs.existsSync(runtimePath)) return null;
    const raw = fs.readFileSync(runtimePath, "utf8").replace(/^\uFEFF/, "").trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const pid = Number(parsed?.pid);
    const port = Number(parsed?.port);
    const token = typeof parsed?.token === "string" ? parsed.token.trim() : "";
    const startedAt = Number(parsed?.startedAt || 0);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return {
      path: runtimePath,
      pid: Number.isInteger(pid) && pid > 0 ? pid : null,
      port,
      token,
      startedAt,
      alive: Number.isInteger(pid) && pid > 0 ? isPidAlive(pid) : false,
    };
  } catch {
    return null;
  }
}

export class OverlayClient {
  constructor(options = {}) {
    this.dryRun = Boolean(options.dryRun);
    this.exePath = options.exePath || path.join(REPO_ROOT, "bin", "stage-fx-overlay.exe");
    const explicitPort = options.port ?? (process.env.STAGE_FX_DAEMON_PORT ? Number(process.env.STAGE_FX_DAEMON_PORT) : null);
    this.explicitPort = Boolean(explicitPort && Number(explicitPort) > 0);
    this.port = this.explicitPort ? Number(explicitPort) : DEFAULT_DAEMON_PORT;
    this.dataDir = resolveStageFxDataDir(options.dataDir || null);
    this.spawnEnv = options.env || null;

    this.activePort = 0;
    this.daemonPid = null;
    this.connected = false;
    this.reusedExisting = false;
    this.readyInfo = null;

    this.mockState = {
      visible: false,
      aiSessionActive: false,
      masked: false,
      skin: "sprite-hero",
      variant: "gemini-neon",
      watchMode: "injected_only",
      aiOnlyAutoHide: true,
      mood: "idle",
      held: false,
      eventCount: 0,
    };
  }

  get baseUrl() {
    return this.activePort > 0 ? `http://127.0.0.1:${this.activePort}` : null;
  }

  readRuntimeInfo() {
    return readStageFxRuntime(this.dataDir);
  }

  isRunning() {
    if (this.dryRun) return true;
    if (!this.connected || this.activePort <= 0) return false;
    if (this.daemonPid && !isPidAlive(this.daemonPid)) {
      this.connected = false;
      return false;
    }
    return true;
  }

  async _httpJson(port, pathname, method = "GET", body = null, timeoutMs = 2500, tokenOverride = null) {
    const attemptRequest = async (reqPort, reqToken) => {
      const headers = { Accept: "application/json" };
      if (reqToken) headers["X-SFX-Token"] = reqToken;
      const opts = { method, headers };
      if (method !== "GET" && method !== "HEAD") {
        headers["Content-Type"] = "application/json";
        opts.body = JSON.stringify(body && typeof body === "object" ? body : {});
      }
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      opts.signal = ac.signal;
      try {
        const res = await fetch(`http://127.0.0.1:${reqPort}${pathname}`, opts);
        const json = await res.json().catch(() => ({ ok: res.ok }));
        return { res, json };
      } finally {
        clearTimeout(timer);
      }
    };

    const rt = this.readRuntimeInfo();
    const initialToken = tokenOverride !== null ? tokenOverride : (rt?.token || "");
    let { res, json } = await attemptRequest(port, initialToken);

    // LOOPBACK-AUTH v2 (A4): On 401, re-read runtime.json ONCE and retry (daemon may have restarted with a new token)
    if (res.status === 401 && tokenOverride === null) {
      const fresh = this.readRuntimeInfo();
      const freshPort =
        !this.explicitPort && fresh?.port && fresh.port > 0 ? fresh.port : port;
      const freshToken = fresh?.token || "";
      if (freshToken && (freshToken !== initialToken || freshPort !== port)) {
        if (freshPort !== port) this.activePort = freshPort;
        ({ res, json } = await attemptRequest(freshPort, freshToken));
      }
    }

    if (!res.ok) {
      const msg = json?.error || `HTTP ${res.status}`;
      const err = new Error(`stage-fx daemon ${method} ${pathname} failed: ${msg}`);
      err.status = res.status;
      err.body = json;
      throw err;
    }
    return json;
  }

  async _probeHealthz(port, timeoutMs = 700) {
    try {
      const st = await this._httpJson(port, "/healthz", "GET", null, timeoutMs);
      return st && st.ok !== false ? st : null;
    } catch {
      return null;
    }
  }

  async tryConnectExisting(timeoutMs = 700) {
    if (this.dryRun) {
      return this.readyInfo || { event: "ready", pid: process.pid, dryRun: true, skin: this.mockState.skin };
    }

    // LOOPBACK-AUTH v2 (A4): Discover port & token from <APPDATA>\antigravity-stage-fx\runtime.json;
    // ONLY fall back to DEFAULT_DAEMON_PORT when runtime.json is absent.
    const rt = this.readRuntimeInfo();
    const candidates = [];
    if (rt) {
      if (rt.alive && rt.port > 0) {
        if (!this.explicitPort || rt.port === this.port) {
          candidates.push(rt.port);
        }
      }
      if (this.explicitPort && !candidates.includes(this.port)) {
        candidates.push(this.port);
      }
    } else {
      candidates.push(this.port);
    }

    for (const candidatePort of candidates) {
      const st = await this._probeHealthz(candidatePort, timeoutMs);
      if (st) {
        this.connected = true;
        this.activePort = candidatePort;
        this.daemonPid = Number(st.pid) || (rt?.alive ? rt.pid : null);
        this.reusedExisting = true;
        this.readyInfo = {
          event: "ready",
          reused: true,
          pid: this.daemonPid,
          httpPort: candidatePort,
          skin: st.skin,
          variant: st.variant,
          watchMode: st.watchMode,
          settingsUrl: st.settingsUrl || `http://127.0.0.1:${candidatePort}/settings`,
          screen: st.screen || null,
        };
        return this.readyInfo;
      }
    }
    return null;
  }

  async ensureStarted(initialConfig = {}) {
    if (this.dryRun) {
      this.mockState = {
        ...this.mockState,
        skin: initialConfig.skin || this.mockState.skin,
        watchMode: initialConfig.watchMode || this.mockState.watchMode,
      };
      this.readyInfo = { event: "ready", pid: process.pid, dryRun: true, skin: this.mockState.skin };
      return this.readyInfo;
    }

    // 1. Check runtime.json (PID alive) + probe /healthz BEFORE spawning — reuse single live daemon!
    const existing = await this.tryConnectExisting(700);
    if (existing) {
      return existing;
    }

    if (!fs.existsSync(this.exePath)) {
      throw new Error(`未找到原生特效渲染器可执行文件：${this.exePath}`);
    }

    // 2. Launch detached standalone daemon on fixed control-plane port (default 19520) — NEVER --parent-pid or :0!
    const args = ["--standalone", "--http-port", String(this.port)];
    if (initialConfig.skin) args.push("--skin", String(initialConfig.skin));
    if (initialConfig.watchMode) args.push("--watch", String(initialConfig.watchMode));
    if (initialConfig.startHidden) args.push("--hidden");

    const env = this.spawnEnv ? { ...process.env, ...this.spawnEnv } : { ...process.env };
    const child = spawn(this.exePath, args, {
      cwd: path.dirname(path.dirname(this.exePath)),
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env,
    });
    child.unref();

    const deadline = Date.now() + 6500;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 120));
      const connected = await this.tryConnectExisting(600);
      if (connected) {
        this.reusedExisting = false;
        this.readyInfo = { ...connected, reused: false };
        return this.readyInfo;
      }
    }

    throw new Error(`stage-fx-overlay.exe 启动超时 (6.5s, port=${this.port})`);
  }

  async send(cmd, payload = {}, timeoutMs = 2500) {
    if (this.dryRun) {
      return this._handleDryRun(cmd, payload);
    }
    if (!this.isRunning()) {
      await this.ensureStarted();
    }

    const port = this.activePort;
    switch (cmd) {
      case "status":
        return await this._httpJson(port, "/status", "GET", null, timeoutMs);
      case "get_config":
        return await this._httpJson(port, "/api/config", "GET", null, timeoutMs);
      case "config":
        return await this._httpJson(port, "/api/config", "POST", payload, timeoutMs);
      case "show": {
        const res = await this._httpJson(
          port,
          "/api/config",
          "POST",
          { ...payload, enabled: true, persist: payload.persist ?? false },
          timeoutMs,
        );
        return { ...res, ok: true, visible: true };
      }
      case "hide": {
        await this._httpJson(port, "/api/restore-cursor", "POST", {}, Math.min(timeoutMs, 1000)).catch(() => null);
        const res = await this._httpJson(
          port,
          "/api/config",
          "POST",
          { enabled: false, persist: false },
          timeoutMs,
        );
        return { ...res, ok: true, visible: false };
      }
      case "cue":
        return await this._httpJson(port, "/api/cue", "POST", payload, timeoutMs);
      case "preview":
        return await this._httpJson(port, "/api/preview", "POST", {}, timeoutMs);
      case "restore_cursor":
        return await this._httpJson(port, "/api/restore-cursor", "POST", {}, timeoutMs);
      case "mask_begin":
        return await this._httpJson(
          port,
          "/api/capture-mask",
          "POST",
          { phase: "mask_start", token: payload.token || "", ttlMs: payload.ttlMs || 8000 },
          timeoutMs,
        );
      case "mask_end":
        return await this._httpJson(
          port,
          "/api/capture-mask",
          "POST",
          { phase: "mask_end", token: payload.token || "" },
          timeoutMs,
        );
      case "yield_status":
        return await this._httpJson(port, "/api/yield-status", "GET", null, timeoutMs);
      case "yield_resolve":
        return await this._httpJson(port, "/api/yield-resolve", "POST", payload, timeoutMs);
      case "shutdown":
        return await this._httpJson(port, "/api/shutdown", "POST", {}, timeoutMs);
      default:
        return { ok: false, error: `unknown_cmd:${cmd}` };
    }
  }

  _handleDryRun(cmd, payload) {
    if (cmd === "show") {
      this.mockState.visible = true;
      return { ok: true, visible: true, dryRun: true };
    }
    if (cmd === "hide") {
      this.mockState.visible = false;
      this.mockState.held = false;
      return { ok: true, visible: false, dryRun: true };
    }
    if (cmd === "config") {
      Object.assign(this.mockState, payload);
      return { ok: true, skin: this.mockState.skin, watchMode: this.mockState.watchMode, dryRun: true };
    }
    if (cmd === "cue") {
      this.mockState.eventCount += 1;
      this.mockState.mood = payload.mood || this.mockState.mood;
      if (payload.kind === "down") this.mockState.held = true;
      if (payload.kind === "up" || payload.kind === "preempt" || payload.kind === "takeover") this.mockState.held = false;
      return { ok: true, mood: this.mockState.mood, held: this.mockState.held, dryRun: true };
    }
    if (cmd === "mask_begin") {
      this.mockState.masked = true;
      return { ok: true, acked: true, masked: true, token: payload.token || "mock", mask_ms: 0.2, dryRun: true };
    }
    if (cmd === "mask_end") {
      this.mockState.masked = false;
      return { ok: true, acked: true, ended: true, masked: false, dryRun: true };
    }
    if (cmd === "status") {
      return { ok: true, pid: process.pid, ...this.mockState, dryRun: true };
    }
    if (cmd === "preview") {
      return { ok: true, previewStarted: true, dryRun: true };
    }
    if (cmd === "restore_cursor") {
      return { ok: true, restored: true, osCursorSuppressed: false, dryRun: true };
    }
    if (cmd === "shutdown") {
      this.mockState.visible = false;
      return { ok: true, shuttingDown: true, dryRun: true };
    }
    return { ok: false, error: `unknown_cmd:${cmd}` };
  }

  /**
   * Detaches this client handle without stopping the detached standalone daemon (WR-04 parallel_safe).
   */
  detach() {
    this.connected = false;
    this.readyInfo = null;
    return { ok: true, detached: true };
  }

  /**
   * Gracefully stops the standalone daemon:
   * ALWAYS calls `POST /api/restore-cursor` + `POST /api/shutdown` first before any last-resort kill.
   */
  async stop() {
    if (this.dryRun) {
      this.mockState.visible = false;
      return { ok: true, stopped: true, dryRun: true };
    }

    const rt = this.readRuntimeInfo();
    const targetPort = this.activePort || (rt?.alive && (!this.explicitPort || rt.port === this.port) ? rt.port : 0);
    const targetPid = this.daemonPid || (rt?.alive ? rt.pid : null);

    if (!targetPort && !targetPid) {
      this.connected = false;
      return { ok: true, stopped: true };
    }

    // 1. Always attempt graceful OS cursor restore + HTTP shutdown first!
    if (targetPort > 0) {
      await this._httpJson(targetPort, "/api/restore-cursor", "POST", {}, 1000).catch(() => null);
      await this._httpJson(targetPort, "/api/shutdown", "POST", {}, 1500).catch(() => null);
    }

    // 2. Wait cleanly for process exit
    if (targetPid && targetPid !== process.pid) {
      const deadline = Date.now() + 2200;
      while (Date.now() < deadline && isPidAlive(targetPid)) {
        await new Promise((r) => setTimeout(r, 80));
      }
      // 3. Last-resort kill ONLY after graceful restore-cursor + shutdown failed
      if (isPidAlive(targetPid)) {
        try {
          process.kill(targetPid);
        } catch {}
      }
    }

    this.connected = false;
    this.activePort = 0;
    this.daemonPid = null;
    this.readyInfo = null;
    return { ok: true, stopped: true };
  }
}
