import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

/**
 * Decoupled, Zero-Dependency, LOOPBACK-AUTH v2 Compliant Read-Only Telemetry SSE & Capture-Mask Bridge.
 *
 * Constitutional Law NEED-02 & Shared Contract v3-D (#109):
 * - Zero direct GUI/overlay source coupling; interacts strictly over loopback HTTP/SSE.
 * - Default telemetry SSE listens on 127.0.0.1:19550 (auto-falls back to :0 on EADDRINUSE;
 *   disabled when AGY_CUA_TELEMETRY_PORT=off|none|0).
 * - LOOPBACK-AUTH v2:
 *   1) Strict Host allowlist: 127.0.0.1:<port> | localhost:<port> | [::1]:<port> -> else 403 bad_host.
 *   2) Origin/CORS: never emits wildcard *; blocks cross-site Sec-Fetch-Site and non-same-origin Origin -> 403 forbidden_origin.
 *   3) Auth: CSPRNG 64-hex token via X-CUA-Token header (or ?token= ONLY on SSE GET /api/events & /events),
 *      constant-time comparison -> else 401 unauthorized_token. /healthz & /health pass 1)+2) without token.
 *   4) Atomic runtime.json at <APPDATA>\antigravity-computer-control\runtime.json
 *      { service, pid, port, token, startedAt, sessionTag32, sessionTagHex }; cleaned by PID+token on close.
 *   5) Strict payload sanitizer: ONLY geometry/state telemetry; NEVER emits text/password/clipboard/screenshots.
 *   6) Max 16 concurrent SSE clients + 15s `: heartbeat\n\n`.
 */

export const DEFAULT_TELEMETRY_PORT = 19550;
export const MAX_SSE_CLIENTS = 16;
export const DEFAULT_HEARTBEAT_MS = 15000;
export const CUA_TOKEN_HEADER = "X-CUA-Token";

export const DEFAULT_MASK_ENDPOINTS = Object.freeze([
  "http://127.0.0.1:19520/api/capture-mask",
  "http://127.0.0.1:19530/api/capture-mask",
]);

export const DEFAULT_MASK_SERVICES = Object.freeze([
  Object.freeze({
    service: "stage-fx",
    dirName: "antigravity-stage-fx",
    defaultPort: 19520,
    path: "/api/capture-mask",
    tokenHeader: "X-SFX-Token",
  }),
  Object.freeze({
    service: "desktop-pet",
    dirName: "antigravity-desktop-pet",
    defaultPort: 19530,
    path: "/api/capture-mask",
    tokenHeader: "X-DPET-Token",
  }),
]);

export const DEFAULT_MASK_TIMEOUT_MS = 1200;

const LOOPBACK_HTTP_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i;
const MI_WP_SIGNATURE_MASK = 0xffffff00;
const MI_WP_SIGNATURE_VAL = 0xff515700;

const FORBIDDEN_TELEMETRY_KEYS = new Set([
  "text",
  "value",
  "password",
  "secret",
  "clipboard",
  "pngbase64",
  "png_base64",
  "image",
  "images",
  "screenshot",
  "keys",
  "raw",
  "treetext",
  "tree_text",
  "prompt",
  "authorization",
  "token",
]);

/**
 * Generates a WoW64-safe 32-bit random session tag (non-zero, high byte non-zero,
 * guaranteed outside Windows MI_WP_SIGNATURE 0xFF515700..0xFF5157FF).
 */
export function generateSessionTag32() {
  for (let i = 0; i < 32; i += 1) {
    const val = crypto.randomBytes(4).readUInt32BE(0);
    if (val === 0) continue;
    if ((val >>> 24) === 0) continue;
    if (((val & MI_WP_SIGNATURE_MASK) >>> 0) === MI_WP_SIGNATURE_VAL) continue;
    return val >>> 0;
  }
  return 0x41475901;
}

