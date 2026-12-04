#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ensureDaemon, DEFAULT_HTTP_PORT } from "../../server/director-client.mjs";
import { isPidAlive, writeJsonAtomicNoBom } from "../../server/surface-adapters.mjs";

async function loadSidecarSdk() {
  try {
    return await import("sidecar_sdk");
  } catch (err) {
    const roots = (process.env.NODE_PATH || "").split(delimiter).filter(Boolean);
    for (const root of roots) {
      const candidate = join(root, "sidecar_sdk", "index.mjs");
      if (existsSync(candidate)) {
        return await import(pathToFileURL(candidate).href);
      }
    }
    throw err;
  }
}

const { SidecarApp, Response } = await loadSidecarSdk();

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, "..", "..");
const CONSOLE_HTML_PATH = join(ROOT_DIR, "ui", "console.html");
const PRESETS_SPEC_PATH = join(ROOT_DIR, "specs", "director-presets.json");
const FSM_SPEC_PATH = join(ROOT_DIR, "specs", "director-fsm.json");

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

function buildOfflinePresetsPayload() {
  const presetsSpec = readJsonNoBomSafe(PRESETS_SPEC_PATH);
  if (!presetsSpec || !Array.isArray(presetsSpec.presets)) return null;
  return {
    ok: true,
    offlineFallback: true,
    presets: presetsSpec.presets
  };
}

