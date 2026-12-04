#!/usr/bin/env node
/**
 * Stage FX Native Antigravity AUX_PANE Sidecar Canvas Server.
 * Zero npm dependencies; uses Antigravity runtime's `sidecar_sdk` via NODE_PATH.
 * Strictly standalone: proxies only to Stage FX's own loopback daemon (127.0.0.1:19520).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function loadSidecarSdk() {
  try {
    return await import('sidecar_sdk');
  } catch (primaryErr) {
    const candidates = [];
    if (process.env.NODE_PATH) {
      for (const dir of process.env.NODE_PATH.split(path.delimiter).filter(Boolean)) {
        candidates.push(path.join(dir, 'sidecar_sdk', 'index.mjs'));
      }
    }
    const homeDir = process.env.USERPROFILE || process.env.HOME || '';
    if (homeDir) {
      candidates.push(path.join(homeDir, '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'index.mjs'));
    }
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return await import(pathToFileURL(candidate).href);
      }
    }
    throw primaryErr;
  }
}

const { SidecarApp, Response } = await loadSidecarSdk();

const SIDECAR_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(SIDECAR_DIR, '..', '..');
const UI_DIR = path.join(PLUGIN_ROOT, 'ui');
const ASSETS_DIR = path.join(PLUGIN_ROOT, 'assets');
const SPECS_DIR = path.join(PLUGIN_ROOT, 'specs');
const SETTINGS_HTML_PATH = path.join(UI_DIR, 'settings.html');
const STAGE_HTML_PATH = path.join(UI_DIR, 'stage.html');
const LOGO_SVG_PATH = path.join(ASSETS_DIR, 'logo.svg');
const SKINS_CATALOG_PATH = path.join(SPECS_DIR, 'skins-catalog.json');
const STAGE_POLICIES_PATH = path.join(SPECS_DIR, 'stage-policies.json');
const CHASING_KINEMATICS_PATH = path.join(SPECS_DIR, 'chasing-kinematics.json');
const FX_CHOREOGRAPHY_PATH = path.join(SPECS_DIR, 'fx-choreography.json');
const OVERLAY_EXE_PATH = path.join(PLUGIN_ROOT, 'bin', 'stage-fx-overlay.exe');

const DEFAULT_DAEMON_URL = 'http://127.0.0.1:19520';
const DEFAULT_PROXY_TIMEOUT_MS = 1500;
const reqContext = new AsyncLocalStorage();
const SIDECAR_STARTED_AT = Date.now();

function readSidecarBuildId() {
  try {
    const infoPath = path.join(PLUGIN_ROOT, 'build-info.json');
    if (fs.existsSync(infoPath)) {
      const raw = fs.readFileSync(infoPath, 'utf8').replace(/^\uFEFF/, '').trim();
      const parsed = raw ? JSON.parse(raw) : {};
      if (typeof parsed?.buildId === 'string' && parsed.buildId.trim()) {
        return parsed.buildId.trim();
      }
    }
  } catch {}
  return 'dev';
}

const SIDECAR_BUILD_ID = readSidecarBuildId();

function resolveDataDir() {
  if (process.env.APPDATA && process.env.APPDATA.trim()) {
    return path.join(process.env.APPDATA, 'antigravity-stage-fx');
  }
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir() || '.';
  return path.join(home, '.config', 'antigravity-stage-fx');
}

function getRuntimeJsonPath() {
  return path.join(resolveDataDir(), 'runtime.json');
}

function getSidecarPrefsPath() {
  return path.join(resolveDataDir(), 'sidecar-prefs.json');
}

function readRuntimeInfo() {
  try {
    const rtPath = getRuntimeJsonPath();
    if (!fs.existsSync(rtPath)) return null;
    const raw = fs.readFileSync(rtPath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const pid = Number(parsed?.pid);
    const port = Number(parsed?.port);
    const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
    const startedAt = Number(parsed?.startedAt || 0);
    return {
      pid: Number.isInteger(pid) && pid > 0 ? pid : null,
      port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : null,
      token,
      startedAt,
    };
  } catch {
    return null;
  }
}

function readDaemonToken() {
  const rt = readRuntimeInfo();
  if (rt?.token) return rt.token;
  return (process.env.STAGE_FX_TOKEN || '').trim();
}

function readSidecarPrefs() {
  const defaults = { autoLaunchDaemon: false };
  try {
    const prefsPath = getSidecarPrefsPath();
    if (!fs.existsSync(prefsPath)) return defaults;
    const raw = fs.readFileSync(prefsPath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      autoLaunchDaemon: parsed?.autoLaunchDaemon === true,
    };
  } catch {
    return defaults;
  }
}

function writeSidecarPrefsAtomic(prefs) {
  const normalized = {
    autoLaunchDaemon: Boolean(prefs?.autoLaunchDaemon === true),
  };
  const dataDir = resolveDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  const prefsPath = getSidecarPrefsPath();
  const tmpPath = path.join(dataDir, `sidecar-prefs.json.tmp.${process.pid}.${Date.now()}`);
  const payload = `${JSON.stringify(normalized, null, 2)}\n`;
  fs.writeFileSync(tmpPath, payload, { encoding: 'utf8' });
  let renamed = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpPath, prefsPath);
      renamed = true;
      break;
    } catch (err) {
      if (attempt === 4) {
        try { fs.unlinkSync(tmpPath); } catch {}
        throw err;
      }
    }
  }
  if (!renamed) {
    try { fs.unlinkSync(tmpPath); } catch {}
  }
  return normalized;
}

function coerceBool(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0') return false;
  }
  return undefined;
}

function serveDynamicAsset(data) {
  const raw = String(data?.path || '').trim();
  if (!raw || raw.includes('\0')) {
    return jsonResponse({ ok: false, error: 'forbidden_asset_path' }, 403);
  }
  // Reject backslashes, Windows drive letters, leading slashes, or any `..` traversal segment
  if (raw.includes('\\') || /^[a-zA-Z]:/.test(raw) || raw.startsWith('/')) {
    return jsonResponse({ ok: false, error: 'forbidden_asset_path' }, 403);
  }
  const normalized = raw.replace(/^\/+/, '');
  const segments = normalized.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return jsonResponse({ ok: false, error: 'forbidden_asset_path' }, 403);
  }

  let candidateRoots = [];
  let relSegments = segments;
  if (segments[0] === 'assets') {
    candidateRoots = [ASSETS_DIR];
    relSegments = segments.slice(1);
  } else if (segments[0] === 'ui') {
    candidateRoots = [UI_DIR];
    relSegments = segments.slice(1);
  } else {
    candidateRoots = [ASSETS_DIR, UI_DIR];
  }
  if (relSegments.length === 0) {
    return jsonResponse({ ok: false, error: 'forbidden_asset_path' }, 403);
  }

  for (const rootDir of candidateRoots) {
    if (!fs.existsSync(rootDir)) continue;
    const realRoot = fs.realpathSync(rootDir);
    const resolved = path.resolve(realRoot, ...relSegments);
    const rootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
    if (!resolved.toLowerCase().startsWith(rootPrefix.toLowerCase())) {
      return jsonResponse({ ok: false, error: 'forbidden_asset_path' }, 403);
    }
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      const realTarget = fs.realpathSync(resolved);
      if (!realTarget.toLowerCase().startsWith(rootPrefix.toLowerCase())) {
        return jsonResponse({ ok: false, error: 'forbidden_asset_path' }, 403);
      }
      return serveLocalFile(realTarget);
    }
  }
  return jsonResponse({ ok: false, error: 'asset_not_found' }, 404);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function getDaemonBaseUrl() {
  if (process.env.STAGE_FX_URL && process.env.STAGE_FX_URL.trim()) {
    return process.env.STAGE_FX_URL.trim().replace(/\/+$/, '');
  }
  // LOOPBACK-AUTH v2 (A4): Discover port from runtime.json; only fall back to default port when file is absent
  const rt = readRuntimeInfo();
  if (rt && rt.port) {
    return `http://127.0.0.1:${rt.port}`;
  }
  return DEFAULT_DAEMON_URL;
}

function getDaemonPort() {
  try {
    const parsed = new URL(getDaemonBaseUrl());
    if (parsed.port) return Number(parsed.port) || 19520;
    return parsed.protocol === 'https:' ? 443 : 80;
  } catch {
    return 19520;
  }
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    contentType: 'application/json; charset=utf-8',
    headers: { 'Cache-Control': 'no-store' },
  });
}

function serveLocalFile(filePath, overrideContentType = null) {
  try {
    const buf = fs.readFileSync(filePath);
    return new Response(buf, {
      status: 200,
      contentType: overrideContentType || getMimeType(filePath),
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch {
    return jsonResponse({ ok: false, error: 'asset_not_found' }, 404);
  }
}

function walkFilesRecursive(rootDir) {
  if (!fs.existsSync(rootDir)) return [];
  const results = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

/**
 * Proxies an API request strictly to Stage FX's own loopback daemon.
 * - Dynamically attaches `X-SFX-Token` from `%APPDATA%\antigravity-stage-fx\runtime.json`.
 * - Preserves incoming query string parameters for BOTH `GET` and `POST` requests (`PYF-13`).
 */
