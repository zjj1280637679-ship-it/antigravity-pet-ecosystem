import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTranscriptStream } from './transcript-stream.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SPEC_PATH = path.resolve(__dirname, '..', 'specs', 'subagent-relay.json');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let cachedSpec = null;
let cachedSpecPath = '';

export function loadRelaySpec(specPath = DEFAULT_SPEC_PATH) {
  const resolved = path.resolve(specPath);
  if (cachedSpec && cachedSpecPath === resolved) return cachedSpec;
  const rawBuf = fs.readFileSync(resolved);
  if (rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf) {
    throw new Error(`UTF-8 BOM detected in spec file: ${resolved}`);
  }
  const spec = JSON.parse(rawBuf.toString('utf8'));
  if (!spec || !Array.isArray(spec.modes) || !spec.defaults || !spec.bounds) {
    throw new Error(`Invalid subagent-relay.json spec: ${resolved}`);
  }
  cachedSpec = spec;
  cachedSpecPath = resolved;
  return spec;
}

function clampInt(val, fallback, min, max) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizeStringList(val, fallback, maxLen) {
  if (!Array.isArray(val)) return [...fallback];
  const out = [];
  const seen = new Set();
  for (const item of val) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase().slice(0, 64);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxLen) break;
  }
  return out;
}

export function validateRelayConfig(input = {}, spec = loadRelaySpec()) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const d = spec.defaults;
  const b = spec.bounds;

  const mode = typeof src.mode === 'string' && spec.modes.includes(src.mode.trim())
    ? src.mode.trim()
    : d.mode;

  const pinnedConvId = typeof src.pinnedConvId === 'string'
    ? src.pinnedConvId.trim().slice(0, 128)
    : d.pinnedConvId;

  return {
    mode,
    pinnedConvId,
    mainIdleGraceMs: clampInt(src.mainIdleGraceMs, d.mainIdleGraceMs, b.mainIdleGraceMs.min, b.mainIdleGraceMs.max),
    stickyFocusMs: clampInt(src.stickyFocusMs, d.stickyFocusMs, b.stickyFocusMs.min, b.stickyFocusMs.max),
    activeWindowMs: clampInt(src.activeWindowMs, d.activeWindowMs, b.activeWindowMs.min, b.activeWindowMs.max),
    workingWindowMs: clampInt(src.workingWindowMs, d.workingWindowMs, b.workingWindowMs.min, b.workingWindowMs.max),
    ignoreRoles: sanitizeStringList(src.ignoreRoles, d.ignoreRoles, b.maxIgnoreRoles),
    noiseTools: sanitizeStringList(src.noiseTools, d.noiseTools, b.maxNoiseTools),
    showSourceBadge: typeof src.showSourceBadge === 'boolean' ? src.showSourceBadge : Boolean(d.showSourceBadge),
  };
}