export function formatSessionTagHex(tag32) {
  return `0x${(Number(tag32) >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;
}

/**
 * Recursively strips any forbidden text/secret/clipboard/screenshot keys so read-only
 * telemetry SSE can NEVER leak sensitive content.
 */
export function sanitizeTelemetryPayload(input, depth = 0) {
  if (depth > 6 || input === null || input === undefined) return input;
  if (typeof input === "number" || typeof input === "boolean") return input;
  if (typeof input === "string") {
    return input.length > 160 ? `${input.slice(0, 160)}…` : input;
  }
  if (Array.isArray(input)) {
    return input.slice(0, 32).map((item) => sanitizeTelemetryPayload(item, depth + 1));
  }
  if (typeof input === "object") {
    const out = {};
    for (const [k, v] of Object.entries(input)) {
      if (FORBIDDEN_TELEMETRY_KEYS.has(k.toLowerCase())) continue;
      out[k] = sanitizeTelemetryPayload(v, depth + 1);
    }
    return out;
  }
  return undefined;
}

function isLoopbackHttpUrl(u) {
  return typeof u === "string" && LOOPBACK_HTTP_RE.test(u.trim());
}

function isDisableValue(v) {
  if (typeof v !== "string") return false;
  const norm = v.trim().toLowerCase();
  return norm === "none" || norm === "off" || norm === "0";
}

function constantTimeEq(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isAllowedHostHeader(hostHeader, actualPort) {
  if (typeof hostHeader !== "string" || !hostHeader.trim() || !actualPort) return false;
  const h = hostHeader.trim().toLowerCase();
  return (
    h === `127.0.0.1:${actualPort}` ||
    h === `localhost:${actualPort}` ||
    h === `[::1]:${actualPort}`
  );
}

function isExactSameOrigin(originHeader, actualPort) {
  if (typeof originHeader !== "string" || !originHeader.trim() || !actualPort) return false;
  const orig = originHeader.trim().toLowerCase();
  return orig === `http://127.0.0.1:${actualPort}` || orig === `http://localhost:${actualPort}`;
}

export function resolveAppDataDir(explicitDir = null) {
  if (typeof explicitDir === "string" && explicitDir.trim()) {
    return explicitDir.trim();
  }
  if (process.env.AGY_CUA_APPDATA_DIR && process.env.AGY_CUA_APPDATA_DIR.trim()) {
    return process.env.AGY_CUA_APPDATA_DIR.trim();
  }
  if (process.env.APPDATA && process.env.APPDATA.trim()) {
    return process.env.APPDATA.trim();
  }
  return path.join(os.homedir(), "AppData", "Roaming");
}

function writeFileAtomic(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmpPath, content, "utf8");
  try {
    fs.renameSync(tmpPath, targetPath);
  } catch {
    try {
      fs.rmSync(targetPath, { force: true });
      fs.renameSync(tmpPath, targetPath);
    } catch {
      fs.writeFileSync(targetPath, content, "utf8");
      fs.rmSync(tmpPath, { force: true });
    }
  }
}

/**
 * Discover loopback port & session token from <APPDATA>\antigravity-<svc>\runtime.json (#19 A4).
 * Missing/unreadable file never throws; falls back to defaultPort ONLY when runtime.json is missing.
 */
export function discoverServiceRuntime(svcDesc, appDataDir = null) {
  const baseDir = resolveAppDataDir(appDataDir);
  const runtimeFile = path.join(baseDir, svcDesc.dirName, "runtime.json");
  const fallbackUrl = `http://127.0.0.1:${svcDesc.defaultPort}${svcDesc.path}`;
  try {
    if (!fs.existsSync(runtimeFile)) {
      return {
        service: svcDesc.service,
        found: false,
        runtimeFile,
        port: svcDesc.defaultPort,
        url: fallbackUrl,
        token: "",
        tokenHeader: svcDesc.tokenHeader,
        pid: 0,
        startedAt: null,
      };
    }
    const raw = fs.readFileSync(runtimeFile, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    const port = Number(parsed?.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return {
        service: svcDesc.service,
        found: false,
        corrupt: true,
        runtimeFile,
        port: svcDesc.defaultPort,
        url: fallbackUrl,
        token: "",
        tokenHeader: svcDesc.tokenHeader,
        pid: 0,
        startedAt: null,
      };
    }
    const token = typeof parsed?.token === "string" ? parsed.token.trim() : "";
    return {
      service: svcDesc.service,
      found: true,
      runtimeFile,
      port,
      url: `http://127.0.0.1:${port}${svcDesc.path}`,
      token,
      tokenHeader: svcDesc.tokenHeader,
      pid: Number(parsed?.pid || 0),
      startedAt: parsed?.startedAt || null,
    };
  } catch {
    return {
      service: svcDesc.service,
      found: false,
      corrupt: true,
      runtimeFile,
      port: svcDesc.defaultPort,
      url: fallbackUrl,
      token: "",
      tokenHeader: svcDesc.tokenHeader,
      pid: 0,
      startedAt: null,
    };
  }
}

function parseMaskEndpoints(raw) {
  if (raw === null || raw === undefined) return null;
  if (Array.isArray(raw)) {
    return raw
      .map((s) => String(s || "").trim())
      .filter((s) => s.length > 0 && !isDisableValue(s) && isLoopbackHttpUrl(s));
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || isDisableValue(trimmed)) return [];
    return trimmed
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && isLoopbackHttpUrl(s));
  }
  return [];
}

