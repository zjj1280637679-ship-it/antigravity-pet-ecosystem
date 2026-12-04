import crypto from 'node:crypto';
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { capLineDisplay, detectFileKindAndLang, toDisplayPath } from './stage-director.mjs';
import { isSensitivePath, redactSecrets, TOKEN_HEADER_NAMES } from './privacy-hygiene.mjs';

export { redactSecrets, TOKEN_HEADER_NAMES };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ANCHOR_BYTES = 64;
const COLD_TAIL_BYTES = 256 * 1024;
const MAX_RETAINED_STEPS = 240;
const MAX_CACHED_CONVS = 12;
const MAX_MEDIA_ENTRIES = 120;
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const MAX_BG_TASK_AGE_MS = 15 * 60 * 1000;
const MEDIA_ID_RE = /^[0-9a-f]{16}$/;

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

const ALLOWED_MEDIA_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

// Bounded allowlist map: opaque 16-hex mediaId -> { path, mime, ext, size }
const mediaRegistry = new Map();
// Per-conversation incremental transcript cache
const convCache = new Map();

export function unwrapTranscriptArg(val) {
  if (typeof val !== 'string') return val;
  const t = val.trim();
  if (!t) return '';
  const ch = t[0];
  if (ch === '"' || ch === '[' || ch === '{' || t === 'true' || t === 'false' || t === 'null' || /^-?\d+(?:\.\d+)?$/.test(t)) {
    try {
      return JSON.parse(t);
    } catch {
      return val;
    }
  }
  return val;
}

function unwrapArgsObject(rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(rawArgs)) {
    out[k] = unwrapTranscriptArg(v);
  }
  return out;
}