export function resolveBrainDir(opts = {}) {
  if (opts.brainDir && typeof opts.brainDir === 'string' && fs.existsSync(opts.brainDir)) {
    return path.resolve(opts.brainDir);
  }
  if (opts.transcriptPath && typeof opts.transcriptPath === 'string') {
    const norm = opts.transcriptPath.replace(/\\/g, '/');
    const idx = norm.toLowerCase().indexOf('/brain/');
    if (idx >= 0) {
      const cand = opts.transcriptPath.slice(0, idx + '/brain'.length);
      if (fs.existsSync(cand)) return path.resolve(cand);
    }
  }
  const candidates = [];
  if (process.env.ANTIGRAVITY_BRAIN_DIR) {
    candidates.push(path.resolve(process.env.ANTIGRAVITY_BRAIN_DIR));
  }
  const execDataDir = opts.execDataDir || process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '';
  if (execDataDir) {
    for (let d = path.resolve(execDataDir); d !== path.dirname(d); d = path.dirname(d)) {
      if (path.basename(d) === 'sidecar_data') {
        candidates.push(path.join(path.dirname(d), 'brain'));
        break;
      }
    }
  }
  const pluginData = opts.dataDir || opts.pluginDataDir || process.env.PLUGIN_DATA || '';
  if (pluginData) {
    for (let d = path.resolve(pluginData); d !== path.dirname(d); d = path.dirname(d)) {
      if (path.basename(d) === 'plugin_data') {
        candidates.push(path.join(path.dirname(d), 'brain'));
        break;
      }
    }
  }
  const geminiRoot = path.join(homedir(), '.gemini');
  candidates.push(
    path.join(geminiRoot, 'antigravity', 'brain'),
    path.join(geminiRoot, 'antigravity-ide', 'brain'),
    path.join(geminiRoot, 'antigravity-cli', 'brain')
  );

  for (const cand of new Set(candidates)) {
    if (cand && fs.existsSync(cand)) return cand;
  }
  return null;
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function matchesIgnoredRole(text, ignoreSet) {
  if (!text || ignoreSet.size === 0) return false;
  const lower = String(text).trim().toLowerCase();
  if (!lower) return false;
  if (ignoreSet.has(lower)) return true;
  // Match parenthesized or token-bounded role names such as "Swarm Worker (monitor)"
  const tokens = lower.split(/[^a-z0-9_-]+/).filter(Boolean);
  return tokens.some((tok) => ignoreSet.has(tok));
}

function statSubagentTranscript(brainDir, convId) {
  const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  const compactPath = path.join(logsDir, 'transcript.jsonl');
  let bestMtime = 0;
  let chosenPath = '';

  // Prefer compact transcript.jsonl for reading (faster, identical schema), but use max mtime across both
  for (const p of [compactPath, fullPath]) {
    try {
      const st = fs.statSync(p);
      if (st.isFile()) {
        if (st.mtimeMs > bestMtime) bestMtime = st.mtimeMs;
        if (!chosenPath) chosenPath = p;
      }
    } catch {
      // missing file
    }
  }
  return { mtimeMs: bestMtime, transcriptPath: chosenPath };
}

function cleanSubagentLabel(rawLabel, convId) {
  const s = String(rawLabel || '').replace(/\s+/g, ' ').trim();
  if (!s) return convId.slice(0, 8);
  return s.length > 26 ? s.slice(0, 25) + '…' : s;
}

/**
 * Pure read-only discovery of swarm members and invoke_subagent children under <brainDir>/<rootConvId>/.system_generated/.
 * Liveness is checked strictly via statSync on transcript logs (zero file reads for idle subagents).
 */
export function discoverSubagents(rootConvId, opts = {}) {
  const spec = opts.spec || loadRelaySpec();
  const config = validateRelayConfig(opts.config || {}, spec);
  const now = typeof opts.now === 'number' && Number.isFinite(opts.now) ? opts.now : Date.now();
  if (!rootConvId || typeof rootConvId !== 'string') return [];

  const brainDir = resolveBrainDir(opts);
  if (!brainDir) return [];

  const sysDir = path.join(brainDir, rootConvId, '.system_generated');
  if (!fs.existsSync(sysDir)) return [];

  const ignoreSet = new Set(config.ignoreRoles.map((r) => r.toLowerCase()));
  const byConv = new Map();
  const excludedConvIds = new Set([rootConvId]);

  // 1. Discover swarm members from .system_generated/swarm/members.json
  const membersData = readJsonSafe(path.join(sysDir, 'swarm', 'members.json'));
  const rawMembers = membersData?.members;
  const memberEntries = [];
  if (rawMembers && typeof rawMembers === 'object' && !Array.isArray(rawMembers)) {
    for (const [name, info] of Object.entries(rawMembers)) {
      if (info && typeof info === 'object') memberEntries.push({ name, ...info });
    }
  } else if (Array.isArray(rawMembers)) {
    for (const info of rawMembers) {
      if (info && typeof info === 'object') memberEntries.push(info);
    }
  }

  for (const m of memberEntries) {
    const convId = String(m.conversation_id || m.conversationId || '').trim();
    const name = String(m.name || '').trim();
    const role = String(m.role || '').trim().toLowerCase();
    const killed = Boolean(m.killed);
    const wakeMode = String(m.wake_mode ?? m.wakeMode ?? '').trim().toLowerCase();

    if (!convId || convId === rootConvId) continue;
    if (role === 'coordinator' || killed || matchesIgnoredRole(name, ignoreSet) || matchesIgnoredRole(role, ignoreSet)) {
      excludedConvIds.add(convId);
      continue;
    }

    byConv.set(convId, {
      convId,
      name: name || convId.slice(0, 8),
      label: name ? `@${name}` : convId.slice(0, 8),
      kind: 'swarm',
      role: role || 'worker',
      wakeMode,
    });
  }

  // 2. Discover regular invoke_subagent & swarm worker descriptors from .system_generated/subagents/*.json
  const subDir = path.join(sysDir, 'subagents');
  if (fs.existsSync(subDir)) {
    let files = [];
    try {
      files = fs.readdirSync(subDir).filter((f) => f.endsWith('.json'));
    } catch {
      files = [];
    }
    for (const file of files) {
      const raw = readJsonSafe(path.join(subDir, file));
      if (!raw || typeof raw !== 'object') continue;
      const stem = file.replace(/\.json$/i, '');
      const convId = String(raw.conversationId || raw.conversation_id || (UUID_RE.test(stem) ? stem : '')).trim();
      if (!convId || excludedConvIds.has(convId)) continue;

      const stateStr = String(raw.state || '').toUpperCase();
      if (raw.killed === true || stateStr.includes('KILLED') || stateStr.includes('DEAD')) {
        byConv.delete(convId);
        excludedConvIds.add(convId);
        continue;
      }

      const desc = raw.subagentDescriptor && typeof raw.subagentDescriptor === 'object' ? raw.subagentDescriptor : {};
      const descRole = String(desc.role || raw.role || '').trim();
      const descType = String(desc.typeName || raw.typeName || '').trim();

      if (byConv.has(convId)) {
        // Already merged from members.json (@name takes priority), still honor ignoreRoles if descriptor exposes ignored role
        if (matchesIgnoredRole(descRole, ignoreSet) || matchesIgnoredRole(descType, ignoreSet)) {
          byConv.delete(convId);
          excludedConvIds.add(convId);
        }
        continue;
      }

      if (matchesIgnoredRole(descRole, ignoreSet) || matchesIgnoredRole(descType, ignoreSet)) {
        excludedConvIds.add(convId);
        continue;
      }

      const label = cleanSubagentLabel(descRole || descType || convId.slice(0, 8), convId);
      byConv.set(convId, {
        convId,
        name: label,
        label,
        kind: 'subagent',
        role: descRole || descType || 'subagent',
        wakeMode: stateStr.includes('ALIVE') ? 'alive' : '',
      });
    }
  }

  // 3. Stat-only liveness enrichment (zero transcript content reads!)
  const out = [];
  for (const item of byConv.values()) {
    const { mtimeMs, transcriptPath } = statSubagentTranscript(brainDir, item.convId);
    const ageMs = mtimeMs > 0 ? Math.max(0, now - mtimeMs) : Infinity;
    const isWorking = item.wakeMode === 'working' && (mtimeMs === 0 || ageMs <= config.workingWindowMs);
    const isRecent = mtimeMs > 0 && ageMs <= config.activeWindowMs;
    const isActive = Boolean(isWorking || isRecent);
    out.push({
      ...item,
      mtimeMs,
      ageMs,
      transcriptPath,
      isWorking,
      isRecent,
      isActive,
    });
  }

  // Sort: working first, then most recently modified transcript
  out.sort((a, b) => {
    if (a.isWorking !== b.isWorking) return a.isWorking ? -1 : 1;
    if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return a.label.localeCompare(b.label);
  });

  return out;
}

const MAX_PROJECTED_ENTRIES = 1200;

/**
 * Stateful per-root-conversation relay controller:
 * - Data-driven config loaded from specs/subagent-relay.json + runtime overrides (extPrefs store)
 * - Focus stickiness across concurrent subagents
 * - Globally monotonic per-root txSeq projection so Main <-> @workerA <-> @workerB <-> Main never collides or drops frames
 */
export function createSubagentRelayController(options = {}) {
  const spec = options.spec || loadRelaySpec();
  const extPrefs = options.extPrefs || null;
  const prefsNamespace = spec.prefsNamespace || 'live-canvas-relay';
  const defaultBrainDir = options.brainDir || '';
  const defaultDataDir = options.dataDir || '';

  const rootStates = new Map();

  function getRootState(rootConvId) {
    const key = rootConvId || '__global__';
    let st = rootStates.get(key);
    if (!st) {
      st = {
        focusedConvId: '',
        focusedLabel: '',
        focusedKind: '',
        focusedSinceMs: 0,
        lastFocusedMtimeMs: 0,
        unifiedTxCounter: 0,
        txKeyToUnifiedSeq: new Map(),
      };
      rootStates.set(key, st);
      if (rootStates.size > 16) {
        const oldestKey = rootStates.keys().next().value;
        rootStates.delete(oldestKey);
      }
    }
    return st;
  }

  function getConfig(overrideConfig = null) {
    let persisted = {};
    if (extPrefs && typeof extPrefs.read === 'function') {
      try {
        const rec = extPrefs.read(prefsNamespace);
        if (rec && rec.prefs && typeof rec.prefs === 'object') {
          persisted = rec.prefs;
        }
      } catch {
        persisted = {};
      }
    }
    const merged = overrideConfig && typeof overrideConfig === 'object'
      ? { ...persisted, ...overrideConfig }
      : persisted;
    return validateRelayConfig(merged, spec);
  }

  function setConfig(patch) {
    const current = getConfig();
    const next = validateRelayConfig({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) }, spec);
    if (extPrefs && typeof extPrefs.write === 'function') {
      extPrefs.write(prefsNamespace, next, { replace: true });
    }
    return next;
  }

  function projectScenes(rootConvId, sourceConvId, scenes, attribution = null) {
    const st = getRootState(rootConvId);
    const out = [];
    for (const sc of Array.isArray(scenes) ? scenes : []) {
      if (!sc || typeof sc !== 'object') continue;
      const rawKey = `${sourceConvId}:${sc.id || ''}:${sc.txSeq || sc.stepIdx || 0}`;
      let unifiedTxSeq = st.txKeyToUnifiedSeq.get(rawKey);
      if (unifiedTxSeq === undefined) {
        st.unifiedTxCounter += 1;
        unifiedTxSeq = st.unifiedTxCounter;
        st.txKeyToUnifiedSeq.set(rawKey, unifiedTxSeq);
        while (st.txKeyToUnifiedSeq.size > MAX_PROJECTED_ENTRIES) {
          const oldest = st.txKeyToUnifiedSeq.keys().next().value;
          st.txKeyToUnifiedSeq.delete(oldest);
        }
      }
      const base = {
        ...sc,
        rawTxSeq: sc.txSeq,
        txSeq: unifiedTxSeq,
        rootConversationId: rootConvId || sc.rootConversationId || sourceConvId,
      };
      if (attribution) {
        base.conversationId = sourceConvId;
        base.agentSource = 'subagent';
        base.subagentId = attribution.convId;
        base.subagentName = attribution.label;
        base.subagentKind = attribution.kind;
      } else {
        base.agentSource = 'main';
      }
      out.push(base);
    }
    return out;
  }

  function hasSubstantiveSignal(stream) {
    if (!stream) return false;
    if (Array.isArray(stream.inFlight) && stream.inFlight.length > 0) return true;
    if (Array.isArray(stream.scenes) && stream.scenes.length > 0) return true;
    if (stream.latestActivity) return true;
    if (stream.thought && stream.thought.text) return true;
    return false;
  }

  function evaluate({
    rootConvId,
    mainLifecycle,
    mainTxStream,
    mainTurnEntry = null,
    workspacePaths = [],
    transcriptPath = '',
    brainDir = defaultBrainDir,
    dataDir = defaultDataDir,
    configOverride = null,
    now = Date.now(),
  }) {
    const config = getConfig(configOverride);
    const st = getRootState(rootConvId);
    const noiseSet = new Set(config.noiseTools);

    const buildIdleResult = (candidates = []) => {
      const activeCount = candidates.filter((c) => c.isActive).length;
      return {
        active: false,
        mode: config.mode,
        showSourceBadge: config.showSourceBadge,
        target: null,
        activeCount,
        candidates: candidates.map((c) => ({
          convId: c.convId,
          label: c.label,
          kind: c.kind,
          wakeMode: c.wakeMode,
          active: c.isActive,
          mtimeMs: c.mtimeMs,
        })),
        scenes: [],
        latestTx: st.unifiedTxCounter,
        activity: null,
        thought: null,
        inFlight: [],
        plan: null,
      };
    };

    if (!rootConvId || config.mode === 'off') {
      st.focusedConvId = '';
      return buildIdleResult([]);
    }

    const effectiveBrainDir = resolveBrainDir({ brainDir, transcriptPath, dataDir });
    const candidates = discoverSubagents(rootConvId, {
      brainDir: effectiveBrainDir,
      dataDir,
      transcriptPath,
      config,
      spec,
      now,
    });
    const activeCandidates = candidates.filter((c) => c.isActive);

    if (candidates.length === 0) {
      st.focusedConvId = '';
      return buildIdleResult([]);
    }

    // Determine whether main agent has recent substantive (non-noise) foreground activity
    const mainLatestTool = String(
      mainTxStream?.latestToolName ||
      mainLifecycle?.activity?.tool ||
      mainTurnEntry?.activity?.tool ||
      ''
    ).toLowerCase();
    const mainIsParkedOnNoise = Boolean(mainLatestTool && noiseSet.has(mainLatestTool));
    const mainIsStopped = !mainLifecycle?.agentActive || mainLifecycle?.agentStatus === 'stopped' || mainLifecycle?.agentStatus === 'idle' || mainLifecycle?.agentStatus === 'idle_timeout';

    const mainLastSubstantiveAt = Math.max(
      Number(mainTxStream?.latestSubstantiveAt) || 0,
      (!mainIsParkedOnNoise && mainLifecycle?.activity?.timestamp ? Number(mainLifecycle.activity.timestamp) : 0),
      (!mainIsParkedOnNoise && mainTurnEntry?.lastSceneAt ? Number(mainTurnEntry.lastSceneAt) : 0),
      (!mainIsParkedOnNoise && !mainIsStopped && mainTurnEntry?.updatedAt ? Number(mainTurnEntry.updatedAt) : 0)
    );
    const mainAgeMs = mainLastSubstantiveAt > 0 ? Math.max(0, now - mainLastSubstantiveAt) : Infinity;
    const mainHasRecentRealWork = !mainIsStopped && !mainIsParkedOnNoise && mainAgeMs <= config.mainIdleGraceMs;

    // Select ordered candidate shortlist according to data-driven mode
    let orderedShortlist = [];
    if (config.mode === 'pinned') {
      const pinned = candidates.find((c) => c.convId === config.pinnedConvId);
      if (pinned) {
        orderedShortlist = [pinned];
      } else {
        st.focusedConvId = '';
        return buildIdleResult(candidates);
      }
    } else if (config.mode === 'always_follow_active') {
      const freshestSub = activeCandidates[0] || null;
      if (!freshestSub) {
        st.focusedConvId = '';
        return buildIdleResult(candidates);
      }
      // If main has strictly newer substantive activity than freshest subagent, stay on main
      if (mainHasRecentRealWork && mainLastSubstantiveAt >= freshestSub.mtimeMs) {
        st.focusedConvId = '';
        return buildIdleResult(candidates);
      }
      orderedShortlist = applyStickyOrdering(st, activeCandidates, config.stickyFocusMs, now);
    } else {
      // mode === 'auto_when_idle'
      if (mainHasRecentRealWork) {
        st.focusedConvId = '';
        return buildIdleResult(candidates);
      }
      if (activeCandidates.length === 0) {
        st.focusedConvId = '';
        return buildIdleResult(candidates);
      }
      orderedShortlist = applyStickyOrdering(st, activeCandidates, config.stickyFocusMs, now);
    }

    // Read transcript of the chosen candidate (falling through if a candidate has only polling noise)
    for (const cand of orderedShortlist) {
      if (!cand.transcriptPath) continue;
      const subStream = readTranscriptStream(cand.convId, {
        brainDir: effectiveBrainDir,
        transcriptPath: cand.transcriptPath,
        workspacePaths,
        noiseTools: config.noiseTools,
        includeFileScenes: true,
      });

      if (config.mode !== 'pinned' && !hasSubstantiveSignal(subStream)) {
        continue;
      }

      // Commit focus stickiness state
      if (st.focusedConvId !== cand.convId) {
        st.focusedConvId = cand.convId;
        st.focusedLabel = cand.label;
        st.focusedKind = cand.kind;
        st.focusedSinceMs = now;
      }
      st.lastFocusedMtimeMs = cand.mtimeMs;

      const attribution = { convId: cand.convId, label: cand.label, kind: cand.kind };
      const projectedScenes = projectScenes(rootConvId, cand.convId, subStream.scenes, attribution);

      const rawInFlight = Array.isArray(subStream.inFlight) ? subStream.inFlight : [];
      const topFlight = rawInFlight.length > 0 ? rawInFlight[rawInFlight.length - 1] : null;
      const baseActivity = topFlight
        ? {
            id: topFlight.id,
            phase: topFlight.phase || 'running',
            tool: topFlight.tool || 'run_command',
            label: topFlight.label || '执行中…',
            detail: topFlight.taskId || topFlight.tool || '',
            stage: 'running',
            background: Boolean(topFlight.background),
            timestamp: topFlight.startedAt || now,
          }
        : (subStream.latestActivity || (projectedScenes.length > 0
            ? {
                id: `relay-act-${projectedScenes[projectedScenes.length - 1].id}`,
                phase: projectedScenes[projectedScenes.length - 1].phase || 'thinking',
                tool: projectedScenes[projectedScenes.length - 1].tool || 'subagent',
                label: projectedScenes[projectedScenes.length - 1].summary || projectedScenes[projectedScenes.length - 1].file || '协同执行中',
                detail: projectedScenes[projectedScenes.length - 1].file || '',
                stage: 'done',
                timestamp: projectedScenes[projectedScenes.length - 1].timestamp || now,
              }
            : null));

      const activity = baseActivity
        ? {
            ...baseActivity,
            agentSource: 'subagent',
            subagentId: cand.convId,
            subagentName: cand.label,
            subagentKind: cand.kind,
          }
        : null;

      const thought = subStream.thought
        ? {
            ...subStream.thought,
            agentSource: 'subagent',
            subagentId: cand.convId,
            subagentName: cand.label,
          }
        : (activity?.label
            ? {
                id: `relay-th-${cand.convId.slice(0, 8)}-${st.unifiedTxCounter}`,
                text: activity.label,
                source: 'activity',
                phase: activity.phase || 'thinking',
                timestamp: activity.timestamp || now,
                agentSource: 'subagent',
                subagentId: cand.convId,
                subagentName: cand.label,
              }
            : null);

      return {
        active: true,
        mode: config.mode,
        showSourceBadge: config.showSourceBadge,
        target: {
          convId: cand.convId,
          label: cand.label,
          kind: cand.kind,
        },
        activeCount: activeCandidates.length,
        candidates: candidates.map((c) => ({
          convId: c.convId,
          label: c.label,
          kind: c.kind,
          wakeMode: c.wakeMode,
          active: c.isActive,
          mtimeMs: c.mtimeMs,
        })),
        scenes: projectedScenes,
        latestTx: st.unifiedTxCounter,
        activity,
        thought,
        inFlight: rawInFlight.map((f) => ({
          ...f,
          agentSource: 'subagent',
          subagentId: cand.convId,
          subagentName: cand.label,
        })),
        plan: subStream.plan || null,
      };
    }

    st.focusedConvId = '';
    return buildIdleResult(candidates);
  }

  return {
    spec,
    getConfig,
    setConfig,
    projectScenes,
    evaluate,
  };
}

function applyStickyOrdering(st, activeCandidates, stickyFocusMs, now) {
  if (!st.focusedConvId || activeCandidates.length <= 1) return activeCandidates;
  const current = activeCandidates.find((c) => c.convId === st.focusedConvId);
  if (!current) return activeCandidates;

  const parkedInMentions = current.wakeMode === 'mentions' && current.mtimeMs <= st.lastFocusedMtimeMs;
  const withinStickyWindow = now - st.focusedSinceMs < stickyFocusMs;
  if (!parkedInMentions && withinStickyWindow) {
    return [current, ...activeCandidates.filter((c) => c.convId !== current.convId)];
  }
  return activeCandidates;
}