function isConnectionRefusedError(err) {
  const codes = new Set();
  const inspect = (e) => {
    if (!e || typeof e !== "object") return;
    if (typeof e.code === "string") codes.add(e.code);
    if (e.cause) inspect(e.cause);
    if (Array.isArray(e.errors)) {
      for (const sub of e.errors) inspect(sub);
    }
  };
  inspect(err);
  if (codes.has("ECONNREFUSED") || codes.has("ECONNRESET") || codes.has("EHOSTUNREACH")) {
    return true;
  }
  const msg = String(err?.message || "");
  return /ECONNREFUSED|connection refused/i.test(msg);
}

function resolveTelemetryPortOption(optPort) {
  if (optPort !== undefined && optPort !== null) {
    if (typeof optPort === "string" && isDisableValue(optPort)) return { disabled: true, port: 0 };
    if (optPort === false) return { disabled: true, port: 0 };
    const n = Number(optPort);
    if (Number.isInteger(n) && n >= 0 && n <= 65535) {
      return { disabled: false, port: n, explicit: true };
    }
    return { disabled: true, port: 0 };
  }
  const envVal = process.env.AGY_CUA_TELEMETRY_PORT;
  if (envVal !== undefined) {
    if (isDisableValue(envVal)) return { disabled: true, port: 0 };
    const n = Number(envVal);
    if (Number.isInteger(n) && n >= 0 && n <= 65535) {
      return { disabled: false, port: n, explicit: true };
    }
  }
  return { disabled: false, port: DEFAULT_TELEMETRY_PORT, explicit: false };
}

export class TelemetryBus {
  constructor(options = {}) {
    const portCfg = resolveTelemetryPortOption(options.port);
    this.telemetryDisabled = portCfg.disabled;
    this.port = portCfg.port;
    this.explicitPort = Boolean(portCfg.explicit);
    this.maxClients = Number(options.maxClients || MAX_SSE_CLIENTS);
    this.heartbeatIntervalMs = Number(options.heartbeatIntervalMs || DEFAULT_HEARTBEAT_MS);
    this.writeRuntimeFile = options.writeRuntimeFile !== false;
    this.token =
      typeof options.token === "string" && options.token.trim().length > 0
        ? options.token.trim()
        : crypto.randomBytes(32).toString("hex");
    this.bootId = crypto.randomBytes(6).toString("hex");
    this.sessionTag32 =
      Number.isInteger(options.sessionTag32) && options.sessionTag32 > 0
        ? options.sessionTag32 >>> 0
        : generateSessionTag32();
    this.sessionTagHex = formatSessionTagHex(this.sessionTag32);
    this.startedAt = new Date().toISOString();
    this.eventSeq = 0;

    this.maskTimeoutMs =
      options.maskTimeoutMs !== undefined
        ? Math.max(50, Number(options.maskTimeoutMs))
        : DEFAULT_MASK_TIMEOUT_MS;
    this.circuitBreakerTtlMs = Number(options.circuitBreakerTtlMs || 5000);
    this.appDataDir = options.appDataDir || null;
    this.maskServices = Array.isArray(options.maskServices)
      ? options.maskServices
      : DEFAULT_MASK_SERVICES;
    this.maskTokens = options.maskTokens || null;
    this.buildInfoProvider = typeof options.buildInfoProvider === "function" ? options.buildInfoProvider : null;
    this.endpointCircuit = new Map();

    let resolved = null;
    let usingDefaults = false;
    if (options.maskUrls !== undefined) {
      resolved = parseMaskEndpoints(options.maskUrls);
    } else if (options.maskUrl !== undefined) {
      resolved = parseMaskEndpoints(options.maskUrl);
    } else if (process.env.AGY_CUA_MASK_URLS !== undefined) {
      resolved = parseMaskEndpoints(process.env.AGY_CUA_MASK_URLS);
    } else if (process.env.AGY_CUA_MASK_URL !== undefined) {
      resolved = parseMaskEndpoints(process.env.AGY_CUA_MASK_URL);
    } else {
      resolved = [...DEFAULT_MASK_ENDPOINTS];
      usingDefaults = true;
    }

    this.maskEndpoints = [...new Set(resolved || [])];
    this.maskUrl = this.maskEndpoints[0] || "";
    this.usingDefaultMaskEndpoints = usingDefaults;
    this.clients = new Set();
    this.server = null;
    this.boundPort = 0;
    this.runtimeFilePath = null;
    this.heartbeatTimer = null;
  }

