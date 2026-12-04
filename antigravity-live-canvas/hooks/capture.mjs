import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTheatricalScene, capLineDisplay, detectFileKindAndLang, shouldIgnorePath, toDisplayPath } from '../server/stage-director.mjs';
import { pruneCacheDir, redactSecrets } from '../server/privacy-hygiene.mjs';

const MAX_FILE_BYTES = 512 * 1024;
const MAX_SCENES_STORED = 360;
const COMPACT_THRESHOLD_BYTES = 1800 * 1024;
const MAX_TURN_STATES = 40;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EDIT_TOOLS = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'apply_patch',
  'notebook_edit',
]);

const READ_TOOLS = new Set([
  'read_file',
  'view_file',
  'view_file_outline',
  'view_code_item',
]);

const SEARCH_TOOLS = new Set([
  'grep_search',
  'find_by_name',
  'list_dir',
  'search_code',
  'codebase_search',
]);

const COMMAND_TOOLS = new Set([
  'run_command',
  'command_status',
  'send_command_input',
  'manage_task',
]);

const DELEGATE_TOOLS = new Set([
  'invoke_subagent',
  'send_message',
  'swarm',
  'run_workflow',
  'define_subagent',
  'manage_subagents',
]);

const WEB_TOOLS = new Set([
  'search_web',
  'read_url_content',
  'open_browser_url',
]);

// Zero-CPU-spin synchronous sleep via Atomics.wait (eliminates WR-03 busy-wait CPU burn)
const SYNC_SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));
const LOCK_RETRY_DELAYS_MS = [6, 8, 10, 12, 14, 16, 18, 20]; // bounded <= 20ms per step
const RENAME_RETRY_DELAYS_MS = [6, 10, 14, 20];              // bounded <= 20ms per step, <= 50ms total

function sleepSyncMs(delayMs) {
  const bounded = Math.max(1, Math.min(20, Math.floor(Number(delayMs) || 1)));
  Atomics.wait(SYNC_SLEEP_BUFFER, 0, 0, bounded);
}

// Strict cross-process directory lock with stale-lock recovery:
// NEVER executes fn() when lock acquisition times out (eliminates unlocked concurrent writes).
export function withFileLock(lockDir, fn, opts = {}) {
  const maxRetries = Number.isInteger(opts.maxRetries) && opts.maxRetries >= 0
    ? Math.min(opts.maxRetries, LOCK_RETRY_DELAYS_MS.length)
    : LOCK_RETRY_DELAYS_MS.length;
  const staleMs = Number.isFinite(Number(opts.staleMs)) && Number(opts.staleMs) > 0
    ? Number(opts.staleMs)
    : 4000;
  let acquired = false;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      fs.mkdirSync(lockDir);
      acquired = true;
      break;
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        try {
          const st = fs.statSync(lockDir);
          if (Date.now() - st.mtimeMs > staleMs) {
            fs.rmdirSync(lockDir);
            continue;
          }
        } catch {
          // ignore
        }
        if (attempt < maxRetries) {
          sleepSyncMs(LOCK_RETRY_DELAYS_MS[attempt]);
        }
      } else {
        break;
      }
    }
  }
  if (!acquired) {
    return { acquired: false, value: null };
  }
  try {
    return { acquired: true, value: fn(true) };
  } finally {
    try { fs.rmdirSync(lockDir); } catch {}
  }
}

function safeWriteTextAtomic(filePath, payload) {
  const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmpPath, payload, 'utf8');
  for (let attempt = 0; attempt < RENAME_RETRY_DELAYS_MS.length; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return true;
    } catch {
      sleepSyncMs(RENAME_RETRY_DELAYS_MS[attempt]);
    }
  }
  try { fs.unlinkSync(tmpPath); } catch {}
  return false;
}

function safeWriteJsonAtomic(filePath, obj) {
  return safeWriteTextAtomic(filePath, JSON.stringify(obj, null, 2));
}

function writeRedactedCacheFile(cacheDir, cachePath, rawText) {
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const sanitized = redactSecrets(rawText);
    safeWriteTextAtomic(cachePath, sanitized);
    pruneCacheDir(cacheDir);
  } catch {
    // non-fatal for hook
  }
}

