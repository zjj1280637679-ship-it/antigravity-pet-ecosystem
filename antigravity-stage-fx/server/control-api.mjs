/**
 * Standalone Loopback Control + Mask-ACK HTTP API & Generic SSE Subscriber.
 * Enforces LOOPBACK-AUTH v2 (Host, exact same-origin CORS, unconditional token, A6 image validation),
 * CONFIG-PATCH v2 (incremental patches only), and BUILD-ID exposure.
 */
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT, readBuildInfo } from "../kernel/spec-loader.mjs";

const MAX_CUSTOM_IMAGE_BYTES = 32 * 1024 * 1024;
const ALLOWED_CUSTOM_IMAGE_EXTS = new Set([".png", ".webp"]);

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 128 * 1024) {
        reject(new Error("request_body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

export function isAllowedLoopbackHost(host, actualPort) {
  if (!host || typeof host !== "string" || !actualPort || actualPort <= 0) return false;
  const trimmed = host.trim();
  if (!trimmed || trimmed.includes("\r") || trimmed.includes("\n")) return false;
  const lower = trimmed.toLowerCase();
  return (
    lower === `127.0.0.1:${actualPort}` ||
    lower === `localhost:${actualPort}` ||
    lower === `[::1]:${actualPort}`
  );
}

export function isExactSameOrigin(origin, actualPort) {
  if (!origin || typeof origin !== "string" || !actualPort || actualPort <= 0) return false;
  const trimmed = origin.trim();
  if (!trimmed || trimmed.includes("\r") || trimmed.includes("\n")) return false;
  const lower = trimmed.toLowerCase();
  return (
    lower === `http://127.0.0.1:${actualPort}` ||
    lower === `http://localhost:${actualPort}` ||
    lower === `http://[::1]:${actualPort}`
  );
}

function constantTimeTokenEq(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function requiresSessionToken(method, urlPath) {
  const upper = String(method || "GET").toUpperCase();
  if (upper === "OPTIONS") return false;
  if (upper !== "GET") return true;
  return (
    urlPath === "/api/config" ||
    urlPath === "/api/events" ||
    urlPath === "/api/custom-atlas" ||
    urlPath === "/api/custom-sprite" ||
    urlPath === "/api/shutdown"
  );
}

export function validateCustomImagePath(filePath) {
  if (typeof filePath !== "string") {
    return { ok: false, reason: "invalid_type" };
  }
  const trimmed = filePath.trim();
  if (!trimmed) return { ok: false, reason: "empty_path" };
  if (trimmed.includes("\0")) return { ok: false, reason: "invalid_path_nul" };
  if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
    return { ok: false, reason: "unc_or_device_path_forbidden" };
  }
  if (!/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return { ok: false, reason: "path_must_be_local_absolute" };
  }
  const ext = path.extname(trimmed).toLowerCase();
  if (!ALLOWED_CUSTOM_IMAGE_EXTS.has(ext)) {
    return { ok: false, reason: "unsupported_image_extension" };
  }
  let stat;
  try {
    stat = fs.statSync(trimmed);
  } catch {
    return { ok: false, reason: "file_not_found" };
  }
  if (!stat.isFile()) {
    return { ok: false, reason: "not_a_regular_file" };
  }
  if (stat.size > MAX_CUSTOM_IMAGE_BYTES) {
    return { ok: false, reason: "file_too_large" };
  }
  return { ok: true, resolved: path.resolve(trimmed), ext };
}

function injectTokenHtml(buf, token) {
  if (!token) return buf;
  const html = buf.toString("utf8");
  const safeTok = JSON.stringify(token);
  const snippet = `<script>(function(){const t=${safeTok};window.__SFX_TOKEN__=t;const f=window.fetch.bind(window);window.fetch=function(i,n){try{const u=new URL(typeof i==="string"?i:(i&&i.url)||"",window.location.href);if(u.origin===window.location.origin){n=Object.assign({},n||{});const h=new Headers(n.headers||(typeof Request!=="undefined"&&i instanceof Request?i.headers:undefined));if(!h.has("X-SFX-Token"))h.set("X-SFX-Token",t);n.headers=h;}}catch(_e){}return f(i,n);};})();</script>`;
  if (/<head>/i.test(html)) {
    return Buffer.from(html.replace(/<head>/i, (m) => `${m}\n${snippet}`), "utf8");
  }
  return Buffer.from(`${snippet}\n${html}`, "utf8");
}

function sendJson(res, status, obj, corsOrigin = null) {
  const payload = JSON.stringify(obj);
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload, "utf8"),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
  if (corsOrigin) {
    headers["Access-Control-Allow-Origin"] = corsOrigin;
    headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Content-Type, X-SFX-Token";
  }
  res.writeHead(status, headers);
  res.end(payload);
}

const ASSET_MIME_TYPES = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

function serveLocalImageFile(res, filePath, corsOrigin = null) {
  if (!filePath || typeof filePath !== "string" || !filePath.trim()) {
    return sendJson(res, 404, { ok: false, error: "custom_asset_not_configured" }, corsOrigin);
  }
  const check = validateCustomImagePath(filePath);
  if (!check.ok) {
    const status = check.reason === "file_not_found" ? 404 : 403;
    return sendJson(
      res,
      status,
      { ok: false, error: "custom_asset_not_found", reason: check.reason },
      corsOrigin
    );
  }
  const buf = fs.readFileSync(check.resolved);
  const headers = {
    "Content-Type": check.ext === ".webp" ? "image/webp" : "image/png",
    "Content-Length": buf.length,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
  if (corsOrigin) {
    headers["Access-Control-Allow-Origin"] = corsOrigin;
  }
  res.writeHead(200, headers);
  return res.end(buf);
}

export class StageControlApi {
  constructor({ fsm, overlay, token = null, getBuildStatus = null }) {
    this.fsm = fsm;
    this.overlay = overlay;
    this.token = typeof token === "string" && token.trim() ? token.trim() : crypto.randomBytes(32).toString("hex");
    this.startedAt = Date.now();
    this.buildId = readBuildInfo(REPO_ROOT).buildId;
    this.getBuildStatus = typeof getBuildStatus === "function" ? getBuildStatus : null;
    this.server = null;
    this.port = 0;
    this.sseAbort = null;
    this.sseUrl = null;
    this.bootId = `${process.pid}-${this.startedAt}`;
    this.sseSeq = 0;
    this.sseClients = new Set();
  }

  get baseUrl() {
    return this.port > 0 ? `http://127.0.0.1:${this.port}` : null;
  }

  _buildMeta() {
    if (this.getBuildStatus) {
      const b = this.getBuildStatus();
      return {
        buildId: b?.buildId || this.buildId,
        startedAt: b?.startedAt || this.startedAt,
        stale: Boolean(b?.stale),
      };
    }
    return {
      buildId: this.buildId,
      startedAt: this.startedAt,
      stale: false,
    };
  }

  async start(preferredPort = 0) {
    if (this.server) return this.baseUrl;

    const createServer = () =>
      http.createServer(async (req, res) => {
        try {
          const actualPort = this.port;

          // LOOPBACK-AUTH v2 (A1): Strict Host validation bound to actual listening port
          const rawHost = String(req.headers.host || "").trim();
          if (!isAllowedLoopbackHost(rawHost, actualPort)) {
            return sendJson(res, 403, { ok: false, error: "bad_host" });
          }

          // LOOPBACK-AUTH v2 (A2): Strict Fetch-Metadata & exact same-origin validation
          const secFetchSite = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();
          if (secFetchSite === "cross-site") {
            return sendJson(res, 403, { ok: false, error: "forbidden_origin" });
          }
          const rawOrigin = String(req.headers.origin || "").trim();
          let corsOrigin = null;
          if (rawOrigin) {
            if (!isExactSameOrigin(rawOrigin, actualPort)) {
              return sendJson(res, 403, { ok: false, error: "forbidden_origin" });
            }
            corsOrigin = rawOrigin;
          }
          if (req.method === "OPTIONS") {
            const headers = {
              Vary: "Origin",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            };
            if (corsOrigin) {
              headers["Access-Control-Allow-Origin"] = corsOrigin;
              headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
              headers["Access-Control-Allow-Headers"] = "Content-Type, X-SFX-Token";
            }
            res.writeHead(204, headers);
            return res.end();
          }

          const parsedUrl = new URL(req.url || "/", `http://127.0.0.1:${actualPort || 80}`);
          const urlPath = parsedUrl.pathname;

          // LOOPBACK-AUTH v2 (A3): Unconditional session token check on all non-GET and sensitive GETs
          const headerToken = String(req.headers["x-sfx-token"] || "").trim();
          const queryToken = req.method === "GET" ? String(parsedUrl.searchParams.get("token") || "").trim() : "";
          const providedToken = headerToken || queryToken;
          const tokenValid = providedToken ? constantTimeTokenEq(providedToken, this.token) : false;

          if ((requiresSessionToken(req.method, urlPath) && !tokenValid) || (providedToken && !tokenValid)) {
            return sendJson(res, 401, { ok: false, error: "unauthorized_token" }, corsOrigin);
          }

          const staticHeaders = (contentType, len) => {
            const h = {
              "Content-Type": contentType,
              "Content-Length": len,
              "X-Content-Type-Options": "nosniff",
              "Cache-Control": "no-store",
              Vary: "Origin",
            };
            if (corsOrigin) h["Access-Control-Allow-Origin"] = corsOrigin;
            return h;
          };

          if (req.method === "GET" && (urlPath === "/" || urlPath === "/settings" || urlPath === "/settings.html")) {
            const htmlPath = path.join(REPO_ROOT, "ui", "settings.html");
            if (fs.existsSync(htmlPath)) {
              const buf = injectTokenHtml(fs.readFileSync(htmlPath), this.token);
              res.writeHead(200, staticHeaders("text/html; charset=utf-8", buf.length));
              return res.end(buf);
            }
          }

          if (req.method === "GET" && (urlPath === "/stage" || urlPath === "/stage.html")) {
            const stagePath = path.join(REPO_ROOT, "ui", "stage.html");
            if (fs.existsSync(stagePath)) {
              const buf = injectTokenHtml(fs.readFileSync(stagePath), this.token);
              res.writeHead(200, staticHeaders("text/html; charset=utf-8", buf.length));
              return res.end(buf);
            }
            return sendJson(res, 404, { ok: false, error: "stage_not_found" }, corsOrigin);
          }

          if (req.method === "GET" && urlPath === "/api/catalog") {
            const catPath = path.join(REPO_ROOT, "specs", "skins-catalog.json");
            const buf = fs.readFileSync(catPath);
            res.writeHead(200, staticHeaders("application/json; charset=utf-8", buf.length));
            return res.end(buf);
          }

          if (req.method === "GET" && urlPath === "/api/policies") {
            const out = {};
            if (this.fsm.kinSpec?.placement) out.placement = this.fsm.kinSpec.placement;
            if (this.fsm.choreoSpec?.typingPointerPolicies) {
              out.typingPointerPolicies = this.fsm.choreoSpec.typingPointerPolicies;
            }
            const afp = this.fsm.choreoSpec?.actorFxPolicies || this.fsm.skinsSpec?.actorFxPolicies;
            if (afp) out.actorFxPolicies = afp;
            if (this.fsm.choreoSpec?.injectedSourceFilters) {
              out.injectedSourceFilters = this.fsm.choreoSpec.injectedSourceFilters;
            }
            return sendJson(res, 200, out, corsOrigin);
          }

          if (req.method === "GET" && urlPath === "/api/custom-atlas") {
            return serveLocalImageFile(res, this.fsm.config.customAtlasPath, corsOrigin);
          }

          if (req.method === "GET" && urlPath === "/api/custom-sprite") {
            return serveLocalImageFile(res, this.fsm.config.customSpritePath, corsOrigin);
          }

          if (req.method === "GET" && urlPath.startsWith("/assets/")) {
            const rel = decodeURIComponent(urlPath.slice(8)).replace(/^\/+/, "");
            const assetsRoot = path.resolve(REPO_ROOT, "assets");
            const full = path.resolve(assetsRoot, rel);
            if ((full === assetsRoot || full.startsWith(assetsRoot + path.sep)) && fs.existsSync(full) && fs.statSync(full).isFile()) {
              const ext = path.extname(full).toLowerCase();
              const ct = ASSET_MIME_TYPES[ext] || "application/octet-stream";
              const buf = fs.readFileSync(full);
              res.writeHead(200, staticHeaders(ct, buf.length));
              return res.end(buf);
            }
            return sendJson(res, 404, { ok: false, error: "asset_not_found" }, corsOrigin);
          }

          if (req.method === "GET" && (urlPath === "/health" || urlPath === "/healthz" || urlPath === "/status")) {
            const ov = this.overlay.isRunning() ? await this.overlay.send("status").catch(() => null) : null;
            const meta = this._buildMeta();
            return sendJson(
              res,
              200,
              {
                ok: true,
                service: "stage-fx",
                buildId: meta.buildId,
                startedAt: meta.startedAt,
                stale: meta.stale,
                state: this.fsm.state,
                skin: this.fsm.config.skin,
                variant: this.fsm.config.variant || "",
                variants: { ...(this.fsm.config.variants || {}) },
                customAtlasPath: this.fsm.config.customAtlasPath || "",
                customSpritePath: this.fsm.config.customSpritePath || "",
                watchMode: this.fsm.config.watchMode,
                actorFxPolicy: this.fsm.config.actorFxPolicy || "auto",
                aiSessionActive: Boolean(ov?.aiSessionActive),
                osCursorSuppressed: Boolean(ov?.osCursorSuppressed),
                ignoredHumanEvents: ov?.ignoredHumanEvents ?? 0,
                hookEventCount: ov?.hookEventCount ?? 0,
                metrics: ov?.metrics ?? {},
                overlayRunning: this.overlay.isRunning(),
              },
              corsOrigin
            );
          }

          if (req.method === "GET" && urlPath === "/api/config") {
            return sendJson(
              res,
              200,
              {
                ok: true,
                config: { ...this.fsm.config, variants: { ...(this.fsm.config.variants || {}) } },
              },
              corsOrigin
            );
          }

          if (req.method === "GET" && urlPath === "/api/events") {
            if (this.sseClients.size >= 16) {
              return sendJson(res, 429, { ok: false, error: "too_many_sse_clients" }, corsOrigin);
            }
            const headers = {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-cache, no-store",
              Connection: "keep-alive",
              "X-Content-Type-Options": "nosniff",
              Vary: "Origin",
            };
            if (corsOrigin) {
              headers["Access-Control-Allow-Origin"] = corsOrigin;
            }
            res.writeHead(200, headers);
            const snap = {
              ok: true,
              service: "stage-fx",
              bootId: this.bootId,
              seq: ++this.sseSeq,
              state: this.fsm.state,
              config: { ...this.fsm.config, variants: { ...(this.fsm.config.variants || {}) } },
            };
            res.write(`id: ${this.bootId}:${snap.seq}\nevent: state_snapshot\ndata: ${JSON.stringify(snap)}\n\n`);
            const hb = setInterval(() => {
              if (!res.writableEnded) res.write(": heartbeat\n\n");
            }, 15000);
            hb.unref();
            const entry = { res, hb };
            this.sseClients.add(entry);
            req.on("close", () => {
              clearInterval(hb);
              this.sseClients.delete(entry);
            });
            return;
          }

          if (req.method === "POST" && urlPath === "/api/preview") {
            const body = await readJsonBody(req);
            if (this.overlay.isRunning()) await this.overlay.send("preview", body);
            return sendJson(res, 200, { ok: true, previewStarted: true }, corsOrigin);
          }

          if (req.method === "POST" && urlPath === "/api/handoff/prepare") {
            const body = await readJsonBody(req);
            const ov = this.overlay.isRunning()
              ? await this.overlay.send("handoff_prepare", body)
              : { ok: true, ready: true, handoffId: body.handoffId || "" };
            return sendJson(res, 200, { ok: true, ...ov }, corsOrigin);
          }

          if (req.method === "POST" && urlPath === "/api/lease/release") {
            const body = await readJsonBody(req);
            const ov = this.overlay.isRunning()
              ? await this.overlay.send("config", { ...body, persist: false, releaseLease: true })
              : { ok: true, released: true };
            return sendJson(res, 200, { ok: true, released: true, ...ov }, corsOrigin);
          }

          if (req.method === "POST" && urlPath === "/api/restore-cursor") {
            const ov = this.overlay.isRunning() ? await this.overlay.send("restore_cursor") : { ok: true, restored: true };
            return sendJson(res, 200, { ok: true, restored: true, renderer: ov }, corsOrigin);
          }

          if (req.method === "GET" && urlPath === "/probe") {
            const rendererStatus = this.overlay.isRunning()
              ? await this.overlay.send("status").catch(() => null)
              : null;
            const meta = this._buildMeta();
            return sendJson(
              res,
              200,
              {
                ok: true,
                buildId: meta.buildId,
                startedAt: meta.startedAt,
                stale: meta.stale,
                fsm: this.fsm.probeSnapshot(),
                renderer: rendererStatus,
                sseUrl: this.sseUrl,
              },
              corsOrigin
            );
          }

          if (req.method === "POST" && urlPath === "/api/capture-mask") {
            const body = await readJsonBody(req);
            const isEnd = body.phase === "mask_end" || body.action === "end";
            if (isEnd) {
              const fsmRes = this.fsm.endMask(body.token || null);
              const ovRes = this.overlay.isRunning()
                ? await this.overlay.send("mask_end", { token: body.token || "" })
                : { ok: true, acked: true, dwmFlushed: true, masked: false };
              return sendJson(
                res,
                200,
                {
                  ok: true,
                  acked: true,
                  dwmFlushed: Boolean(ovRes.dwmFlushed !== false),
                  phase: "mask_end",
                  state: fsmRes.state,
                  alpha: fsmRes.alpha,
                  renderer: ovRes,
                },
                corsOrigin
              );
            }
            const fsmRes = this.fsm.beginMask(body.token || null, body.ttlMs || 8000);
            const ovRes = this.overlay.isRunning()
              ? await this.overlay.send("mask_begin", {
                  token: fsmRes.token,
                  ttlMs: body.ttlMs || 8000,
                })
              : { ok: true, acked: true, dwmFlushed: true, masked: true, mask_ms: 0 };
            return sendJson(
              res,
              200,
              {
                ok: true,
                acked: Boolean(ovRes.acked !== false),
                dwmFlushed: Boolean(ovRes.dwmFlushed !== false),
                phase: "mask_start",
                token: fsmRes.token,
                state: fsmRes.state,
                alpha: fsmRes.alpha,
                mask_ms: ovRes.mask_ms ?? 0,
              },
              corsOrigin
            );
          }

          if (req.method === "POST" && urlPath === "/api/cue") {
            const body = await readJsonBody(req);
            const result = await this.handleCue(body, "http_api");
            return sendJson(res, 200, { ok: true, ...result }, corsOrigin);
          }

          if (req.method === "POST" && urlPath === "/api/config") {
            const body = await readJsonBody(req);
            // LOOPBACK-AUTH v2 (A6): Validate non-empty custom image paths
            for (const key of ["customSpritePath", "customAtlasPath"]) {
              if (typeof body[key] === "string" && body[key].trim().length > 0) {
                const check = validateCustomImagePath(body[key]);
                if (!check.ok) {
                  return sendJson(
                    res,
                    400,
                    { ok: false, error: "invalid_custom_image_path", field: key, reason: check.reason },
                    corsOrigin
                  );
                }
              }
            }
            const cfgRes = this.fsm.setConfig(body);
            // CONFIG-PATCH v2 (B1): Forward ONLY incremental caller fields, NEVER cached full config
            if (this.overlay.isRunning()) {
              await this.overlay.send("config", body);
            }
            return sendJson(res, 200, { ok: true, config: cfgRes.config }, corsOrigin);
          }

          return sendJson(res, 404, { ok: false, error: "not_found" }, corsOrigin);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
        }
      });

    const listenOn = (port) =>
      new Promise((resolve, reject) => {
        const srv = createServer();
        srv.once("error", reject);
        srv.listen(port, "127.0.0.1", () => {
          srv.unref();
          this.server = srv;
          const addr = srv.address();
          this.port = typeof addr === "object" && addr ? addr.port : port;
          resolve(this.baseUrl);
        });
      });

    try {
      return await listenOn(preferredPort);
    } catch {
      return await listenOn(0);
    }
  }

  async handleCue(payload = {}, source = "api") {
    const kind = payload.kind || "move";
    if (kind === "takeover_end") {
      const res = this.fsm.endTakeover();
      if (this.overlay.isRunning()) {
        await this.overlay.send("cue", { kind: "move", mood: "idle", banner: "已恢复待机守望", source });
      }
      return res;
    }

    const res = this.fsm.applyCue(
      {
        kind,
        x: typeof payload.x === "number" ? payload.x : null,
        y: typeof payload.y === "number" ? payload.y : null,
        delta: typeof payload.delta === "number" ? payload.delta : 0,
        source,
      },
      Date.now()
    );
    if (res.applied && this.overlay.isRunning()) {
      await this.overlay.send("cue", {
        ...res.command,
        banner: payload.banner || res.command.banner,
      });
    }
    return res;
  }

  /**
   * Optional generic SSE stream subscriber (decoupled URL-only integration).
   * Translates generic JSON telemetry events into StageFx cues or Mask-ACK transitions.
   */
  subscribeSse(url) {
    this.unsubscribeSse();
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(parsed.hostname)) {
      throw new Error("为安全起见，SSE 订阅仅允许本机 loopback http://127.0.0.1 或 http://localhost URL");
    }

    const ac = new AbortController();
    this.sseAbort = ac;
    this.sseUrl = url;

    const req = http.get(url, { signal: ac.signal, headers: { Accept: "text/event-stream" } }, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf("\n\n")) !== -1) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          this._processSseFrame(frame).catch(() => {});
        }
      });
    });
    req.on("error", () => {});
    return { subscribed: true, url };
  }

  async _processSseFrame(frame) {
    const dataLines = frame
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim());
    if (dataLines.length === 0) return;
    let ev;
    try {
      ev = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }

    const type = String(ev.type || ev.event || "");
    if (type.endsWith("mask_start")) {
      const r = this.fsm.beginMask(ev.token || null, ev.ttlMs || 8000);
      if (this.overlay.isRunning()) await this.overlay.send("mask_begin", { token: r.token, ttlMs: ev.ttlMs || 8000 });
      return;
    }
    if (type.endsWith("mask_end")) {
      this.fsm.endMask(ev.token || null);
      if (this.overlay.isRunning()) await this.overlay.send("mask_end", { token: ev.token || "" });
      return;
    }

    const map = {
      move: "move",
      down: "down",
      up: "up",
      click: "click",
      wheel: "wheel",
      key_pulse: "key_pulse",
      success: "success",
      error: "error",
      preempt: "preempt",
      takeover: "takeover",
      takeover_end: "takeover_end",
      action_start: "move",
      target_verified: ev.verdict === "mismatched" ? "error" : "success",
      human_preempt: "preempt",
      takeover_begin: "takeover",
    };
    const suffix = type.includes(".") ? type.split(".").pop() : type;
    const mapped = map[suffix];
    if (mapped) {
      await this.handleCue({ kind: mapped, x: ev.x, y: ev.y, delta: ev.delta, banner: ev.banner }, "sse");
    }
  }

  unsubscribeSse() {
    if (this.sseAbort) {
      try {
        this.sseAbort.abort();
      } catch {}
      this.sseAbort = null;
    }
    this.sseUrl = null;
    return { subscribed: false };
  }

  async close() {
    this.unsubscribeSse();
    for (const entry of this.sseClients) {
      clearInterval(entry.hb);
      try { entry.res.end(); } catch {}
    }
    this.sseClients.clear();
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(() => resolve()));
    this.server = null;
    this.port = 0;
  }
}
