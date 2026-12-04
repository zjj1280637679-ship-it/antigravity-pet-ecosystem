import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DAEMON_SCRIPT = join(__dirname, "director-daemon.mjs");

export const DEFAULT_HTTP_PORT = 19540;

function getDefaultDataDir() {
  if (process.platform === "win32" && process.env.APPDATA) {
    return join(process.env.APPDATA, "antigravity-pet-director");
  }
  return join(homedir(), ".config", "antigravity-pet-director");
}

function getDefaultRuntimePath() {
  return process.env.PET_DIRECTOR_RUNTIME_PATH || join(getDefaultDataDir(), "runtime.json");
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return true;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    if (err && err.code === "EPERM") return true;
    return false;
  }
}

function readRuntimeInfo(runtimePath) {
  try {
    if (!runtimePath || !existsSync(runtimePath)) {
      return { exists: false, alive: false, port: null, token: "", pid: null, startedAt: null };
    }
    const raw = readFileSync(runtimePath);
    const text = (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf)
      ? raw.subarray(3).toString("utf8")
      : raw.toString("utf8");
    const data = JSON.parse(text);
    if (!data || typeof data !== "object") {
      return { exists: true, alive: false, port: null, token: "", pid: null, startedAt: null };
    }
    const pid = data.pid !== undefined && data.pid !== null ? Number(data.pid) : null;
    const alive = pid === null || !Number.isInteger(pid) || pid <= 0 ? true : isPidAlive(pid);
    if (!alive) {
      return { exists: true, alive: false, port: null, token: "", pid, startedAt: data.startedAt ?? null };
    }
    const port = Number.isInteger(Number(data.port)) && Number(data.port) > 0 ? Number(data.port) : null;
    const token = typeof data.token === "string" ? data.token.trim() : "";
    return { exists: true, alive: true, port, token, pid, startedAt: data.startedAt ?? null };
  } catch {
    return { exists: false, alive: false, port: null, token: "", pid: null, startedAt: null };
  }
}

async function requestJson(url, { method = "GET", headers = {}, body = undefined, timeoutMs = 1500 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const init = { method, headers: { ...headers }, signal: controller.signal };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const res = await fetch(url, init);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      return { ok: false, httpStatus: res.status, error: data?.error || `HTTP ${res.status}`, data };
    }
    return data;
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      error: err?.name === "AbortError" ? `timeout (${timeoutMs}ms)` : (err?.message || String(err))
    };
  } finally {
    clearTimeout(timer);
  }
}

export class DirectorClient {
  constructor({ port = DEFAULT_HTTP_PORT, baseUrl = null, runtimePath = null, token = null, timeoutMs = 1500 } = {}) {
    this.defaultPort = Number(port) || DEFAULT_HTTP_PORT;
    this.explicitBaseUrl = baseUrl ? String(baseUrl).replace(/\/+$/, "") : null;
    this.runtimePath = runtimePath || getDefaultRuntimePath();
    this.explicitToken = typeof token === "string" && token.trim() ? token.trim() : null;
    this.timeoutMs = timeoutMs;
  }

  _resolveConnection() {
    const rt = readRuntimeInfo(this.runtimePath);
    const port = rt.alive && rt.port ? rt.port : this.defaultPort;
    const baseUrl = this.explicitBaseUrl || `http://127.0.0.1:${port}`;
    const token = this.explicitToken || (rt.alive ? rt.token : "");
    return { baseUrl, port, token, runtime: rt };
  }

  get port() {
    return this._resolveConnection().port;
  }

  get baseUrl() {
    return this._resolveConnection().baseUrl;
  }

  get consoleUrl() {
    return `${this.baseUrl}/console`;
  }

  async _request(pathname, { method = "GET", body = undefined, timeoutMs = this.timeoutMs } = {}) {
    const doFetch = async () => {
      const conn = this._resolveConnection();
      const headers = {};
      if (conn.token) {
        headers["X-DIR-Token"] = conn.token;
      }
      return requestJson(`${conn.baseUrl}${pathname}`, { method, headers, body, timeoutMs });
    };
    const first = await doFetch();
    if (first && first.httpStatus === 401 && !this.explicitToken) {
      // #19 A4: Re-read runtime.json once on 401 (daemon may have restarted with a new token)
      return doFetch();
    }
    return first;
  }

