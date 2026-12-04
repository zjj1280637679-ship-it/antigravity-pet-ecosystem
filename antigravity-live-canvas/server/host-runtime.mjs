import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';

export const SAFE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
export const PRESENCE_TTL_MS = 4500;
export const MAX_PREFS_BYTES = 128 * 1024;
export const MAX_BUNDLE_ASSET_BYTES = 16 * 1024 * 1024;
export const MAX_SSE_CLIENTS = 32;
export const SSE_BACKPRESSURE_TIMEOUT_MS = 2000;
export const MAX_SSE_BUFFERED_BYTES = 64 * 1024;

export const BUNDLE_MIME = {
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

export function resolvePluginDataDir(pluginRoot = '') {
  if (process.env.PLUGIN_DATA) return path.resolve(process.env.PLUGIN_DATA);
  const candidates = [
    path.join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'live-canvas'),
    path.join(homedir(), '.gemini', 'antigravity-ide', 'plugin_data', 'live-canvas'),
    pluginRoot ? path.join(pluginRoot, '.data') : null,
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return candidates[0];
}

export function readBuildInfo(pluginRoot = '') {
  let fallbackVersion = '1.1.0';
  let fallbackPlugin = 'live-canvas';
  if (pluginRoot) {
    try {
      const pluginPath = path.join(pluginRoot, 'plugin.json');
      if (fs.existsSync(pluginPath)) {
        const meta = JSON.parse(fs.readFileSync(pluginPath, 'utf8'));
        if (typeof meta?.name === 'string' && meta.name.trim()) fallbackPlugin = meta.name.trim();
        if (typeof meta?.version === 'string' && meta.version.trim()) fallbackVersion = meta.version.trim();
      }
    } catch {
      // ignore fallback metadata errors
    }
    try {
      const buildInfoPath = path.join(pluginRoot, 'build-info.json');
      if (fs.existsSync(buildInfoPath)) {
        const raw = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
        if (raw && typeof raw === 'object') {
          return {
            plugin: typeof raw.plugin === 'string' && raw.plugin.trim() ? raw.plugin.trim() : fallbackPlugin,
            version: typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : fallbackVersion,
            buildId: typeof raw.buildId === 'string' && raw.buildId.trim() ? raw.buildId.trim() : 'dev',
            builtAt: raw.builtAt ?? null,
          };
        }
      }
    } catch {
      // ignore malformed build-info.json and fall back to "dev"
    }
  }
  return {
    plugin: fallbackPlugin,
    version: fallbackVersion,
    buildId: 'dev',
    builtAt: null,
  };
}

export function buildStatusPayload({ buildInfo, startedAt, presenceSnapshot = null, pid = process.pid } = {}) {
  const info = buildInfo && typeof buildInfo === 'object' ? buildInfo : readBuildInfo('');
  return {
    ok: true,
    plugin: info.plugin || 'live-canvas',
    version: info.version || '1.1.0',
    buildId: info.buildId || 'dev',
    builtAt: info.builtAt ?? null,
    startedAt: typeof startedAt === 'number' && Number.isFinite(startedAt) ? startedAt : Date.now(),
    pid,
    ...(presenceSnapshot ? { presence: presenceSnapshot } : {}),
  };
}

const WINDOWS_RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const SLEEP_BUF = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

function sleepSyncMs(ms) {
  if (ms <= 0) return;
  if (SLEEP_BUF && typeof Atomics?.wait === 'function') {
    try {
      Atomics.wait(SLEEP_BUF, 0, 0, ms);
      return;
    } catch {
      // Fall through to bounded busy-wait if Atomics.wait is disallowed
    }
  }
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // short bounded wait
  }
}

export function parseUpdatedAtMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.max(0, Math.floor(val));
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return 0;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      return Number.isFinite(num) ? Math.max(0, Math.floor(num)) : 0;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0;
  }
  return 0;
}

export function backupCorruptJsonFile(filePath, nowMs = Date.now()) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath) || '.json';
  const base = path.basename(filePath, ext);
  const stamp = Math.floor(Number.isFinite(nowMs) ? nowMs : Date.now());
  let backupPath = path.join(dir, `${base}.corrupt-${stamp}${ext}`);
  if (fs.existsSync(backupPath)) {
    backupPath = path.join(dir, `${base}.corrupt-${stamp}-${Math.random().toString(36).slice(2, 6)}${ext}`);
  }
  try {
    fs.renameSync(filePath, backupPath);
    return backupPath;
  } catch {
    try {
      fs.copyFileSync(filePath, backupPath);
      return backupPath;
    } catch {
      return null;
    }
  }
}

