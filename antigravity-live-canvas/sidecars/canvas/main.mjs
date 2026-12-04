import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import { readTranscriptStream, resolveAllowedMedia } from '../../server/transcript-stream.mjs';
import {
  SAFE_ID_RE,
  buildStatusPayload,
  createExtPrefsStore,
  createPresenceTracker,
  listCustomBundles,
  readBuildInfo,
  resolveCustomBundleAsset,
  resolvePluginDataDir,
  startLoopbackBridge,
} from '../../server/host-runtime.mjs';
import { pruneCacheDir } from '../../server/privacy-hygiene.mjs';
import { createSubagentRelayController } from '../../server/subagent-relay.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(__dirname, '..', '..');
const DATA_DIR = resolvePluginDataDir(PLUGIN_ROOT);
const STARTED_AT = Date.now();
const BUILD_INFO = readBuildInfo(PLUGIN_ROOT);

const STALE_RUNNING_MS = 180_000;   // Safety timeout if a turn crashes without firing Stop
const UNTRACKED_ACTIVE_MS = 20_000; // Fallback freshness window when Stop hooks aren't mounted

const STATIC = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/flow-controller.js': ['flow-controller.js', 'application/javascript; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

const EXT_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

function resolveExtensionRoots() {
  const roots = [
    process.env.LIVE_CANVAS_EXTENSIONS_DIR || null,
    join(PLUGIN_ROOT, 'extensions'),
    join(homedir(), '.gemini', 'config', 'live-canvas-extensions'),
  ].filter(Boolean);
  return [...new Set(roots)];
}

// Generic plugin-of-a-plugin discovery with short TTL cache (avoids repeated dir scans during asset bursts)
const EXT_CACHE_TTL_MS = 2000;
let extCacheMap = null;
let extCacheAt = 0;

function discoverExtensions(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && extCacheMap && now - extCacheAt < EXT_CACHE_TTL_MS) {
    return extCacheMap;
  }
  const found = new Map();
  for (const root of resolveExtensionRoots()) {
    if (!existsSync(root)) continue;
    let entries = [];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || !SAFE_ID_RE.test(ent.name)) continue;
      const extDir = join(root, ent.name);
      const manifestPath = join(extDir, 'extension.json');
      if (!existsSync(manifestPath)) continue;
      try {
        const raw = JSON.parse(readFileSync(manifestPath, 'utf-8'));
        if (!raw || raw.enabled === false) continue;
        const id = typeof raw.id === 'string' && SAFE_ID_RE.test(raw.id) ? raw.id : ent.name;
        const sanitizeRel = (p) =>
          typeof p === 'string' && p.length > 0 && !p.includes('..') && !p.startsWith('/')
            ? p.replace(/\\/g, '/')
            : '';
        const sanitizeList = (arr) =>
          (Array.isArray(arr) ? arr : []).map(sanitizeRel).filter(Boolean);
        found.set(id, {
          id,
          dir: resolve(extDir),
          name: String(raw.name || id),
          version: String(raw.version || '1.0.0'),
          description: String(raw.description || ''),
          styles: sanitizeList(raw.styles),
          scripts: sanitizeList(raw.scripts),
          companionPage: sanitizeRel(raw.companionPage || ''),
          companionApp: typeof raw.companionApp === 'string' && SAFE_ID_RE.test(raw.companionApp) ? raw.companionApp : '',
          companionStyles: sanitizeList(raw.companionStyles),
          companionScripts: sanitizeList(raw.companionScripts),
        });
      } catch {
        // Ignore malformed sub-plugin manifests so parent host never breaks
      }
    }
  }
  extCacheMap = found;
  extCacheAt = now;
  return found;
}

function resolveDataFile(filename) {
  const candidates = [
    filename === 'scenes.jsonl' ? process.env.LIVE_CANVAS_SCENES_PATH : null,
    process.env.PLUGIN_DATA ? join(process.env.PLUGIN_DATA, filename) : null,
    join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'live-canvas', filename),
    join(homedir(), '.gemini', 'antigravity-ide', 'plugin_data', 'live-canvas', filename),
    join(PLUGIN_ROOT, '.data', filename),
  ].filter(Boolean);

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[0] || join(DATA_DIR, filename);
}