function sanitizePatchForTurnState(patch) {
  if (!patch || typeof patch !== 'object') return {};
  const next = { ...patch };
  if (next.activity && typeof next.activity === 'object') {
    next.activity = {
      ...next.activity,
      ...(typeof next.activity.label === 'string' ? { label: redactSecrets(next.activity.label) } : {}),
      ...(typeof next.activity.detail === 'string' ? { detail: redactSecrets(next.activity.detail) } : {}),
    };
  }
  return next;
}

export function updateTurnState(dataDir, rootConvId, patch) {
  if (!rootConvId) return false;
  fs.mkdirSync(dataDir, { recursive: true });
  const statePath = path.join(dataDir, 'turn_state.json');
  const lockDir = path.join(dataDir, '.turn_state.lock');
  const cleanPatch = sanitizePatchForTurnState(patch);

  const lockRes = withFileLock(lockDir, () => {
    let map = {};
    if (fs.existsSync(statePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          map = parsed;
        }
      } catch {
        map = {};
      }
    }

    const prev = (map[rootConvId] && typeof map[rootConvId] === 'object') ? map[rootConvId] : {};
    map[rootConvId] = {
      ...prev,
      ...cleanPatch,
      updatedAt: Date.now(),
    };

    const entries = Object.entries(map);
    if (entries.length > MAX_TURN_STATES) {
      entries.sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0));
      map = Object.fromEntries(entries.slice(0, MAX_TURN_STATES));
    }

    safeWriteJsonAtomic(statePath, map);
    return true;
  });
  return Boolean(lockRes.acquired && lockRes.value);
}

function resolveBrainDir(dataDir, transcriptPath = '') {
  if (transcriptPath && typeof transcriptPath === 'string') {
    // e.g. .../.gemini/antigravity/brain/<convId>/.system_generated/logs/transcript.jsonl
    const norm = transcriptPath.replace(/\\/g, '/');
    const idx = norm.toLowerCase().indexOf('/brain/');
    if (idx >= 0) {
      const cand = transcriptPath.slice(0, idx + '/brain'.length);
      if (fs.existsSync(cand)) return cand;
    }
  }
  if (dataDir) {
    const candidate = path.resolve(dataDir, '..', '..', 'brain');
    if (fs.existsSync(candidate)) return candidate;
  }
  const home = process.env.USERPROFILE || process.env.HOME || '';
  if (home) {
    const fallback = path.join(home, '.gemini', 'antigravity', 'brain');
    if (fs.existsSync(fallback)) return fallback;
  }
  return null;
}