export function readJsonWithCorruptBackup(filePath, fallback = null, opts = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, missing: true, data: fallback, backupPath: null };
  }
  let text = '';
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return { ok: false, missing: false, data: fallback, backupPath: null, error: err };
  }
  try {
    const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    return { ok: true, missing: false, data: JSON.parse(clean), backupPath: null };
  } catch (err) {
    const backupPath = opts.noBackup ? null : backupCorruptJsonFile(filePath, opts.nowMs);
    return { ok: false, missing: false, corrupt: true, data: fallback, backupPath, error: err };
  }
}

export function writeJsonAtomic(filePath, data, mode = 0o600, opts = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  const renameFn = typeof opts.renameSync === 'function' ? opts.renameSync : fs.renameSync;
  const maxAttempts = Math.max(1, Math.min(12, Number(opts.maxAttempts) || 8));
  fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode });
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      renameFn(tmp, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (WINDOWS_RENAME_RETRY_CODES.has(err?.code) && attempt < maxAttempts - 1) {
        sleepSyncMs(8 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  try { fs.unlinkSync(tmp); } catch {}
  throw lastErr || new Error(`Atomic rename failed for ${filePath}`);
}

const atomicWriteJson = writeJsonAtomic;

function deepMergePlain(base, patch, depth = 0) {
  if (depth > 6 || !patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return patch;
  }
  const out = base && typeof base === 'object' && !Array.isArray(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (v === null) {
      delete out[k];
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = deepMergePlain(out[k], v, depth + 1);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Tracks active visible UI host views via lightweight heartbeat + explicit leave.
 * Completely generic and domain-agnostic.
 */
export function createPresenceTracker(options = {}) {
  const ttlMs = Math.max(1500, Number(options.ttlMs) || PRESENCE_TTL_MS);
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;
  const views = new Map();
  let rev = 0;
  let lastOpen = false;
  let lastConversationId = '';
  let lastChangedAt = 0;

  function prune(now = Date.now()) {
    let removed = false;
    for (const [id, rec] of views.entries()) {
      if (now - rec.seenAt > ttlMs) {
        views.delete(id);
        removed = true;
      }
    }
    return removed;
  }

  function snapshot(now = Date.now()) {
    const pruned = prune(now);
    const activeViews = [];
    let latestConv = lastConversationId;
    let latestConvTs = 0;
    for (const [id, rec] of views.entries()) {
      if (rec.visible) {
        activeViews.push({
          viewId: id,
          conversationId: rec.conversationId || '',
          seenAt: rec.seenAt,
        });
        if (rec.conversationId && rec.seenAt >= latestConvTs) {
          latestConv = rec.conversationId;
          latestConvTs = rec.seenAt;
        }
      }
    }
    const canvasOpen = activeViews.length > 0;
    if (pruned && canvasOpen !== lastOpen) {
      lastOpen = canvasOpen;
      rev += 1;
      lastChangedAt = now;
      if (onChange) {
        try {
          onChange({ canvasOpen, activeCount: activeViews.length, rev, conversationId: latestConv, changedAt: lastChangedAt });
        } catch {}
      }
    }
    return {
      canvasOpen,
      activeCount: activeViews.length,
      views: activeViews,
      conversationId: latestConv,
      rev,
      changedAt: lastChangedAt,
      ttlMs,
      serverTime: now,
    };
  }

  function update({ viewId, visible, conversationId = '' } = {}, now = Date.now()) {
    const cleanId = String(viewId || '').trim().slice(0, 80);
    if (!cleanId) return snapshot(now);
    const cleanConv = String(conversationId || '').trim().slice(0, 128);
    if (cleanConv) lastConversationId = cleanConv;
    if (visible) {
      views.set(cleanId, {
        visible: true,
        conversationId: cleanConv,
        seenAt: now,
      });
    } else {
      views.delete(cleanId);
    }
    prune(now);
    let openCount = 0;
    for (const rec of views.values()) {
      if (rec.visible) openCount += 1;
    }
    const nextOpen = openCount > 0;
    if (nextOpen !== lastOpen) {
      lastOpen = nextOpen;
      rev += 1;
      lastChangedAt = now;
      if (onChange) {
        try {
          onChange({
            canvasOpen: nextOpen,
            activeCount: openCount,
            rev,
            conversationId: lastConversationId,
            changedAt: lastChangedAt,
          });
        } catch {}
      }
    }
    return snapshot(now);
  }

  return {
    update,
    snapshot,
    getLastConversationId: () => lastConversationId,
  };
}

/**
 * Generic persisted preferences store for discovered sub-plugins.
 * Stores one atomic JSON file per extId under <dataDir>/ext_prefs_<extId>.json.
 */
export function createExtPrefsStore(dataDir, options = {}) {
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;
  const cache = new Map();
  const maxSeenRev = new Map();

  function fileFor(extId) {
    if (!SAFE_ID_RE.test(extId)) throw new Error('Invalid extension id');
    return path.join(dataDir, `ext_prefs_${extId}.json`);
  }

  function read(extId, readOpts = {}) {
    const fp = fileFor(extId);
    const bypassCache = Boolean(readOpts.bypassCache);
    try {
      if (!fs.existsSync(fp)) {
        const empty = { id: extId, rev: 0, updatedAt: 0, prefs: {} };
        cache.set(extId, { mtimeMs: -1, size: -1, record: empty });
        return empty;
      }
      const st = fs.statSync(fp);
      const cached = cache.get(extId);
      if (!bypassCache && cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        return cached.record;
      }
      const parsed = readJsonWithCorruptBackup(fp, null);
      if (!parsed.ok || !parsed.data || typeof parsed.data !== 'object') {
        const empty = { id: extId, rev: 0, updatedAt: 0, prefs: {} };
        if (parsed.corrupt) {
          cache.set(extId, { mtimeMs: -1, size: -1, record: empty });
        }
        return empty;
      }
      const raw = parsed.data;
      const parsedRev = Math.max(0, Math.floor(Number(raw?.rev) || 0));
      const prevMax = maxSeenRev.get(extId) || 0;
      if (parsedRev > prevMax) maxSeenRev.set(extId, parsedRev);
      const record = {
        id: extId,
        rev: parsedRev,
        updatedAt: parseUpdatedAtMs(raw?.updatedAt),
        prefs: raw?.prefs && typeof raw.prefs === 'object' && !Array.isArray(raw.prefs) ? raw.prefs : {},
      };
      cache.set(extId, { mtimeMs: st.mtimeMs, size: st.size, record });
      return record;
    } catch {
      return { id: extId, rev: 0, updatedAt: 0, prefs: {} };
    }
  }

  function write(extId, patch, opts = {}) {
    const fp = fileFor(extId);
    const current = read(extId, { bypassCache: true });
    const replace = Boolean(opts.replace);
    const nextPrefs = replace
      ? (patch && typeof patch === 'object' && !Array.isArray(patch) ? { ...patch } : {})
      : deepMergePlain(current.prefs, patch || {});
    const serialized = JSON.stringify(nextPrefs);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PREFS_BYTES) {
      throw new Error('Extension preferences payload exceeds size limit');
    }
    const baseRev = Math.max(0, Math.floor(Number(current.rev) || 0), maxSeenRev.get(extId) || 0);
    const nextRev = baseRev + 1;
    maxSeenRev.set(extId, nextRev);
    const nextRecord = {
      id: extId,
      rev: nextRev,
      updatedAt: Math.floor(Date.now()),
      prefs: nextPrefs,
    };
    writeJsonAtomic(fp, nextRecord, 0o600);
    try {
      const st = fs.statSync(fp);
      cache.set(extId, { mtimeMs: st.mtimeMs, size: st.size, record: nextRecord });
    } catch {
      cache.set(extId, { mtimeMs: -1, size: -1, record: nextRecord });
    }
    if (onChange) {
      try {
        onChange(nextRecord);
      } catch {}
    }
    return nextRecord;
  }

  return { read, write };
}

/**
 * Generic user-installed custom asset bundles under <dataDir>/custom-bundles/<slug>/.
 * Each bundle folder has a manifest.json and optional image assets (PNG/WebP/SVG).
 */
export function listCustomBundles(dataDir) {
  const root = path.join(dataDir, 'custom-bundles');
  if (!fs.existsSync(root)) return [];
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const ent of entries) {
    if (!ent.isDirectory() || !SAFE_ID_RE.test(ent.name)) continue;
    const bundleDir = path.join(root, ent.name);
    const manifestPath = path.join(bundleDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (!raw || typeof raw !== 'object') continue;
      const slug = SAFE_ID_RE.test(String(raw.id || '')) ? String(raw.id) : ent.name;
      const atlasFile = typeof raw.atlas === 'string' && !raw.atlas.includes('..') && !raw.atlas.startsWith('/')
        ? raw.atlas.replace(/\\/g, '/')
        : '';
      if (atlasFile && !fs.existsSync(path.join(bundleDir, atlasFile))) continue;
      const cleanLabel = (val, fallback, maxLen) => {
        const s = String(val ?? fallback ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
        return (s || String(fallback || '')).slice(0, maxLen);
      };
      const rawAccent = typeof raw.accent === 'string' ? raw.accent.trim() : '';
      const safeAccent = /^#[0-9a-f]{3,8}$/i.test(rawAccent) ? rawAccent : '#60a5fa';
      out.push({
        id: slug,
        slug: ent.name,
        name: cleanLabel(raw.name, slug, 80),
        shortName: cleanLabel(raw.shortName || raw.name, slug, 40),
        description: cleanLabel(raw.description, '', 200),
        accent: safeAccent,
        atlas: atlasFile,
        format: String(raw.format || 'atlas-v2'),
        cols: Number(raw.cols) || 8,
        rows: Number(raw.rows) || 11,
        cellWidth: Number(raw.cellWidth) || 192,
        cellHeight: Number(raw.cellHeight) || 208,
        fps: Number(raw.fps) || 8,
        rowSpecs: Array.isArray(raw.rowSpecs) ? raw.rowSpecs : null,
        createdAt: Number(raw.createdAt) || 0,
      });
    } catch {
      // Ignore malformed custom bundle manifests
    }
  }
  out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || a.id.localeCompare(b.id));
  return out;
}

export function resolveCustomBundleAsset(dataDir, slug, relFile) {
  if (!SAFE_ID_RE.test(String(slug || '')) || !relFile || String(relFile).includes('..') || String(relFile).startsWith('/')) {
    return null;
  }
  const bundleDir = path.resolve(path.join(dataDir, 'custom-bundles', slug));
  const target = path.resolve(bundleDir, relFile);
  const relCheck = path.relative(bundleDir, target);
  if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) return null;
  if (!fs.existsSync(target)) return null;
  const st = fs.statSync(target);
  if (st.isDirectory() || st.size > MAX_BUNDLE_ASSET_BYTES) return null;
  const ext = path.extname(target).toLowerCase();
  const mime = BUNDLE_MIME[ext];
  if (!mime) return null;
  return { path: target, mime, ext, size: st.size };
}

function readJsonBody(req, maxBytes = MAX_PREFS_BYTES + 4096) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function timingSafeTokenEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isLoopbackHostHeader(hostHeader) {
  if (!hostHeader) return true;
  const raw = String(hostHeader).trim().toLowerCase();
  if (!raw) return true;
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(raw);
}

/**
 * Authenticated 127.0.0.1 loopback bridge mirroring host APIs + SSE push events
 * for optional external shells (e.g., native transparent companion windows).
 */
export function startLoopbackBridge({
  dataDir,
  dispatch,
  maxSseClients = MAX_SSE_CLIENTS,
  sseBackpressureTimeoutMs = SSE_BACKPRESSURE_TIMEOUT_MS,
  maxSseBufferedBytes = MAX_SSE_BUFFERED_BYTES,
}) {
  const token = crypto.randomBytes(32).toString('hex');
  const bridgeFile = path.join(dataDir, 'bridge.json');
  const sseClients = new Map(); // res -> { stalled: boolean, stallTimer: Timeout | null }
  const sseCap = Math.max(1, Math.min(MAX_SSE_CLIENTS, Number(maxSseClients) || MAX_SSE_CLIENTS));

  function dropSseClient(res, destroy = false) {
    const meta = sseClients.get(res);
    if (meta?.stallTimer) {
      clearTimeout(meta.stallTimer);
      meta.stallTimer = null;
    }
    sseClients.delete(res);
    if (destroy) {
      try { res.destroy(); } catch {}
    } else {
      try { res.end(); } catch {}
    }
  }

  function writeSseFrame(res, frame) {
    const meta = sseClients.get(res);
    if (!meta) return false;
    if (res.destroyed || res.writableEnded) {
      dropSseClient(res, true);
      return false;
    }
    if (meta.stalled || (typeof res.writableLength === 'number' && res.writableLength > maxSseBufferedBytes)) {
      dropSseClient(res, true);
      return false;
    }
    try {
      const ok = res.write(frame);
      if (ok === false) {
        meta.stalled = true;
        if (typeof res.writableLength === 'number' && res.writableLength > maxSseBufferedBytes) {
          dropSseClient(res, true);
          return false;
        }
        if (!meta.stallTimer) {
          meta.stallTimer = setTimeout(() => {
            if (sseClients.get(res)?.stalled) {
              dropSseClient(res, true);
            }
          }, sseBackpressureTimeoutMs);
          if (typeof meta.stallTimer.unref === 'function') meta.stallTimer.unref();
        }
      }
      return true;
    } catch {
      dropSseClient(res, true);
      return false;
    }
  }

  function broadcast(eventName, payload) {
    if (sseClients.size === 0) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of [...sseClients.keys()]) {
      writeSseFrame(res, frame);
    }
  }

  const keepalive = setInterval(() => {
    for (const res of [...sseClients.keys()]) {
      writeSseFrame(res, ': ping\n\n');
    }
  }, 15_000);
  if (typeof keepalive.unref === 'function') keepalive.unref();

  const server = http.createServer(async (req, res) => {
    if (!isLoopbackHostHeader(req.headers.host)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: 'bad_host' }));
      return;
    }

    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const origin = String(req.headers.origin || '');
    const allowOrigin = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin) ||
      /^tauri:\/\/localhost$/i.test(origin) ||
      /^https?:\/\/tauri\.localhost$/i.test(origin)
      ? origin
      : '';
    if (allowOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-LC-Token');
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const headerTok = String(req.headers['x-lc-token'] || '');
    const queryTok = String(parsedUrl.searchParams.get('token') || '');
    const supplied = headerTok || queryTok;
    if (!timingSafeTokenEqual(supplied, token)) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    if (parsedUrl.pathname === '/api/events' && req.method === 'GET') {
      if (sseClients.size >= sseCap) {
        res.writeHead(503, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Retry-After': '5',
        });
        res.end(JSON.stringify({ ok: false, error: 'sse_client_limit_reached', maxClients: sseCap }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      const meta = { stalled: false, stallTimer: null };
      sseClients.set(res, meta);
      res.on('drain', () => {
        const cur = sseClients.get(res);
        if (!cur) return;
        cur.stalled = false;
        if (cur.stallTimer) {
          clearTimeout(cur.stallTimer);
          cur.stallTimer = null;
        }
      });
      req.on('close', () => {
        dropSseClient(res, false);
      });
      res.on('error', () => {
        dropSseClient(res, true);
      });
      if (!writeSseFrame(res, 'retry: 1500\n\n')) return;
      try {
        const init = await dispatch({ method: 'GET', pathname: '/api/presence', query: {}, body: null });
        if (init && init.status === 200) {
          writeSseFrame(res, `event: presence\ndata: ${init.body}\n\n`);
        }
      } catch {}
      return;
    }

    try {
      const query = {};
      for (const [k, v] of parsedUrl.searchParams.entries()) {
        query[k] = v;
      }
      const body = req.method === 'POST' ? await readJsonBody(req) : null;
      const result = await dispatch({
        method: req.method || 'GET',
        pathname: parsedUrl.pathname,
        query,
        body,
      });
      if (!result) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('Not Found');
        return;
      }
      const headers = {
        'Content-Type': result.contentType || 'application/octet-stream',
        'Cache-Control': 'no-store',
        ...(result.headers || {}),
      };
      res.writeHead(result.status || 200, headers);
      res.end(result.body);
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: err?.message || 'Bad Request' }));
    }
  });

  function cleanupBridgeFile() {
    try {
      if (fs.existsSync(bridgeFile)) {
        const current = JSON.parse(fs.readFileSync(bridgeFile, 'utf8'));
        if (Number(current?.pid) === process.pid) {
          fs.unlinkSync(bridgeFile);
        }
      }
    } catch {}
  }

  let closed = false;
  function close() {
    if (closed) return Promise.resolve();
    closed = true;
    clearInterval(keepalive);
    for (const res of [...sseClients.keys()]) {
      dropSseClient(res, false);
    }
    sseClients.clear();
    cleanupBridgeFile();
    return new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  const ready = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const info = {
        version: 1,
        host: '127.0.0.1',
        port,
        url: `http://127.0.0.1:${port}`,
        token,
        pid: process.pid,
        startedAt: Date.now(),
      };
      try {
        atomicWriteJson(bridgeFile, info, 0o600);
      } catch {}
      resolve(info);
    });
  });

  return { ready, broadcast, close, token, bridgeFile, getSseClientCount: () => sseClients.size };
}
