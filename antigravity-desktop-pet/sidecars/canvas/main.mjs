#!/usr/bin/env node
/**
 * Native Antigravity AUX_PANE UI Sidecar for antigravity-desktop-pet.
 * 100% standalone, zero npm deps, zero cross-plugin coupling (DPET-INV-02).
 * Proxies strictly to the Desktop Pet daemon (http://127.0.0.1:19530 by default)
 * with dynamic runtime.json X-DPET-Token forwarding, POST query preservation,
 * dynamic /api/asset serving, and opt-in autoLaunchDaemon preferences.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DesktopPetClient, DEFAULT_HTTP_PORT } from "../../server/pet-client.mjs";

async function loadSidecarSdk() {
  try {
    return await import("sidecar_sdk");
  } catch (err) {
    const searchDirs = [
      ...(process.env.NODE_PATH || "").split(path.delimiter).filter(Boolean),
      path.join(os.homedir(), ".gemini", "antigravity", "lib", "node_modules"),
    ];
    for (const dir of searchDirs) {
      const candidate = path.join(dir, "sidecar_sdk", "index.mjs");
      if (fs.existsSync(candidate)) {
        return await import(pathToFileURL(candidate).href);
      }
    }
    throw err;
  }
}

const { SidecarApp, Response } = await loadSidecarSdk();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, "..", "..");
const EXPLICIT_UPSTREAM_BASE = process.env.DESKTOP_PET_URL
  ? process.env.DESKTOP_PET_URL.replace(/\/+$/, "")
  : "";
const UPSTREAM_TIMEOUT_MS = 1500;
const requestContext = new AsyncLocalStorage();
let prefsTmpSeq = 1;
const SIDECAR_STARTED_AT = Date.now();

function readBuildId() {
  try {
    const raw = fs.readFileSync(path.join(PLUGIN_ROOT, "build-info.json"), "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.buildId === "string" && parsed.buildId.trim()) {
      return parsed.buildId.trim();
    }
  } catch {
    // Missing build-info.json -> dev
  }
  return "dev";
}
const SIDECAR_BUILD_ID = readBuildId();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || "application/octet-stream";
}

function readRuntimeInfo() {
  try {
    const raw = fs.readFileSync(getRuntimeFilePath(), "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const port = Number(parsed.port);
    const token = typeof parsed.token === "string" ? parsed.token.trim() : "";
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return {
      pid: Number(parsed.pid) || 0,
      port,
      token,
      startedAt: Number(parsed.startedAt) || 0,
    };
  } catch {
    return null;
  }
}

function resolveUpstreamTarget() {
  const rt = readRuntimeInfo();
  if (EXPLICIT_UPSTREAM_BASE) {
    let port = DEFAULT_HTTP_PORT;
    try {
      const u = new URL(EXPLICIT_UPSTREAM_BASE);
      port = u.port ? Number(u.port) : (u.protocol === "https:" ? 443 : 80);
    } catch {
      port = DEFAULT_HTTP_PORT;
    }
    const token = rt && rt.port === port ? rt.token : "";
    return { baseUrl: EXPLICIT_UPSTREAM_BASE, port, token };
  }
  if (rt) {
    return { baseUrl: `http://127.0.0.1:${rt.port}`, port: rt.port, token: rt.token };
  }
  return {
    baseUrl: `http://127.0.0.1:${DEFAULT_HTTP_PORT}`,
    port: DEFAULT_HTTP_PORT,
    token: "",
  };
}

function resolveUpstreamPort() {
  return resolveUpstreamTarget().port;
}

function resolveDataDir() {
  if (process.env.APPDATA && process.env.APPDATA.trim()) {
    return path.join(process.env.APPDATA.trim(), "antigravity-desktop-pet");
  }
  const home = (process.env.USERPROFILE && process.env.USERPROFILE.trim()) || os.homedir();
  return path.join(home, ".config", "antigravity-desktop-pet");
}

function getRuntimeFilePath() {
  return path.join(resolveDataDir(), "runtime.json");
}

function getSidecarPrefsPath() {
  return path.join(resolveDataDir(), "sidecar-prefs.json");
}

function readRuntimeToken() {
  return resolveUpstreamTarget().token;
}

function readSidecarPrefs() {
  const defaults = { autoLaunchDaemon: false };
  try {
    const raw = fs.readFileSync(getSidecarPrefsPath(), "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return {
        autoLaunchDaemon: Boolean(parsed.autoLaunchDaemon),
      };
    }
  } catch {
    // Missing or unreadable -> defaults
  }
  return defaults;
}

function writeSidecarPrefsAtomic(prefs) {
  const dataDir = resolveDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  const dstPath = getSidecarPrefsPath();
  const normalized = {
    autoLaunchDaemon: Boolean(prefs?.autoLaunchDaemon),
  };
  const payload = JSON.stringify(normalized, null, 2) + "\n";
  const tmpPath = path.join(dataDir, `sidecar-prefs.${process.pid}.${prefsTmpSeq++}.tmp`);
  fs.writeFileSync(tmpPath, payload, { encoding: "utf8" });

  let lastErr = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      fs.renameSync(tmpPath, dstPath);
      return normalized;
    } catch (err) {
      lastErr = err;
      const retryable = err && (err.code === "EPERM" || err.code === "EACCES" || err.code === "EBUSY");
      if (!retryable || attempt === 5) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1));
    }
  }
  try {
    fs.rmSync(tmpPath, { force: true });
  } catch {
    // ignore cleanup error
  }
  throw lastErr || new Error("sidecar_prefs_write_failed");
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    contentType: "application/json; charset=utf-8",
    headers: { "Cache-Control": "no-store" },
  });
}

async function proxyToDaemon(pathname, method = "GET", data = null) {
  const upperMethod = String(method || "GET").toUpperCase();
  const ctx = requestContext.getStore();

  const buildTargetUrl = (baseUrl) => {
    const targetUrl = new URL(`${baseUrl}${pathname}`);
    // Preserve incoming query parameters for BOTH GET and POST requests (PYF-13)
    if (ctx && ctx.searchParams) {
      for (const [key, value] of ctx.searchParams.entries()) {
        targetUrl.searchParams.append(key, value);
      }
    }
    if (upperMethod === "GET" && data && typeof data === "object") {
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined && value !== null && !targetUrl.searchParams.has(key)) {
          targetUrl.searchParams.set(key, String(value));
        }
      }
    }
    return targetUrl;
  };

  const doAttempt = async (target) => {
    const headers = {};
    if (target.token) {
      headers["X-DPET-Token"] = target.token;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const fetchOpts = {
        method: upperMethod,
        headers,
        signal: controller.signal,
      };
      if (upperMethod !== "GET" && upperMethod !== "HEAD") {
        headers["Content-Type"] = "application/json";
        fetchOpts.body = JSON.stringify(data || {});
      }
      const res = await fetch(buildTargetUrl(target.baseUrl), fetchOpts);
      const buf = Buffer.from(await res.arrayBuffer());
      const contentType = res.headers.get("content-type") || "application/octet-stream";
      return { status: res.status, buf, contentType };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let target = resolveUpstreamTarget();
    let res = await doAttempt(target);
    // LOOPBACK-AUTH v2 A4: on 401, re-read runtime.json ONCE and retry
    if (res.status === 401) {
      const refreshed = resolveUpstreamTarget();
      if (refreshed.token && (refreshed.token !== target.token || refreshed.baseUrl !== target.baseUrl)) {
        target = refreshed;
        res = await doAttempt(target);
      }
    }
    return new Response(res.buf, {
      status: res.status,
      contentType: res.contentType,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    const reason = err?.name === "AbortError" ? "upstream_timeout" : (err?.message || "daemon_offline");
    return jsonResponse(
      {
        ok: false,
        offline: true,
        error: reason,
        buildId: SIDECAR_BUILD_ID,
        startedAt: SIDECAR_STARTED_AT,
      },
      503
    );
  }
}

function serveLocalFile(fullPath, { cacheControl = "no-cache" } = {}) {
  try {
    const buf = fs.readFileSync(fullPath);
    return new Response(buf, {
      status: 200,
      contentType: getMimeType(fullPath),
      headers: { "Cache-Control": cacheControl },
    });
  } catch {
    return jsonResponse({ ok: false, error: "file_not_found" }, 404);
  }
}

function serveDynamicAsset(relInput) {
  if (typeof relInput !== "string") {
    return jsonResponse({ ok: false, error: "forbidden_asset_path" }, 403);
  }
  const trimmed = relInput.trim();
  if (!trimmed || trimmed.includes("\0")) {
    return jsonResponse({ ok: false, error: "forbidden_asset_path" }, 403);
  }
  const normalized = trimmed.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.includes("..")
  ) {
    return jsonResponse({ ok: false, error: "forbidden_asset_path" }, 403);
  }

  let baseDirName = "assets";
  let subRel = normalized;
  if (normalized.startsWith("assets/")) {
    baseDirName = "assets";
    subRel = normalized.slice("assets/".length);
  } else if (normalized.startsWith("ui/")) {
    baseDirName = "ui";
    subRel = normalized.slice("ui/".length);
  }

  const segments = subRel.split("/");
  if (segments.length === 0 || segments.some((s) => !s || s === "." || s === "..")) {
    return jsonResponse({ ok: false, error: "forbidden_asset_path" }, 403);
  }

  const allowedRoot = path.join(PLUGIN_ROOT, baseDirName);
  let realRoot;
  try {
    realRoot = fs.realpathSync(allowedRoot);
  } catch {
    return jsonResponse({ ok: false, error: "asset_not_found" }, 404);
  }

  const candidate = path.resolve(realRoot, ...segments);
  const relCheck = path.relative(realRoot, candidate);
  if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
    return jsonResponse({ ok: false, error: "forbidden_asset_path" }, 403);
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(candidate);
  } catch {
    return jsonResponse({ ok: false, error: "asset_not_found" }, 404);
  }

  const realRel = path.relative(realRoot, realTarget);
  if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) {
    return jsonResponse({ ok: false, error: "forbidden_asset_path" }, 403);
  }

  try {
    if (!fs.statSync(realTarget).isFile()) {
      return jsonResponse({ ok: false, error: "asset_not_found" }, 404);
    }
  } catch {
    return jsonResponse({ ok: false, error: "asset_not_found" }, 404);
  }

  const cacheControl = baseDirName === "ui" ? "no-store" : "no-cache";
  return serveLocalFile(realTarget, { cacheControl });
}

function buildSidecarHeadInjection() {
  return `
  <link rel="icon" type="image/svg+xml" href="/assets/logo.svg" />
  <script src="/preload.js"></script>
  <style id="dpet-sidecar-style">
    html, body {
      background:
        radial-gradient(circle at 14% 12%, rgba(56, 189, 248, 0.14), transparent 36%),
        radial-gradient(circle at 86% 18%, rgba(244, 114, 182, 0.14), transparent 38%),
        radial-gradient(circle at 50% 94%, rgba(167, 139, 250, 0.12), transparent 44%),
        #070b14 !important;
      color: #f1f5f9 !important;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", sans-serif !important;
      overflow-x: hidden !important;
    }
    body {
      margin: 0 !important;
      padding: 16px 14px 36px !important;
      min-height: 100vh !important;
    }
    .shell, .panel, .header, .brand, .brand > div, .policy-block, .toggle-row, .toggle-row > div, .avatar-card, .pill {
      min-width: 0;
    }
    .shell { width: 100%; }
    .pill { max-width: 100%; overflow-wrap: anywhere; }
    .toggle-row > div, .brand p, .panel-sub, .footer {
      overflow-wrap: anywhere;
    }
    #dpetSidecarOfflineBanner {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding: 11px 14px;
      border-radius: 14px;
      background: linear-gradient(135deg, rgba(251, 191, 36, 0.16), rgba(15, 23, 42, 0.92));
      border: 1px solid rgba(251, 191, 36, 0.48);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
      color: #fef3c7;
    }
    #dpetSidecarOfflineBanner.show { display: flex; }
    #dpetSidecarPrefsBar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding: 10px 14px;
      border-radius: 14px;
      background: rgba(15, 23, 42, 0.78);
      border: 1px solid rgba(148, 163, 184, 0.24);
      color: #e2e8f0;
      font-size: 12px;
    }
    .dpet-prefs-label {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .dpet-prefs-label strong { font-size: 12.5px; color: #f8fafc; }
    .dpet-prefs-label span { font-size: 11.5px; color: #94a3b8; }
    .dpet-offline-info {
      display: flex;
      align-items: center;
      gap: 9px;
      font-size: 12.5px;
      line-height: 1.4;
      min-width: 0;
    }
    .dpet-offline-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      flex-shrink: 0;
      background: #fbbf24;
      box-shadow: 0 0 10px rgba(251, 191, 36, 0.85);
    }
    .dpet-launch-btn {
      cursor: pointer;
      border: 1px solid rgba(56, 189, 248, 0.65);
      border-radius: 10px;
      padding: 7px 13px;
      font-size: 12px;
      font-weight: 800;
      color: #f8fafc;
      background: linear-gradient(135deg, rgba(56, 189, 248, 0.34), rgba(167, 139, 250, 0.32));
      transition: all 0.15s ease;
      white-space: nowrap;
    }
    .dpet-launch-btn:hover:not(:disabled) {
      border-color: #7dd3fc;
      transform: translateY(-1px);
      background: linear-gradient(135deg, rgba(56, 189, 248, 0.48), rgba(167, 139, 250, 0.44));
    }
    .dpet-launch-btn:disabled {
      opacity: 0.68;
      cursor: wait;
    }
    @media (max-width: 760px) {
      body { padding: 12px 10px 28px !important; }
      .shell { gap: 12px; }
      .header { padding: 14px 14px; gap: 12px; border-radius: 16px; }
      .panel { padding: 14px 14px; border-radius: 16px; }
      .brand-icon { width: 40px; height: 40px; border-radius: 11px; flex-shrink: 0; }
      .brand-icon img { width: 28px; height: 28px; }
      .brand h1 { font-size: 16px; }
      .split { grid-template-columns: 1fr; gap: 12px; }
      .avatar-grid { grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
      .avatar-stage { width: 94px; height: 94px; }
      .avatar-stage canvas { width: 94px; height: 94px; }
      .toast { right: 12px; bottom: 12px; max-width: calc(100vw - 24px); }
    }
    @media (max-width: 540px) {
      body { padding: 10px 8px 24px !important; }
      .header, .panel { padding: 12px 11px; border-radius: 14px; }
      .actions { width: 100%; }
      .actions .btn { flex: 1 1 auto; text-align: center; padding: 7px 10px; font-size: 12px; }
      .avatar-grid { grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 9px; }
      .avatar-card { padding: 11px 8px 10px; border-radius: 13px; }
      .avatar-stage { width: 88px; height: 88px; border-radius: 13px; }
      .avatar-stage canvas { width: 88px; height: 88px; }
      .range-group { grid-template-columns: 1fr; }
      .atlas-row { flex-direction: column; }
      .atlas-row input { width: 100%; min-width: 0; }
      .chips { gap: 6px; }
      .chip { padding: 6px 10px; font-size: 11.5px; }
    }
    @media (max-width: 360px) {
      .avatar-grid { grid-template-columns: 1fr; }
    }
  </style>
  <script id="dpet-sidecar-bridge">
    (function () {
      const rawFetch = window.fetch.bind(window);
      const sidecarToken = new URLSearchParams(window.location.search).get("token") || "";
      let isOffline = false;
      let wasOffline = false;
      let bannerEl = null;
      let msgEl = null;
      let launchBtn = null;
      let prefsBarEl = null;
      let autoLaunchToggle = null;
      let launching = false;

      function resolveSameOriginPath(input) {
        try {
          const rawUrl = typeof input === "string"
            ? input
            : (input && typeof input.url === "string" ? input.url : String(input));
          const u = new URL(rawUrl, window.location.origin);
          if (u.origin !== window.location.origin) return null;
          return u.pathname;
        } catch {
          return null;
        }
      }

      function ensurePrefsBar() {
        if (prefsBarEl && prefsBarEl.isConnected) return prefsBarEl;
        const host = document.querySelector(".shell") || document.body;
        if (!host) return null;

        const bar = document.createElement("div");
        bar.id = "dpetSidecarPrefsBar";
        bar.innerHTML =
          '<div class="dpet-prefs-label">' +
            '<strong>侧边栏自动唤醒桌宠 (autoLaunchDaemon)</strong>' +
            '<span>默认关闭（尊重按需启动）；开启后打开侧边栏时自动唤醒桌面进程</span>' +
          '</div>' +
          '<label class="switch"><input type="checkbox" id="dpetAutoLaunchToggle" /><span class="slider"></span></label>';

        const anchor = bannerEl && bannerEl.isConnected ? bannerEl.nextSibling : host.firstChild;
        host.insertBefore(bar, anchor);
        prefsBarEl = bar;
        autoLaunchToggle = bar.querySelector("#dpetAutoLaunchToggle");

        window.fetch("/api/sidecar-prefs")
          .then((r) => r.json())
          .then((d) => {
            if (autoLaunchToggle && d && d.ok && d.prefs) {
              autoLaunchToggle.checked = Boolean(d.prefs.autoLaunchDaemon);
            }
          })
          .catch(() => {});

        autoLaunchToggle.addEventListener("change", async (e) => {
          const enabled = Boolean(e.target.checked);
          try {
            const res = await window.fetch("/api/sidecar-prefs", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ autoLaunchDaemon: enabled }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data && data.ok && data.prefs) {
              autoLaunchToggle.checked = Boolean(data.prefs.autoLaunchDaemon);
            }
          } catch {}
        });
        return prefsBarEl;
      }

      function ensureBanner() {
        if (bannerEl && bannerEl.isConnected) return bannerEl;
        const host = document.querySelector(".shell") || document.body;
        if (!host) return null;

        const bar = document.createElement("div");
        bar.id = "dpetSidecarOfflineBanner";
        bar.setAttribute("role", "status");
        bar.innerHTML =
          '<div class="dpet-offline-info">' +
            '<span class="dpet-offline-dot"></span>' +
            '<span id="dpetOfflineText">独立桌宠进程未运行 · 可先浏览 22 种角色实时预览，或一键唤醒桌宠</span>' +
          '</div>' +
          '<button type="button" class="dpet-launch-btn" id="dpetBtnLaunch">🚀 启动独立桌宠</button>';

        host.insertBefore(bar, host.firstChild);
        bannerEl = bar;
        msgEl = bar.querySelector("#dpetOfflineText");
        launchBtn = bar.querySelector("#dpetBtnLaunch");

        launchBtn.addEventListener("click", async () => {
          if (launching) return;
          launching = true;
          launchBtn.disabled = true;
          launchBtn.textContent = "⏳ 正在启动…";
          if (msgEl) msgEl.textContent = "正在启动独立桌宠桌面进程 (127.0.0.1:19530)…";
          try {
            const res = await window.fetch("/api/sidecar-launch", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data && data.ok) {
              if (msgEl) msgEl.textContent = "独立桌宠已唤醒，正在同步配置…";
              launchBtn.textContent = "✅ 已启动";
              setTimeout(() => window.location.reload(), 260);
              return;
            }
            const errText = (data && data.error) ? data.error : ("HTTP " + res.status);
            if (msgEl) msgEl.textContent = "启动失败：" + errText;
            launchBtn.disabled = false;
            launchBtn.textContent = "🚀 重试启动独立桌宠";
          } catch (err) {
            if (msgEl) msgEl.textContent = "启动请求异常：" + (err && err.message ? err.message : String(err));
            launchBtn.disabled = false;
            launchBtn.textContent = "🚀 重试启动独立桌宠";
          } finally {
            launching = false;
          }
        });
        ensurePrefsBar();
        return bannerEl;
      }

      function applyOfflineUi(offline, detail) {
        isOffline = Boolean(offline);
        const bar = ensureBanner();
        const dot = document.getElementById("liveDot");
        const txt = document.getElementById("liveStatusText");
        const tel = document.getElementById("telemetryLine");
        if (isOffline) {
          wasOffline = true;
          if (bar) bar.classList.add("show");
          if (msgEl && !launching) {
            msgEl.textContent = detail
              ? "独立桌宠进程未启动（" + detail + "）· 点击右侧一键唤醒"
              : "独立桌宠进程未运行 · 可先浏览角色实时预览，或一键唤醒桌宠";
          }
          if (dot) dot.className = "dot off";
          if (txt) txt.textContent = "未连接独立桌宠进程";
          if (tel) tel.textContent = "实时探针：独立桌宠未运行，点击上方「🚀 启动独立桌宠」即可唤醒";
        } else {
          if (bar) bar.classList.remove("show");
          if (wasOffline) {
            wasOffline = false;
            window.location.reload();
          }
        }
      }

      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => {
          ensureBanner();
          ensurePrefsBar();
          if (isOffline) applyOfflineUi(true);
        });
      }

      window.fetch = async function sidecarFetch(input, init) {
        const pathname = resolveSameOriginPath(input);
        let nextInit = init ? { ...init } : undefined;

        if (pathname !== null) {
          const reqMethod = String(
            (nextInit && nextInit.method) ||
            (input && typeof input === "object" && input.method) ||
            "GET"
          ).toUpperCase();

          if (reqMethod !== "GET" && reqMethod !== "HEAD") {
            nextInit = nextInit || {};
            const headers = new Headers(
              nextInit.headers || (input && typeof input === "object" ? input.headers : undefined) || {}
            );
            if (sidecarToken && !headers.has("X-Sidecar-Token")) {
              headers.set("X-Sidecar-Token", sidecarToken);
            }
            if (reqMethod === "POST" || reqMethod === "PUT" || reqMethod === "PATCH") {
              const hasBody =
                nextInit.body !== undefined &&
                nextInit.body !== null &&
                nextInit.body !== "";
              if (!hasBody) {
                nextInit.body = "{}";
              }
              if (!headers.has("Content-Type")) {
                headers.set("Content-Type", "application/json");
              }
            }
            nextInit.headers = headers;
          }
        }

        try {
          const res = await rawFetch(input, nextInit);
          if (pathname === "/status") {
            res.clone().json().then((payload) => {
              if (!res.ok || !payload || payload.ok === false || payload.offline) {
                applyOfflineUi(true, payload && payload.error);
              } else {
                applyOfflineUi(false);
              }
            }).catch(() => {
              if (!res.ok) applyOfflineUi(true, "HTTP " + res.status);
            });
          } else if (
            pathname &&
            pathname.startsWith("/api/") &&
            pathname !== "/api/sidecar-launch" &&
            pathname !== "/api/sidecar-prefs" &&
            pathname !== "/api/asset" &&
            res.status === 503
          ) {
            applyOfflineUi(true);
          }
          return res;
        } catch (err) {
          if (pathname === "/status") {
            applyOfflineUi(true, err && err.message ? err.message : "network_error");
          }
          throw err;
        }
      };
    })();
  </script>`;
}

function renderInjectedSettingsHtml() {
  const settingsPath = path.join(PLUGIN_ROOT, "ui", "settings.html");
  try {
    const rawHtml = fs.readFileSync(settingsPath, "utf8");
    const injection = buildSidecarHeadInjection();
    const html = rawHtml.includes("</head>")
      ? rawHtml.replace("</head>", `${injection}\n</head>`)
      : `${injection}\n${rawHtml}`;
    return new Response(html, {
      status: 200,
      contentType: "text/html; charset=utf-8",
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: err?.message || "settings_html_read_failed" }, 500);
  }
}

function collectFilesRecursively(baseDir, currentDir = baseDir, acc = []) {
  if (!fs.existsSync(currentDir)) return acc;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursively(baseDir, full, acc);
    } else if (entry.isFile()) {
      const relPosix = path.relative(baseDir, full).split(path.sep).join("/");
      acc.push({ full, relPosix });
    }
  }
  return acc;
}

const app = new SidecarApp();

const registeredPages = [];
const registeredApis = [];
const registeredStatic = [];

function registerPage(route, handler) {
  app.page(route, handler);
  registeredPages.push(route);
}

function registerApi(route, handler, method = "GET") {
  app.api(route, handler, method);
  registeredApis.push(`${method.toUpperCase()} ${route}`);
}

// Primary HTML pages
registerPage("/", () => renderInjectedSettingsHtml());
registerPage("/settings", () => renderInjectedSettingsHtml());
registerPage("/settings.html", () => renderInjectedSettingsHtml());
registerPage("/stage", () => serveLocalFile(path.join(PLUGIN_ROOT, "ui", "stage.html"), { cacheControl: "no-store" }));
registerPage("/stage.html", () => serveLocalFile(path.join(PLUGIN_ROOT, "ui", "stage.html"), { cacheControl: "no-store" }));
registerApi("/favicon.ico", () => serveLocalFile(path.join(PLUGIN_ROOT, "assets", "logo.svg")), "GET");

// Daemon proxy API routes & sidecar health/buildId
registerApi("/health", () => {
  return jsonResponse(
    {
      ok: true,
      service: "desktop-pet-sidecar",
      plugin: "desktop-pet",
      pid: process.pid,
      buildId: SIDECAR_BUILD_ID,
      startedAt: SIDECAR_STARTED_AT,
    },
    200
  );
}, "GET");

registerApi("/status", async (data) => {
  const upstream = await proxyToDaemon("/status", "GET", data);
  if (upstream.status === 200) {
    try {
      const parsed = JSON.parse(Buffer.from(upstream.body).toString("utf8"));
      if (parsed && typeof parsed === "object") {
        if (!parsed.buildId) parsed.buildId = SIDECAR_BUILD_ID;
        if (!parsed.startedAt) parsed.startedAt = SIDECAR_STARTED_AT;
        parsed.sidecar = {
          pid: process.pid,
          buildId: SIDECAR_BUILD_ID,
          startedAt: SIDECAR_STARTED_AT,
        };
        return jsonResponse(parsed, 200);
      }
    } catch {
      // Fall back to raw upstream response
    }
  }
  return upstream;
}, "GET");

registerApi("/api/catalog", async (data) => {
  const upstream = await proxyToDaemon("/api/catalog", "GET", data);
  if (upstream.status !== 503) return upstream;
  const fallbackPath = path.join(PLUGIN_ROOT, "specs", "desktop-pet-catalog.json");
  if (fs.existsSync(fallbackPath)) {
    return serveLocalFile(fallbackPath, { cacheControl: "no-store" });
  }
  return upstream;
}, "GET");

registerApi("/api/physics", async (data) => {
  const upstream = await proxyToDaemon("/api/physics", "GET", data);
  if (upstream.status !== 503) return upstream;
  const fallbackPath = path.join(PLUGIN_ROOT, "specs", "desktop-pet-physics.json");
  if (fs.existsSync(fallbackPath)) {
    return serveLocalFile(fallbackPath, { cacheControl: "no-store" });
  }
  return upstream;
}, "GET");

registerApi("/api/events", (data) => proxyToDaemon("/api/events", "GET", data), "GET");
registerApi("/api/config", (data) => proxyToDaemon("/api/config", "GET", data), "GET");
registerApi("/api/config", (data) => proxyToDaemon("/api/config", "POST", data), "POST");
registerApi("/api/capture-mask", (data) => proxyToDaemon("/api/capture-mask", "GET", data), "GET");
registerApi("/api/capture-mask", (data) => proxyToDaemon("/api/capture-mask", "POST", data), "POST");
registerApi("/api/lease/release", (data) => proxyToDaemon("/api/lease/release", "POST", data), "POST");
registerApi("/api/trigger", (data) => proxyToDaemon("/api/trigger", "POST", data), "POST");
registerApi("/api/reset-position", (data) => proxyToDaemon("/api/reset-position", "POST", data), "POST");
registerApi("/api/open-settings", (data) => proxyToDaemon("/api/open-settings", "POST", data), "POST");
registerApi("/api/quit", (data) => proxyToDaemon("/api/quit", "POST", data), "POST");
registerApi("/api/shutdown", (data) => proxyToDaemon("/api/shutdown", "POST", data), "POST");
registerApi("/api/custom-atlas", (data) => proxyToDaemon("/api/custom-atlas", "GET", data), "GET");

// Dynamic asset route safely constrained under assets/ or ui/ (WR-05)
registerApi("/api/asset", (data) => serveDynamicAsset(data?.path), "GET");

// Opt-in sidecar preferences persisted atomically in %APPDATA%\antigravity-desktop-pet\sidecar-prefs.json (PYF-11 / M-24)
registerApi("/api/sidecar-prefs", () => {
  return jsonResponse({ ok: true, prefs: readSidecarPrefs() }, 200);
}, "GET");

registerApi("/api/sidecar-prefs", (data) => {
  try {
    const cur = readSidecarPrefs();
    const next = {
      autoLaunchDaemon:
        data && typeof data.autoLaunchDaemon === "boolean"
          ? data.autoLaunchDaemon
          : cur.autoLaunchDaemon,
    };
    const saved = writeSidecarPrefsAtomic(next);
    return jsonResponse({ ok: true, prefs: saved }, 200);
  } catch (err) {
    return jsonResponse({ ok: false, error: err?.message || String(err) }, 500);
  }
}, "POST");

// Sidecar-native one-click daemon launcher (uses desktop-pet's own DesktopPetClient)
registerApi("/api/sidecar-launch", async () => {
  try {
    const client = new DesktopPetClient(EXPLICIT_UPSTREAM_BASE ? { port: resolveUpstreamPort() } : {});
    const started = await client.ensureStarted();
    let status = null;
    try {
      status = await client.status();
    } catch {
      // Optional immediate status snapshot
    }
    return jsonResponse({ ok: true, ...started, status }, 200);
  } catch (err) {
    return jsonResponse({ ok: false, error: err?.message || String(err) }, 500);
  }
}, "POST");

// Static assets & UI files (SidecarApp uses exact Map lookup — register every file explicitly)
for (const { full, relPosix } of collectFilesRecursively(path.join(PLUGIN_ROOT, "assets"))) {
  const urlPath = `/assets/${relPosix}`;
  app.api(urlPath, () => serveLocalFile(full), "GET");
  registeredStatic.push(urlPath);
}

for (const { full, relPosix } of collectFilesRecursively(path.join(PLUGIN_ROOT, "ui"))) {
  const urlPath = `/ui/${relPosix}`;
  if (relPosix === "settings.html") {
    app.api(urlPath, () => renderInjectedSettingsHtml(), "GET");
  } else {
    app.api(urlPath, () => serveLocalFile(full, { cacheControl: "no-store" }), "GET");
  }
  registeredStatic.push(urlPath);
}

const shutdown = async () => {
  try {
    await app.close();
  } finally {
    process.exit(0);
  }
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

const httpServer = await app.run();

// Wrap SidecarApp's request listener to capture incoming query parameters across async POST bodies (PYF-13)
if (httpServer && typeof httpServer.listeners === "function") {
  const rawListeners = httpServer.listeners("request");
  httpServer.removeAllListeners("request");
  httpServer.on("request", (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const fwdParams = new URLSearchParams();
    for (const [k, v] of reqUrl.searchParams.entries()) {
      if (k.toLowerCase() !== "token") {
        fwdParams.append(k, v);
      }
    }
    requestContext.run({ method: req.method, searchParams: fwdParams }, () => {
      const origOn = req.on.bind(req);
      req.on = (ev, listener) => origOn(ev, AsyncLocalStorage.bind(listener));
      for (const fn of rawListeners) {
        fn.call(httpServer, req, res);
      }
    });
  });
}

// Opt-in auto-launch on sidecar boot (default false; only triggers when user explicitly enables autoLaunchDaemon)
const bootPrefs = readSidecarPrefs();
if (bootPrefs.autoLaunchDaemon) {
  const client = new DesktopPetClient(EXPLICIT_UPSTREAM_BASE ? { port: resolveUpstreamPort() } : {});
  client.ensureStarted().catch((err) => {
    console.error(`[desktop-pet/sidecar] autoLaunchDaemon failed: ${err?.message || err}`);
  });
}

console.log(
  `[desktop-pet/sidecar] ready (upstream=${resolveUpstreamTarget().baseUrl}, buildId=${SIDECAR_BUILD_ID}, autoLaunchDaemon=${bootPrefs.autoLaunchDaemon}, pages=${registeredPages.length}, apis=${registeredApis.length}, static=${registeredStatic.length})`
);
