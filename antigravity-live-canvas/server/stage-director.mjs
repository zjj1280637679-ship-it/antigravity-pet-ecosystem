import { isSensitivePath } from './privacy-hygiene.mjs';

function basenameOf(p) {
  const norm = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function extnameOf(p) {
  const base = basenameOf(p);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}

const GRAPHEME_SEG = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

export function splitGraphemes(str) {
  if (!str) return [];
  if (GRAPHEME_SEG) return Array.from(GRAPHEME_SEG.segment(str), (s) => s.segment);
  return Array.from(str);
}

// Clip ultra-long lines (minified JSON, SVGs, data URIs) so char-by-char performance stays crisp & serene
export function capLineDisplay(line, maxGraphemes = 88, focusCol = 0) {
  const clean = String(line ?? '').replace(/\r/g, '').replace(/\t/g, '  ');
  const g = splitGraphemes(clean);
  if (g.length <= maxGraphemes) return clean;

  // If an edit occurred past the visible prefix, center the display window around the change
  if (focusCol > Math.floor(maxGraphemes * 0.72)) {
    const start = Math.max(0, Math.min(g.length - (maxGraphemes - 2), focusCol - Math.floor(maxGraphemes * 0.35)));
    const end = Math.min(g.length, start + (maxGraphemes - (start > 0 ? 2 : 1)));
    const leftEllipsis = start > 0 ? '…' : '';
    const rightEllipsis = end < g.length ? '…' : '';
    return leftEllipsis + g.slice(start, end).join('') + rightEllipsis;
  }
  return g.slice(0, maxGraphemes - 1).join('') + '…';
}

function firstDiffGraphemeCol(aLine, bLine) {
  const ga = splitGraphemes(String(aLine ?? '').replace(/\r/g, '').replace(/\t/g, '  '));
  const gb = splitGraphemes(String(bLine ?? '').replace(/\r/g, '').replace(/\t/g, '  '));
  let i = 0;
  const lim = Math.min(ga.length, gb.length);
  while (i < lim && ga[i] === gb[i]) i++;
  return i;
}

const IGNORED_BASENAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'composer.lock',
  'Cargo.lock',
  'poetry.lock',
  'scenes.jsonl',
  'turn_state.json',
]);

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.svgz',
  '.pdf', '.zip', '.gz', '.tar', '.7z', '.rar', '.wasm', '.exe', '.dll',
  '.so', '.dylib', '.bin', '.dat', '.db', '.sqlite', '.mp3', '.mp4',
  '.wav', '.mov', '.ttf', '.otf', '.woff', '.woff2', '.class', '.pyc',
]);

const DOC_EXTS = new Set(['.md', '.mdx', '.markdown', '.txt', '.rst', '.adoc']);

export function shouldIgnorePath(filePath, dataDir = '') {
  if (!filePath || typeof filePath !== 'string') return true;
  if (isSensitivePath(filePath)) return true;
  const norm = filePath.replace(/\\/g, '/');
  if (dataDir) {
    const normData = dataDir.replace(/\\/g, '/').replace(/\/+$/, '');
    if (norm.toLowerCase().startsWith(normData.toLowerCase())) return true;
  }
  const lower = norm.toLowerCase();
  if (
    lower.includes('/.git/') ||
    lower.includes('/node_modules/') ||
    lower.includes('/.next/') ||
    lower.includes('/.vite/') ||
    lower.includes('/.system_generated/') ||
    lower.endsWith('.min.js') ||
    lower.endsWith('.min.css') ||
    lower.endsWith('.map') ||
    lower.endsWith('.tmp') ||
    lower.endsWith('.bak')
  ) {
    return true;
  }
  const base = basenameOf(norm);
  if (IGNORED_BASENAMES.has(base) || base.startsWith('_check_')) return true;
  const ext = extnameOf(base).toLowerCase();
  if (BINARY_EXTS.has(ext)) return true;
  return false;
}

export function detectFileKindAndLang(filePath) {
  const ext = extnameOf(filePath || '').toLowerCase();
  if (DOC_EXTS.has(ext)) return { kind: 'doc', lang: 'md' };
  const langMap = {
    '.ts': 'ts', '.tsx': 'ts', '.mts': 'ts', '.cts': 'ts',
    '.js': 'js', '.jsx': 'js', '.mjs': 'js', '.cjs': 'js',
    '.json': 'json', '.jsonc': 'json',
    '.py': 'py',
    '.html': 'html', '.htm': 'html', '.xml': 'html', '.svg': 'html',
    '.css': 'css', '.scss': 'css',
    '.go': 'go', '.rs': 'rs', '.java': 'java', '.cs': 'cs',
    '.c': 'c', '.cpp': 'cpp', '.h': 'c',
    '.sh': 'sh', '.bash': 'sh', '.ps1': 'sh',
    '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'yaml',
  };
  return { kind: 'code', lang: langMap[ext] || 'text' };
}