async function proxyToDaemon(pathname, method = 'GET', data = null, timeoutMs = DEFAULT_PROXY_TIMEOUT_MS) {
  const upperMethod = String(method || 'GET').toUpperCase();
  const buildTargetUrl = (baseUrl) => {
    const u = new URL(`${baseUrl}${pathname}`);
    // Preserve incoming URL query parameters on BOTH GET and POST requests (excluding sidecar auth `token`)
    const store = reqContext.getStore();
    if (store?.url) {
      try {
        const incoming = new URL(store.url, 'http://127.0.0.1');
        for (const [key, value] of incoming.searchParams.entries()) {
          if (key.toLowerCase() !== 'token') {
            u.searchParams.set(key, value);
          }
        }
      } catch {}
    }

    if (upperMethod === 'GET' && data && typeof data === 'object') {
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined && value !== null && !u.searchParams.has(key)) {
          u.searchParams.set(key, String(value));
        }
      }
    }
    return u;
  };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);

  const doFetch = (baseUrl, daemonToken) => {
    const headers = { Accept: '*/*' };
    if (daemonToken) {
      headers['X-SFX-Token'] = daemonToken;
    }
    const fetchOpts = {
      method: upperMethod,
      signal: ac.signal,
      headers,
    };
    if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      fetchOpts.headers['Content-Type'] = 'application/json';
      fetchOpts.body = JSON.stringify(data && typeof data === 'object' ? data : {});
    }
    return fetch(buildTargetUrl(baseUrl), fetchOpts);
  };

  try {
    const initialBase = getDaemonBaseUrl();
    const initialToken = readDaemonToken();
    let upstream = await doFetch(initialBase, initialToken);

    // LOOPBACK-AUTH v2 (A4): On 401, re-read runtime.json ONCE and retry
    if (upstream.status === 401) {
      const freshBase = getDaemonBaseUrl();
      const freshToken = readDaemonToken();
      if (freshToken && (freshToken !== initialToken || freshBase !== initialBase)) {
        upstream = await doFetch(freshBase, freshToken);
      }
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    const contentType = upstream.headers.get('content-type') || 'application/json; charset=utf-8';

    return new Response(buf, {
      status: upstream.status,
      contentType,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return jsonResponse(
      {
        ok: false,
        offline: true,
        buildId: SIDECAR_BUILD_ID,
        startedAt: SIDECAR_STARTED_AT,
        error: isTimeout ? 'daemon_timeout' : (err?.message || 'daemon_offline'),
      },
      503,
    );
  } finally {
    clearTimeout(timer);
  }
}

async function probeDaemonStatus(timeoutMs = 700) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const headers = {};
    const daemonToken = readDaemonToken();
    if (daemonToken) headers['X-SFX-Token'] = daemonToken;
    const res = await fetch(`${getDaemonBaseUrl()}/status`, { signal: ac.signal, headers });
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    return json && json.ok !== false ? json : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function launchStageFxDaemon() {
  const existing = await probeDaemonStatus(700);
  if (existing) {
    return jsonResponse({
      ok: true,
      alreadyRunning: true,
      ready: true,
      url: getDaemonBaseUrl(),
      status: existing,
    });
  }

  if (!fs.existsSync(OVERLAY_EXE_PATH)) {
    return jsonResponse(
      {
        ok: false,
        error: 'overlay_binary_not_found',
        path: OVERLAY_EXE_PATH,
      },
      500,
    );
  }

  const port = getDaemonPort();
  let child;
  try {
    child = spawn(OVERLAY_EXE_PATH, ['--standalone', '--http-port', String(port)], {
      cwd: PLUGIN_ROOT,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        error: err?.message || 'spawn_failed',
      },
      500,
    );
  }

  const deadline = Date.now() + 3500;
  let liveStatus = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    liveStatus = await probeDaemonStatus(600);
    if (liveStatus) break;
  }

  return jsonResponse({
    ok: true,
    launched: true,
    ready: Boolean(liveStatus),
    pid: child.pid || null,
    url: getDaemonBaseUrl(),
    status: liveStatus,
  });
}

const SIDECAR_HEAD_INJECT = `
  <link rel="icon" type="image/svg+xml" href="/assets/logo.svg" />
  <script src="/preload.js"></script>
  <script>
    (function () {
      const origFetch = window.fetch.bind(window);
      const token = new URLSearchParams(window.location.search).get('token') || '';
      let wasOffline = false;
      let offlinePending = false;
      let offlineReason = '';
      let launching = false;
      let autoLaunchEnabled = false;

      function syncAutoLaunchToggles(val) {
        autoLaunchEnabled = Boolean(val);
        const t1 = document.getElementById('stagefx-autolaunch-toggle');
        const t2 = document.getElementById('stagefx-autolaunch-banner-toggle');
        if (t1) t1.checked = autoLaunchEnabled;
        if (t2) t2.checked = autoLaunchEnabled;
      }

      async function loadSidecarPrefs() {
        try {
          const res = await window.fetch('/api/sidecar-prefs');
          const data = await res.json().catch(() => null);
          if (res.ok && data && data.prefs) {
            syncAutoLaunchToggles(Boolean(data.prefs.autoLaunchDaemon));
          }
        } catch {}
      }

      async function saveAutoLaunchPref(nextVal) {
        syncAutoLaunchToggles(nextVal);
        try {
          const res = await window.fetch('/api/sidecar-prefs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ autoLaunchDaemon: Boolean(nextVal) }),
          });
          const data = await res.json().catch(() => null);
          if (res.ok && data && data.prefs) {
            syncAutoLaunchToggles(Boolean(data.prefs.autoLaunchDaemon));
          }
        } catch {}
      }

      function ensureHeaderAutoLaunchToggle() {
        if (document.getElementById('stagefx-autolaunch-toggle')) return;
        const actions = document.querySelector('.header-actions');
        if (!actions) return;
        const wrap = document.createElement('label');
        wrap.className = 'pill stagefx-autolaunch-pill';
        wrap.title = '默认关闭；开启后侧边栏启动时若引擎未运行将自动拉起（持久化于 sidecar-prefs.json）';
        wrap.innerHTML =
          '<input type="checkbox" id="stagefx-autolaunch-toggle" />' +
          '<span>自启引擎</span>';
        actions.appendChild(wrap);
        const cb = wrap.querySelector('#stagefx-autolaunch-toggle');
        cb.checked = autoLaunchEnabled;
        cb.addEventListener('change', () => saveAutoLaunchPref(cb.checked));
      }

      function ensureOfflineBanner() {
        let banner = document.getElementById('stagefx-offline-banner');
        if (banner) return banner;
        const shell = document.querySelector('.shell') || document.body;
        if (!shell) return null;
        banner = document.createElement('div');
        banner.id = 'stagefx-offline-banner';
        banner.setAttribute('role', 'status');
        banner.innerHTML =
          '<div class="stagefx-offline-copy">' +
            '<span class="stagefx-offline-dot"></span>' +
            '<div><strong>Stage FX 电脑化身进程未运行</strong>' +
            '<div class="stagefx-offline-sub" id="stagefx-offline-sub">点击右侧按钮一键启动本机渲染引擎（端口 19520）</div></div>' +
          '</div>' +
          '<div class="stagefx-offline-actions">' +
            '<label class="stagefx-autolaunch-label" title="默认关闭（尊重自由意志）；开启后侧边栏启动时若引擎离线将自动拉起">' +
              '<input type="checkbox" id="stagefx-autolaunch-banner-toggle" />' +
              '<span>自动拉起引擎</span>' +
            '</label>' +
            '<button type="button" class="btn btn-primary btn-sm" id="stagefx-sidecar-launch-btn">🚀 启动电脑化身进程</button>' +
          '</div>';
        shell.insertBefore(banner, shell.firstChild);

        const bannerToggle = banner.querySelector('#stagefx-autolaunch-banner-toggle');
        if (bannerToggle) {
          bannerToggle.checked = autoLaunchEnabled;
          bannerToggle.addEventListener('change', () => saveAutoLaunchPref(bannerToggle.checked));
        }

        const btn = banner.querySelector('#stagefx-sidecar-launch-btn');
        btn.addEventListener('click', async () => {
          if (launching) return;
          launching = true;
          const sub = document.getElementById('stagefx-offline-sub');
          btn.disabled = true;
          btn.textContent = '⏳ 正在启动...';
          if (sub) sub.textContent = '正在拉起 stage-fx-overlay.exe 并等待服务就绪...';
          try {
            const res = await window.fetch('/api/sidecar-launch', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: '{}',
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data && data.ok) {
              btn.textContent = '✅ 已启动，正在同步...';
              if (sub) sub.textContent = '电脑化身进程已响应，正在同步配置...';
              setTimeout(() => window.location.reload(), 350);
              return;
            }
            if (sub) sub.textContent = '启动失败：' + (data?.error || ('HTTP ' + res.status));
          } catch (err) {
            if (sub) sub.textContent = '启动请求异常：' + (err?.message || String(err));
          } finally {
            launching = false;
            btn.disabled = false;
            if (!btn.textContent.startsWith('✅')) {
              btn.textContent = '🚀 启动电脑化身进程';
            }
          }
        });
        return banner;
      }

      function applyOfflineUi(isOffline, reason) {
        offlinePending = isOffline;
        offlineReason = reason || '';
        const banner = ensureOfflineBanner();
        if (banner) {
          banner.classList.toggle('visible', isOffline);
          const sub = document.getElementById('stagefx-offline-sub');
          if (isOffline && sub && !launching && offlineReason) {
            sub.textContent = '渲染引擎暂未连接（' + offlineReason + '），点击一键启动';
          }
        }
        if (isOffline) {
          wasOffline = true;
          const dot = document.getElementById('liveDot');
          const txt = document.getElementById('liveStatusText');
          if (dot) dot.className = 'dot warn';
          if (txt) txt.textContent = '引擎未启动';
        } else if (wasOffline) {
          wasOffline = false;
          window.location.reload();
        }
      }

      document.addEventListener('DOMContentLoaded', () => {
        ensureHeaderAutoLaunchToggle();
        loadSidecarPrefs();
        if (offlinePending) applyOfflineUi(true, offlineReason);
      });

      window.fetch = function stageFxSidecarFetch(input, init) {
        const rawUrl =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : (input && typeof input === 'object' && input.url) || '';

        let parsedUrl = null;
        try {
          parsedUrl = new URL(rawUrl, window.location.href);
        } catch {}

        const isSameOrigin = Boolean(parsedUrl && parsedUrl.origin === window.location.origin);
        const method = String(
          (init && init.method) ||
            (input && typeof input === 'object' && input.method) ||
            'GET',
        ).toUpperCase();

        let nextInit = init;
        if (isSameOrigin && method !== 'GET' && method !== 'HEAD') {
          nextInit = Object.assign({}, init || {});
          const headers = new Headers(
            nextInit.headers || (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined),
          );
          if (token && !headers.has('X-Sidecar-Token')) {
            headers.set('X-Sidecar-Token', token);
          }
          if (method === 'POST' && (nextInit.body === undefined || nextInit.body === null || nextInit.body === '')) {
            nextInit.body = '{}';
            if (!headers.has('Content-Type')) {
              headers.set('Content-Type', 'application/json');
            }
          }
          nextInit.headers = headers;
        }

        const promise = origFetch(input, nextInit);

        if (isSameOrigin && parsedUrl.pathname === '/status') {
          return promise.then(
            (res) => {
              res
                .clone()
                .json()
                .then((payload) => {
                  const offline = !res.ok || !payload || payload.offline === true || payload.ok === false;
                  applyOfflineUi(offline, payload && payload.error);
                })
                .catch(() => {
                  applyOfflineUi(!res.ok, 'HTTP ' + res.status);
                });
              return res;
            },
            (err) => {
              applyOfflineUi(true, err?.message || 'network_error');
              throw err;
            },
          );
        }

        return promise;
      };
    })();
  </script>
`;

const SIDECAR_STYLE_INJECT = `
  <style id="stagefx-sidecar-style">
    html {
      background: #070b14 !important;
      color-scheme: dark;
      max-width: 100%;
      overflow-x: hidden !important;
    }
    body {
      background:
        radial-gradient(900px 500px at 12% -10%, rgba(34, 211, 238, 0.14), transparent 60%),
        radial-gradient(760px 460px at 92% 6%, rgba(244, 114, 182, 0.12), transparent 62%),
        radial-gradient(640px 480px at 50% 108%, rgba(167, 139, 250, 0.11), transparent 60%),
        #070b14 !important;
      color: #f1f5f9 !important;
      margin: 0 !important;
      padding: 18px 18px 34px !important;
      font-family: "Segoe UI", "Microsoft YaHei UI", system-ui, -apple-system, sans-serif !important;
      max-width: 100%;
      overflow-x: hidden !important;
    }

    .shell,
    .panel,
    .header,
    .brand,
    .brand > div,
    .panel-head,
    .panel-title,
    .avatar-card,
    .mode-card,
    .skin-chip,
    .skin-chip > div,
    .toggle-row,
    .toggle-row > div,
    .policy-block,
    .policy-head,
    .custom-box,
    .range-box,
    .footer {
      min-width: 0;
      max-width: 100%;
    }

    .brand h1,
    .brand p,
    .panel-title,
    .panel-sub,
    .avatar-name,
    .avatar-tag,
    .mode-desc,
    .skin-chip-title,
    .skin-chip-sub,
    .toggle-row strong,
    .toggle-row span,
    .policy-head span,
    .footer {
      overflow-wrap: break-word;
      word-break: break-word;
    }

    /* Compact Offline Launch Banner (hidden unless /status is offline) */
    #stagefx-offline-banner {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding: 12px 15px;
      border-radius: 14px;
      background: linear-gradient(135deg, rgba(251, 191, 36, 0.15), rgba(244, 114, 182, 0.12));
      border: 1px solid rgba(251, 191, 36, 0.45);
      color: #fef3c7;
      box-shadow: 0 10px 26px rgba(0, 0, 0, 0.28);
    }
    #stagefx-offline-banner.visible {
      display: flex;
    }
    .stagefx-offline-copy {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      flex: 1 1 200px;
    }
    .stagefx-offline-copy strong {
      display: block;
      font-size: 13px;
      color: #fde68a;
    }
    .stagefx-offline-sub {
      font-size: 11.5px;
      color: #cbd5e1;
      margin-top: 2px;
    }
    .stagefx-offline-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      flex-shrink: 0;
      background: #fbbf24;
      box-shadow: 0 0 10px #fbbf24;
    }
    .stagefx-offline-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .stagefx-autolaunch-label,
    .stagefx-autolaunch-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      font-size: 12px;
      user-select: none;
    }
    .stagefx-autolaunch-label input,
    .stagefx-autolaunch-pill input {
      accent-color: #22d3ee;
      cursor: pointer;
    }

    .pad-hint {
      right: 12px;
      white-space: normal;
      line-height: 1.35;
    }

    @media (max-width: 760px) {
      body {
        padding: 12px 12px 28px !important;
      }
      .shell {
        gap: 14px !important;
      }
      .header {
        padding: 14px 14px !important;
        border-radius: 16px !important;
        gap: 12px !important;
      }
      .panel {
        padding: 14px 14px !important;
        border-radius: 16px !important;
      }
      .avatar-grid {
        grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)) !important;
        gap: 10px !important;
      }
      .custom-grid,
      .split {
        grid-template-columns: 1fr !important;
        gap: 12px !important;
      }
      .pointer-modes {
        grid-template-columns: 1fr !important;
      }
    }

    @media (max-width: 540px) {
      body {
        padding: 10px 10px 24px !important;
      }
      .header {
        padding: 12px 12px !important;
      }
      .brand {
        gap: 10px !important;
      }
      .brand-icon {
        width: 38px !important;
        height: 38px !important;
        flex-shrink: 0;
      }
      .brand-icon img {
        width: 28px !important;
        height: 28px !important;
      }
      .brand h1 {
        font-size: 15.5px !important;
      }
      .brand p {
        font-size: 11.5px !important;
      }
      .header-actions {
        width: 100%;
        gap: 8px !important;
      }
      .header-actions .pill {
        max-width: 100%;
        white-space: normal;
        line-height: 1.3;
      }
      .header-actions .btn {
        padding: 7px 11px !important;
        font-size: 12px !important;
      }
      .avatar-grid,
      .cursor-skins,
      .range-group {
        grid-template-columns: 1fr !important;
        gap: 10px !important;
      }
      .custom-row {
        flex-wrap: wrap !important;
      }
      .custom-row input {
        flex: 1 1 180px !important;
        width: 100% !important;
      }
      .sub-label {
        flex-wrap: wrap;
        gap: 4px;
      }
      .toast {
        left: 12px !important;
        right: 12px !important;
        bottom: 14px !important;
        text-align: center;
      }
    }
  </style>
`;

function renderSidecarSettingsHtml() {
  try {
    let html = fs.readFileSync(SETTINGS_HTML_PATH, 'utf8');
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, (m) => `${m}\n${SIDECAR_HEAD_INJECT}`);
    } else {
      html = `${SIDECAR_HEAD_INJECT}\n${html}`;
    }
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, () => `${SIDECAR_STYLE_INJECT}\n</head>`);
    } else {
      html = `${html}\n${SIDECAR_STYLE_INJECT}`;
    }
    return new Response(html, {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return new Response(
      `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><script src="/preload.js"></script></head><body style="background:#070b14;color:#f1f5f9;font-family:sans-serif;padding:24px;"><h2>Stage FX 设置页未找到</h2><p>${String(err?.message || err)}</p></body></html>`,
      { status: 500, contentType: 'text/html; charset=utf-8', headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

const app = new SidecarApp();
const registeredPages = new Set();
const registeredApis = [];

function registerPage(routePath, handler) {
  registeredPages.add(routePath);
  app.page(routePath, handler);
}

function registerApi(routePath, method, handler) {
  const upper = String(method || 'POST').toUpperCase();
  registeredApis.push(`${upper} ${routePath}`);
  app.api(routePath, handler, upper);
}

// 1. Primary UI entrypoints & favicon
registerPage('/', () => renderSidecarSettingsHtml());
registerPage('/settings', () => renderSidecarSettingsHtml());
registerPage('/settings.html', () => renderSidecarSettingsHtml());
registerPage('/stage', () => serveLocalFile(STAGE_HTML_PATH, 'text/html; charset=utf-8'));
registerPage('/stage.html', () => serveLocalFile(STAGE_HTML_PATH, 'text/html; charset=utf-8'));
registerPage('/favicon.ico', () => serveLocalFile(LOGO_SVG_PATH, 'image/svg+xml'));

// 2. Exact static file registration (SidecarApp uses exact Map lookup — no wildcards)
for (const filePath of walkFilesRecursive(ASSETS_DIR)) {
  const relPosix = path.relative(ASSETS_DIR, filePath).split(path.sep).join('/');
  const routePath = `/assets/${relPosix}`;
  registerPage(routePath, () => serveLocalFile(filePath));
}

for (const filePath of walkFilesRecursive(UI_DIR)) {
  const relPosix = path.relative(UI_DIR, filePath).split(path.sep).join('/');
  const routePath = `/ui/${relPosix}`;
  if (relPosix === 'settings.html') {
    registerPage(routePath, () => renderSidecarSettingsHtml());
  } else {
    registerPage(routePath, () => serveLocalFile(filePath));
  }
}

function readJsonNoBom(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function serveOfflineCatalogFallback() {
  try {
    const raw = fs.readFileSync(SKINS_CATALOG_PATH);
    return new Response(raw, {
      status: 200,
      contentType: 'application/json; charset=utf-8',
      headers: {
        'Cache-Control': 'no-store',
        'X-StageFx-Fallback': 'local-spec',
      },
    });
  } catch {
    return jsonResponse({ ok: false, offline: true, error: 'catalog_not_found' }, 503);
  }
}

function serveOfflinePoliciesFallback() {
  const direct = readJsonNoBom(STAGE_POLICIES_PATH);
  if (direct && typeof direct === 'object') {
    return new Response(JSON.stringify(direct), {
      status: 200,
      contentType: 'application/json; charset=utf-8',
      headers: {
        'Cache-Control': 'no-store',
        'X-StageFx-Fallback': 'local-spec',
      },
    });
  }
  const out = {};
  const kin = readJsonNoBom(CHASING_KINEMATICS_PATH);
  if (kin && typeof kin === 'object' && kin.placement) {
    out.placement = kin.placement;
  }
  const choreo = readJsonNoBom(FX_CHOREOGRAPHY_PATH);
  if (choreo && typeof choreo === 'object') {
    if (choreo.typingPointerPolicies) out.typingPointerPolicies = choreo.typingPointerPolicies;
    if (choreo.actorFxPolicies) out.actorFxPolicies = choreo.actorFxPolicies;
  }
  if (!out.actorFxPolicies) {
    const cat = readJsonNoBom(SKINS_CATALOG_PATH);
    if (cat && typeof cat === 'object' && cat.actorFxPolicies) {
      out.actorFxPolicies = cat.actorFxPolicies;
    }
  }
  if (Object.keys(out).length === 0) {
    return jsonResponse({ ok: false, offline: true, error: 'policies_not_found' }, 503);
  }
  return new Response(JSON.stringify(out), {
    status: 200,
    contentType: 'application/json; charset=utf-8',
    headers: {
      'Cache-Control': 'no-store',
      'X-StageFx-Fallback': 'local-spec',
    },
  });
}

// 3. Stage FX API proxy routes (GET & POST) — 100% parity with native-host/src/http_server.rs
const GET_PROXY_ROUTES = [
  '/status',
  '/healthz',
  '/probe',
  '/api/config',
  '/api/yield-status',
  '/api/custom-atlas',
  '/api/custom-sprite',
];

for (const route of GET_PROXY_ROUTES) {
  registerApi(route, 'GET', (data) => proxyToDaemon(route, 'GET', data));
}

// BUILD-ID (C2): Sidecar's own /health endpoint exposing buildId & startedAt
registerApi('/health', 'GET', () =>
  jsonResponse({
    ok: true,
    service: 'stage-fx-sidecar',
    buildId: SIDECAR_BUILD_ID,
    startedAt: SIDECAR_STARTED_AT,
    daemonUrl: getDaemonBaseUrl(),
  }),
);

// Offline-capable local spec fallbacks when :19520 daemon is not running
registerApi('/api/catalog', 'GET', async (data) => {
  const res = await proxyToDaemon('/api/catalog', 'GET', data);
  if (res.status === 503) return serveOfflineCatalogFallback();
  return res;
});

registerApi('/api/policies', 'GET', async (data) => {
  const res = await proxyToDaemon('/api/policies', 'GET', data);
  if (res.status === 503) return serveOfflinePoliciesFallback();
  return res;
});

const POST_PROXY_ROUTES = [
  '/api/config',
  '/api/cue',
  '/api/preview',
  '/api/restore-cursor',
  '/api/capture-mask',
  '/api/yield-resolve',
  '/api/shutdown',
];

for (const route of POST_PROXY_ROUTES) {
  registerApi(route, 'POST', (data) => proxyToDaemon(route, 'POST', data));
}

// Blocking yield island prompt can wait up to maxTotalWaitMs (default 18s-25s)
registerApi('/api/yield-prompt', 'POST', (data) => {
  const requestedWait = Number(data?.maxTotalWaitMs);
  const timeoutMs = Number.isFinite(requestedWait) && requestedWait > 0
    ? Math.min(60000, Math.max(5000, requestedWait + 5000))
    : 28000;
  return proxyToDaemon('/api/yield-prompt', 'POST', data, timeoutMs);
});

// 4. Native one-click daemon launcher, dynamic asset resolver (WR-05) & opt-in sidecar prefs (PYF-11 / M-24)
registerApi('/api/sidecar-launch', 'POST', () => launchStageFxDaemon());
registerApi('/api/asset', 'GET', (data) => serveDynamicAsset(data));
registerApi('/api/sidecar-prefs', 'GET', () => jsonResponse({ ok: true, prefs: readSidecarPrefs() }));
registerApi('/api/sidecar-prefs', 'POST', (data) => {
  const current = readSidecarPrefs();
  const nextAuto = coerceBool(data?.autoLaunchDaemon);
  const updated = writeSidecarPrefsAtomic({
    ...current,
    ...(nextAuto !== undefined ? { autoLaunchDaemon: nextAuto } : {}),
  });
  return jsonResponse({ ok: true, prefs: updated });
});

async function main() {
  const server = await app.run();

  // Wrap underlying HTTP request listener in AsyncLocalStorage (with snapshot-bound req.on)
  // so proxyToDaemon preserves raw POST query params across req.on('end') callbacks (PYF-13)
  if (server && typeof server.listeners === 'function') {
    const origListeners = server.listeners('request');
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      reqContext.run({ url: req.url || '/', method: req.method || 'GET' }, () => {
        const snap = AsyncLocalStorage.snapshot();
        const origOn = req.on.bind(req);
        req.on = (ev, listener) =>
          origOn(
            ev,
            typeof listener === 'function'
              ? function (...args) {
                  return snap(() => listener.apply(this, args));
                }
              : listener,
          );
        for (const fn of origListeners) {
          fn.call(server, req, res);
        }
      });
    });
  }

  console.log(
    `[stage-fx-sidecar] ready: ${registeredPages.size} page/static routes, ${registeredApis.length} API routes -> ${getDaemonBaseUrl()}`,
  );

  // Opt-in autoLaunchDaemon (default false respecting negative liberty; PYF-11 / M-24)
  const prefs = readSidecarPrefs();
  if (prefs.autoLaunchDaemon === true && process.env.STAGE_FX_DISABLE_AUTOLAUNCH !== '1') {
    probeDaemonStatus(600)
      .then((live) => {
        if (!live) {
          console.log('[stage-fx-sidecar] autoLaunchDaemon=true and daemon offline; launching standalone daemon...');
          return launchStageFxDaemon();
        }
      })
      .catch(() => {});
  }
}

process.on('SIGINT', async () => {
  await app.close().catch(() => {});
  process.exit(0);
});
process.on('SIGTERM', async () => {
  await app.close().catch(() => {});
  process.exit(0);
});

main().catch((err) => {
  console.error('[stage-fx-sidecar] fatal:', err?.stack || err);
  process.exit(1);
});