  _resolveActiveTargets() {
    if (!this.usingDefaultMaskEndpoints) {
      return this.maskEndpoints.map((url) => {
        const tokInfo = this.maskTokens?.[url] || null;
        return {
          url,
          serviceDesc: null,
          tokenHeader: tokInfo?.header || "",
          token: tokInfo?.token || "",
          runtimeFound: false,
        };
      });
    }
    return this.maskServices.map((svcDesc) => {
      const disc = discoverServiceRuntime(svcDesc, this.appDataDir);
      return {
        url: disc.url,
        serviceDesc: svcDesc,
        tokenHeader: disc.tokenHeader,
        token: disc.token,
        runtimeFound: disc.found,
      };
    });
  }

  _writeRuntimeJson() {
    if (!this.writeRuntimeFile || !this.boundPort) return;
    const baseDir = resolveAppDataDir(this.appDataDir);
    const target = path.join(baseDir, "antigravity-computer-control", "runtime.json");
    const bi = this.buildInfoProvider ? this.buildInfoProvider() : {};
    const payload = {
      service: "computer-control",
      pid: process.pid,
      port: this.boundPort,
      token: this.token,
      startedAt: bi.startedAt || this.startedAt,
      buildId: bi.buildId || "dev",
      sessionTag32: this.sessionTag32,
      sessionTagHex: this.sessionTagHex,
    };
    writeFileAtomic(target, JSON.stringify(payload, null, 2));
    this.runtimeFilePath = target;
  }

  _cleanupRuntimeJsonIfOwned() {
    const target = this.runtimeFilePath;
    this.runtimeFilePath = null;
    if (!target) return;
    try {
      if (!fs.existsSync(target)) return;
      const raw = fs.readFileSync(target, "utf8").replace(/^\uFEFF/, "");
      const parsed = JSON.parse(raw);
      if (parsed?.pid === process.pid && parsed?.token === this.token) {
        fs.rmSync(target, { force: true });
      }
    } catch {}
  }

  _bindListener(server, portToTry) {
    return new Promise((resolve, reject) => {
      const onErr = (err) => {
        server.off("listening", onListen);
        reject(err);
      };
      const onListen = () => {
        server.off("error", onErr);
        const addr = server.address();
        resolve(typeof addr === "object" && addr ? addr.port : portToTry);
      };
      server.once("error", onErr);
      server.once("listening", onListen);
      server.listen(portToTry, "127.0.0.1");
    });
  }

  async start() {
    if (this.telemetryDisabled) return { enabled: false, port: 0 };
    if (this.server) return { enabled: true, port: this.boundPort };

    const sendJson = (res, status, obj, corsOrigin = null) => {
      const headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        Vary: "Origin",
      };
      if (corsOrigin) {
        headers["Access-Control-Allow-Origin"] = corsOrigin;
        headers["Access-Control-Allow-Methods"] = "GET, OPTIONS";
        headers["Access-Control-Allow-Headers"] = `Content-Type, ${CUA_TOKEN_HEADER}`;
      }
      res.writeHead(status, headers);
      res.end(JSON.stringify(obj));
    };