export function toDisplayPath(filePath, workspacePaths = []) {
  const norm = String(filePath || '').replace(/\\/g, '/');
  for (const ws of workspacePaths || []) {
    const normWs = String(ws || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (normWs && norm.toLowerCase().startsWith(normWs.toLowerCase() + '/')) {
      return norm.slice(normWs.length + 1);
    }
  }
  const parts = norm.split('/').filter(Boolean);
  return parts.length > 3 ? parts.slice(-3).join('/') : norm;
}

// O(N log N) Prefix/Suffix Trim + Patience Unique-Line Anchor Diff
export function fastDiffLines(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (
    suf < a.length - pre &&
    suf < b.length - pre &&
    a[a.length - 1 - suf] === b[b.length - 1 - suf]
  ) suf++;

  const ops = [];
  for (let i = 0; i < pre; i++) {
    ops.push({ type: 'eq', oldNo: i + 1, newNo: i + 1, text: a[i] });
  }

  function diffRange(arrA, offA, arrB, offB) {
    let lp = 0;
    while (lp < arrA.length && lp < arrB.length && arrA[lp] === arrB[lp]) lp++;
    let ls = 0;
    while (
      ls < arrA.length - lp &&
      ls < arrB.length - lp &&
      arrA[arrA.length - 1 - ls] === arrB[arrB.length - 1 - ls]
    ) ls++;

    for (let i = 0; i < lp; i++) {
      ops.push({ type: 'eq', oldNo: offA + i + 1, newNo: offB + i + 1, text: arrA[i] });
    }

    const subA = arrA.slice(lp, arrA.length - ls);
    const subB = arrB.slice(lp, arrB.length - ls);
    const subOffA = offA + lp;
    const subOffB = offB + lp;

    if (subA.length === 0) {
      for (let j = 0; j < subB.length; j++) ops.push({ type: 'add', oldNo: null, newNo: subOffB + j + 1, text: subB[j] });
    } else if (subB.length === 0) {
      for (let i = 0; i < subA.length; i++) ops.push({ type: 'del', oldNo: subOffA + i + 1, newNo: null, text: subA[i] });
    } else if (subA.length * subB.length <= 40000) {
      const m = subA.length;
      const n = subB.length;
      const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          dp[i][j] = subA[i] === subB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (subA[i] === subB[j]) {
          ops.push({ type: 'eq', oldNo: subOffA + i + 1, newNo: subOffB + j + 1, text: subA[i] });
          i++;
          j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
          ops.push({ type: 'del', oldNo: subOffA + i + 1, newNo: null, text: subA[i] });
          i++;
        } else {
          ops.push({ type: 'add', oldNo: null, newNo: subOffB + j + 1, text: subB[j] });
          j++;
        }
      }
      while (i < m) { ops.push({ type: 'del', oldNo: subOffA + i + 1, newNo: null, text: subA[i] }); i++; }
      while (j < n) { ops.push({ type: 'add', oldNo: null, newNo: subOffB + j + 1, text: subB[j] }); j++; }
    } else {
      const cA = new Map();
      const cB = new Map();
      const idxB = new Map();
      subA.forEach((l) => cA.set(l, (cA.get(l) || 0) + 1));
      subB.forEach((l, j) => { cB.set(l, (cB.get(l) || 0) + 1); idxB.set(l, j); });

      const pairs = [];
      for (let i = 0; i < subA.length; i++) {
        const line = subA[i];
        if (cA.get(line) === 1 && cB.get(line) === 1) pairs.push([i, idxB.get(line)]);
      }

      if (pairs.length > 0) {
        const tails = [];
        const tailIdx = [];
        const prev = new Int32Array(pairs.length).fill(-1);
        for (let k = 0; k < pairs.length; k++) {
          const val = pairs[k][1];
          let lo = 0;
          let hi = tails.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (tails[mid] < val) lo = mid + 1;
            else hi = mid;
          }
          tails[lo] = val;
          tailIdx[lo] = k;
          if (lo > 0) prev[k] = tailIdx[lo - 1];
        }
        const anchors = [];
        let cur = tailIdx[tailIdx.length - 1];
        while (cur !== -1) { anchors.push(pairs[cur]); cur = prev[cur]; }
        anchors.reverse();

        let pA = 0;
        let pB = 0;
        for (const [ai, bj] of anchors) {
          if (ai > pA || bj > pB) diffRange(subA.slice(pA, ai), subOffA + pA, subB.slice(pB, bj), subOffB + pB);
          ops.push({ type: 'eq', oldNo: subOffA + ai + 1, newNo: subOffB + bj + 1, text: subA[ai] });
          pA = ai + 1;
          pB = bj + 1;
        }
        if (pA < subA.length || pB < subB.length) {
          diffRange(subA.slice(pA), subOffA + pA, subB.slice(pB), subOffB + pB);
        }
      } else {
        for (let i = 0; i < subA.length; i++) ops.push({ type: 'del', oldNo: subOffA + i + 1, newNo: null, text: subA[i] });
        for (let j = 0; j < subB.length; j++) ops.push({ type: 'add', oldNo: null, newNo: subOffB + j + 1, text: subB[j] });
      }
    }

    for (let i = 0; i < ls; i++) {
      const iA = arrA.length - ls + i;
      const iB = arrB.length - ls + i;
      ops.push({ type: 'eq', oldNo: offA + iA + 1, newNo: offB + iB + 1, text: arrA[iA] });
    }
  }

  diffRange(a.slice(pre, a.length - suf), pre, b.slice(pre, b.length - suf), pre);

  for (let i = 0; i < suf; i++) {
    const iA = a.length - suf + i;
    const iB = b.length - suf + i;
    ops.push({ type: 'eq', oldNo: iA + 1, newNo: iB + 1, text: a[iA] });
  }
  return ops;
}