// Lightweight mtime-cached scenes reader
let cachePath = '';
let cacheMtime = -1;
let cacheSize = -1;
let cacheScenes = [];

function readAllScenes() {
  const filePath = resolveDataFile('scenes.jsonl');
  if (!existsSync(filePath)) return [];
  try {
    const st = statSync(filePath);
    if (filePath === cachePath && st.mtimeMs === cacheMtime && st.size === cacheSize) {
      return cacheScenes;
    }
    const raw = readFileSync(filePath, 'utf-8');
    const parsed = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj.seq === 'number') parsed.push(obj);
      } catch {
        // Ignore partial line while writer flushes
      }
    }
    cachePath = filePath;
    cacheMtime = st.mtimeMs;
    cacheSize = st.size;
    cacheScenes = parsed;
    return parsed;
  } catch {
    return cacheScenes;
  }
}

// Lightweight mtime-cached turn_state.json reader
let tsPath = '';
let tsMtime = -1;
let tsSize = -1;
let tsMap = {};

function readTurnStates() {
  const filePath = resolveDataFile('turn_state.json');
  if (!existsSync(filePath)) return {};
  try {
    const st = statSync(filePath);
    if (filePath === tsPath && st.mtimeMs === tsMtime && st.size === tsSize) {
      return tsMap;
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
    tsPath = filePath;
    tsMtime = st.mtimeMs;
    tsSize = st.size;
    tsMap = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    return tsMap;
  } catch {
    return tsMap;
  }
}

function resolveLatestConversationId(states, fallbackConv = '') {
  let bestId = '';
  let bestTs = -1;
  for (const [cid, val] of Object.entries(states || {})) {
    if (!cid || !val || typeof val !== 'object') continue;
    const u = Number(val.updatedAt) || Number(val.stoppedAt) || 0;
    if (u > bestTs) {
      bestTs = u;
      bestId = cid;
    }
  }
  return bestId || fallbackConv || '';
}

function evaluateAgentLifecycle(scopeConv, latestScene, txStream = null) {
  const now = Date.now();
  const states = readTurnStates();
  const latestSceneTs = Number(latestScene?.timestamp) || 0;
  const rawInFlight = Array.isArray(txStream?.inFlight) ? txStream.inFlight : [];
  const bgInFlight = rawInFlight.filter((item) => item && item.background);
  const fgInFlight = rawInFlight.filter((item) => item && !item.background);

  let entry = null;
  if (scopeConv) {
    entry = states[scopeConv] || null;
  } else {
    let bestTs = -1;
    for (const val of Object.values(states)) {
      const u = Number(val?.updatedAt) || 0;
      if (u > bestTs) {
        bestTs = u;
        entry = val;
      }
    }
  }

  const pickLiveActivity = (fallbackAct, activeFlights) => {
    if (activeFlights.length > 0) {
      const top = activeFlights[activeFlights.length - 1];
      return {
        id: top.id,
        phase: top.phase || 'running',
        tool: top.tool || 'run_command',
        label: top.label || '执行中…',
        detail: top.taskId || top.tool || '',
        stage: 'running',
        background: Boolean(top.background),
        timestamp: top.startedAt || now,
      };
    }
    return fallbackAct;
  };

  if (entry) {
    const activity = (entry.activity && typeof entry.activity === 'object') ? entry.activity : null;
    if (entry.status === 'stopped') {
      const stoppedAt = Number(entry.stoppedAt) || Number(entry.updatedAt) || 0;
      if (bgInFlight.length > 0) {
        return {
          agentActive: true,
          agentStatus: 'background_task',
          stoppedAt,
          inFlight: bgInFlight,
          activity: pickLiveActivity(activity, bgInFlight),
        };
      }
      const newerFg = fgInFlight.filter((f) => (Number(f.startedAt) || 0) > stoppedAt + 500);
      if (newerFg.length > 0) {
        return {
          agentActive: true,
          agentStatus: 'running',
          stoppedAt: null,
          inFlight: newerFg,
          activity: pickLiveActivity(activity, newerFg),
        };
      }
      if (latestSceneTs > stoppedAt + 500 && now - latestSceneTs <= UNTRACKED_ACTIVE_MS) {
        return { agentActive: true, agentStatus: 'manual_scene', stoppedAt, inFlight: [], activity };
      }
      return { agentActive: false, agentStatus: 'stopped', stoppedAt, inFlight: [], activity: null };
    }
    if (entry.status === 'running') {
      const updatedAt = Number(entry.updatedAt) || 0;
      if (now - updatedAt <= STALE_RUNNING_MS) {
        return {
          agentActive: true,
          agentStatus: bgInFlight.length > 0 && fgInFlight.length === 0 ? 'background_task' : 'running',
          stoppedAt: null,
          inFlight: rawInFlight,
          activity: pickLiveActivity(activity, rawInFlight),
        };
      }
      if (bgInFlight.length > 0) {
        return {
          agentActive: true,
          agentStatus: 'background_task',
          stoppedAt: null,
          inFlight: bgInFlight,
          activity: pickLiveActivity(activity, bgInFlight),
        };
      }
      if (latestSceneTs > updatedAt && now - latestSceneTs <= UNTRACKED_ACTIVE_MS) {
        return { agentActive: true, agentStatus: 'inferred_active', stoppedAt: null, inFlight: [], activity };
      }
      return { agentActive: false, agentStatus: 'idle_timeout', stoppedAt: updatedAt, inFlight: [], activity: null };
    }
  }

  if (rawInFlight.length > 0) {
    return {
      agentActive: true,
      agentStatus: bgInFlight.length > 0 && fgInFlight.length === 0 ? 'background_task' : 'inferred_active',
      stoppedAt: null,
      inFlight: rawInFlight,
      activity: pickLiveActivity(null, rawInFlight),
    };
  }
  if (latestSceneTs > 0 && now - latestSceneTs <= UNTRACKED_ACTIVE_MS) {
    return { agentActive: true, agentStatus: 'inferred_active', stoppedAt: null, inFlight: [], activity: null };
  }
  return { agentActive: false, agentStatus: 'idle', stoppedAt: null, inFlight: [], activity: null };
}

const NO_CACHE = { 'Cache-Control': 'no-store' };
const SUBSTANTIVE_FINALE_TYPES = new Set(['edit', 'terminal', 'media', 'checklist', 'error']);

let bridge = null;
const presence = createPresenceTracker({
  onChange: (snap) => {
    bridge?.broadcast('presence', snap);
  },
});

const extPrefs = createExtPrefsStore(DATA_DIR, {
  onChange: (rec) => {
    bridge?.broadcast('prefs', rec);
  },
});

const relayController = createSubagentRelayController({
  dataDir: DATA_DIR,
  extPrefs,
});

// Periodically prune expired view heartbeats so companion windows are notified promptly even if a webview crashed
const presenceSweep = setInterval(() => {
  presence.snapshot();
}, 1000);
if (typeof presenceSweep.unref === 'function') presenceSweep.unref();

function jsonRes(obj, status = 200) {
  return {
    status,
    contentType: 'application/json; charset=utf-8',
    headers: NO_CACHE,
    body: JSON.stringify(obj),
  };
}

function textRes(text, status = 200, contentType = 'text/plain; charset=utf-8') {
  return { status, contentType, headers: NO_CACHE, body: text };
}

function handleExtensions() {
  const map = discoverExtensions(true);
  const list = [];
  for (const ext of map.values()) {
    list.push({
      id: ext.id,
      name: ext.name,
      version: ext.version,
      description: ext.description,
      styles: ext.styles,
      scripts: ext.scripts,
      companionPage: ext.companionPage || '',
      companionStyles: ext.companionStyles || [],
      companionScripts: ext.companionScripts || [],
    });
  }
  return jsonRes({ extensions: list });
}

function handleExtAsset(data) {
  const id = String(data?.id || '');
  const rel = String(data?.file || '');
  if (!SAFE_ID_RE.test(id) || !rel || rel.includes('..') || rel.startsWith('/')) {
    return textRes('Bad Request', 400);
  }
  const ext = discoverExtensions().get(id);
  if (!ext) return textRes('Extension Not Found', 404);
  const target = resolve(ext.dir, rel);
  const relCheck = relative(ext.dir, target);
  if (!relCheck || relCheck.startsWith('..') || isAbsolute(relCheck) || !existsSync(target) || statSync(target).isDirectory()) {
    return textRes('Not Found', 404);
  }
  const mime = EXT_MIME[extname(target).toLowerCase()] || 'application/octet-stream';
  const isText = mime.startsWith('text/') || mime.includes('javascript') || mime.includes('json') || mime.includes('svg');
  const body = isText ? readFileSync(target, 'utf-8') : readFileSync(target);
  return { status: 200, contentType: mime, headers: NO_CACHE, body };
}

function handleCustomBundles() {
  return jsonRes({ bundles: listCustomBundles(DATA_DIR) });
}

function handleCustomBundleAsset(data) {
  const slug = String(data?.slug || '');
  const rel = String(data?.file || '');
  const entry = resolveCustomBundleAsset(DATA_DIR, slug, rel);
  if (!entry) return textRes('Not Found', 404);
  try {
    const body = readFileSync(entry.path);
    const headers = { ...NO_CACHE, 'X-Content-Type-Options': 'nosniff' };
    if (entry.ext === '.svg') {
      headers['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
    }
    return { status: 200, contentType: entry.mime, headers, body };
  } catch {
    return textRes('Not Found', 404);
  }
}

function handleMedia(data) {
  const id = String(data?.id || '');
  const entry = resolveAllowedMedia(id);
  if (!entry) return textRes('Not Found', 404);
  try {
    const body = readFileSync(entry.path);
    const headers = { ...NO_CACHE, 'X-Content-Type-Options': 'nosniff' };
    if (entry.ext === '.svg') {
      headers['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
    }
    return { status: 200, contentType: entry.mime, headers, body };
  } catch {
    return textRes('Not Found', 404);
  }
}

function handlePresence(method, query, body) {
  const merged = { ...(query || {}), ...(body && typeof body === 'object' ? body : {}) };
  const action = String(merged.action || '').toLowerCase();
  if (method === 'POST' || action === 'ping' || action === 'leave') {
    const visible = action === 'leave'
      ? false
      : (merged.visible === false || merged.visible === '0' || merged.visible === 'false' ? false : true);
    const snap = presence.update({
      viewId: merged.viewId || 'default-view',
      visible,
      conversationId: merged.conversationId || '',
    });
    return jsonRes(snap);
  }
  return jsonRes(presence.snapshot());
}

function handleExtPrefs(method, query, body) {
  const merged = { ...(query || {}), ...(body && typeof body === 'object' ? body : {}) };
  const id = String(merged.id || '');
  if (!SAFE_ID_RE.test(id)) return jsonRes({ error: 'Invalid extension id' }, 400);

  const action = String(merged.action || '').toLowerCase();
  if (method === 'POST' || action === 'set') {
    let patch = merged.patch ?? merged.prefs ?? null;
    if (typeof patch === 'string') {
      try {
        patch = JSON.parse(patch);
      } catch {
        return jsonRes({ error: 'Invalid patch JSON' }, 400);
      }
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return jsonRes({ error: 'Expected object patch' }, 400);
    }
    try {
      const rec = extPrefs.write(id, patch, { replace: merged.replace === true || merged.replace === '1' });
      return jsonRes(rec);
    } catch (err) {
      return jsonRes({ error: err?.message || 'Failed to save preferences' }, 400);
    }
  }
  return jsonRes(extPrefs.read(id));
}

function handleRelayConfig(method, query, body) {
  const merged = { ...(query || {}), ...(body && typeof body === 'object' ? body : {}) };
  const action = String(merged.action || '').toLowerCase();
  if (method === 'POST' || action === 'set') {
    let patch = merged.patch ?? merged.config ?? merged;
    if (typeof patch === 'string') {
      try {
        patch = JSON.parse(patch);
      } catch {
        return jsonRes({ error: 'Invalid relay config JSON' }, 400);
      }
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return jsonRes({ error: 'Expected object patch' }, 400);
    }
    try {
      const next = relayController.setConfig(patch);
      bridge?.broadcast('relay', { config: next });
      return jsonRes({
        ok: true,
        config: next,
        defaults: relayController.spec.defaults,
        bounds: relayController.spec.bounds,
        uiOptions: relayController.spec.uiOptions,
      });
    } catch (err) {
      return jsonRes({ error: err?.message || 'Failed to update relay config' }, 400);
    }
  }
  const config = relayController.getConfig();
  return jsonRes({
    ok: true,
    config,
    defaults: relayController.spec.defaults,
    bounds: relayController.spec.bounds,
    uiOptions: relayController.spec.uiOptions,
  });
}

function buildEffectiveSceneState(data) {
  const hasAfterSeq = data?.afterSeq !== undefined && data?.afterSeq !== '';
  const hasAfterTx = data?.afterTx !== undefined && data?.afterTx !== '';
  const afterSeq = hasAfterSeq ? Number(data.afterSeq) || 0 : 0;
  const afterTx = hasAfterTx ? Number(data.afterTx) || 0 : 0;
  const isDeltaPoll = data?.delta === '1' || afterSeq > 0 || afterTx > 0;
  const requestedConv = String(data?.rootConversationId || data?.conversationId || '');
  const all = readAllScenes();
  const states = readTurnStates();
  const relayCfg = relayController.getConfig();
  // When an external companion requests unscoped scenes, automatically follow the latest active conversation
  const effectiveConv = requestedConv || resolveLatestConversationId(states, presence.getLastConversationId());
  const stateEntry = effectiveConv ? (states[effectiveConv] || null) : null;
  const workspacePaths = Array.isArray(stateEntry?.workspacePaths) ? stateEntry.workspacePaths : [];

  const pool = effectiveConv
    ? all.filter((s) => s.conversationId === effectiveConv || s.rootConversationId === effectiveConv)
    : all;

  const rawMainTx = effectiveConv
    ? readTranscriptStream(effectiveConv, {
        transcriptPath: stateEntry?.transcriptPath || '',
        workspacePaths,
        noiseTools: relayCfg.noiseTools,
      })
    : { scenes: [], latestTx: 0, inFlight: [], thought: null, plan: null, latestToolName: '', latestSubstantiveAt: 0, latestActivity: null };

  const mainProjectedTxScenes = relayController.projectScenes(effectiveConv, effectiveConv, rawMainTx.scenes, null);
  const latestFileScene = pool.length > 0 ? pool[pool.length - 1] : null;
  const latestMainTxScene = mainProjectedTxScenes.length > 0 ? mainProjectedTxScenes[mainProjectedTxScenes.length - 1] : null;
  const latestMainScene = (() => {
    if (!latestFileScene) return latestMainTxScene;
    if (!latestMainTxScene) return latestFileScene;
    return (Number(latestMainTxScene.timestamp) || 0) >= (Number(latestFileScene.timestamp) || 0)
      ? latestMainTxScene
      : latestFileScene;
  })();

  const now = Date.now();
  const mainLifecycle = evaluateAgentLifecycle(effectiveConv, latestMainScene, rawMainTx);
  const relay = relayController.evaluate({
    rootConvId: effectiveConv,
    mainLifecycle,
    mainTxStream: rawMainTx,
    mainTurnEntry: stateEntry,
    workspacePaths,
    transcriptPath: stateEntry?.transcriptPath || '',
    dataDir: DATA_DIR,
    now,
  });

  const activeTxScenes = relay.active ? relay.scenes : mainProjectedTxScenes;
  const latestTxScene = activeTxScenes.length > 0 ? activeTxScenes[activeTxScenes.length - 1] : null;
  const latestScene = relay.active
    ? (latestTxScene || latestMainScene)
    : latestMainScene;

  const pickLatestSubstantive = (arr) => {
    for (let i = arr.length - 1; i >= 0; i--) {
      const st = arr[i].sceneType || 'edit';
      if (SUBSTANTIVE_FINALE_TYPES.has(st)) return arr[i];
    }
    return null;
  };
  const subFile = pickLatestSubstantive(pool);
  const subTx = pickLatestSubstantive(activeTxScenes);
  let finaleScene = latestScene;
  if (relay.active) {
    finaleScene = subTx || latestTxScene || subFile || latestMainScene;
  } else if (subFile && subTx) {
    finaleScene = (Number(subTx.timestamp) || 0) >= (Number(subFile.timestamp) || 0) ? subTx : subFile;
  } else if (subFile) {
    finaleScene = subFile;
  } else if (subTx) {
    finaleScene = subTx;
  }

  const latestSeq = latestFileScene ? latestFileScene.seq : 0;
  const latestTx = Math.max(
    relay.latestTx || 0,
    latestTxScene ? Number(latestTxScene.txSeq) || 0 : 0
  );

  const lifecycle = relay.active
    ? {
        agentActive: true,
        agentStatus: 'subagent_relay',
        stoppedAt: null,
        inFlight: relay.inFlight,
        activity: relay.activity || mainLifecycle.activity,
      }
    : mainLifecycle;

  const isColdOpen = !isDeltaPoll;

  const freshFile = isDeltaPoll
    ? pool.filter((s) => s.seq > afterSeq && (lifecycle.agentActive || now - (Number(s.timestamp) || 0) <= 15_000)).slice(-12)
    : (!relay.active && lifecycle.agentActive && latestFileScene ? [latestFileScene] : []);

  const freshTx = isDeltaPoll
    ? activeTxScenes.filter((s) => s.txSeq > afterTx && (lifecycle.agentActive || now - (Number(s.timestamp) || 0) <= 15_000)).slice(-12)
    : (lifecycle.agentActive && latestTxScene ? [latestTxScene] : []);

  let fresh = [...freshFile, ...freshTx];
  if (isColdOpen && fresh.length > 1) {
    fresh.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
    fresh = fresh.slice(-1);
  } else if (fresh.length > 1) {
    fresh.sort((a, b) => {
      const sa = Number(a.stepIdx) || 0;
      const sb = Number(b.stepIdx) || 0;
      if (sa !== sb) return sa - sb;
      return (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0);
    });
    if (fresh.length > 16) fresh = fresh.slice(-16);
  }

  const thought = lifecycle.agentActive
    ? ((relay.active ? relay.thought : rawMainTx.thought) || (lifecycle.activity?.label
        ? {
            id: lifecycle.activity.id || `act-th-${now}`,
            text: lifecycle.activity.label,
            source: 'activity',
            phase: lifecycle.activity.phase || 'thinking',
            timestamp: lifecycle.activity.timestamp || now,
            ...(relay.active && relay.target
              ? { agentSource: 'subagent', subagentId: relay.target.convId, subagentName: relay.target.label }
              : {}),
          }
        : null))
    : null;

  const recentCombined = relay.active
    ? [...activeTxScenes.slice(-10)]
    : [...pool.slice(-8), ...activeTxScenes.slice(-10)];
  recentCombined.sort((a, b) => {
    const sa = Number(a.stepIdx) || 0;
    const sb = Number(b.stepIdx) || 0;
    if (sa !== sb) return sa - sb;
    return (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0);
  });
  const recentDeduped = [];
  const seenReplace = new Set();
  for (let i = recentCombined.length - 1; i >= 0 && recentDeduped.length < 6; i--) {
    const item = recentCombined[i];
    if (!item) continue;
    if (item.replaceKey) {
      if (seenReplace.has(item.replaceKey)) continue;
      seenReplace.add(item.replaceKey);
    }
    recentDeduped.push(item);
  }
  recentDeduped.reverse();

  const relaySummary = {
    active: relay.active,
    mode: relay.mode,
    showSourceBadge: relay.showSourceBadge,
    target: relay.target,
    activeCount: relay.activeCount,
    candidates: relay.candidates,
  };

  return {
    conversationId: effectiveConv || null,
    latestSeq,
    latestTx,
    agentActive: lifecycle.agentActive,
    agentStatus: lifecycle.agentStatus,
    activity: lifecycle.activity || null,
    inFlight: lifecycle.inFlight || [],
    thought,
    plan: (relay.active ? relay.plan : rawMainTx.plan) || rawMainTx.plan || null,
    stoppedAt: lifecycle.stoppedAt,
    finaleScene,
    recentScenes: recentDeduped,
    scenes: fresh,
    relay: relaySummary,
    presence: presence.snapshot(now),
  };
}

function handleScenes(data) {
  return jsonRes(buildEffectiveSceneState(data));
}

function handleTurnState(data) {
  const s = buildEffectiveSceneState(data);
  return jsonRes({
    conversationId: s.conversationId,
    agentActive: s.agentActive,
    agentStatus: s.agentStatus,
    activity: s.activity,
    inFlight: s.inFlight,
    thought: s.thought,
    plan: s.plan,
    stoppedAt: s.stoppedAt,
    relay: s.relay,
    presence: s.presence,
  });
}

function handleStatus() {
  return jsonRes(
    buildStatusPayload({
      buildInfo: BUILD_INFO,
      startedAt: STARTED_AT,
      presenceSnapshot: presence.snapshot(),
      pid: process.pid,
    })
  );
}

function dispatchApi({ method, pathname, query, body }) {
  if ((pathname === '/status' || pathname === '/health') && method === 'GET') return handleStatus();
  if (pathname === '/api/extensions' && method === 'GET') return handleExtensions();
  if (pathname === '/api/ext-asset' && method === 'GET') return handleExtAsset(query);
  if (pathname === '/api/custom-bundles' && method === 'GET') return handleCustomBundles();
  if (pathname === '/api/custom-bundle-asset' && method === 'GET') return handleCustomBundleAsset(query);
  if (pathname === '/api/media' && method === 'GET') return handleMedia(query);
  if (pathname === '/api/presence') return handlePresence(method, query, body);
  if (pathname === '/api/ext-prefs') return handleExtPrefs(method, query, body);
  if (pathname === '/api/relay-config') return handleRelayConfig(method, query, body);
  if (pathname === '/api/turn-state' && method === 'GET') return handleTurnState(query);
  if (pathname === '/api/scenes' && method === 'GET') return handleScenes(query);
  return null;
}

function toSidecarResponse(res) {
  if (!res) return new Response('Not Found', { status: 404, contentType: 'text/plain', headers: NO_CACHE });
  return new Response(res.body, {
    status: res.status || 200,
    contentType: res.contentType || 'application/octet-stream',
    headers: res.headers || NO_CACHE,
  });
}

const app = new SidecarApp();

app.page('/', () => new Response(readFileSync(join(__dirname, 'index.html'), 'utf-8'), {
  contentType: 'text/html; charset=utf-8',
  headers: NO_CACHE,
}));

for (const [route, [file, contentType]] of Object.entries(STATIC)) {
  app.api(
    route,
    () => new Response(readFileSync(join(__dirname, file), 'utf-8'), { contentType, headers: NO_CACHE }),
    'GET'
  );
}

app.api('/status', () => toSidecarResponse(handleStatus()), 'GET');
app.api('/health', () => toSidecarResponse(handleStatus()), 'GET');
app.api('/api/extensions', () => toSidecarResponse(handleExtensions()), 'GET');
app.api('/api/ext-asset', (data) => toSidecarResponse(handleExtAsset(data)), 'GET');
app.api('/api/custom-bundles', () => toSidecarResponse(handleCustomBundles()), 'GET');
app.api('/api/custom-bundle-asset', (data) => toSidecarResponse(handleCustomBundleAsset(data)), 'GET');
app.api('/api/media', (data) => toSidecarResponse(handleMedia(data)), 'GET');
app.api('/api/presence', (data) => toSidecarResponse(handlePresence('GET', data, null)), 'GET');
app.api('/api/presence', (data) => toSidecarResponse(handlePresence('POST', null, data)), 'POST');
app.api('/api/ext-prefs', (data) => toSidecarResponse(handleExtPrefs('GET', data, null)), 'GET');
app.api('/api/ext-prefs', (data) => toSidecarResponse(handleExtPrefs('POST', null, data)), 'POST');
app.api('/api/relay-config', (data) => toSidecarResponse(handleRelayConfig('GET', data, null)), 'GET');
app.api('/api/relay-config', (data) => toSidecarResponse(handleRelayConfig('POST', null, data)), 'POST');
app.api('/api/turn-state', (data) => toSidecarResponse(handleTurnState(data)), 'GET');
app.api('/api/scenes', (data) => toSidecarResponse(handleScenes(data)), 'GET');

// Automatically prune sensitive / expired / oversized cache entries on startup
try {
  pruneCacheDir(join(DATA_DIR, 'cache'));
} catch {
  // Never fail primary sidecar on cache cleanup error
}

// Start authenticated 127.0.0.1 loopback bridge for independent external companion apps.
// Companions manage their own lifecycle strictly outside live-canvas (PYF-18 decoupling).
try {
  bridge = startLoopbackBridge({
    dataDir: DATA_DIR,
    dispatch: dispatchApi,
  });
  bridge.ready.catch(() => {});
  const shutdown = () => {
    bridge?.close?.();
  };
  process.once('exit', shutdown);
  process.once('SIGINT', () => { shutdown(); process.exit(0); });
  process.once('SIGTERM', () => { shutdown(); process.exit(0); });
} catch {
  // Never fail primary sidecar if loopback bridge cannot bind
}

app.run();