    this.server = http.createServer((req, res) => {
      // 1) LOOPBACK-AUTH v2 Host allowlist (against actual boundPort)
      if (!isAllowedHostHeader(req.headers.host, this.boundPort)) {
        sendJson(res, 403, { ok: false, error: "bad_host" });
        return;
      }

      // 2) LOOPBACK-AUTH v2 Fetch-Metadata & strict same-origin CORS (never wildcard *)
      const sfs = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();
      if (sfs === "cross-site") {
        sendJson(res, 403, { ok: false, error: "forbidden_origin" });
        return;
      }
      const originHdr = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
      let corsOrigin = null;
      if (originHdr) {
        if (!isExactSameOrigin(originHdr, this.boundPort)) {
          sendJson(res, 403, { ok: false, error: "forbidden_origin" });
          return;
        }
        corsOrigin = originHdr;
      }

      const method = (req.method || "GET").toUpperCase();
      if (method === "OPTIONS") {
        const headers = { "Cache-Control": "no-store", Vary: "Origin" };
        if (corsOrigin) {
          headers["Access-Control-Allow-Origin"] = corsOrigin;
          headers["Access-Control-Allow-Methods"] = "GET, OPTIONS";
          headers["Access-Control-Allow-Headers"] = `Content-Type, ${CUA_TOKEN_HEADER}`;
        }
        res.writeHead(204, headers);
        res.end();
        return;
      }

      // Read-only telemetry server rejects all non-GET mutations
      if (method !== "GET") {
        sendJson(res, 405, { ok: false, error: "method_not_allowed" }, corsOrigin);
        return;
      }

      const parsedUrl = new URL(req.url || "/", `http://127.0.0.1:${this.boundPort}`);
      const pathname = parsedUrl.pathname;

      if (pathname === "/healthz" || pathname === "/health") {
        const bi = this.buildInfoProvider ? this.buildInfoProvider() : {};
        sendJson(
          res,
          200,
          {
            ok: true,
            service: "computer-control",
            clients: this.clients.size,
            buildId: bi.buildId || "dev",
            startedAt: bi.startedAt || this.startedAt,
            stale: Boolean(bi.stale),
          },
          corsOrigin
        );
        return;
      }

      if (pathname === "/events" || pathname === "/api/events") {
        // 3) LOOPBACK-AUTH v2 Token auth: X-CUA-Token header OR ?token= (SSE GET only)
        const hdrToken =
          typeof req.headers["x-cua-token"] === "string" ? req.headers["x-cua-token"].trim() : "";
        const queryToken = (parsedUrl.searchParams.get("token") || "").trim();
        const provided = hdrToken || queryToken;
        if (!constantTimeEq(provided, this.token)) {
          sendJson(res, 401, { ok: false, error: "unauthorized_token" }, corsOrigin);
          return;
        }

        if (this.clients.size >= this.maxClients) {
          sendJson(res, 429, { ok: false, error: "too_many_sse_clients" }, corsOrigin);
          return;
        }

        const sseHeaders = {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
          Vary: "Origin",
        };
        if (corsOrigin) {
          sseHeaders["Access-Control-Allow-Origin"] = corsOrigin;
        }
        res.writeHead(200, sseHeaders);

        const bi = this.buildInfoProvider ? this.buildInfoProvider() : {};
        const seqId = `${this.bootId}:${++this.eventSeq}`;
        const sessionPayload = {
          ts: Date.now(),
          service: "computer-control",
          protocol: "agy-cua-sse-v2",
          sessionTag32: this.sessionTag32,
          sessionTagHex: this.sessionTagHex,
          buildId: bi.buildId || "dev",
          startedAt: bi.startedAt || this.startedAt,
        };
        res.write(`id: ${seqId}\nevent: cua.session\ndata: ${JSON.stringify(sessionPayload)}\n\n`);
        this.clients.add(res);
        req.on("close", () => this.clients.delete(res));
        return;
      }

      sendJson(res, 404, { ok: false, error: "not_found" }, corsOrigin);
    });

    try {
      this.boundPort = await this._bindListener(this.server, this.port);
    } catch (err) {
      if (err?.code === "EADDRINUSE" && this.port !== 0) {
        // #109 v3-D: automatic fallback to ephemeral :0 when default 19550 is occupied
        this.boundPort = await this._bindListener(this.server, 0);
      } else {
        this.server = null;
        throw err;
      }
    }

    this._writeRuntimeJson();