function buildOfflineCatalogPayload() {
  const presetsSpec = readJsonNoBomSafe(PRESETS_SPEC_PATH);
  const fsmSpec = readJsonNoBomSafe(FSM_SPEC_PATH);
  if (!presetsSpec || !Array.isArray(presetsSpec.artClasses)) return null;

  const classes = presetsSpec.artClasses.map((cls) => ({
    id: cls.id,
    label: cls.label,
    objects: [...cls.objects],
    stageOnly: false
  }));
  const objects = [];
  for (const cls of presetsSpec.artClasses) {
    for (const variant of cls.objects) {
      objects.push({
        classId: cls.id,
        variant,
        label: variant,
        stageOnly: false
      });
    }
  }
  for (const stObj of presetsSpec.stageOnlyObjects || []) {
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
  const aliases = Object.entries(presetsSpec.legacyAliases || {}).map(([alias, target]) => ({
    alias,
    classId: target.classId,
    defaultVariant: target.defaultVariant
  }));
  return {
    ok: true,
    offlineFallback: true,
    classes,
    objects,
    aliases,
    legacyAliases: presetsSpec.legacyAliases || {},
    presets: presetsSpec.presets || [],
    policies: fsmSpec?.policyEnums || {}
  };
}

const EXPLICIT_DAEMON_URL = process.env.PET_DIRECTOR_URL ? process.env.PET_DIRECTOR_URL.replace(/\/+$/, "") : "";
const DAEMON_BASE = (EXPLICIT_DAEMON_URL || `http://127.0.0.1:${DEFAULT_HTTP_PORT}`).replace(/\/+$/, "");
const DAEMON_PORT = (() => {
  try {
    const parsed = new URL(DAEMON_BASE);
    if (parsed.port) return Number(parsed.port);
  } catch {
    // fallback to default port
  }
  return DEFAULT_HTTP_PORT;
})();

const DEFAULT_TIMEOUT_MS = 2500;
const CAST_TIMEOUT_MS = 5000;
const REHEARSE_TIMEOUT_MS = 7000;
const LAUNCH_PILLARS_TIMEOUT_MS = 12000;

function getDefaultDataDir() {
  if (process.platform === "win32" && process.env.APPDATA) {
    return join(process.env.APPDATA, "antigravity-pet-director");
  }
  return join(homedir(), ".config", "antigravity-pet-director");
}

function getRuntimeFilePath() {
  return process.env.PET_DIRECTOR_RUNTIME_PATH || join(getDefaultDataDir(), "runtime.json");
}

function getSidecarPrefsPath() {
  return process.env.PET_DIRECTOR_SIDECAR_PREFS_PATH || join(getDefaultDataDir(), "sidecar-prefs.json");
}

function readDaemonRuntimeInfo() {
  const data = readJsonNoBomSafe(getRuntimeFilePath());
  if (!data || typeof data !== "object") {
    return { alive: false, port: null, token: "" };
  }
  if (data.pid !== undefined && data.pid !== null) {
    const pid = Number(data.pid);
    if (Number.isInteger(pid) && pid > 0 && !isPidAlive(pid)) {
      return { alive: false, port: null, token: "" };
    }
  }
  const port = Number.isInteger(Number(data.port)) && Number(data.port) > 0 ? Number(data.port) : null;
  const token = typeof data.token === "string" ? data.token.trim() : "";
  return { alive: true, port, token };
}

function resolveDaemonConnection() {
  const rt = readDaemonRuntimeInfo();
  const baseUrl = EXPLICIT_DAEMON_URL || (rt.alive && rt.port ? `http://127.0.0.1:${rt.port}` : DAEMON_BASE);
  return { baseUrl, token: rt.alive ? rt.token : "" };
}

function readSidecarPrefs() {
  const raw = readJsonNoBomSafe(getSidecarPrefsPath());
  return {
    autoLaunchDaemon: Boolean(raw && raw.autoLaunchDaemon === true)
  };
}

function writeSidecarPrefs(patch) {
  const prev = readSidecarPrefs();
  const next = {
    autoLaunchDaemon: typeof patch?.autoLaunchDaemon === "boolean"
      ? patch.autoLaunchDaemon
      : prev.autoLaunchDaemon
  };
  writeJsonAtomicNoBom(getSidecarPrefsPath(), next);
  return next;
}

const SIDECAR_INJECTION = `
  <script src="/preload.js"></script>
  <style id="pet-director-sidecar-style">
    /* Lock dark glassmorphic theme against preload.js inline #fafafa styles */
    html, body {
      background-color: var(--bg-canvas, #090b12) !important;
      color: var(--text-primary, #eef2ff) !important;
      font-family: var(--font-sans, "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif) !important;
      overflow-x: hidden !important;
    }
    body {
      background:
        radial-gradient(900px 520px at 12% -10%, rgba(99, 102, 241, 0.18), transparent 62%),
        radial-gradient(760px 460px at 90% -8%, rgba(34, 211, 238, 0.13), transparent 58%),
        radial-gradient(720px 520px at 50% 108%, rgba(167, 139, 250, 0.09), transparent 60%),
        var(--bg-canvas, #090b12) !important;
      background-attachment: fixed !important;
    }

    /* Compact sidecar offline launch banner (visible ONLY when /status is unreachable) */
    .sidecar-offline-banner {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding: 10px 14px;
      border-radius: var(--radius-md, 12px);
      background: linear-gradient(135deg, rgba(251, 113, 133, 0.14), rgba(99, 102, 241, 0.14));
      border: 1px solid rgba(251, 113, 133, 0.38);
      color: #ffe4e6;
      font-size: 12.5px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
    }
    .sidecar-offline-banner.visible {
      display: flex;
    }
    .sidecar-offline-info {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 180px;
    }
    .sidecar-offline-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .sidecar-autolaunch-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      color: #e2e8f0;
      cursor: pointer;
      user-select: none;
      padding: 4px 8px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.45);
      border: 1px solid rgba(148, 163, 224, 0.24);
    }
    .sidecar-autolaunch-toggle input {
      accent-color: #22d3ee;
      margin: 0;
    }
    html.sidecar-daemon-offline #errorBanner {
      display: none !important;
    }

    /* Zero horizontal overflow safeguards */
    .shell, .glass, .pillar-card, .preset-card, .object-tile, .policy-group, .metric-box, .trace-panel, .trace-feed, .trace-item, .section-title-group {
      min-width: 0;
      max-width: 100%;
    }
    .section-title-group h2,
    .rehearsal-phase {
      flex-wrap: wrap;
    }
    .object-tile {
      width: 100%;
      overflow: hidden;
    }
    .trace-item, .trace-meta, .cast-chip, .object-variant {
      overflow-wrap: anywhere;
      word-break: break-word;
    }

    /* Narrow AUX_PANE responsive breakpoints */
    @media (max-width: 760px) {
      .shell {
        padding: 12px 12px 28px !important;
        gap: 12px !important;
      }
      .topbar {
        padding: 13px 14px !important;
        gap: 10px !important;
      }
      .brand {
        min-width: 0 !important;
        width: 100%;
      }
      .header-controls {
        width: 100%;
        gap: 8px !important;
      }
      .section-card {
        padding: 14px !important;
        gap: 12px !important;
      }
      .pillars-grid,
      .presets-grid,
      .bottom-grid {
        grid-template-columns: minmax(0, 1fr) !important;
        gap: 10px !important;
      }
      .objects-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
        gap: 8px !important;
      }
      .preset-top,
      .pillar-head,
      .pillar-foot,
      .section-head {
        flex-wrap: wrap;
      }
      .scope-bar,
      .class-tabs {
        gap: 6px !important;
      }
      .pill-btn,
      .class-tab {
        font-size: 11.5px !important;
        padding: 5px 10px !important;
      }
    }

    @media (max-width: 540px) {
      .shell {
        padding: 10px 10px 24px !important;
        gap: 10px !important;
      }
      .topbar {
        padding: 11px 12px !important;
      }
      .brand h1 {
        font-size: 15.5px !important;
      }
      .brand-sub {
        font-size: 11.5px !important;
      }
      .header-controls .btn {
        flex: 1 1 auto;
        justify-content: center;
        padding: 7px 10px !important;
        font-size: 12px !important;
      }
      .fsm-pill {
        max-width: 100%;
        font-size: 11px !important;
        padding: 5px 10px !important;
      }
      .section-card {
        padding: 12px !important;
        gap: 10px !important;
      }
      .pillar-card,
      .preset-card {
        padding: 12px !important;
      }
      .pillar-metrics,
      .objects-grid {
        grid-template-columns: minmax(0, 1fr) !important;
        gap: 8px !important;
      }
      .policy-chip {
        font-size: 11.5px !important;
        padding: 5px 9px !important;
        white-space: normal;
        text-align: left;
      }
      .rehearsal-head {
        flex-direction: column;
        align-items: flex-start;
        gap: 4px;
      }
      .sidecar-offline-banner {
        flex-direction: column;
        align-items: stretch;
      }
      .sidecar-offline-actions .btn {
        flex: 1 1 auto;
        justify-content: center;
      }
      .toast-stack {
        left: 10px !important;
        right: 10px !important;
        bottom: 10px !important;
        max-width: none !important;
      }
    }
  </style>
  <script id="pet-director-sidecar-bridge">
    (function () {
      "use strict";
      var token = new URLSearchParams(window.location.search).get("token") || "";
      var origFetch = window.fetch.bind(window);
      var isLaunching = false;
      var pendingOffline = null;

      function ensureOfflineBanner() {
        var existing = document.getElementById("sidecarOfflineBanner");
        if (existing) return existing;
        var shell = document.querySelector(".shell") || document.body;
        if (!shell) return null;

        var banner = document.createElement("div");
        banner.id = "sidecarOfflineBanner";
        banner.className = "sidecar-offline-banner";
        banner.setAttribute("role", "alert");
        banner.innerHTML =
          '<div class="sidecar-offline-info">' +
            '<span class="led error"></span>' +
            '<span id="sidecarOfflineText">导演台守护进程未运行，点击一键启动服务。</span>' +
          '</div>' +
          '<div class="sidecar-offline-actions">' +
            '<label class="sidecar-autolaunch-toggle" title="下次打开侧边栏时自动拉起导演台守护进程">' +
              '<input type="checkbox" id="chkSidecarAutoLaunch" />' +
              '<span>自动拉起服务</span>' +
            '</label>' +
            '<button type="button" class="btn btn-primary btn-sm" id="btnSidecarLaunch">🚀 启动导演台服务</button>' +
            '<button type="button" class="btn btn-sm" id="btnSidecarRetry">重试</button>' +
          '</div>';

        shell.insertBefore(banner, shell.firstChild);

        var launchBtn = document.getElementById("btnSidecarLaunch");
        var retryBtn = document.getElementById("btnSidecarRetry");
        var autoLaunchChk = document.getElementById("chkSidecarAutoLaunch");
        var textEl = document.getElementById("sidecarOfflineText");

        if (autoLaunchChk) {
          window.fetch("/api/sidecar-prefs", { method: "GET", cache: "no-store" })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
              if (d && d.prefs && typeof d.prefs.autoLaunchDaemon === "boolean") {
                autoLaunchChk.checked = d.prefs.autoLaunchDaemon;
              }
            })
            .catch(function () {});

          autoLaunchChk.addEventListener("change", function () {
            var nextVal = Boolean(autoLaunchChk.checked);
            window.fetch("/api/sidecar-prefs", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ autoLaunchDaemon: nextVal })
            }).catch(function () {
              autoLaunchChk.checked = !nextVal;
            });
          });
        }

        if (launchBtn) {
          launchBtn.addEventListener("click", function () {
            if (isLaunching) return;
            isLaunching = true;
            launchBtn.disabled = true;
            launchBtn.textContent = "⏳ 正在启动导演台服务…";
            if (textEl) textEl.textContent = "正在拉起 Pet Director 守护进程…";

            window.fetch("/api/sidecar-launch", { method: "POST" })
              .then(function (res) {
                return res.text().then(function (raw) {
                  var parsed = {};
                  try {
                    parsed = raw ? JSON.parse(raw) : {};
                  } catch (_err) {
                    parsed = { ok: res.ok };
                  }
                  if (!res.ok || !parsed.ok) {
                    throw new Error(parsed.error || ("HTTP " + res.status));
                  }
                  return parsed;
                });
              })
              .then(function () {
                if (textEl) textEl.textContent = "✅ 导演台服务已启动，正在同步状态…";
                isLaunching = false;
                launchBtn.disabled = false;
                launchBtn.textContent = "🚀 启动导演台服务";
                var retryPoll = document.getElementById("btnRetryPoll");
                if (retryPoll) {
                  retryPoll.click();
                } else {
                  window.fetch("/status", { method: "GET", cache: "no-store" }).catch(function () {});
                }
              })
              .catch(function (err) {
                isLaunching = false;
                launchBtn.disabled = false;
                launchBtn.textContent = "🚀 启动导演台服务";
                if (textEl) {
                  textEl.textContent = "启动导演台服务失败：" + (err && err.message ? err.message : "未知错误");
                }
              });
          });
        }

        if (retryBtn) {
          retryBtn.addEventListener("click", function () {
            var retryPoll = document.getElementById("btnRetryPoll");
            if (retryPoll) retryPoll.click();
          });
        }

        return banner;
      }

      function setOfflineState(offline, reason) {
        if (!document.body) {
          pendingOffline = { offline: offline, reason: reason };
          return;
        }
        document.documentElement.classList.toggle("sidecar-daemon-offline", Boolean(offline));
        var banner = ensureOfflineBanner();
        if (!banner) return;
        if (offline) {
          banner.classList.add("visible");
          var textEl = document.getElementById("sidecarOfflineText");
          if (textEl && !isLaunching) {
            textEl.textContent = reason
              ? ("导演台守护进程未就绪（" + reason + "），可一键启动。")
              : "导演台守护进程未运行，点击一键启动服务。";
          }
        } else {
          banner.classList.remove("visible");
        }
      }

      document.addEventListener("DOMContentLoaded", function () {
        if (pendingOffline) {
          setOfflineState(pendingOffline.offline, pendingOffline.reason);
          pendingOffline = null;
        }
      });

      window.fetch = function (input, init) {
        var rawUrl = typeof input === "string"
          ? input
          : (input && typeof input.url === "string" ? input.url : String(input));
        var parsed = null;
        try {
          parsed = new URL(rawUrl, window.location.href);
        } catch (_err) {
          parsed = null;
        }

        var isSameOrigin = Boolean(parsed && parsed.origin === window.location.origin);
        var method = String(
          (init && init.method) ||
          (input && typeof input === "object" && input.method) ||
          "GET"
        ).toUpperCase();
        var nextInit = init ? Object.assign({}, init) : {};

        if (isSameOrigin && method !== "GET") {
          var headers = new Headers(
            nextInit.headers || (input && typeof input === "object" && input.headers) || undefined
          );
          if (token && !headers.has("X-Sidecar-Token")) {
            headers.set("X-Sidecar-Token", token);
          }
          if (method === "POST") {
            if (nextInit.body === undefined || nextInit.body === null || nextInit.body === "") {
              nextInit.body = "{}";
            }
            if (!headers.has("Content-Type")) {
              headers.set("Content-Type", "application/json");
            }
          }
          nextInit.headers = headers;
        }

        var promise = origFetch(input, nextInit);

        if (isSameOrigin && parsed && parsed.pathname === "/status") {
          return promise.then(
            function (res) {
              setOfflineState(!res.ok, res.ok ? "" : ("HTTP " + res.status));
              return res;
            },
            function (err) {
              setOfflineState(true, (err && err.message) || "网络不可达");
              throw err;
            }
          );
        }

        return promise;
      };
    })();
  </script>
`;

function renderConsoleHtml() {
  if (!existsSync(CONSOLE_HTML_PATH)) {
    return new Response("ui/console.html not found", {
      status: 404,
      contentType: "text/plain; charset=utf-8",
      headers: { "Cache-Control": "no-store" }
    });
  }
  const rawHtml = readFileSync(CONSOLE_HTML_PATH, "utf8");
  const injectedHtml = rawHtml.includes("</head>")
    ? rawHtml.replace("</head>", `${SIDECAR_INJECTION}\n</head>`)
    : `${SIDECAR_INJECTION}\n${rawHtml}`;

  return new Response(injectedHtml, {
    status: 200,
    contentType: "text/html; charset=utf-8",
    headers: { "Cache-Control": "no-store" }
  });
}

async function proxyToDaemon(pathname, method = "GET", data = undefined, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const upperMethod = String(method || "GET").toUpperCase();

  const attemptFetch = async () => {
    const conn = resolveDaemonConnection();
    const targetUrl = new URL(`${conn.baseUrl}${pathname}`);

    if (data && typeof data === "object") {
      for (const [key, value] of Object.entries(data)) {
        if (value === undefined || value === null) continue;
        if (upperMethod === "GET" || upperMethod === "HEAD") {
          targetUrl.searchParams.set(key, String(value));
        } else if (
          key.toLowerCase() !== "token" &&
          ((typeof value === "string" && value.length <= 256) ||
            typeof value === "number" ||
            typeof value === "boolean")
        ) {
          if (!targetUrl.searchParams.has(key)) {
            targetUrl.searchParams.set(key, String(value));
          }
        }
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = { Accept: "application/json, text/plain, */*" };
      if (conn.token) {
        headers["X-DIR-Token"] = conn.token;
      }
      const init = {
        method: upperMethod,
        headers,
        signal: controller.signal
      };
      if (upperMethod !== "GET" && upperMethod !== "HEAD") {
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(data || {});
      }

      const res = await fetch(targetUrl, init);
      const buf = Buffer.from(await res.arrayBuffer());
      const contentType = res.headers.get("content-type") || "application/json; charset=utf-8";
      return { status: res.status, buf, contentType };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let result = await attemptFetch();
    if (result.status === 401) {
      // #19 A4: Re-read runtime.json once on 401
      result = await attemptFetch();
    }
    return new Response(result.buf, {
      status: result.status,
      contentType: result.contentType,
      headers: { "Cache-Control": "no-store" }
    });
  } catch (err) {
    const message = err?.name === "AbortError"
      ? `Pet Director daemon timeout (${timeoutMs}ms)`
      : (err?.message || String(err));
    const payload = Buffer.from(
      JSON.stringify({
        ok: false,
        offline: true,
        error: message
      }),
      "utf8"
    );
    return new Response(payload, {
      status: 503,
      contentType: "application/json; charset=utf-8",
      headers: { "Cache-Control": "no-store" }
    });
  }
}

const app = new SidecarApp();

// Pages
app.page("/", renderConsoleHtml);
app.page("/console", renderConsoleHtml);

// Read endpoints proxied to Pet Director daemon (with local spec fallback for catalog/presets when daemon is offline)
app.api("/health", (data) => proxyToDaemon("/health", "GET", data), "GET");
app.api("/status", (data) => proxyToDaemon("/status", "GET", data), "GET");
app.api("/probe", (data) => proxyToDaemon("/probe", "GET", data), "GET");
app.api("/api/events", (data) => proxyToDaemon("/api/events", "GET", data), "GET");
app.api("/api/catalog", async (data) => {
  const res = await proxyToDaemon("/api/catalog", "GET", data);
  if (res.status === 503) {
    const fallback = buildOfflineCatalogPayload();
    if (fallback) {
      return new Response(Buffer.from(JSON.stringify(fallback), "utf8"), {
        status: 200,
        contentType: "application/json; charset=utf-8",
        headers: { "Cache-Control": "no-store" }
      });
    }
  }
  return res;
}, "GET");
app.api("/api/presets", async (data) => {
  const res = await proxyToDaemon("/api/presets", "GET", data);
  if (res.status === 503) {
    const fallback = buildOfflinePresetsPayload();
    if (fallback) {
      return new Response(Buffer.from(JSON.stringify(fallback), "utf8"), {
        status: 200,
        contentType: "application/json; charset=utf-8",
        headers: { "Cache-Control": "no-store" }
      });
    }
  }
  return res;
}, "GET");
app.api("/api/config", (data) => proxyToDaemon("/api/config", "GET", data), "GET");

// Mutation & control endpoints proxied to Pet Director daemon
app.api("/api/config", (data) => proxyToDaemon("/api/config", "POST", data), "POST");
app.api("/api/apply-preset", (data) => proxyToDaemon("/api/apply-preset", "POST", data, CAST_TIMEOUT_MS), "POST");
app.api("/api/cast", (data) => proxyToDaemon("/api/cast", "POST", data, CAST_TIMEOUT_MS), "POST");
app.api("/api/rehearse-relay", (data) => proxyToDaemon("/api/rehearse-relay", "POST", data, REHEARSE_TIMEOUT_MS), "POST");
app.api("/api/release-leases", (data) => proxyToDaemon("/api/release-leases", "POST", data, CAST_TIMEOUT_MS), "POST");
app.api("/api/launch-pillars", (data) => proxyToDaemon("/api/launch-pillars", "POST", data, LAUNCH_PILLARS_TIMEOUT_MS), "POST");
app.api("/api/quit", (data) => proxyToDaemon("/api/quit", "POST", data), "POST");
app.api("/api/shutdown", (data) => proxyToDaemon("/api/shutdown", "POST", data), "POST");

// Sidecar-local preferences (opt-in autoLaunchDaemon, PYF-11 / M-24)
app.api("/api/sidecar-prefs", () => {
  return new Response(
    Buffer.from(JSON.stringify({ ok: true, prefs: readSidecarPrefs() }), "utf8"),
    {
      status: 200,
      contentType: "application/json; charset=utf-8",
      headers: { "Cache-Control": "no-store" }
    }
  );
}, "GET");

app.api("/api/sidecar-prefs", (data) => {
  try {
    const prefs = writeSidecarPrefs(data || {});
    return new Response(
      Buffer.from(JSON.stringify({ ok: true, prefs }), "utf8"),
      {
        status: 200,
        contentType: "application/json; charset=utf-8",
        headers: { "Cache-Control": "no-store" }
      }
    );
  } catch (err) {
    return new Response(
      Buffer.from(JSON.stringify({ ok: false, error: err?.message || String(err) }), "utf8"),
      {
        status: 500,
        contentType: "application/json; charset=utf-8",
        headers: { "Cache-Control": "no-store" }
      }
    );
  }
}, "POST");

// Sidecar-local daemon launcher
app.api("/api/sidecar-launch", async () => {
  try {
    const result = await ensureDaemon({
      baseUrl: DAEMON_BASE,
      port: DAEMON_PORT,
      waitMs: 5000
    });
    const status = result && result.ok ? 200 : 503;
    const payload = result && result.ok
      ? result
      : { ok: false, offline: true, error: result?.error || "Failed to launch Pet Director daemon" };
    return new Response(Buffer.from(JSON.stringify(payload), "utf8"), {
      status,
      contentType: "application/json; charset=utf-8",
      headers: { "Cache-Control": "no-store" }
    });
  } catch (err) {
    return new Response(
      Buffer.from(
        JSON.stringify({ ok: false, offline: true, error: err?.message || String(err) }),
        "utf8"
      ),
      {
        status: 503,
        contentType: "application/json; charset=utf-8",
        headers: { "Cache-Control": "no-store" }
      }
    );
  }
}, "POST");

const shutdown = async () => {
  try {
    await app.close();
  } catch {
    // ignore close errors
  }
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.run();

// Opt-in auto-launch daemon on boot when sidecar-prefs.json has autoLaunchDaemon: true
if (readSidecarPrefs().autoLaunchDaemon) {
  ensureDaemon({
    baseUrl: DAEMON_BASE,
    port: DAEMON_PORT,
    waitMs: 5000
  }).catch(() => {});
}
