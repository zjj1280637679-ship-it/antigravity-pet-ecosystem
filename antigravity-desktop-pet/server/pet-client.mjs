import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { PLUGIN_ROOT } from "../kernel/spec-loader.mjs";

export const DEFAULT_HTTP_PORT = 19530;

export class DesktopPetClient {
  constructor(options = {}) {
    this.explicitPort = options.port !== undefined && options.port !== null && Number(options.port) > 0
      ? Number(options.port)
      : null;
    this.port = this.explicitPort || DEFAULT_HTTP_PORT;
    this.baseUrl = `http://127.0.0.1:${this.port}`;
    this.binPath = options.binPath || path.join(PLUGIN_ROOT, "bin", "desktop-pet.exe");
    this.env = options.env && typeof options.env === "object" ? options.env : null;
    this.child = null;
  }

  _resolveDataDir() {
    const appdata = (this.env && this.env.APPDATA) || process.env.APPDATA;
    if (appdata && String(appdata).trim()) {
      return path.join(String(appdata).trim(), "antigravity-desktop-pet");
    }
    const home = (this.env && this.env.USERPROFILE) || process.env.USERPROFILE || os.homedir();
    return path.join(home, ".config", "antigravity-desktop-pet");
  }

  /**
   * Reads `<APPDATA>/antigravity-desktop-pet/runtime.json` ({pid, port, token, startedAt}).
   * Missing or unreadable file returns null (never throws).
   */
  readRuntimeInfo() {
    try {
      const runtimePath = path.join(this._resolveDataDir(), "runtime.json");
      const raw = fs.readFileSync(runtimePath, "utf8").replace(/^\uFEFF/, "");
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const port = Number(parsed.port);
      const token = typeof parsed.token === "string" ? parsed.token.trim() : "";
      const pid = Number(parsed.pid);
      const startedAt = Number(parsed.startedAt);
      if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
      return {
        pid: Number.isInteger(pid) ? pid : 0,
        port,
        token,
        startedAt: Number.isFinite(startedAt) ? startedAt : 0,
      };
    } catch {
      return null;
    }
  }

  /**
   * Resolves effective `{ port, baseUrl, token, discovered }` per LOOPBACK-AUTH v2 A4:
   * - If no explicit port was pinned, discovers port & token from runtime.json; falls back to
   *   DEFAULT_HTTP_PORT ONLY when runtime.json is missing/unreadable.
   * - If an explicit port was pinned, uses that port and pairs token when runtime.json matches it.
   */
  resolveTarget() {
    const rt = this.readRuntimeInfo();
    if (this.explicitPort) {
      const token = rt && rt.port === this.explicitPort ? rt.token : "";
      return {
        port: this.explicitPort,
        baseUrl: `http://127.0.0.1:${this.explicitPort}`,
        token,
        discovered: Boolean(rt && rt.port === this.explicitPort),
      };
    }
    if (rt) {
      this.port = rt.port;
      this.baseUrl = `http://127.0.0.1:${rt.port}`;
      return {
        port: rt.port,
        baseUrl: this.baseUrl,
        token: rt.token,
        discovered: true,
      };
    }
    this.port = DEFAULT_HTTP_PORT;
    this.baseUrl = `http://127.0.0.1:${DEFAULT_HTTP_PORT}`;
    return {
      port: DEFAULT_HTTP_PORT,
      baseUrl: this.baseUrl,
      token: "",
      discovered: false,
    };
  }

  getActivePort() {
    return this.resolveTarget().port;
  }

  readRuntimeToken() {
    return this.resolveTarget().token;
  }

  async _fetchOnce(target, method, urlPath, body, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {};
      if (body !== null && body !== undefined) headers["Content-Type"] = "application/json";
      if (target.token) headers["X-DPET-Token"] = target.token;
      const res = await fetch(`${target.baseUrl}${urlPath}`, {
        method,
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        body: body !== null && body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { ok: res.ok, raw: text };
      }
      return { status: res.status, data: parsed };
    } finally {
      clearTimeout(timer);
    }
  }

  async _req(method, urlPath, body = null, timeoutMs = 2000) {
    let target = this.resolveTarget();
    let res = await this._fetchOnce(target, method, urlPath, body, timeoutMs);
    // LOOPBACK-AUTH v2 A4: on 401, re-read runtime.json ONCE and retry (handles daemon restart/token rotation)
    if (res.status === 401) {
      const refreshed = this.resolveTarget();
      if (refreshed.token && (refreshed.token !== target.token || refreshed.port !== target.port)) {
        target = refreshed;
        res = await this._fetchOnce(target, method, urlPath, body, timeoutMs);
      }
    }
    return res.data;
  }

  async isAlive() {
    try {
      const r = await this._req("GET", "/status", null, 800);
      return Boolean(r && r.ok);
    } catch {
      return false;
    }
  }

  async ensureStarted() {
    if (await this.isAlive()) {
      const target = this.resolveTarget();
      return { ok: true, alreadyRunning: true, port: target.port, settingsUrl: `${target.baseUrl}/settings` };
    }
    if (!fs.existsSync(this.binPath)) {
      throw new Error(`未找到桌宠二进制文件: ${this.binPath}`);
    }
    const launchPort = this.explicitPort || DEFAULT_HTTP_PORT;
    const child = spawn(this.binPath, ["--http-port", String(launchPort)], {
      cwd: PLUGIN_ROOT,
      env: this.env ? { ...process.env, ...this.env } : process.env,
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    child.unref();
    this.child = child;
    const deadline = Date.now() + 4500;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 120));
      if (await this.isAlive()) {
        const target = this.resolveTarget();
        return { ok: true, started: true, pid: child.pid, port: target.port, settingsUrl: `${target.baseUrl}/settings` };
      }
    }
    throw new Error(`桌宠启动超时 (http://127.0.0.1:${launchPort})`);
  }

  async health() {
    return this._req("GET", "/health");
  }

  async status() {
    return this._req("GET", "/status");
  }

  async getConfig() {
    return this._req("GET", "/api/config");
  }

  async setConfig(patch) {
    await this.ensureStarted();
    return this._req("POST", "/api/config", patch);
  }

  async trigger(kind, text = "", options = {}) {
    await this.ensureStarted();
    const body = { kind, text };
    if (options.preserveVisibility !== undefined) {
      body.preserveVisibility = Boolean(options.preserveVisibility);
    }
    return this._req("POST", "/api/trigger", body);
  }

  async releaseLease(leaseId = null) {
    await this.ensureStarted();
    return this._req("POST", "/api/lease/release", leaseId ? { leaseId } : {});
  }

  async getCaptureMask() {
    return this._req("GET", "/api/capture-mask");
  }

  async captureMask(action, options = {}) {
    await this.ensureStarted();
    const body = { action };
    if (options.token !== undefined) body.token = options.token;
    if (options.ttlMs !== undefined) body.ttlMs = options.ttlMs;
    return this._req("POST", "/api/capture-mask", body);
  }

  async resetPosition() {
    await this.ensureStarted();
    return this._req("POST", "/api/reset-position", {});
  }

  async openSettings() {
    await this.ensureStarted();
    return this._req("POST", "/api/open-settings", {});
  }

  async stop() {
    if (!(await this.isAlive())) return { ok: true, stopped: true };
    try {
      return await this._req("POST", "/api/shutdown", {}, 1500);
    } catch {
      return { ok: true, stopped: true };
    }
  }
}