    if (this.heartbeatIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        if (this.clients.size === 0) return;
        for (const res of [...this.clients]) {
          try {
            res.write(": heartbeat\n\n");
          } catch {
            this.clients.delete(res);
          }
        }
      }, this.heartbeatIntervalMs);
      if (typeof this.heartbeatTimer.unref === "function") {
        this.heartbeatTimer.unref();
      }
    }

    return {
      enabled: true,
      port: this.boundPort,
      token: this.token,
      sessionTag32: this.sessionTag32,
      sessionTagHex: this.sessionTagHex,
      runtimeFile: this.runtimeFilePath,
    };
  }

  emit(eventName, payload = {}) {
    if (this.clients.size === 0) return;
    const clean = sanitizeTelemetryPayload(payload) || {};
    const seqId = `${this.bootId}:${++this.eventSeq}`;
    const frame = `id: ${seqId}\nevent: ${eventName}\ndata: ${JSON.stringify({ ts: Date.now(), ...clean })}\n\n`;
    for (const res of [...this.clients]) {
      try {
        res.write(frame);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  hasMaskEndpoint() {
    return this.usingDefaultMaskEndpoints ? this.maskServices.length > 0 : this.maskEndpoints.length > 0;
  }

  getMaskEndpoints() {
    return this._resolveActiveTargets().map((t) => t.url);
  }

  getCircuitState(nowMs = Date.now()) {
    const out = {};
    for (const [url, entry] of this.endpointCircuit.entries()) {
      const remainingMs = Math.max(0, entry.offlineUntil - nowMs);
      out[url] = {
        offline: remainingMs > 0,
        remainingMs,
        failures: entry.failures,
        lastReason: entry.lastReason,
      };
    }
    return out;
  }

  resetCircuitBreaker(url = null) {
    if (url) this.endpointCircuit.delete(url);
    else this.endpointCircuit.clear();
  }

  async _postMaskEndpoint(
    targetInput,
    payload,
    timeoutMs,
    { allowDefault404Skip = false, allow401Retry = true } = {}
  ) {
    const target =
      typeof targetInput === "string"
        ? { url: targetInput, serviceDesc: null, tokenHeader: "", token: "", runtimeFound: false }
        : targetInput;
    const url = target.url;
    const isBegin = payload.action === "begin" || payload.phase === "mask_start";

    const now = Date.now();
    const cb = this.endpointCircuit.get(url);
    if (cb && now < cb.offlineUntil) {
      return {
        url,
        acked: true,
        skipped: true,
        offline: true,
        circuitOpen: true,
        reason: cb.lastReason || "CIRCUIT_OPEN_OFFLINE",
      };
    }

    const headers = { "Content-Type": "application/json" };
    if (target.tokenHeader && target.token) {
      headers[target.tokenHeader] = target.token;
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });

      // #19 A4: On 401, re-read runtime.json ONCE and retry (peer may have restarted with a new token)
      if (resp.status === 401 && allow401Retry && target.serviceDesc) {
        clearTimeout(timer);
        const refreshed = discoverServiceRuntime(target.serviceDesc, this.appDataDir);
        if (refreshed.found && (refreshed.token !== target.token || refreshed.url !== target.url)) {
          return this._postMaskEndpoint(
            {
              url: refreshed.url,
              serviceDesc: target.serviceDesc,
              tokenHeader: refreshed.tokenHeader,
              token: refreshed.token,
              runtimeFound: true,
            },
            payload,
            timeoutMs,
            { allowDefault404Skip, allow401Retry: false }
          );
        }
        return { url, acked: false, online: true, reason: "HTTP_401" };
      }

      if (!resp.ok) {
        if (resp.status === 404 && allowDefault404Skip) {
          this.endpointCircuit.set(url, {
            offlineUntil: Date.now() + this.circuitBreakerTtlMs,
            lastReason: "HTTP_404_UNSUPPORTED",
            failures: (cb?.failures || 0) + 1,
          });
          return {
            url,
            acked: true,
            skipped: true,
            offline: true,
            unsupported: true,
            circuitTripped: true,
            reason: "HTTP_404_UNSUPPORTED",
          };
        }
        return { url, acked: false, online: true, reason: `HTTP_${resp.status}` };
      }
      const body = await resp.json().catch(() => ({}));
      const baseOk = body.acked === true || body.ok === true;
      const dwmFlushed = body.dwmFlushed === true;
      const acked = isBegin ? baseOk && dwmFlushed : baseOk;
      if (acked) {
        this.endpointCircuit.delete(url);
      }
      return {
        url,
        target,
        acked,
        online: true,
        dwmFlushed,
        reason: acked ? undefined : baseOk && isBegin && !dwmFlushed ? "MASK_DWM_NOT_FLUSHED" : "MASK_ACK_REJECTED",
        body,
      };
    } catch (err) {
      if (err?.name === "AbortError") {
        return { url, acked: false, online: true, reason: "MASK_ACK_TIMEOUT" };
      }
      if (isConnectionRefusedError(err)) {
        this.endpointCircuit.set(url, {
          offlineUntil: Date.now() + this.circuitBreakerTtlMs,
          lastReason: "ECONNREFUSED",
          failures: (cb?.failures || 0) + 1,
        });
        return {
          url,
          acked: true,
          skipped: true,
          offline: true,
          circuitTripped: true,
          reason: "ECONNREFUSED",
        };
      }
      return { url, acked: false, reason: String(err?.message || err) };
    } finally {
      clearTimeout(timer);
    }
  }

  async requestOverlayMask(phase, token, timeoutMs = this.maskTimeoutMs) {
    if (!this.hasMaskEndpoint()) {
      return { acked: true, skipped: true };
    }
    const isEnd = phase === "mask_end" || phase === "end";
    const action = isEnd ? "end" : "begin";
    const normPhase = isEnd ? "mask_end" : "mask_start";
    const targets = this._resolveActiveTargets();
    return this._postMaskEndpoint(targets[0], { action, phase: normPhase, token }, timeoutMs);
  }

  async requestOverlayMaskAll({ token, ttlMs = 3000, timeoutMs = this.maskTimeoutMs, label = "" } = {}) {
    if (!this.hasMaskEndpoint()) {
      return { acked: true, skipped: true, token, activeEndpoints: [], results: [] };
    }
    const targets = this._resolveActiveTargets();
    const payload = {
      action: "begin",
      phase: "mask_start",
      token,
      ttlMs,
      ...(label ? { label } : {}),
    };
    const settled = await Promise.allSettled(
      targets.map((target) =>
        this._postMaskEndpoint(target, payload, timeoutMs, {
          allowDefault404Skip: this.usingDefaultMaskEndpoints,
        })
      )
    );
    const results = settled.map((s, idx) =>
      s.status === "fulfilled"
        ? s.value
        : { url: targets[idx].url, acked: false, reason: String(s.reason?.message || s.reason) }
    );
    const activeTargets = results
      .filter((r) => r.online === true && r.acked === true)
      .map((r) => r.target || { url: r.url, serviceDesc: null, tokenHeader: "", token: "" });
    const activeEndpoints = activeTargets.map((t) => t.url);
    const failed = results.filter((r) => r.acked !== true);
    if (failed.length > 0) {
      if (activeTargets.length > 0) {
        await this.releaseOverlayMaskAll({ token, endpoints: activeTargets, timeoutMs, label }).catch(() => {});
      }
      return {
        acked: false,
        token,
        reason: failed[0].reason || "MASK_ACK_FAILED",
        failed,
        results,
        activeEndpoints: [],
        activeTargets: [],
      };
    }
    return {
      acked: true,
      token,
      activeEndpoints,
      activeTargets,
      results,
      allOffline: activeEndpoints.length === 0,
    };
  }

  async releaseOverlayMaskAll({ token, endpoints = null, timeoutMs = this.maskTimeoutMs, label = "" } = {}) {
    const targets = Array.isArray(endpoints) ? endpoints : this._resolveActiveTargets();
    if (targets.length === 0) {
      return { ok: true, skipped: true, token, results: [] };
    }
    const payload = {
      action: "end",
      phase: "mask_end",
      token,
      ...(label ? { label } : {}),
    };
    const settled = await Promise.allSettled(
      targets.map((target) =>
        this._postMaskEndpoint(target, payload, timeoutMs, {
          allowDefault404Skip: this.usingDefaultMaskEndpoints,
        })
      )
    );
    const results = settled.map((s, idx) =>
      s.status === "fulfilled"
        ? s.value
        : {
            url: typeof targets[idx] === "string" ? targets[idx] : targets[idx].url,
            acked: false,
            reason: String(s.reason?.message || s.reason),
          }
    );
    return { ok: true, token, results };
  }

  async close() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const res of [...this.clients]) {
      try { res.end(); } catch {}
    }
    this.clients.clear();
    if (this.server) {
      this.server.closeAllConnections?.();
      await new Promise((resolve) => this.server.close(() => resolve()));
      this.server = null;
      this.boundPort = 0;
    }
    this._cleanupRuntimeJsonIfOwned();
  }
}