function findDirectParentConvId(brainDir, convId) {
  if (!brainDir || !convId || !UUID_RE.test(convId)) return null;
  const sysDir = path.join(brainDir, convId, '.system_generated');

  // 1. Swarm coordinator check
  try {
    const swarmJson = path.join(sysDir, 'swarm', 'swarm.json');
    if (fs.existsSync(swarmJson)) {
      const obj = JSON.parse(fs.readFileSync(swarmJson, 'utf8'));
      const coord = obj?.coordinator || obj?.coordinatorConversationId;
      if (typeof coord === 'string' && UUID_RE.test(coord) && coord !== convId) {
        return coord;
      }
    }
  } catch {}

  // 2. Transcript first line check (authoritative once transcript exists!)
  //    CRITICAL: A conversation whose L1 is USER_INPUT / USER_EXPLICIT is ALWAYS a root user conversation —
  //    NEVER fall through to messages/*.json (which contains replies FROM child subagents!).
  const tp = path.join(sysDir, 'logs', 'transcript.jsonl');
  if (fs.existsSync(tp)) {
    try {
      const fd = fs.openSync(tp, 'r');
      try {
        const buf = Buffer.alloc(2048);
        const bytes = fs.readSync(fd, buf, 0, 2048, 0);
        const firstLine = buf.subarray(0, bytes).toString('utf8').split('\n')[0] || '';
        if (firstLine.includes('"USER_INPUT"') || firstLine.includes('"USER_EXPLICIT"') || firstLine.includes('<USER_REQUEST>')) {
          return null;
        }
        if (firstLine.includes('SYSTEM_MESSAGE') || firstLine.includes('sender=')) {
          const m = firstLine.match(/sender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
          if (m && m[1] && m[1] !== convId) return m[1];
        }
      } finally {
        fs.closeSync(fd);
      }
      // Transcript exists with no parent sender on L1 -> treat as root
      return null;
    } catch {}
  }

  // 3. Fallback ONLY before transcript.jsonl exists (brand-new subagent before first flush):
  //    Exclude any known child subagents listed under .system_generated/subagents
  try {
    const childIds = new Set();
    const subDir = path.join(sysDir, 'subagents');
    if (fs.existsSync(subDir)) {
      for (const f of fs.readdirSync(subDir)) {
        const cm = f.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
        if (cm) childIds.add(cm[1].toLowerCase());
      }
    }
    const msgDir = path.join(sysDir, 'messages');
    if (fs.existsSync(msgDir)) {
      const files = fs.readdirSync(msgDir).filter((f) => f.endsWith('.json') && f !== 'read.json').slice(0, 4);
      for (const f of files) {
        const txt = fs.readFileSync(path.join(msgDir, f), 'utf8').slice(0, 1024);
        const m = txt.match(/"sender(?:Id|ConversationId)?"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i)
          || txt.match(/sender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
        if (m && m[1] && m[1] !== convId && !childIds.has(m[1].toLowerCase())) return m[1];
      }
    }
  } catch {}

  return null;
}

function resolveRootConversationId(convId, dataDir, transcriptPath = '') {
  if (!convId || typeof convId !== 'string') return convId || null;
  const brainDir = resolveBrainDir(dataDir, transcriptPath);
  if (!brainDir) return convId;
  let cur = convId;
  const seen = new Set([cur]);
  for (let depth = 0; depth < 5; depth++) {
    const parent = findDirectParentConvId(brainDir, cur);
    if (!parent || seen.has(parent)) break;
    seen.add(parent);
    cur = parent;
  }
  return cur;
}

function readStdinUtf8() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function cacheFileFor(cacheDir, absPath) {
  const key = crypto.createHash('sha1').update(absPath.toLowerCase()).digest('hex');
  return path.join(cacheDir, `${key}.txt`);
}

function safeReadUtf8(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
    const buf = fs.readFileSync(filePath);
    if (buf.includes(0)) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

function extractTargetPath(args, cwd) {
  if (!args || typeof args !== 'object') return null;
  const raw =
    args.Path ||
    args.TargetFile ||
    args.path ||
    args.file_path ||
    args.AbsolutePath ||
    args.FilePath ||
    args.DirectoryPath ||
    args.SearchPath;
  if (!raw || typeof raw !== 'string') return null;
  if (path.isAbsolute(raw)) return raw;
  return cwd ? path.resolve(cwd, raw) : path.resolve(raw);
}

function shortText(str, max = 34) {
  const clean = String(str || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1) + '…';
}

function basenameQuick(p) {
  if (!p) return '';
  const norm = String(p).replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function describeToolActivity(toolName, args, cwd, hasError) {
  const targetPath = extractTargetPath(args, cwd);
  const base = basenameQuick(targetPath);
  const stage = hasError ? 'error' : 'done';

  if (EDIT_TOOLS.has(toolName)) {
    return {
      phase: 'editing',
      tool: toolName,
      label: base ? `编辑 · ${shortText(base, 24)}` : '编辑文件',
      detail: base || toolName,
      stage,
    };
  }
  if (READ_TOOLS.has(toolName)) {
    return {
      phase: 'reading',
      tool: toolName,
      label: base ? `阅读 · ${shortText(base, 24)}` : '阅读代码',
      detail: base || toolName,
      stage,
    };
  }
  if (SEARCH_TOOLS.has(toolName)) {
    const q = args?.Query || args?.Pattern || args?.query || args?.pattern || base || '';
    return {
      phase: 'searching',
      tool: toolName,
      label: q ? `检索 · ${shortText(q, 24)}` : '检索工作区',
      detail: shortText(q, 48),
      stage,
    };
  }
  if (COMMAND_TOOLS.has(toolName)) {
    const summary = args?.toolSummary || args?.CommandLine || args?.command || '';
    return {
      phase: 'running',
      tool: toolName,
      label: summary ? `终端 · ${shortText(summary, 24)}` : '执行终端命令',
      detail: shortText(summary, 52),
      stage,
    };
  }
  if (DELEGATE_TOOLS.has(toolName)) {
    const role = args?.Role || args?.name || args?.TypeName || args?.Description || '';
    return {
      phase: 'delegating',
      tool: toolName,
      label: role ? `协同 · ${shortText(role, 22)}` : '派发子代理',
      detail: shortText(role, 44),
      stage,
    };
  }
  if (WEB_TOOLS.has(toolName) || toolName.startsWith('browser_')) {
    const q = args?.query || args?.Url || args?.url || '';
    return {
      phase: 'browsing',
      tool: toolName,
      label: q ? `浏览 · ${shortText(q, 24)}` : '联网检索',
      detail: shortText(q, 48),
      stage,
    };
  }
  if (toolName === 'call_mcp_tool') {
    const srv = String(args?.ServerName || '').trim();
    const fn = String(args?.ToolName || '').trim();
    const desc = srv && fn ? `${srv}/${fn}` : (fn || srv || 'MCP');
    return {
      phase: 'mcp',
      tool: fn || toolName,
      label: `工具 · ${shortText(desc, 24)}`,
      detail: shortText(desc, 48),
      stage,
    };
  }
  if (toolName.startsWith('mcp_') || toolName === 'list_resources' || toolName === 'read_resource') {
    const shortMcp = toolName.replace(/^mcp_/, '').split('_').slice(-2).join('_');
    const q = args?.toolSummary || args?.query || args?.ServerName || args?.Uri || '';
    return {
      phase: 'mcp',
      tool: toolName,
      label: q ? `工具 · ${shortText(q, 22)}` : `工具 · ${shortText(shortMcp, 22)}`,
      detail: shortText(q || shortMcp, 44),
      stage,
    };
  }
  if (toolName === 'update_focus') {
    const f = String(args?.focus || '').trim();
    return {
      phase: 'thinking',
      tool: toolName,
      label: f ? shortText(f, 28) : '更新焦点状态',
      detail: shortText(f, 52),
      stage,
    };
  }
  if (toolName === 'update_steps') {
    const steps = Array.isArray(args?.steps) ? args.steps : [];
    const active = steps.find((s) => s?.status === 'in_progress');
    const doneCount = steps.filter((s) => s?.status === 'done').length;
    return {
      phase: 'thinking',
      tool: toolName,
      label: active?.title ? `进度 · ${shortText(active.title, 22)}` : `清单 · ${doneCount}/${steps.length}`,
      detail: active?.title ? shortText(active.title, 48) : `${doneCount}/${steps.length}`,
      stage,
    };
  }
  if (toolName === 'ask_question') {
    return { phase: 'thinking', tool: toolName, label: '等待确认', detail: 'ask_question', stage };
  }
  if (toolName === 'schedule') {
    return { phase: 'thinking', tool: toolName, label: '配置定时任务', detail: String(args?.CronExpression || args?.DurationSeconds || ''), stage };
  }
  if (toolName === 'search_marketplace' || toolName === 'list_plugin_accounts') {
    const q = Array.isArray(args?.queries) ? args.queries.join(', ') : '';
    return {
      phase: 'browsing',
      tool: toolName,
      label: q ? `插件 · ${shortText(q, 24)}` : '插件检查',
      detail: shortText(q || toolName, 44),
      stage,
    };
  }
  return {
    phase: 'thinking',
    tool: toolName,
    label: `动作 · ${shortText(toolName, 24)}`,
    detail: toolName,
    stage,
  };
}

function reconstructBeforeText(toolName, args, afterText, cachedBefore) {
  if (typeof cachedBefore === 'string' && cachedBefore !== afterText) {
    return cachedBefore;
  }

  const target = args?.Target ?? args?.TargetContent;
  const replacement = args?.Replacement ?? args?.ReplacementContent;
  if (typeof target === 'string' && typeof replacement === 'string' && typeof afterText === 'string') {
    if (replacement.length > 0 && afterText.includes(replacement)) {
      return afterText.replace(replacement, () => target);
    }
    if (replacement.length === 0 && target.length > 0) {
      return `${afterText}\n${target}`;
    }
  }

  if (Array.isArray(args?.ReplacementChunks) && typeof afterText === 'string') {
    let cur = afterText;
    for (let i = args.ReplacementChunks.length - 1; i >= 0; i--) {
      const ch = args.ReplacementChunks[i];
      if (typeof ch?.TargetContent === 'string' && typeof ch?.ReplacementContent === 'string' && ch.ReplacementContent.length > 0) {
        if (cur.includes(ch.ReplacementContent)) {
          cur = cur.replace(ch.ReplacementContent, () => ch.TargetContent);
        }
      }
    }
    if (cur !== afterText) return cur;
  }

  if (args?.Append === true && typeof args?.Content === 'string' && typeof afterText === 'string') {
    if (afterText.endsWith(args.Content)) {
      return afterText.slice(0, afterText.length - args.Content.length);
    }
  }

  return '';
}

function buildInspectScene({ absolutePath, workspacePaths, toolName, text, args, stepIdx, conversationId }) {
  const cleaned = redactSecrets(String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'));
  const allLines = cleaned.split('\n');
  if (allLines.length > 1 && allLines[allLines.length - 1] === '') allLines.pop();
  if (allLines.length === 0 || allLines.every((l) => !l.trim())) return null;

  const startLine1 = Math.max(1, Number(args?.StartLine || 1));
  const startIdx = Math.min(Math.max(0, startLine1 - 1), Math.max(0, allLines.length - 1));
  const slice = allLines.slice(startIdx, startIdx + 28).map((l) => capLineDisplay(l));
  const { kind, lang } = detectFileKindAndLang(absolutePath);
  const displayPath = toDisplayPath(absolutePath, workspacePaths);

  return {
    id: `ins-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: Date.now(),
    conversationId: String(conversationId || ''),
    stepIdx: Number(stepIdx || 0),
    tool: String(toolName || 'read_file'),
    sceneType: 'inspect',
    file: displayPath,
    absolutePath: String(absolutePath || ''),
    kind,
    lang,
    baseLineOffset: startIdx,
    summary: `阅读检查 · L${startIdx + 1}`,
    stats: { added: 0, removed: 0, distilled: allLines.length > slice.length },
    beforeLines: slice,
    afterLines: slice,
  };
}

function sanitizeSceneForStorage(scene) {
  if (!scene || typeof scene !== 'object') return scene;
  return {
    ...scene,
    ...(typeof scene.summary === 'string' ? { summary: redactSecrets(scene.summary) } : {}),
    ...(Array.isArray(scene.beforeLines) ? { beforeLines: scene.beforeLines.map((l) => redactSecrets(l)) } : {}),
    ...(Array.isArray(scene.afterLines) ? { afterLines: scene.afterLines.map((l) => redactSecrets(l)) } : {}),
  };
}

// Strict lock-guarded O_APPEND scene writer with redaction & rotation — never writes unlocked!
export function appendSceneToJsonl(dataDir, scenesPath, scene) {
  fs.mkdirSync(dataDir, { recursive: true });
  const lockDir = path.join(dataDir, '.scenes.lock');
  const maxScenes = Math.max(
    1,
    Math.floor(Number(process.env.LIVE_CANVAS_MAX_SCENES || MAX_SCENES_STORED) || MAX_SCENES_STORED)
  );
  const compactThresholdBytes = Math.max(
    1024,
    Math.floor(Number(process.env.LIVE_CANVAS_COMPACT_BYTES || COMPACT_THRESHOLD_BYTES) || COMPACT_THRESHOLD_BYTES)
  );

  const lockRes = withFileLock(lockDir, () => {
    let nextSeq = 1;
    let fileSize = 0;

    if (fs.existsSync(scenesPath)) {
      try {
        const st = fs.statSync(scenesPath);
        fileSize = st.size;
        if (fileSize > 0) {
          // Read only the last 32KB to find latest seq quickly
          const readLen = Math.min(fileSize, 32768);
          const fd = fs.openSync(scenesPath, 'r');
          try {
            const buf = Buffer.alloc(readLen);
            fs.readSync(fd, buf, 0, readLen, fileSize - readLen);
            const tailLines = buf.toString('utf8').split('\n').filter(Boolean);
            for (let i = tailLines.length - 1; i >= 0; i--) {
              try {
                const last = JSON.parse(tailLines[i]);
                if (typeof last?.seq === 'number') {
                  nextSeq = last.seq + 1;
                  break;
                }
              } catch {}
            }
          } finally {
            fs.closeSync(fd);
          }
        }
      } catch {
        nextSeq = 1;
      }
    }

    const sanitizedScene = sanitizeSceneForStorage(scene);
    const record = { seq: nextSeq, ...sanitizedScene };
    const line = JSON.stringify(record) + '\n';
    fs.appendFileSync(scenesPath, line, 'utf8');

    // Rotate/compact when exceeding byte budget or scene count cap
    if (fileSize + line.length > compactThresholdBytes || nextSeq > maxScenes) {
      try {
        const allLines = fs.readFileSync(scenesPath, 'utf8').split('\n').filter(Boolean);
        if (allLines.length > maxScenes || fileSize + line.length > compactThresholdBytes) {
          const kept = allLines.slice(-maxScenes).join('\n') + '\n';
          safeWriteTextAtomic(scenesPath, kept);
        }
      } catch {}
    }

    return record;
  });

  return lockRes.acquired ? lockRes.value : null;
}

function main() {
  let stdoutJson = '{}';
  try {
    const raw = readStdinUtf8().trim();
    if (!raw) return stdoutJson;

    const payload = JSON.parse(raw);
    const dataDir = process.env.PLUGIN_DATA || path.resolve(process.env.PLUGIN_ROOT || '.', '.data');
    const hookEvent = String(payload?.hookEventName || 'PostToolUse');
    const convId = String(payload?.conversationId || '');
    const transcriptPath = typeof payload?.transcriptPath === 'string' ? payload.transcriptPath : '';
    const workspacePaths = Array.isArray(payload?.workspacePaths)
      ? payload.workspacePaths.filter((p) => typeof p === 'string' && p.length > 0)
      : (payload?.cwd ? [payload.cwd] : []);
    const rootConversationId = resolveRootConversationId(convId, dataDir, transcriptPath) || convId;
    const now = Date.now();
    const rootMetaPatch = {};
    if (!convId || convId === rootConversationId) {
      if (transcriptPath) rootMetaPatch.transcriptPath = transcriptPath;
      if (workspacePaths.length > 0) rootMetaPatch.workspacePaths = workspacePaths;
    }

    // 0. SessionStart -> record transcriptPath & workspacePaths once per session
    if (hookEvent === 'SessionStart') {
      stdoutJson = '{"injectSteps":[]}';
      if (rootConversationId) {
        updateTurnState(dataDir, rootConversationId, {
          ...rootMetaPatch,
          lastEvent: 'SessionStart',
          lastConvId: convId,
        });
      }
      return stdoutJson;
    }

    // 1. PreInvocation -> AI is thinking / planning next move
    if (hookEvent === 'PreInvocation') {
      if (rootConversationId) {
        const invNum = Number(payload?.invocationNum || 0);
        updateTurnState(dataDir, rootConversationId, {
          ...rootMetaPatch,
          status: 'running',
          lastEvent: 'PreInvocation',
          lastConvId: convId,
          activity: {
            id: `act-${now}-${invNum}`,
            phase: 'thinking',
            tool: 'planner',
            label: invNum > 1 ? '推演下一步…' : '思考规划中…',
            detail: shortText(payload?.lastUserInput || '', 44),
            stage: 'start',
            timestamp: now,
          },
        });
      }
      return stdoutJson;
    }

    // 2. PostInvocation -> keep heartbeat fresh between tool rounds
    if (hookEvent === 'PostInvocation') {
      if (rootConversationId) {
        updateTurnState(dataDir, rootConversationId, {
          ...rootMetaPatch,
          status: 'running',
          lastEvent: 'PostInvocation',
          lastConvId: convId,
        });
      }
      return stdoutJson;
    }

    // 3. Stop -> mark stopped when the ROOT conversation terminates
    if (hookEvent === 'Stop') {
      if (rootConversationId) {
        if (!convId || convId === rootConversationId) {
          updateTurnState(dataDir, rootConversationId, {
            ...rootMetaPatch,
            status: 'stopped',
            stoppedAt: now,
            lastEvent: 'Stop',
            lastConvId: convId,
            activity: null,
          });
        } else {
          updateTurnState(dataDir, rootConversationId, {
            lastEvent: 'SubagentStop',
            lastConvId: convId,
            activity: {
              id: `act-${now}-subdone`,
              phase: 'delegating',
              tool: 'subagent',
              label: '子代理回报完成',
              detail: convId.slice(0, 8),
              stage: 'done',
              timestamp: now,
            },
          });
        }
      }
      return stdoutJson;
    }

    // 4. PostToolUse (matcher: "*") -> capture EVERY tool's activity telemetry + file scenes
    const toolName = String(payload?.toolCall?.name || '').toLowerCase();
    const args = payload?.toolCall?.args || {};
    const hasError = Boolean(payload?.error);
    const activity = {
      id: `act-${now}-${payload?.stepIdx || 0}-${Math.random().toString(36).slice(2, 5)}`,
      ...describeToolActivity(toolName, args, payload.cwd, hasError),
      timestamp: now,
    };

    if (rootConversationId) {
      updateTurnState(dataDir, rootConversationId, {
        ...rootMetaPatch,
        status: 'running',
        lastEvent: 'PostToolUse',
        lastConvId: convId,
        activity,
      });
    }

    if (hasError) return stdoutJson; // Activity already recorded error state; don't stage failed edit diffs

    const isRead = READ_TOOLS.has(toolName);
    const isEdit = EDIT_TOOLS.has(toolName);
    if (!isRead && !isEdit) return stdoutJson;

    const targetPath = extractTargetPath(args, payload.cwd);
    if (!targetPath || shouldIgnorePath(targetPath, dataDir)) return stdoutJson;

    const cacheDir = path.join(dataDir, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const cachePath = cacheFileFor(cacheDir, targetPath);

    // Reading files: prime redacted LRU cache AND emit lightweight redacted 'inspect' scene!
    if (isRead) {
      const current = safeReadUtf8(targetPath);
      if (current !== null) {
        writeRedactedCacheFile(cacheDir, cachePath, current);
        const inspectScene = buildInspectScene({
          absolutePath: targetPath,
          workspacePaths: payload.workspacePaths || (payload.cwd ? [payload.cwd] : []),
          toolName,
          text: current,
          args,
          stepIdx: payload.stepIdx,
          conversationId: payload.conversationId,
        });
        if (inspectScene) {
          const scenesPath = path.join(dataDir, 'scenes.jsonl');
          const saved = appendSceneToJsonl(dataDir, scenesPath, { ...inspectScene, rootConversationId });
          if (rootConversationId && saved) {
            updateTurnState(dataDir, rootConversationId, {
              ...rootMetaPatch,
              status: 'running',
              lastEvent: 'InspectCaptured',
              lastSceneSeq: saved.seq,
              lastSceneAt: now,
              activity,
            });
          }
        }
      }
      return stdoutJson;
    }

    // File modification tools -> build full theatrical diff scene (redacted before cache & scene write)
    const afterText = safeReadUtf8(targetPath);
    if (afterText === null) return stdoutJson;

    let cachedBefore = null;
    if (fs.existsSync(cachePath)) {
      try {
        cachedBefore = fs.readFileSync(cachePath, 'utf8');
        const touch = new Date();
        try { fs.utimesSync(cachePath, touch, touch); } catch {}
      } catch {
        cachedBefore = null;
      }
    }

    const beforeText = reconstructBeforeText(toolName, args, afterText, cachedBefore);
    writeRedactedCacheFile(cacheDir, cachePath, afterText);

    const scene = buildTheatricalScene({
      absolutePath: targetPath,
      workspacePaths: payload.workspacePaths || (payload.cwd ? [payload.cwd] : []),
      toolName,
      beforeText: redactSecrets(beforeText),
      afterText: redactSecrets(afterText),
      stepIdx: payload.stepIdx,
      conversationId: payload.conversationId,
    });

    if (!scene) return stdoutJson;

    const scenesPath = path.join(dataDir, 'scenes.jsonl');
    const saved = appendSceneToJsonl(dataDir, scenesPath, { ...scene, sceneType: 'edit', rootConversationId });
    if (rootConversationId && saved) {
      updateTurnState(dataDir, rootConversationId, {
        ...rootMetaPatch,
        status: 'running',
        lastEvent: 'SceneCaptured',
        lastSceneSeq: saved.seq,
        lastSceneAt: now,
        activity,
      });
    }
  } catch {
    // Hooks must NEVER break the agent loop
  }
  return stdoutJson;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.stdout.write(main());
}