  async isAlive() {
    const health = await this._request("/health", { timeoutMs: 700 });
    if (health && health.ok && (health.service === "pet-director" || health.plugin === "pet-director")) {
      return true;
    }
    const res = await this._request("/status", { timeoutMs: 700 });
    return Boolean(res && res.ok && (res.service === "pet-director" || res.plugin === "pet-director" || typeof res.fsmState === "string"));
  }

  async ensureDaemon({ waitMs = 4000 } = {}) {
    if (await this.isAlive()) {
      return { ok: true, alreadyRunning: true, consoleUrl: this.consoleUrl };
    }
    const spawnArgs = [DAEMON_SCRIPT, "--http-port", String(this.defaultPort)];
    if (this.runtimePath && this.runtimePath !== getDefaultRuntimePath()) {
      spawnArgs.push("--runtime-path", this.runtimePath);
    }
    const child = spawn(process.execPath, spawnArgs, {
      detached: true,
      stdio: "ignore",
      windowsHide: true
    });
    child.unref();

    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
      if (await this.isAlive()) {
        return { ok: true, alreadyRunning: false, pid: child.pid, consoleUrl: this.consoleUrl };
      }
    }
    return { ok: false, error: `Timed out waiting for Pet Director daemon on ${this.baseUrl}` };
  }

  async health() {
    return this._request("/health", { timeoutMs: this.timeoutMs });
  }

  async status() {
    return this._request("/status", { timeoutMs: this.timeoutMs });
  }

  async probe() {
    return this._request("/probe", { timeoutMs: this.timeoutMs });
  }

  async catalog() {
    return this._request("/api/catalog", { timeoutMs: this.timeoutMs });
  }

  async getConfig() {
    return this._request("/api/config", { timeoutMs: this.timeoutMs });
  }

  async setConfig(patch) {
    return this._request("/api/config", { method: "POST", body: patch, timeoutMs: this.timeoutMs });
  }

  async applyPreset(presetId, persist = true) {
    return this._request("/api/apply-preset", {
      method: "POST",
      body: { presetId, persist },
      timeoutMs: Math.max(this.timeoutMs, 3000)
    });
  }

  async cast({ scope = "all", classId, variant = null, persist = true }) {
    return this._request("/api/cast", {
      method: "POST",
      body: { scope, classId, variant, persist },
      timeoutMs: Math.max(this.timeoutMs, 3000)
    });
  }

  async rehearseRelay(opts = {}) {
    return this._request("/api/rehearse-relay", {
      method: "POST",
      body: opts,
      timeoutMs: Math.max(this.timeoutMs, 3000)
    });
  }

  async releaseLeases() {
    return this._request("/api/release-leases", {
      method: "POST",
      body: {},
      timeoutMs: Math.max(this.timeoutMs, 2500)
    });
  }

  async stop() {
    if (!(await this.isAlive())) {
      return { ok: true, alreadyStopped: true };
    }
    return this._request("/api/quit", { method: "POST", body: {}, timeoutMs: 2000 });
  }

  async openConsole() {
    const ensured = await this.ensureDaemon();
    if (!ensured.ok) return ensured;
    const url = this.consoleUrl;
    try {
      if (process.platform === "win32") {
        const child = spawn("cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true });
        child.unref();
      } else if (process.platform === "darwin") {
        const child = spawn("open", [url], { detached: true, stdio: "ignore" });
        child.unref();
      } else {
        const child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
        child.unref();
      }
      return { ok: true, consoleUrl: url };
    } catch (err) {
      return { ok: false, consoleUrl: url, error: err?.message || String(err) };
    }
  }
}

export function createDirectorClient(opts = {}) {
  return new DirectorClient(opts);
}

export async function ensureDaemon(opts = {}) {
  const client = new DirectorClient(opts);
  return client.ensureDaemon(opts);
}