function stripAnsi(str) {
  return String(str ?? '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r\n/g, '\n').replace(/\r/g, '');
}

function stripMetaHeader(rawContent) {
  const lines = stripAnsi(rawContent).split('\n');
  let i = 0;
  while (i < lines.length) {
    const l = lines[i].trim();
    if (
      !l ||
      /^Created At:\s/i.test(l) ||
      /^Completed At:\s/i.test(l) ||
      /^The following is a <SYSTEM_MESSAGE>/i.test(l) ||
      l === '<SYSTEM_MESSAGE>' ||
      l === '</SYSTEM_MESSAGE>'
    ) {
      i++;
      continue;
    }
    break;
  }
  return lines.slice(i).join('\n').trim();
}

function shortText(str, max = 44) {
  const clean = String(str ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(1, max - 1)) + '…';
}

function basenameQuick(p) {
  if (!p) return '';
  const norm = String(p).replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function parseStepTimeMs(createdAt) {
  if (typeof createdAt === 'number' && Number.isFinite(createdAt)) return createdAt;
  if (typeof createdAt === 'string' && createdAt) {
    const ms = Date.parse(createdAt);
    if (Number.isFinite(ms)) return ms;
  }
  return Date.now();
}

function cleanDistilledLines(rawText, { maxLines = 10, fromTail = false, maxCols = 84 } = {}) {
  const cleaned = redactSecrets(stripMetaHeader(rawText));
  if (!cleaned) return [];
  const rawLines = cleaned
    .split('\n')
    .map((l) => l.replace(/\t/g, '  ').trimEnd())
    .filter((l, idx, arr) => l.trim().length > 0 || (idx > 0 && idx < arr.length - 1 && arr[idx - 1].trim().length > 0));
  if (rawLines.length === 0) return [];
  const picked = fromTail ? rawLines.slice(-maxLines) : rawLines.slice(0, maxLines);
  return picked.map((l) => capLineDisplay(l, maxCols));
}

function extractThoughtHeadline(rawThinking) {
  const cleaned = redactSecrets(String(rawThinking || '').replace(/\r\n/g, '\n')).trim();
  if (!cleaned) return '';
  const lines = cleaned
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').replace(/^[-*]\s+/, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim())
    .filter((l) => l.length >= 4 && !/^let'?s\s+check\b/i.test(l) || l.length >= 12);
  const first = lines[0] || cleaned.split('\n')[0] || '';
  // Take first sentence/clause for crisp bubble readability
  const sentence = first.split(/(?<=[。！？.!?])\s+/)[0] || first;
  return shortText(sentence, 64);
}

function registerAllowedMedia(convId, absPath) {
  if (!absPath || typeof absPath !== 'string') return null;
  if (isSensitivePath(absPath)) return null;
  const resolved = path.resolve(absPath);
  if (isSensitivePath(resolved)) return null;
  const ext = path.extname(resolved).toLowerCase();
  const mime = ALLOWED_MEDIA_MIME[ext];
  if (!mime) return null;
  try {
    if (!fs.existsSync(resolved)) return null;
    const st = fs.statSync(resolved);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_MEDIA_BYTES) return null;
    const id = crypto.createHash('sha1').update(`${convId}:${resolved.toLowerCase()}`).digest('hex').slice(0, 16);
    mediaRegistry.delete(id);
    mediaRegistry.set(id, { path: resolved, mime, ext, size: st.size, convId });
    while (mediaRegistry.size > MAX_MEDIA_ENTRIES) {
      const oldestKey = mediaRegistry.keys().next().value;
      mediaRegistry.delete(oldestKey);
    }
    return { mediaId: id, mime, ext, size: st.size, resolved };
  } catch {
    return null;
  }
}

export function resolveAllowedMedia(mediaId) {
  if (typeof mediaId !== 'string' || !MEDIA_ID_RE.test(mediaId)) return null;
  const entry = mediaRegistry.get(mediaId);
  if (!entry) return null;
  try {
    if (!fs.existsSync(entry.path)) return null;
    const st = fs.statSync(entry.path);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_MEDIA_BYTES) return null;
    return { ...entry, size: st.size };
  } catch {
    return null;
  }
}

export function resolveTranscriptPath(convId, opts = {}) {
  if (opts.transcriptPath && typeof opts.transcriptPath === 'string' && fs.existsSync(opts.transcriptPath)) {
    return opts.transcriptPath;
  }
  if (!convId || !UUID_RE.test(convId)) return null;

  if (opts.brainDir && typeof opts.brainDir === 'string') {
    for (const fname of ['transcript.jsonl', 'transcript_full.jsonl']) {
      const cand = path.join(opts.brainDir, convId, '.system_generated', 'logs', fname);
      if (fs.existsSync(cand)) return cand;
    }
  }

  const appDataCandidates = [];
  const execDataDir = opts.execDataDir || process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '';
  if (execDataDir) {
    for (let d = execDataDir; d !== path.dirname(d); d = path.dirname(d)) {
      if (path.basename(d) === 'sidecar_data') {
        appDataCandidates.push(path.dirname(d));
        break;
      }
    }
  }
  const pluginData = opts.pluginDataDir || process.env.PLUGIN_DATA || '';
  if (pluginData) {
    for (let d = pluginData; d !== path.dirname(d); d = path.dirname(d)) {
      if (path.basename(d) === 'plugin_data') {
        appDataCandidates.push(path.dirname(d));
        break;
      }
    }
  }
  const geminiRoot = path.join(homedir(), '.gemini');
  appDataCandidates.push(
    path.join(geminiRoot, 'antigravity'),
    path.join(geminiRoot, 'antigravity-ide'),
    path.join(geminiRoot, 'antigravity-cli')
  );

  for (const appData of new Set(appDataCandidates)) {
    for (const fname of ['transcript.jsonl', 'transcript_full.jsonl']) {
      const candidate = path.join(appData, 'brain', convId, '.system_generated', 'logs', fname);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function readExact(fd, len, pos) {
  if (len <= 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(len);
  let off = 0;
  while (off < len) {
    const n = fs.readSync(fd, buf, off, len - off, pos + off);
    if (n <= 0) return null;
    off += n;
  }
  return buf;
}

function nextTailAnchor(prev, slice, completeLen) {
  if (completeLen >= ANCHOR_BYTES) {
    return Buffer.from(slice.subarray(completeLen - ANCHOR_BYTES, completeLen));
  }
  const combined = Buffer.concat([prev, slice.subarray(0, completeLen)]);
  return Buffer.from(combined.subarray(Math.max(0, combined.length - ANCHOR_BYTES)));
}

function nextHeadAnchor(prev, slice, completeLen) {
  if (prev.length >= ANCHOR_BYTES || completeLen <= 0) return prev;
  const combined = Buffer.concat([prev, slice.subarray(0, completeLen)]);
  return Buffer.from(combined.subarray(0, Math.min(ANCHOR_BYTES, combined.length)));
}

function parseJsonLinesFromBuf(buf, dropLeadingPartial = false) {
  const out = [];
  let pos = 0;
  if (dropLeadingPartial) {
    const firstNl = buf.indexOf(0x0a);
    if (firstNl < 0) return out;
    pos = firstNl + 1;
  }
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0) break;
    if (nl > pos) {
      const line = buf.toString('utf8', pos, nl).trim();
      if (line) {
        try {
          const obj = JSON.parse(line);
          if (obj && typeof obj === 'object') out.push(obj);
        } catch {
          // Ignore malformed/torn line
        }
      }
    }
    pos = nl + 1;
  }
  return out;
}

function loadIncrementalSteps(filePath, prevHit) {
  let fd = -1;
  try {
    fd = fs.openSync(filePath, 'r');
    const st = fs.fstatSync(fd);

    // Fast path: unchanged file
    if (prevHit && prevHit.path === filePath && prevHit.size === st.size && prevHit.mtimeMs === st.mtimeMs && prevHit.ino === st.ino) {
      return { hit: prevHit, changed: false };
    }

    // Incremental O(delta) append path with head & tail anchor verification
    if (prevHit && prevHit.path === filePath && prevHit.ino === st.ino && st.size >= prevHit.size && prevHit.readOffset <= st.size) {
      let anchorsOk = true;
      if (prevHit.headAnchor.length > 0) {
        const h = readExact(fd, prevHit.headAnchor.length, 0);
        if (!h || !h.equals(prevHit.headAnchor)) anchorsOk = false;
      }
      if (anchorsOk && prevHit.tailAnchor.length > 0 && prevHit.readOffset >= prevHit.tailAnchor.length) {
        const t = readExact(fd, prevHit.tailAnchor.length, prevHit.readOffset - prevHit.tailAnchor.length);
        if (!t || !t.equals(prevHit.tailAnchor)) anchorsOk = false;
      }
      if (anchorsOk) {
        const deltaLen = st.size - prevHit.readOffset;
        const slice = readExact(fd, deltaLen, prevHit.readOffset);
        if (slice) {
          const lastNl = slice.lastIndexOf(0x0a);
          let readOffset = prevHit.readOffset;
          let headAnchor = prevHit.headAnchor;
          let tailAnchor = prevHit.tailAnchor;
          let added = [];
          if (lastNl >= 0) {
            const completeLen = lastNl + 1;
            added = parseJsonLinesFromBuf(slice.subarray(0, completeLen), false);
            readOffset += completeLen;
            headAnchor = nextHeadAnchor(headAnchor, slice, completeLen);
            tailAnchor = nextTailAnchor(tailAnchor, slice, completeLen);
          }
          const steps = added.length > 0
            ? [...prevHit.steps, ...added].slice(-MAX_RETAINED_STEPS)
            : prevHit.steps;
          return {
            changed: added.length > 0,
            hit: {
              path: filePath,
              size: st.size,
              mtimeMs: st.mtimeMs,
              ino: st.ino,
              readOffset,
              headAnchor,
              tailAnchor,
              steps,
              derived: prevHit.derived,
            },
          };
        }
      }
    }

    // Cold-start or truncated/replaced fallback: bounded EOF tail window
    const startOffset = st.size > COLD_TAIL_BYTES ? st.size - COLD_TAIL_BYTES : 0;
    const slice = readExact(fd, st.size - startOffset, startOffset) || Buffer.alloc(0);
    const lastNl = slice.lastIndexOf(0x0a);
    const completeLen = lastNl >= 0 ? lastNl + 1 : 0;
    const steps = completeLen > 0
      ? parseJsonLinesFromBuf(slice.subarray(0, completeLen), startOffset > 0).slice(-MAX_RETAINED_STEPS)
      : [];
    const headLen = Math.min(ANCHOR_BYTES, st.size);
    const headAnchor = headLen > 0 ? (readExact(fd, headLen, 0) || Buffer.alloc(0)) : Buffer.alloc(0);
    const readOffset = startOffset + completeLen;
    const tailAnchor = completeLen > 0
      ? nextTailAnchor(Buffer.alloc(0), slice, completeLen)
      : Buffer.alloc(0);

    return {
      changed: true,
      hit: {
        path: filePath,
        size: st.size,
        mtimeMs: st.mtimeMs,
        ino: st.ino,
        readOffset,
        headAnchor,
        tailAnchor,
        steps,
        derived: null,
      },
    };
  } catch {
    return { hit: prevHit || null, changed: false };
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function formatChecklistLines(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return [];
  const out = [];
  for (const st of steps.slice(0, 12)) {
    const title = shortText(st?.title || '', 60);
    if (!title) continue;
    const status = String(st?.status || 'pending');
    if (status === 'done') out.push(`- [x] ${title}`);
    else if (status === 'in_progress') out.push(`- [ ] **${title}** · 进行中`);
    else if (status === 'failed') out.push(`- [ ] ${title} · 失败`);
    else if (status === 'skipped') out.push(`- [x] ${title} · 已跳过`);
    else out.push(`- [ ] ${title}`);
  }
  return out;
}

function extractExitInfo(content) {
  const txt = String(content || '');
  const m = txt.match(/Command exited with code\s+(-?\d+)/i);
  if (m) {
    const code = Number(m[1]);
    return { exitCode: code, isError: code !== 0 };
  }
  if (/Encountered error/i.test(txt)) {
    return { exitCode: 1, isError: true };
  }
  return { exitCode: null, isError: false };
}

function extractCommandBody(content) {
  const stripped = stripMetaHeader(content);
  const idx = stripped.indexOf('Command output:');
  if (idx >= 0) {
    return stripped.slice(idx + 'Command output:'.length).trim();
  }
  return stripped.replace(/^Command exited with code\s+-?\d+\.?\s*/i, '').trim();
}

function extractTaskIdFromRunning(content) {
  const m = String(content || '').match(/task id:\s*([A-Za-z0-9_/-]+)/i);
  return m ? m[1] : null;
}

function extractMediaPathsFromText(text) {
  const out = [];
  const re = /(?:[A-Za-z]:[\\/]|\/)[^\s"'`<>|)\]]+\.(?:png|jpe?g|webp|gif|svg)\b/gi;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    out.push(m[0]);
    if (out.length >= 4) break;
  }
  return out;
}

function classifyToolPhase(name) {
  if (name === 'ask_question') return 'waiting';
  if (EDIT_TOOLS.has(name)) return 'editing';
  if (READ_TOOLS.has(name)) return 'reading';
  if (SEARCH_TOOLS.has(name)) return 'searching';
  if (COMMAND_TOOLS.has(name)) return 'running';
  if (DELEGATE_TOOLS.has(name)) return 'delegating';
  if (WEB_TOOLS.has(name) || name.startsWith('browser_')) return 'browsing';
  if (name === 'call_mcp_tool' || name.startsWith('mcp_') || name === 'list_resources' || name === 'read_resource') return 'mcp';
  return 'thinking';
}

function makeToolLabel(name, args) {
  if (COMMAND_TOOLS.has(name)) {
    const s = args.toolSummary || args.CommandLine || args.Action || name;
    return `终端 · ${shortText(s, 28)}`;
  }
  if (SEARCH_TOOLS.has(name)) {
    const q = args.Query || args.Pattern || args.query || args.pattern || basenameQuick(args.DirectoryPath || args.SearchPath || '');
    return q ? `检索 · ${shortText(q, 28)}` : '检索工作区';
  }
  if (WEB_TOOLS.has(name) || name.startsWith('browser_')) {
    const q = args.query || args.Url || args.url || '';
    return q ? `浏览 · ${shortText(q, 28)}` : '联网检索';
  }
  if (name === 'call_mcp_tool') {
    const srv = String(args.ServerName || '').trim();
    const fn = String(args.ToolName || '').trim();
    const desc = srv && fn ? `${srv}/${fn}` : (fn || srv || 'MCP');
    return `工具 · ${shortText(desc, 28)}`;
  }
  if (name.startsWith('mcp_')) {
    const shortMcp = name.replace(/^mcp_/, '').split('_').slice(-2).join('_');
    return `工具 · ${shortText(args.toolSummary || args.query || shortMcp, 28)}`;
  }
  if (name === 'list_resources' || name === 'read_resource') {
    return `资源 · ${shortText(args.ServerName || args.Uri || name, 28)}`;
  }
  if (DELEGATE_TOOLS.has(name)) {
    const r = args.Role || args.name || args.TypeName || args.Action || args.Description || '';
    return r ? `协同 · ${shortText(r, 26)}` : '多代理协同';
  }
  if (name === 'update_steps') return '更新任务清单';
  if (name === 'update_focus') return shortText(args.focus || '更新进度', 30);
  if (name === 'ask_question') return '等待你的确认';
  if (name === 'schedule') return '设置定时计划';
  if (name === 'search_marketplace') return `插件市场 · ${shortText(Array.isArray(args.queries) ? args.queries.join(', ') : '', 22)}`;
  if (name === 'list_plugin_accounts') return '检查插件账号';
  if (READ_TOOLS.has(name)) return `阅读 · ${shortText(basenameQuick(args.Path || args.TargetFile || ''), 24)}`;
  if (EDIT_TOOLS.has(name)) return `编辑 · ${shortText(basenameQuick(args.Path || args.TargetFile || ''), 24)}`;
  return `动作 · ${shortText(name, 26)}`;
}

function deriveFromSteps(convId, steps, workspacePaths = [], deriveOpts = {}) {
  const noiseSet = new Set(
    (Array.isArray(deriveOpts.noiseTools) ? deriveOpts.noiseTools : []).map((t) => String(t).trim().toLowerCase()).filter(Boolean)
  );
  const includeFileScenes = Boolean(deriveOpts.includeFileScenes);
  const byStepIdx = new Map();
  let maxStepIdx = -1;
  for (const s of steps) {
    if (typeof s.step_index === 'number') {
      byStepIdx.set(s.step_index, s);
      if (s.step_index > maxStepIdx) maxStepIdx = s.step_index;
    }
  }

  // Index SYSTEM_MESSAGE completions by task id
  const taskCompletions = new Map();
  for (const s of steps) {
    if (s.type !== 'SYSTEM_MESSAGE') continue;
    const txt = String(s.content || '');
    const senderMatch = txt.match(/sender=([A-Za-z0-9_/-]+)/);
    const sender = senderMatch ? senderMatch[1] : '';
    if (sender && sender.includes('/task-')) {
      taskCompletions.set(sender, s);
      const shortTask = sender.split('/').pop();
      if (shortTask) taskCompletions.set(shortTask, s);
    }
  }

  // Find latest PLANNER_RESPONSE / USER_INPUT index to know whether unmatched tool_calls are truly in-flight
  let latestPlannerStep = -1;
  let latestUserStep = -1;
  for (const s of steps) {
    if (s.type === 'PLANNER_RESPONSE' && typeof s.step_index === 'number') latestPlannerStep = s.step_index;
    if (s.type === 'USER_INPUT' && typeof s.step_index === 'number') latestUserStep = s.step_index;
  }

  const scenes = [];
  const inFlight = [];
  let latestThought = null;
  let latestPlan = null;
  let prevChecklistLines = [];
  let latestToolName = '';
  let latestSubstantiveAt = 0;
  let latestActivity = null;

  for (const s of steps) {
    const pStep = Number(s.step_index);
    const ts = parseStepTimeMs(s.created_at);

    // 1. Standalone ERROR_MESSAGE
    if (s.type === 'ERROR_MESSAGE') {
      const errLines = cleanDistilledLines(s.error || s.content || 'Unknown execution error', { maxLines: 6 });
      if (errLines.length > 0) {
        scenes.push({
          id: `tx-err-${pStep}`,
          txSeq: pStep * 100 + 2,
          timestamp: ts,
          conversationId: convId,
          rootConversationId: convId,
          stepIdx: pStep,
          tool: 'system',
          sceneType: 'error',
          kind: 'card',
          lang: 'text',
          phase: 'error',
          file: '! 执行异常',
          summary: errLines[0],
          beforeLines: [],
          afterLines: errLines,
        });
      }
      continue;
    }

    // 2. Subagent reply SYSTEM_MESSAGE (plus any generated image paths)
    if (s.type === 'SYSTEM_MESSAGE') {
      const txt = String(s.content || '');
      const senderMatch = txt.match(/sender=([A-Za-z0-9_/-]+)/);
      const sender = senderMatch ? senderMatch[1] : '';
      if (sender && UUID_RE.test(sender)) {
        const contentMatch = txt.match(/content=([\s\S]*?)(?:\n<\/SYSTEM_MESSAGE>|$)/);
        const body = contentMatch ? contentMatch[1] : txt;
        const bodyLines = cleanDistilledLines(body, { maxLines: 8 });
        if (bodyLines.length > 0) {
          scenes.push({
            id: `tx-subreply-${pStep}`,
            txSeq: pStep * 100 + 3,
            timestamp: ts,
            conversationId: convId,
            rootConversationId: convId,
            stepIdx: pStep,
            tool: 'subagent',
            sceneType: 'delegate',
            kind: 'card',
            lang: 'text',
            phase: 'delegating',
            file: `✦ 子代理回报 · ${sender.slice(0, 8)}`,
            summary: bodyLines[0],
            beforeLines: [],
            afterLines: bodyLines,
          });
        }
        // Check if subagent (e.g., image-generator) saved an image file
        const imgPaths = extractMediaPathsFromText(body);
        for (let k = 0; k < imgPaths.length; k++) {
          const reg = registerAllowedMedia(convId, imgPaths[k]);
          if (reg) {
            const disp = toDisplayPath(reg.resolved, workspacePaths);
            scenes.push({
              id: `tx-media-sub-${pStep}-${k}`,
              txSeq: pStep * 100 + 4 + k,
              timestamp: ts + k,
              conversationId: convId,
              rootConversationId: convId,
              stepIdx: pStep,
              tool: 'image-generator',
              sceneType: 'media',
              kind: 'media',
              lang: 'text',
              phase: 'editing',
              file: disp,
              mediaId: reg.mediaId,
              mediaMime: reg.mime,
              mediaExt: reg.ext,
              mediaSize: reg.size,
              summary: `生成图像 · ${basenameQuick(reg.resolved)}`,
              beforeLines: [],
              afterLines: [`图像 · ${disp}`, `${reg.ext.toUpperCase().slice(1)} · ${Math.max(1, Math.round(reg.size / 1024))} KB`],
            });
          }
        }
      }
      continue;
    }

    if (s.type !== 'PLANNER_RESPONSE') continue;

    // 3. Extract thinking headline for top pill & character comic bubble
    if (s.thinking && typeof s.thinking === 'string') {
      const headline = extractThoughtHeadline(s.thinking);
      if (headline) {
        latestThought = {
          id: `think-${pStep}`,
          text: headline,
          source: 'thinking',
          phase: 'thinking',
          stepIdx: pStep,
          timestamp: ts,
        };
      }
    }

    const toolCalls = Array.isArray(s.tool_calls) ? s.tool_calls : [];
    const isLatestPlanner = pStep === latestPlannerStep && latestPlannerStep > latestUserStep;

    for (let i = 0; i < toolCalls.length; i++) {
      const tc = toolCalls[i];
      const name = String(tc?.name || '').toLowerCase();
      if (!name) continue;
      const args = unwrapArgsObject(tc.args || tc.arguments);
      const rStep = pStep + 1 + i;
      const res = byStepIdx.get(rStep) || null;
      const phase = classifyToolPhase(name);
      const label = redactSecrets(makeToolLabel(name, args));
      const resTs = res ? parseStepTimeMs(res.created_at) : ts;
      latestToolName = name;

      // Filter configured polling/board noise tools (data-driven via subagent-relay.json noiseTools)
      if (noiseSet.has(name)) {
        continue;
      }

      const rawFileArg = args.Path || args.TargetFile || args.path || args.file_path || args.AbsolutePath || '';
      const isSensitiveFileOp = (EDIT_TOOLS.has(name) || READ_TOOLS.has(name)) && isSensitivePath(rawFileArg);
      if (isSensitiveFileOp) {
        // Privacy redline: never leak sensitive paths (.env, *.key, runtime.json, etc.) to canvas scenes or activity
        continue;
      }

      if (resTs > latestSubstantiveAt) latestSubstantiveAt = resTs;
      latestActivity = {
        id: `tx-act-${rStep}`,
        phase: (res && (res.status === 'ERROR' || Boolean(res.error))) ? 'error' : phase,
        tool: name,
        label,
        detail: redactSecrets(basenameQuick(rawFileArg) || name),
        stage: res ? ((res.status === 'ERROR' || Boolean(res.error)) ? 'error' : 'done') : 'running',
        timestamp: resTs,
      };

      // Track live focus from update_focus
      if (name === 'update_focus' && typeof args.focus === 'string' && args.focus.trim()) {
        const focusText = shortText(redactSecrets(args.focus), 60);
        latestThought = {
          id: `focus-${rStep}`,
          text: focusText,
          source: 'focus',
          phase: 'thinking',
          stepIdx: rStep,
          timestamp: resTs,
        };
        continue;
      }

      // Track structured plan + checklist diff scene from update_steps
      if (name === 'update_steps' && Array.isArray(args.steps)) {
        const nextLines = formatChecklistLines(args.steps);
        const doneCount = args.steps.filter((st) => st?.status === 'done').length;
        const activeStep = args.steps.find((st) => st?.status === 'in_progress');
        latestPlan = {
          steps: args.steps.slice(0, 12),
          doneCount,
          totalCount: args.steps.length,
          activeTitle: activeStep?.title ? shortText(activeStep.title, 44) : '',
          timestamp: resTs,
        };
        if (nextLines.length > 0) {
          const sameAsPrev =
            nextLines.length === prevChecklistLines.length &&
            nextLines.every((l, idx) => l === prevChecklistLines[idx]);
          if (!sameAsPrev) {
            scenes.push({
              id: `tx-steps-${rStep}`,
              txSeq: rStep * 100 + 2,
              replaceKey: 'live-checklist',
              timestamp: resTs,
              conversationId: convId,
              rootConversationId: convId,
              stepIdx: rStep,
              tool: 'update_steps',
              sceneType: 'checklist',
              kind: 'doc',
              lang: 'md',
              phase: 'thinking',
              file: `任务进度 · ${doneCount}/${args.steps.length}`,
              summary: activeStep?.title ? `进行中 · ${shortText(activeStep.title, 36)}` : `进度 ${doneCount}/${args.steps.length}`,
              beforeLines: prevChecklistLines.length > 0 ? [...prevChecklistLines] : [],
              afterLines: nextLines,
            });
            prevChecklistLines = nextLines;
          }
        }
        continue;
      }

      // Check in-flight (not yet finished)
      if (!res) {
        if (isLatestPlanner) {
          inFlight.push({
            id: `inflight-${rStep}`,
            stepIdx: rStep,
            tool: name,
            phase,
            label,
            startedAt: ts,
            background: false,
          });
          if (COMMAND_TOOLS.has(name)) {
            const cmdLine = redactSecrets(String(args.CommandLine || args.command || args.Action || name)).split('\n')[0];
            scenes.push({
              id: `tx-term-run-${rStep}`,
              txSeq: rStep * 100 + 1,
              replaceKey: `step-${rStep}`,
              timestamp: ts,
              conversationId: convId,
              rootConversationId: convId,
              stepIdx: rStep,
              tool: name,
              sceneType: 'terminal',
              kind: 'terminal',
              lang: 'sh',
              phase: 'running',
              status: 'running',
              file: `$ ${shortText(args.toolSummary || cmdLine, 34)}`,
              summary: `执行中 · ${shortText(args.toolSummary || cmdLine, 36)}`,
              beforeLines: [],
              afterLines: [
                `$ ${capLineDisplay(cmdLine, 80)}`,
                '⏳ 正在执行命令…',
              ],
            });
          } else if (DELEGATE_TOOLS.has(name)) {
            scenes.push({
              id: `tx-del-run-${rStep}`,
              txSeq: rStep * 100 + 1,
              replaceKey: `step-${rStep}`,
              timestamp: ts,
              conversationId: convId,
              rootConversationId: convId,
              stepIdx: rStep,
              tool: name,
              sceneType: 'delegate',
              kind: 'card',
              lang: 'text',
              phase: 'delegating',
              status: 'running',
              file: `✦ ${shortText(args.Role || args.name || name, 32)}`,
              summary: label,
              beforeLines: [],
              afterLines: [
                `角色 · ${shortText(args.Role || args.TypeName || name, 56)}`,
                args.Prompt ? capLineDisplay(redactSecrets(String(args.Prompt).replace(/\s+/g, ' ')), 80) : '⏳ 正在派发子代理…',
              ],
            });
          }
        }
        continue;
      }

      // Tool finished OR backgrounded (res exists!)
      const isStepError = res.status === 'ERROR' || Boolean(res.error);

      // 1. Backgrounded command (status === 'RUNNING')
      if (res.status === 'RUNNING') {
        const taskId = extractTaskIdFromRunning(res.content);
        const shortTask = taskId ? taskId.split('/').pop() : null;
        const completionMsg = (taskId && taskCompletions.get(taskId)) || (shortTask && taskCompletions.get(shortTask)) || null;
        const cmdLine = redactSecrets(String(args.CommandLine || args.command || name)).split('\n')[0];
        const title = shortText(args.toolSummary || cmdLine, 34);

        if (!completionMsg) {
          if (Date.now() - resTs <= MAX_BG_TASK_AGE_MS) {
            inFlight.push({
              id: `bg-${rStep}`,
              stepIdx: rStep,
              tool: name,
              phase: 'running',
              label: `后台 · ${shortText(args.toolSummary || cmdLine, 26)}`,
              startedAt: resTs,
              background: true,
              taskId: taskId || `task-${rStep}`,
            });
          }
          scenes.push({
            id: `tx-term-bg-${rStep}`,
            txSeq: rStep * 100 + 1,
            replaceKey: `step-${rStep}`,
            timestamp: resTs,
            conversationId: convId,
            rootConversationId: convId,
            stepIdx: rStep,
            tool: name,
            sceneType: 'terminal',
            kind: 'terminal',
            lang: 'sh',
            phase: 'running',
            status: 'running',
            file: `$ ${title}`,
            summary: `后台执行中 · ${shortTask || ''}`,
            beforeLines: [],
            afterLines: [
              `$ ${capLineDisplay(cmdLine, 80)}`,
              `⏳ 后台任务运行中 (${shortTask || 'background'})…`,
            ],
          });
        } else {
          const compStep = Number(completionMsg.step_index) || rStep;
          const compTs = parseStepTimeMs(completionMsg.created_at);
          const compText = String(completionMsg.content || '');
          const { exitCode, isError } = extractExitInfo(compText);
          const outLines = cleanDistilledLines(extractCommandBody(compText), { maxLines: 10, fromTail: true });
          const badge = isError ? `✗ 后台任务结束 (exit ${exitCode ?? 1})` : `✓ 后台任务完成 (exit ${exitCode ?? 0})`;
          scenes.push({
            id: `tx-term-bgdone-${compStep}`,
            txSeq: compStep * 100 + 3,
            replaceKey: `step-${rStep}`,
            timestamp: compTs,
            conversationId: convId,
            rootConversationId: convId,
            stepIdx: compStep,
            tool: name,
            sceneType: isError ? 'error' : 'terminal',
            kind: 'terminal',
            lang: 'sh',
            phase: isError ? 'error' : 'running',
            status: isError ? 'error' : 'done',
            file: `$ ${title}`,
            summary: badge,
            beforeLines: [],
            afterLines: [`$ ${capLineDisplay(cmdLine, 80)}`, badge, ...outLines],
          });
        }
        continue;
      }

      // 2. EDIT_TOOLS -> Channel 1 handles main diffs; Channel 2 surfaces errors AND (when includeFileScenes) redacted subagent diffs (zero cache/ writes)
      if (EDIT_TOOLS.has(name)) {
        const rawPath = args.Path || args.TargetFile || args.path || args.file_path || '';
        const target = basenameQuick(rawPath);
        if (isStepError) {
          const errLines = cleanDistilledLines(res.error || res.content || 'Edit failed', { maxLines: 6 });
          scenes.push({
            id: `tx-editerr-${rStep}`,
            txSeq: rStep * 100 + 2,
            timestamp: resTs,
            conversationId: convId,
            rootConversationId: convId,
            stepIdx: rStep,
            tool: name,
            sceneType: 'error',
            kind: 'card',
            lang: 'text',
            phase: 'error',
            file: `! 编辑失败 · ${target || name}`,
            summary: errLines[0] || '编辑失败',
            beforeLines: [],
            afterLines: errLines.length ? errLines : ['编辑操作返回错误'],
          });
        } else if (includeFileScenes && rawPath) {
          const disp = toDisplayPath(rawPath, workspacePaths);
          const { kind, lang } = detectFileKindAndLang(rawPath);
          const beforeRaw = String(args.Target ?? args.TargetContent ?? '');
          const afterRaw = String(args.Replacement ?? args.ReplacementContent ?? args.Content ?? '');
          const beforeLines = cleanDistilledLines(beforeRaw, { maxLines: 10, maxCols: 88 });
          const afterLines = cleanDistilledLines(afterRaw, { maxLines: 12, maxCols: 88 });
          if (beforeLines.length > 0 || afterLines.length > 0) {
            scenes.push({
              id: `tx-edit-${rStep}`,
              txSeq: rStep * 100 + 2,
              timestamp: resTs,
              conversationId: convId,
              rootConversationId: convId,
              stepIdx: rStep,
              tool: name,
              sceneType: 'edit',
              kind,
              lang,
              phase: 'editing',
              baseLineOffset: 0,
              file: disp || target || name,
              summary: `编辑 · ${target || name} (+${afterLines.length} -${beforeLines.length})`,
              stats: { added: afterLines.length, removed: beforeLines.length, distilled: true },
              beforeLines,
              afterLines: afterLines.length > 0 ? afterLines : beforeLines,
            });
          }
        }
        continue;
      }

      // 3. READ_TOOLS -> Channel 2 handles IMAGE media previews, errors, AND (when includeFileScenes) redacted subagent reads
      if (READ_TOOLS.has(name)) {
        const rawPath = args.Path || args.TargetFile || args.path || args.file_path || '';
        if (isStepError) {
          const errLines = cleanDistilledLines(res.error || res.content || 'Read failed', { maxLines: 5 });
          scenes.push({
            id: `tx-readerr-${rStep}`,
            txSeq: rStep * 100 + 2,
            timestamp: resTs,
            conversationId: convId,
            rootConversationId: convId,
            stepIdx: rStep,
            tool: name,
            sceneType: 'error',
            kind: 'card',
            lang: 'text',
            phase: 'error',
            file: `! 读取失败 · ${basenameQuick(rawPath) || name}`,
            summary: errLines[0] || '读取失败',
            beforeLines: [],
            afterLines: errLines.length ? errLines : ['读取文件失败'],
          });
          continue;
        }
        const ext = path.extname(String(rawPath)).toLowerCase();
        if (ALLOWED_MEDIA_MIME[ext]) {
          const reg = registerAllowedMedia(convId, rawPath);
          if (reg) {
            const disp = toDisplayPath(reg.resolved, workspacePaths);
            scenes.push({
              id: `tx-media-${rStep}`,
              txSeq: rStep * 100 + 2,
              timestamp: resTs,
              conversationId: convId,
              rootConversationId: convId,
              stepIdx: rStep,
              tool: name,
              sceneType: 'media',
              kind: 'media',
              lang: 'text',
              phase: 'reading',
              file: disp,
              mediaId: reg.mediaId,
              mediaMime: reg.mime,
              mediaExt: reg.ext,
              mediaSize: reg.size,
              summary: `检视图像 · ${basenameQuick(reg.resolved)}`,
              beforeLines: [],
              afterLines: [`图像 · ${disp}`, `${reg.ext.toUpperCase().slice(1)} · ${Math.max(1, Math.round(reg.size / 1024))} KB`],
            });
          }
        } else if (includeFileScenes && rawPath) {
          const disp = toDisplayPath(rawPath, workspacePaths);
          const { kind, lang } = detectFileKindAndLang(rawPath);
          const stripped = stripMetaHeader(res.content || '')
            .replace(/^Showing lines[^\n]*\n/i, '')
            .replace(/^\d+:\s?/gm, '');
          const lines = cleanDistilledLines(stripped, { maxLines: 14, maxCols: 88 });
          if (lines.length > 0) {
            scenes.push({
              id: `tx-read-${rStep}`,
              txSeq: rStep * 100 + 2,
              timestamp: resTs,
              conversationId: convId,
              rootConversationId: convId,
              stepIdx: rStep,
              tool: name,
              sceneType: 'inspect',
              kind,
              lang,
              phase: 'reading',
              baseLineOffset: Math.max(0, (Number(args.StartLine) || 1) - 1),
              file: disp || basenameQuick(rawPath) || name,
              summary: `阅读检查 · ${basenameQuick(rawPath) || name}`,
              stats: { added: 0, removed: 0, distilled: true },
              beforeLines: lines,
              afterLines: lines,
            });
          }
        }
        continue;
      }

      // 4. COMMAND_TOOLS -> terminal scene with exit status & distilled stdout/stderr tail
      if (COMMAND_TOOLS.has(name)) {
        const cmdLine = redactSecrets(String(args.CommandLine || args.command || args.Action || name)).split('\n')[0];
        const title = shortText(args.toolSummary || cmdLine, 34);
        const { exitCode, isError } = extractExitInfo(res.content);
        const errFlag = isStepError || isError;
        const outLines = cleanDistilledLines(extractCommandBody(res.content), { maxLines: 10, fromTail: true });
        const badge = errFlag
          ? `✗ exit ${exitCode ?? 1}`
          : (exitCode !== null ? `✓ exit ${exitCode}` : '✓ 完成');
        scenes.push({
          id: `tx-term-${rStep}`,
          txSeq: rStep * 100 + 2,
          replaceKey: `step-${rStep}`,
          timestamp: resTs,
          conversationId: convId,
          rootConversationId: convId,
          stepIdx: rStep,
          tool: name,
          sceneType: errFlag ? 'error' : 'terminal',
          kind: 'terminal',
          lang: 'sh',
          phase: errFlag ? 'error' : 'running',
          status: errFlag ? 'error' : 'done',
          file: `$ ${title}`,
          summary: `${badge} · ${title}`,
          beforeLines: [],
          afterLines: [`$ ${capLineDisplay(cmdLine, 80)}`, badge, ...(outLines.length ? outLines : ['(无标准输出)'])],
        });
        continue;
      }

      // 5. SEARCH_TOOLS & WEB_TOOLS -> search card scene
      if (SEARCH_TOOLS.has(name) || WEB_TOOLS.has(name) || name.startsWith('browser_')) {
        const isWeb = WEB_TOOLS.has(name) || name.startsWith('browser_');
        const q = redactSecrets(String(args.Query || args.Pattern || args.query || args.pattern || args.Url || args.url || ''));
        const outLines = cleanDistilledLines(res.content || res.error || '', { maxLines: 8 });
        scenes.push({
          id: `tx-search-${rStep}`,
          txSeq: rStep * 100 + 2,
          timestamp: resTs,
          conversationId: convId,
          rootConversationId: convId,
          stepIdx: rStep,
          tool: name,
          sceneType: isStepError ? 'error' : 'search',
          kind: 'card',
          lang: 'text',
          phase: isStepError ? 'error' : (isWeb ? 'browsing' : 'searching'),
          file: `⌕ ${shortText(q || name, 32)}`,
          summary: label,
          beforeLines: [],
          afterLines: [
            ...(q ? [`查询 · ${capLineDisplay(q, 76)}`] : []),
            ...(outLines.length ? outLines : ['完成检索']),
          ],
        });
        continue;
      }

      // 6. MCP tools & resources -> mcp card scene
      if (name === 'call_mcp_tool' || name.startsWith('mcp_') || name === 'list_resources' || name === 'read_resource') {
        const srv = String(args.ServerName || '').trim();
        const fn = String(args.ToolName || '').trim();
        const head = srv && fn ? `${srv} / ${fn}` : (args.toolSummary || name.replace(/^mcp_/, ''));
        const outLines = cleanDistilledLines(res.content || res.error || '', { maxLines: 8 });
        scenes.push({
          id: `tx-mcp-${rStep}`,
          txSeq: rStep * 100 + 2,
          timestamp: resTs,
          conversationId: convId,
          rootConversationId: convId,
          stepIdx: rStep,
          tool: fn || name,
          sceneType: isStepError ? 'error' : 'mcp',
          kind: 'card',
          lang: 'text',
          phase: isStepError ? 'error' : 'mcp',
          file: `⌘ ${shortText(head, 32)}`,
          summary: label,
          beforeLines: [],
          afterLines: [
            `MCP · ${capLineDisplay(head, 74)}`,
            ...(outLines.length ? outLines : ['调用完成']),
          ],
        });
        continue;
      }

      // 7. DELEGATE_TOOLS -> delegate card scene
      if (DELEGATE_TOOLS.has(name)) {
        const role = String(args.Role || args.name || args.TypeName || args.Action || name);
        const outLines = cleanDistilledLines(res.content || res.error || '', { maxLines: 7 });
        scenes.push({
          id: `tx-del-${rStep}`,
          txSeq: rStep * 100 + 2,
          replaceKey: `step-${rStep}`,
          timestamp: resTs,
          conversationId: convId,
          rootConversationId: convId,
          stepIdx: rStep,
          tool: name,
          sceneType: isStepError ? 'error' : 'delegate',
          kind: 'card',
          lang: 'text',
          phase: isStepError ? 'error' : 'delegating',
          file: `✦ ${shortText(role, 32)}`,
          summary: label,
          beforeLines: [],
          afterLines: [
            `协同 · ${capLineDisplay(role, 72)}`,
            ...(outLines.length ? outLines : ['已派发']),
          ],
        });
        continue;
      }

      // 8. Other tools (ask_question, schedule, search_marketplace, list_plugin_accounts, etc.)
      const outLines = cleanDistilledLines(res.content || res.error || '', { maxLines: 6 });
      const cardLines = [];
      if (name === 'ask_question' && Array.isArray(args.questions)) {
        for (const q of args.questions.slice(0, 3)) {
          if (q?.question) cardLines.push(`? ${capLineDisplay(q.question, 78)}`);
        }
      } else if (name === 'search_marketplace' && Array.isArray(args.queries)) {
        cardLines.push(`检索插件 · ${args.queries.join(', ')}`);
      } else if (name === 'schedule') {
        cardLines.push(`定时 · ${args.CronExpression || `${args.DurationSeconds || 0}s`}`);
      }
      cardLines.push(...outLines);
      if (cardLines.length > 0) {
        scenes.push({
          id: `tx-act-${rStep}`,
          txSeq: rStep * 100 + 2,
          timestamp: resTs,
          conversationId: convId,
          rootConversationId: convId,
          stepIdx: rStep,
          tool: name,
          sceneType: isStepError ? 'error' : 'card',
          kind: 'card',
          lang: 'text',
          phase: isStepError ? 'error' : 'thinking',
          file: `◈ ${shortText(label, 32)}`,
          summary: label,
          beforeLines: [],
          afterLines: cardLines.slice(0, 8),
        });
      }
    }
  }

  scenes.sort((a, b) => (a.txSeq || 0) - (b.txSeq || 0));
  const latestTx = scenes.length > 0 ? scenes[scenes.length - 1].txSeq : 0;

  return {
    scenes,
    latestTx,
    inFlight,
    thought: latestThought,
    plan: latestPlan,
    maxStepIdx,
    latestToolName,
    latestSubstantiveAt,
    latestActivity,
  };
}

export function readTranscriptStream(convId, opts = {}) {
  const empty = {
    scenes: [],
    latestTx: 0,
    inFlight: [],
    thought: null,
    plan: null,
    maxStepIdx: -1,
    latestToolName: '',
    latestSubstantiveAt: 0,
    latestActivity: null,
  };
  if (!convId || typeof convId !== 'string') return empty;
  const filePath = resolveTranscriptPath(convId, opts);
  if (!filePath) return empty;

  const noiseKey = Array.isArray(opts.noiseTools)
    ? [...new Set(opts.noiseTools.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].sort().join(',')
    : '';
  const includeFileScenes = Boolean(opts.includeFileScenes);
  const cacheKey = `${convId}|${includeFileScenes ? 1 : 0}|${noiseKey}`;

  const prevHit = convCache.get(cacheKey) || null;
  const { hit, changed } = loadIncrementalSteps(filePath, prevHit);
  if (!hit) return empty;

  if (!changed && hit.derived) {
    // Refresh LRU position
    convCache.delete(cacheKey);
    convCache.set(cacheKey, hit);
    return hit.derived;
  }

  const derived = deriveFromSteps(convId, hit.steps, opts.workspacePaths || [], {
    noiseTools: opts.noiseTools,
    includeFileScenes,
  });
  hit.derived = derived;
  convCache.delete(cacheKey);
  convCache.set(cacheKey, hit);
  while (convCache.size > MAX_CACHED_CONVS) {
    const oldest = convCache.keys().next().value;
    convCache.delete(oldest);
  }
  return derived;
}

export function clearTranscriptStreamCache() {
  convCache.clear();
  mediaRegistry.clear();
}