/**
 * Performance-First Stage Director:
 * Prioritizes silky, bounded, crash-free theatrical playback over exhaustive raw diff fidelity.
 * Distills ANY edit (even 5000-line refactors or 200-line creations) into a tight, beautiful
 * focal slice (capped changed lines + capped line lengths + real surrounding context).
 */
function splitCleanLines(text) {
  if (!text) return [];
  const cleaned = String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lines = cleaned.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

export function buildTheatricalScene({
  absolutePath,
  workspacePaths = [],
  toolName = 'edit_file',
  beforeText = '',
  afterText = '',
  stepIdx = 0,
  conversationId = '',
}) {
  const rawBefore = splitCleanLines(beforeText);
  const rawAfter = splitCleanLines(afterText);

  if (rawBefore.length === rawAfter.length && rawBefore.every((l, i) => l === rawAfter[i])) {
    return null;
  }

  const ops = fastDiffLines(rawBefore, rawAfter);
  const { kind, lang } = detectFileKindAndLang(absolutePath);
  const displayPath = toDisplayPath(absolutePath, workspacePaths);

  // Group contiguous change blocks, then merge nearby blocks separated by <= 3 unchanged lines
  // into a single cohesive theatrical cluster (e.g., heading + blank line + bullets, or tight config edits).
  const rawBlocks = [];
  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx].type === 'eq') { idx++; continue; }
    const startOp = idx;
    let dels = 0;
    let adds = 0;
    let firstOld = null;
    let firstNew = null;
    while (idx < ops.length && ops[idx].type !== 'eq') {
      if (ops[idx].type === 'del') {
        dels++;
        if (firstOld === null) firstOld = ops[idx].oldNo;
      } else {
        adds++;
        if (firstNew === null) firstNew = ops[idx].newNo;
      }
      idx++;
    }
    rawBlocks.push({ startOp, endOp: idx - 1, dels, adds, firstOld, firstNew });
  }

  if (rawBlocks.length === 0) return null;

  const MERGE_GAP = 3;
  const clusters = [];
  for (const b of rawBlocks) {
    const prev = clusters[clusters.length - 1];
    if (prev && (b.startOp - prev.endOp - 1) <= MERGE_GAP && (prev.dels + b.dels) <= 7 && (prev.adds + b.adds) <= 8) {
      prev.endOp = b.endOp;
      prev.dels += b.dels;
      prev.adds += b.adds;
    } else {
      clusters.push({ ...b });
    }
  }

  // Choose primary focal cluster (prefer first substantive non-blank edit cluster)
  const primary = clusters.find((c) => {
    for (let k = c.startOp; k <= c.endOp; k++) {
      if (ops[k].type !== 'eq' && ops[k].text.trim().length > 0) return true;
    }
    return false;
  }) || clusters[0];

  // Performance-first budget: keep each theatrical cluster tight & smooth
  const MAX_DEL_PER_SCENE = 6;
  const MAX_ADD_PER_SCENE = 7;
  const CONTEXT_PAD = 24;

  const anchorBeforeIdx = primary.firstOld !== null
    ? primary.firstOld - 1
    : Math.max(0, (primary.firstNew ?? 1) - 1);

  const beforeSliceStart = Math.max(0, anchorBeforeIdx - CONTEXT_PAD);
  const baseLineOffset = beforeSliceStart;

  const beforeLines = [];
  const afterLines = [];

  for (let k = beforeSliceStart; k < anchorBeforeIdx && k < rawBefore.length; k++) {
    const capped = capLineDisplay(rawBefore[k]);
    beforeLines.push(capped);
    afterLines.push(capped);
  }

  let delKept = 0;
  let addKept = 0;
  let totalDel = 0;
  let totalAdd = 0;
  let lastBeforeIdxConsumed = anchorBeforeIdx - 1;

  // Pre-compute diff focus column for paired del/add lines so edits past col 88 aren't clipped away
  const focusColByOpIdx = new Map();
  let scan = primary.startOp;
  while (scan <= primary.endOp) {
    if (ops[scan].type === 'eq') { scan++; continue; }
    const blockDels = [];
    const blockAdds = [];
    while (scan <= primary.endOp && ops[scan].type !== 'eq') {
      if (ops[scan].type === 'del') blockDels.push(scan);
      else blockAdds.push(scan);
      scan++;
    }
    const pairs = Math.min(blockDels.length, blockAdds.length);
    for (let p = 0; p < pairs; p++) {
      const col = firstDiffGraphemeCol(ops[blockDels[p]].text, ops[blockAdds[p]].text);
      focusColByOpIdx.set(blockDels[p], col);
      focusColByOpIdx.set(blockAdds[p], col);
    }
  }

  for (let k = primary.startOp; k <= primary.endOp; k++) {
    const op = ops[k];
    const fCol = focusColByOpIdx.get(k) || 0;
    if (op.type === 'eq') {
      const capped = capLineDisplay(op.text);
      beforeLines.push(capped);
      afterLines.push(capped);
      lastBeforeIdxConsumed = Math.max(lastBeforeIdxConsumed, op.oldNo - 1);
    } else if (op.type === 'del') {
      totalDel++;
      lastBeforeIdxConsumed = Math.max(lastBeforeIdxConsumed, op.oldNo - 1);
      if (delKept < MAX_DEL_PER_SCENE) {
        beforeLines.push(capLineDisplay(op.text, 88, fCol));
        delKept++;
      }
    } else if (op.type === 'add') {
      totalAdd++;
      if (addKept < MAX_ADD_PER_SCENE) {
        afterLines.push(capLineDisplay(op.text, 88, fCol));
        addKept++;
      }
    }
  }

  const afterContextStart = lastBeforeIdxConsumed + 1;
  for (let k = afterContextStart; k < Math.min(rawBefore.length, afterContextStart + CONTEXT_PAD); k++) {
    const capped = capLineDisplay(rawBefore[k]);
    beforeLines.push(capped);
    afterLines.push(capped);
  }

  // Guard against zero-visible-diff "air performances" after display capping
  if (beforeLines.length === afterLines.length && beforeLines.every((l, i) => l === afterLines[i])) {
    return null;
  }

  let fullAdded = 0;
  let fullRemoved = 0;
  for (const b of rawBlocks) {
    fullAdded += b.adds;
    fullRemoved += b.dels;
  }

  const wasDistilled = (clusters.length > 1) || (totalDel > delKept) || (totalAdd > addKept);
  const focusLineNo = baseLineOffset + Math.max(1, anchorBeforeIdx - beforeSliceStart + 1);
  const actionLabel = rawBefore.length === 0
    ? '新建文件'
    : rawAfter.length === 0
      ? '清空文件'
      : toolName === 'write_file' || toolName === 'write_to_file'
        ? '写入更新'
        : '局部改写';

  const summary = wasDistilled
    ? `${actionLabel} · 聚焦 L${focusLineNo} 附近代表性片段（共 +${fullAdded} -${fullRemoved}）`
    : `${actionLabel} · L${focusLineNo}（+${fullAdded} -${fullRemoved}）`;

  return {
    id: `sc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: Date.now(),
    conversationId: String(conversationId || ''),
    stepIdx: Number(stepIdx || 0),
    tool: String(toolName || 'edit_file'),
    file: displayPath,
    absolutePath: String(absolutePath || ''),
    kind,
    lang,
    baseLineOffset, // 0-based real line offset of index 0 in beforeLines/afterLines
    summary,
    stats: { added: fullAdded, removed: fullRemoved, distilled: wasDistilled },
    beforeLines,
    afterLines,
  };
}
