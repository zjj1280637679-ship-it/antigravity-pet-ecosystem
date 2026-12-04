(() => {
  const POLL_ACTIVE_MS = 350;
  const POLL_IDLE_MS = 750;
  const POLL_HIDDEN_MS = 3000;
  const MAX_PENDING_QUEUE = 12;
  const CLIENT_STALE_FALLBACK_MS = 20000;
  const TARGET_ROW_H = 32;

  const PACE = {
    slideMs: 980,
    sameFileSlideMs: 680,
    stageGapMs: 1450,
    sameFileGapMs: 1000,
    newFileGapMs: 240,
    delCharMs: 30,
    genCharMs: 46,
    maxDelLineMs: 1450,
    maxGenLineMs: 2150,
    panReturnHoldMs: 420,
    turnBeatMs: 240,
    nextMs: 700,
  };

  const GRAPHEME_SEG = typeof Intl !== 'undefined' && Intl.Segmenter
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

  function splitGraphemes(str) {
    if (!str) return [];
    if (GRAPHEME_SEG) return Array.from(GRAPHEME_SEG.segment(str), (s) => s.segment);
    return Array.from(str);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const CODE_LANGS = new Set([
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'py', 'go', 'rs', 'java', 'cs', 'c', 'cpp', 'sh', 'yaml', 'yml',
    'html', 'css',
  ]);
  const KW_SET = new Set([
    'export', 'import', 'from', 'interface', 'type', 'class', 'private', 'readonly', 'public', 'protected',
    'const', 'let', 'var', 'async', 'function', 'def', 'await', 'if', 'else', 'elif', 'for', 'while', 'do',
    'switch', 'case', 'break', 'continue', 'return', 'throw', 'raise', 'new', 'null', 'None', 'undefined',
    'true', 'True', 'false', 'False', 'try', 'catch', 'except', 'finally', 'void', 'struct', 'fn', 'pub', 'use',
    'extends', 'implements', 'typeof', 'instanceof', 'in', 'of', 'as', 'default', 'static', 'yield', 'with',
    'lambda', 'pass', 'and', 'or', 'not', 'is', 'self', 'this', 'super',
  ]);
  const TYPE_SET = new Set([
    'Promise', 'string', 'number', 'boolean', 'any', 'unknown', 'never', 'Error', 'Map', 'Set', 'Date',
    'Math', 'JSON', 'Array', 'Object', 'RegExp', 'Record', 'Partial', 'Required', 'Readonly', 'console',
    'process', 'fs', 'path', 'URL', 'Response', 'Request',
  ]);

  function highlightHtml(line) {
    const re = /(<!--.*?-->|<!--.*$|<\/?[A-Za-z][A-Za-z0-9:-]*|\/?>|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|\b[A-Za-z_:][A-Za-z0-9_.:-]*(?=\s*=))/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) out += escapeHtml(line.slice(last, m.index));
      const tok = m[0];
      const esc = escapeHtml(tok);
      if (tok.startsWith('<!--')) out += `<span class="tok-comment">${esc}</span>`;
      else if (tok[0] === '<' || tok === '>' || tok === '/>') out += `<span class="tok-tag">${esc}</span>`;
      else if (tok[0] === '"' || tok[0] === "'") out += `<span class="tok-string">${esc}</span>`;
      else out += `<span class="tok-attr">${esc}</span>`;
      last = re.lastIndex;
    }
    if (last < line.length) out += escapeHtml(line.slice(last));
    return out || '&nbsp;';
  }

  function highlightCss(line) {
    const re = /(\/\*.*?\*\/|\/\*.*$|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|#[0-9A-Fa-f]{3,8}\b|--[A-Za-z0-9_-]+|\b-?\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|ms|s|deg|fr)?\b|[.#@][A-Za-z_-][A-Za-z0-9_-]*|[A-Za-z-]+(?=\s*:))/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) out += escapeHtml(line.slice(last, m.index));
      const tok = m[0];
      const esc = escapeHtml(tok);
      if (tok.startsWith('/*')) out += `<span class="tok-comment">${esc}</span>`;
      else if (tok[0] === '"' || tok[0] === "'") out += `<span class="tok-string">${esc}</span>`;
      else if (tok[0] === '#' && /^#[0-9A-Fa-f]{3,8}$/.test(tok)) out += `<span class="tok-color">${esc}</span>`;
      else if (tok.startsWith('--')) out += `<span class="tok-attr">${esc}</span>`;
      else if (tok[0] === '.' || tok[0] === '#' || tok[0] === '@') out += `<span class="tok-tag">${esc}</span>`;
      else if (/^-?\d/.test(tok)) out += `<span class="tok-number">${esc}</span>`;
      else out += `<span class="tok-prop">${esc}</span>`;
      last = re.lastIndex;
    }
    if (last < line.length) out += escapeHtml(line.slice(last));
    return out || '&nbsp;';
  }

  // Single-pass tokenizer over raw text so regexes never touch generated HTML
  function highlightCode(line, lang) {
    if (!line) return '&nbsp;';
    if (!CODE_LANGS.has(lang)) return escapeHtml(line);
    if (lang === 'html') return highlightHtml(line);
    if (lang === 'css') return highlightCss(line);

    const allowHashComment = lang === 'py' || lang === 'sh' || lang === 'yaml' || lang === 'yml';
    const re = allowHashComment
      ? /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|`(?:\\.|[^`\\])*(?:`|$)|\b\d+(?:_\d+)*(?:\.\d+(?:_\d+)*)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g
      : /(\/\/.*$|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|`(?:\\.|[^`\\])*(?:`|$)|\b\d+(?:_\d+)*(?:\.\d+(?:_\d+)*)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) out += escapeHtml(line.slice(last, m.index));
      const tok = m[0];
      const esc = escapeHtml(tok);
      if (tok.startsWith('//') || (allowHashComment && tok.startsWith('#'))) {
        out += `<span class="tok-comment">${esc}</span>`;
      } else if (tok[0] === '"' || tok[0] === "'" || tok[0] === '`') {
        out += `<span class="tok-string">${esc}</span>`;
      } else if (tok[0] >= '0' && tok[0] <= '9') {
        out += `<span class="tok-number">${esc}</span>`;
      } else if (KW_SET.has(tok)) {
        out += `<span class="tok-kw">${esc}</span>`;
      } else if (TYPE_SET.has(tok)) {
        out += `<span class="tok-type">${esc}</span>`;
      } else {
        out += esc;
      }
      last = re.lastIndex;
    }
    if (last < line.length) out += escapeHtml(line.slice(last));
    return out || '&nbsp;';
  }

  function renderInlineMd(text) {
    let s = escapeHtml(text);
    s = s.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/· 进行中/g, '<span class="md-badge-active">· 进行中</span>');
    s = s.replace(/· 失败/g, '<span class="md-badge-err">· 失败</span>');
    return s;
  }

  function formatRowInner(text, kind, lang, caretCls, visualDedent = 0) {
    const caret = caretCls ? `<span class="typing-caret ${caretCls}"></span>` : '';
    if (kind === 'terminal') {
      if (!text.length) return caret || '&nbsp;';
      if (text.startsWith('$ ')) {
        return `<span class="term-prompt">$</span><span class="term-cmd">${escapeHtml(text.slice(2))}</span>${caret}`;
      }
      if (text.startsWith('✓ ')) {
        return `<span class="term-ok">${escapeHtml(text)}</span>${caret}`;
      }
      if (text.startsWith('✗ ')) {
        return `<span class="term-err">${escapeHtml(text)}</span>${caret}`;
      }
      if (text.startsWith('⏳ ')) {
        return `<span class="term-run">${escapeHtml(text)}</span>${caret}`;
      }
      return `<span class="term-out">${escapeHtml(text)}</span>${caret}`;
    }
    if (kind === 'card' || kind === 'media') {
      if (!text.length) return caret || '&nbsp;';
      const sepIdx = text.indexOf(' · ');
      if (sepIdx > 0 && sepIdx <= 12) {
        return `<span class="card-key">${escapeHtml(text.slice(0, sepIdx))}</span><span style="color:var(--lc-muted);margin:0 5px">·</span><span>${renderInlineMd(text.slice(sepIdx + 3))}</span>${caret}`;
      }
      return `<span>${renderInlineMd(text)}</span>${caret}`;
    }
    if (kind === 'doc') {
      const trimmed = text.trimStart();
      if (!text.length) return caret || '&nbsp;';
      if (trimmed.startsWith('```')) {
        return `<span class="md-fence">${escapeHtml(text)}</span>${caret}`;
      }
      const hMatch = trimmed.match(/^(#{1,3})\s+(.*)$/);
      if (hMatch) {
        return `<span style="font-weight:600;color:var(--lc-fg)">${renderInlineMd(hMatch[2])}</span>${caret}`;
      }
      if (trimmed.startsWith('> ')) {
        return `<span class="md-quote-bar">▎</span><span style="color:var(--lc-muted)">${renderInlineMd(trimmed.slice(2))}</span>${caret}`;
      }
      const chkMatch = trimmed.match(/^[-*]\s+\[([ xX])\]\s+(.*)$/);
      if (chkMatch) {
        const done = chkMatch[1].toLowerCase() === 'x';
        const icon = done
          ? '<span class="md-check-done">✓</span>'
          : '<span class="md-check-todo">○</span>';
        return `${icon}<span>${renderInlineMd(chkMatch[2])}</span>${caret}`;
      }
      if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
        return `<span style="color:var(--lc-muted);margin-right:6px">•</span><span>${renderInlineMd(trimmed.slice(2))}</span>${caret}`;
      }
      if (trimmed.startsWith('|') && trimmed.includes('|')) {
        const parts = text.split('|').map((seg) => renderInlineMd(seg.trim()));
        const html = parts.join('<span class="md-pipe">│</span>');
        return `<span>${html}</span>${caret}`;
      }
      return `<span>${renderInlineMd(text)}</span>${caret}`;
    }

    // Visual-only shared indent folding for narrow panes (never mutates source text truth)
    let displayLine = text;
    let dedentBadge = '';
    if (visualDedent > 0 && text.length > 0) {
      let lead = 0;
      while (lead < text.length && text[lead] === ' ') lead++;
      if (lead >= visualDedent) {
        displayLine = text.slice(visualDedent);
        dedentBadge = '<span class="dedent-guide">›</span>';
      }
    }
    const rendered = displayLine.length ? highlightCode(displayLine, lang) : '';
    return dedentBadge + rendered + caret || '&nbsp;';
  }

  // O(N log N) Prefix/Suffix Trim + Patience Unique-Line Anchor Diff
  function fastDiffLines(a, b) {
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
        for (let i = 0; i < subA.length; i++) ops.push({ type: 'del', oldNo: subOffA + i + 1, newNo: null, text: subA[i] });
        for (let j = 0; j < subB.length; j++) ops.push({ type: 'add', oldNo: null, newNo: subOffB + j + 1, text: subB[j] });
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

  function smartCommonPrefixGraphemes(oldG, newG) {
    let i = 0;
    const minLen = Math.min(oldG.length, newG.length);
    while (i < minLen && oldG[i] === newG[i]) i++;
    const nonSpace = oldG.slice(0, i).join('').trim().length;
    if (nonSpace >= 2) return i;
    let spA = 0;
    let spB = 0;
    while (spA < oldG.length && oldG[spA] === ' ') spA++;
    while (spB < newG.length && newG[spB] === ' ') spB++;
    return Math.min(spA, spB);
  }

  function planChangeBlockSteps(dels, adds) {
    const D = dels.length;
    const A = adds.length;
    const score = (di, aj) => {
      const og = splitGraphemes(dels[di].op.text);
      const ng = splitGraphemes(adds[aj].op.text);
      const p = smartCommonPrefixGraphemes(og, ng);
      const ns = og.slice(0, p).join('').trim().length;
      return ns >= 3 ? p + 10 : 1;
    };
    const dp = Array.from({ length: D + 1 }, () => new Int32Array(A + 1));
    const choice = Array.from({ length: D + 1 }, () => new Uint8Array(A + 1));

    for (let i = D - 1; i >= 0; i--) {
      for (let j = A - 1; j >= 0; j--) {
        const pv = score(i, j) + dp[i + 1][j + 1];
        const sd = dp[i + 1][j];
        const sa = dp[i][j + 1];
        if (pv >= sd && pv >= sa) { dp[i][j] = pv; choice[i][j] = 1; }
        else if (sd >= sa) { dp[i][j] = sd; choice[i][j] = 2; }
        else { dp[i][j] = sa; choice[i][j] = 3; }
      }
    }

    const steps = [];
    let i = 0;
    let j = 0;
    while (i < D && j < A) {
      if (choice[i][j] === 1) { steps.push({ kind: 'rewrite', delItem: dels[i], addItem: adds[j] }); i++; j++; }
      else if (choice[i][j] === 2) { steps.push({ kind: 'delete', delItem: dels[i] }); i++; }
      else { steps.push({ kind: 'insert', addItem: adds[j], beforeDel: dels[i] }); j++; }
    }
    while (i < D) steps.push({ kind: 'delete', delItem: dels[i++] });
    while (j < A) steps.push({ kind: 'insert', addItem: adds[j++], beforeDel: null });
    return steps;
  }

  // ---------- DOM ----------
  const viewport = document.getElementById('apertureViewport');
  const track = document.getElementById('apertureTrack');
  const floatingFile = document.getElementById('floatingFile');
  const floatingDot = document.getElementById('floatingDot');
  const floatingSource = document.getElementById('floatingSource');
  const floatingName = document.getElementById('floatingName');
  const workerPillBar = document.getElementById('workerPillBar');
  const extControls = document.getElementById('extControls');
  const extStageRoot = document.getElementById('extStageRoot');
  const canvasBottomBar = document.getElementById('canvasBottomBar');
  const extDockRoot = document.getElementById('extDockRoot');
  const dockStatusLine = document.getElementById('dockStatusLine');
  const dockStatusDot = document.getElementById('dockStatusDot');
  const dockStatusText = document.getElementById('dockStatusText');
  const returnLiveBtn = document.getElementById('returnLiveBtn');
  const dockCollapseBtn = document.getElementById('dockCollapseBtn');
  const settingsMenuWrap = document.getElementById('settingsMenuWrap');
  const settingsBtn = document.getElementById('settingsBtn');
  const settingsPopover = document.getElementById('settingsPopover');
  const flow = window.LiveCanvasFlow || null;

  // ---------- Unified Settings Registry (Zero-Coupling Generic Settings Popover) ----------
  const TOGGLE_STORAGE_PREFIX = 'live-canvas:toggle:';
  const ICON_SETTINGS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>';

  const settingsSections = new Map([
    ['appearance', { id: 'appearance', title: '外观主题', order: 10 }],
    ['thought', { id: 'thought', title: '思考显示', order: 20 }],
    ['display', { id: 'display', title: '显示规则', order: 30 }],
  ]);
  const displayToggles = new Map();
  const displayChoices = new Map();

  function readStoredToggle(id, fallback) {
    try {
      const raw = window.localStorage.getItem(TOGGLE_STORAGE_PREFIX + id);
      if (raw === '1') return true;
      if (raw === '0') return false;
    } catch {
      // ignore sandboxed storage errors
    }
    return Boolean(fallback);
  }

  function writeStoredToggle(id, val) {
    try {
      window.localStorage.setItem(TOGGLE_STORAGE_PREFIX + id, val ? '1' : '0');
    } catch {
      // ignore
    }
  }

  function registerSettingsSection(spec) {
    if (!spec || typeof spec.id !== 'string' || !spec.id) return;
    settingsSections.set(spec.id, {
      id: spec.id,
      title: String(spec.title || spec.id),
      order: Number.isFinite(spec.order) ? spec.order : 50,
    });
    renderSettingsPopover();
  }

  function closeSettingsPopover() {
    if (!settingsPopover || !settingsBtn) return;
    settingsPopover.classList.remove('is-open');
    settingsBtn.classList.remove('is-open');
  }

  function renderSettingsPopover() {
    if (!settingsPopover || !settingsBtn) return;
    settingsPopover.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'settings-pop-head';
    head.textContent = '设置';
    settingsPopover.appendChild(head);

    const sections = [...settingsSections.values()].sort((a, b) => a.order - b.order);
    const knownIds = new Set(sections.map((s) => s.id));
    for (const item of [...displayChoices.values(), ...displayToggles.values()]) {
      if (!knownIds.has(item.group)) {
        knownIds.add(item.group);
        sections.push({ id: item.group, title: item.group, order: 90 });
      }
    }

    for (const sec of sections) {
      const choices = [...displayChoices.values()].filter((c) => c.group === sec.id);
      const toggles = [...displayToggles.values()].filter((t) => t.group === sec.id);
      if (choices.length === 0 && toggles.length === 0) continue;

      const secEl = document.createElement('div');
      secEl.className = 'settings-section';
      secEl.dataset.section = sec.id;

      const titleEl = document.createElement('div');
      titleEl.className = 'settings-section-title';
      titleEl.textContent = sec.title;
      secEl.appendChild(titleEl);

      for (const ch of choices) {
        const block = document.createElement('div');
        block.className = 'settings-choice-block';
        block.dataset.choiceId = ch.id;

        if (ch.label) {
          const chHead = document.createElement('div');
          chHead.className = 'settings-choice-head';
          chHead.innerHTML = `<span class="settings-item-title">${escapeHtml(ch.label)}</span>`;
          block.appendChild(chHead);
        }

        const bar = document.createElement('div');
        bar.className = 'settings-choice-bar';
        bar.style.setProperty('--choice-cols', String(Math.max(1, ch.options.length)));
        let activeOpt = null;
        for (const opt of ch.options) {
          const isActive = ch.value === opt.value;
          if (isActive) activeOpt = opt;
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `settings-choice-btn ${isActive ? 'is-active' : ''}`;
          b.dataset.value = opt.value;
          b.textContent = opt.label;
          b.title = opt.title || opt.label;
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            setDisplayChoice(ch.id, opt.value, true);
          });
          bar.appendChild(b);
        }
        block.appendChild(bar);

        const hintText = activeOpt?.title || ch.description || '';
        if (hintText) {
          const hint = document.createElement('div');
          hint.className = 'settings-choice-hint';
          hint.textContent = hintText;
          block.appendChild(hint);
        }
        secEl.appendChild(block);
      }

      for (const item of toggles) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `settings-toggle-item ${item.value ? 'is-on' : ''}`;
        btn.dataset.toggleId = item.id;
        btn.setAttribute('role', 'switch');
        btn.setAttribute('aria-checked', item.value ? 'true' : 'false');
        btn.innerHTML =
          `<span class="settings-item-text">` +
            `<span class="settings-item-title">${escapeHtml(item.label)}</span>` +
            (item.description ? `<span class="settings-item-desc">${escapeHtml(item.description)}</span>` : '') +
          `</span>` +
          `<span class="settings-switch" aria-hidden="true"></span>`;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          setDisplayToggle(item.id, !item.value, true);
        });
        secEl.appendChild(btn);
      }

      if (sec.id === 'relay' && Array.isArray(state?.relay?.candidates) && state.relay.candidates.length > 0) {
        const pinBlock = document.createElement('div');
        pinBlock.className = 'relay-pin-block';
        const pinHead = document.createElement('div');
        pinHead.className = 'settings-choice-head';
        const isPinned = state.relayConfig?.mode === 'pinned' && state.relayConfig?.pinnedConvId;
        pinHead.innerHTML = `<span class="settings-item-title">${isPinned ? '已锁定子代理（再点取消）' : '活跃子代理（点击临时锁定）'}</span>`;
        pinBlock.appendChild(pinHead);

        const pinList = document.createElement('div');
        pinList.className = 'relay-pin-list';
        for (const cand of state.relay.candidates.slice(0, 8)) {
          const activePin = isPinned && state.relayConfig.pinnedConvId === cand.convId;
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = `relay-pin-chip ${cand.active ? 'is-live' : ''} ${activePin ? 'is-pinned' : ''}`;
          const dot = document.createElement('span');
          dot.className = 'relay-pin-dot';
          const lbl = document.createElement('span');
          lbl.textContent = cand.label || cand.convId.slice(0, 8);
          chip.appendChild(dot);
          chip.appendChild(lbl);
          chip.title = activePin ? '点击取消锁定，恢复自动接力' : `点击临时锁定 ${cand.label}`;
          chip.addEventListener('click', (e) => {
            e.stopPropagation();
            if (activePin) {
              updateRelayConfig({ mode: 'auto_when_idle', pinnedConvId: '' });
            } else {
              updateRelayConfig({ mode: 'pinned', pinnedConvId: cand.convId });
            }
          });
          pinList.appendChild(chip);
        }
        pinBlock.appendChild(pinList);
        secEl.appendChild(pinBlock);
      }

      settingsPopover.appendChild(secEl);
    }
  }

  function getDisplayToggle(id) {
    const item = displayToggles.get(id);
    return item ? item.value : undefined;
  }

  function setDisplayToggle(id, nextVal, notify = true) {
    const item = displayToggles.get(id);
    if (!item) return false;
    const boolVal = Boolean(nextVal);
    item.value = boolVal;
    if (item.persistLocal) writeStoredToggle(id, boolVal);
    renderSettingsPopover();
    if (notify) {
      try {
        item.onChange?.(boolVal);
      } catch {
        // fault-isolate toggle callback
      }
      if (extHost) extHost.emit('display:toggle', { id, value: boolVal });
    }
    return boolVal;
  }

  function registerDisplayToggle(spec) {
    if (!spec || typeof spec.id !== 'string' || !spec.id) return null;
    const id = spec.id;
    const persistLocal = spec.persistLocal !== false;
    const item = {
      id,
      group: String(spec.group || 'thought'),
      label: String(spec.label || id),
      description: String(spec.description || ''),
      persistLocal,
      value: persistLocal ? readStoredToggle(id, spec.defaultValue !== false) : Boolean(spec.defaultValue !== false),
      onChange: typeof spec.onChange === 'function' ? spec.onChange : null,
    };
    displayToggles.set(id, item);
    renderSettingsPopover();
    return {
      get: () => item.value,
      set: (v, opts = null) => setDisplayToggle(id, v, opts?.silent ? false : true),
      unregister: () => {
        displayToggles.delete(id);
        renderSettingsPopover();
      },
    };
  }

  function setDisplayChoice(id, nextVal, notify = true) {
    const item = displayChoices.get(id);
    if (!item) return null;
    const strVal = String(nextVal);
    if (!item.options.some((o) => o.value === strVal)) return item.value;
    item.value = strVal;
    renderSettingsPopover();
    if (notify) {
      try {
        item.onChange?.(strVal);
      } catch {
        // fault-isolate choice callback
      }
      if (extHost) extHost.emit('display:choice', { id, value: strVal });
    }
    return strVal;
  }

  function registerDisplayChoice(spec) {
    if (!spec || typeof spec.id !== 'string' || !spec.id || !Array.isArray(spec.options) || spec.options.length === 0) {
      return null;
    }
    const id = spec.id;
    const options = spec.options.map((o) => ({
      value: String(o.value ?? o.id ?? ''),
      label: String(o.label ?? o.value ?? ''),
      title: String(o.title ?? ''),
    })).filter((o) => o.value);
    if (options.length === 0) return null;
    const initial = options.some((o) => o.value === String(spec.value || '')) ? String(spec.value) : options[0].value;
    const item = {
      id,
      group: String(spec.group || 'display'),
      label: String(spec.label || ''),
      description: String(spec.description || ''),
      options,
      value: initial,
      onChange: typeof spec.onChange === 'function' ? spec.onChange : null,
    };
    displayChoices.set(id, item);
    renderSettingsPopover();
    return {
      get: () => item.value,
      set: (v, opts = null) => setDisplayChoice(id, v, opts?.silent ? false : true),
      unregister: () => {
        displayChoices.delete(id);
        renderSettingsPopover();
      },
    };
  }

  if (settingsBtn && settingsPopover) {
    settingsBtn.innerHTML = ICON_SETTINGS;
    settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !settingsPopover.classList.contains('is-open');
      if (willOpen) {
        renderSettingsPopover();
        if (extHost) extHost.emit('ui:popover-open', { source: 'settings' });
      }
      settingsPopover.classList.toggle('is-open', willOpen);
      settingsBtn.classList.toggle('is-open', willOpen);
    });
    document.addEventListener('click', (e) => {
      if (settingsMenuWrap && !settingsMenuWrap.contains(e.target)) {
        closeSettingsPopover();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeSettingsPopover();
    });
  }

  // ---------- Day / Night Theme (Consolidated into Unified Settings) ----------
  const THEME_STORAGE_KEY = 'live-canvas-theme';
  let themeChoiceHandle = null;

  function detectHostTheme() {
    if (document.documentElement.classList.contains('light')) return 'light';
    if (document.documentElement.classList.contains('dark')) return 'dark';
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--lc-bg').trim()
      || getComputedStyle(document.body).backgroundColor;
    const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
    if (m) {
      const luma = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
      return luma >= 140 ? 'light' : 'dark';
    }
    if (bg.startsWith('#') && bg.length >= 7) {
      const r = parseInt(bg.slice(1, 3), 16);
      const g = parseInt(bg.slice(3, 5), 16);
      const b = parseInt(bg.slice(5, 7), 16);
      return (0.299 * r + 0.587 * g + 0.114 * b) >= 140 ? 'light' : 'dark';
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  let activeTheme = null;
  function applyCanvasTheme(theme, persist = false) {
    const next = theme === 'light' ? 'light' : 'dark';
    activeTheme = next;
    document.documentElement.setAttribute('data-lc-theme', next);
    themeChoiceHandle?.set?.(next, { silent: true });
    if (persist) {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // ignore sandboxed storage errors
      }
    }
    if (extHost) extHost.emit('theme:change', { theme: next });
  }

  function initCanvasTheme() {
    let saved = null;
    try {
      const v = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (v === 'light' || v === 'dark') saved = v;
    } catch {
      saved = null;
    }
    const initVal = saved || detectHostTheme();
    themeChoiceHandle = registerDisplayChoice({
      id: 'canvas-theme',
      group: 'appearance',
      label: '',
      options: [
        { value: 'dark', label: '☾ 深色模式', title: '深色护眼画布背景' },
        { value: 'light', label: '☀ 浅色模式', title: '浅色明亮画布背景' },
      ],
      value: initVal,
      onChange: (val) => applyCanvasTheme(val, true),
    });
    applyCanvasTheme(initVal, false);
  }
  let extHost = null;
  initCanvasTheme();

  // ---------- Generic Plugin-of-a-Plugin Extension Host (Zero Pet/FX Coupling) ----------
  function createExtensionHost() {
    const listeners = new Map();
    const mounted = new Map();
    const sharedStore = new Map();

    function on(event, handler) {
      if (typeof handler !== 'function') return () => {};
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(handler);
      return () => {
        const set = listeners.get(event);
        if (set) set.delete(handler);
      };
    }

    function off(event, handler) {
      const set = listeners.get(event);
      if (set) set.delete(handler);
    }

    function emit(event, payload) {
      const set = listeners.get(event);
      if (!set || set.size === 0) return [];
      const results = [];
      for (const fn of [...set]) {
        try {
          results.push(fn(payload));
        } catch {
          // Fault-isolate sub-plugins so parent stage never breaks
        }
      }
      return results;
    }

    function emitAnticipation(event, payload) {
      const results = emit(event, payload);
      let maxMs = 0;
      for (const r of results) {
        if (typeof r === 'number' && Number.isFinite(r) && r > maxMs) {
          maxMs = r;
        }
      }
      return Math.min(260, Math.max(0, Math.round(maxMs)));
    }

    function measureSlot(slot) {
      if (!slot || !slot.el) return null;
      const vr = viewport.getBoundingClientRect();
      if (!vr.width || !vr.height) return null;
      const sr = slot.el.getBoundingClientRect();
      const tr = slot.textEl ? slot.textEl.getBoundingClientRect() : sr;
      const rowTop = sr.top - vr.top;
      const rowY = rowTop + sr.height * 0.5;
      const caret = slot.innerSpan ? slot.innerSpan.querySelector('.typing-caret') : null;
      let x;
      let y = rowY;
      if (caret) {
        const cr = caret.getBoundingClientRect();
        x = cr.left - vr.left + cr.width * 0.5;
        y = cr.top - vr.top + cr.height * 0.5;
      } else if (slot.innerSpan) {
        const ir = slot.innerSpan.getBoundingClientRect();
        x = Math.min(tr.right - vr.left - 14, Math.max(tr.left - vr.left + 6, ir.right - vr.left));
      } else {
        x = tr.left - vr.left + 12;
      }
      return {
        x: Math.max(52, Math.min(vr.width - 10, x)),
        y: Math.max(10, Math.min(vr.height - 10, y)),
        rowTop,
        rowHeight: sr.height || state.exactRowH,
        rowY: Math.max(10, Math.min(vr.height - 10, rowY)),
        rowLeft: Math.max(50, tr.left - vr.left),
        rowRight: Math.min(vr.width - 10, tr.right - vr.left),
        hasCaret: Boolean(caret),
        text: typeof slot.text === 'string' ? slot.text : '',
      };
    }

    function getAssetUrl(extId, relFile) {
      const qs = new URLSearchParams({ id: extId, file: relFile });
      const tok = pageParams.get('token');
      if (tok) qs.set('token', tok);
      return `/api/ext-asset?${qs.toString()}`;
    }

    function loadStyle(href) {
      return new Promise((resolve) => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.onload = () => resolve(true);
        link.onerror = () => resolve(false);
        document.head.appendChild(link);
      });
    }

    function loadScript(src) {
      return new Promise((resolve) => {
        const sc = document.createElement('script');
        sc.src = src;
        sc.async = false;
        sc.onload = () => resolve(true);
        sc.onerror = () => resolve(false);
        document.head.appendChild(sc);
      });
    }

    function getCustomBundleAssetUrl(slug, relFile) {
      const qs = new URLSearchParams({ slug: String(slug || ''), file: String(relFile || '') });
      const tok = pageParams.get('token');
      if (tok) qs.set('token', tok);
      return `/api/custom-bundle-asset?${qs.toString()}`;
    }

    async function listCustomBundles() {
      try {
        const data = await fetchJson('/api/custom-bundles');
        return Array.isArray(data?.bundles) ? data.bundles : [];
      } catch {
        return [];
      }
    }

    async function getExtPrefs(extId) {
      if (!extId) return null;
      try {
        const qs = new URLSearchParams({ id: String(extId) });
        return await fetchJson(`/api/ext-prefs?${qs.toString()}`);
      } catch {
        return null;
      }
    }

    async function setExtPrefs(extId, patch, opts = null) {
      if (!extId || !patch || typeof patch !== 'object') return null;
      const qs = new URLSearchParams({ id: String(extId) });
      const payload = { id: String(extId), patch, replace: Boolean(opts?.replace) };
      try {
        return await postJson(`/api/ext-prefs?${qs.toString()}`, payload);
      } catch {
        // Fallback for sidecar bridges that only forward GET query params
        try {
          const gq = new URLSearchParams({
            id: String(extId),
            action: 'set',
            patch: JSON.stringify(patch),
          });
          if (opts?.replace) gq.set('replace', '1');
          return await fetchJson(`/api/ext-prefs?${gq.toString()}`);
        } catch {
          return null;
        }
      }
    }

    const publicApi = {
      version: '1.3.0',
      on,
      off,
      getTheme: () => activeTheme || 'dark',
      getViewport: () => ({
        el: viewport,
        width: viewport.clientWidth || 420,
        height: viewport.clientHeight || 560,
        rowHeight: state.exactRowH,
      }),
      getOverlayRoot: () => extStageRoot,
      getDockRoot: () => extDockRoot,
      getDockBar: () => canvasBottomBar,
      setDockActive: (active) => {
        if (!canvasBottomBar) return;
        canvasBottomBar.classList.toggle('is-dock-empty', !active);
      },
      setDockStatus: (payload = {}) => {
        if (!dockStatusText || !canvasBottomBar) return;
        const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
        const visible = payload?.visible !== false && Boolean(text);
        dockStatusText.textContent = visible ? text : '';
        if (dockStatusLine) dockStatusLine.title = visible ? text : '';
        if (dockStatusDot) {
          dockStatusDot.classList.toggle('hidden', !visible);
          const phaseColorMap = {
            error: 'var(--lc-error)',
            running: 'var(--lc-warning)',
            done: 'var(--lc-success)',
            celebrate: 'var(--lc-success)',
            reading: 'var(--lc-info)',
            searching: 'var(--lc-info)',
            delegating: 'var(--lc-gem-pink)',
            thinking: 'var(--lc-gem-violet)',
          };
          dockStatusDot.style.background = phaseColorMap[payload?.phase] || 'var(--lc-primary)';
        }
        canvasBottomBar.classList.toggle('has-status', visible);
      },
      getLayoutInfo: () => ({
        width: window.innerWidth || viewport.clientWidth || 420,
        height: window.innerHeight || viewport.clientHeight || 560,
        viewportWidth: viewport.clientWidth || 420,
        viewportHeight: viewport.clientHeight || 560,
        dockWidth: extDockRoot?.clientWidth || 88,
        dockHeight: canvasBottomBar?.clientHeight || 58,
        dockCollapsed: Boolean(state?.dockCollapsed),
      }),
      getControlsRoot: () => extControls,
      measureSlot,
      getAssetUrl,
      getCustomBundleAssetUrl,
      listCustomBundles,
      getExtPrefs,
      setExtPrefs,
      registerSettingsSection,
      registerDisplayToggle,
      registerDisplayChoice,
      getDisplayToggle,
      notifyPopoverOpen: (source) => {
        if (source !== 'settings') closeSettingsPopover();
        emit('ui:popover-open', { source: String(source || '') });
      },
      getStore: (k) => sharedStore.get(k),
      setStore: (k, v) => { sharedStore.set(k, v); return v; },
      registerExtension(ext) {
        if (!ext || typeof ext.id !== 'string' || typeof ext.mount !== 'function') return false;
        if (mounted.has(ext.id)) {
          try { mounted.get(ext.id)?.unmount?.(); } catch {}
          mounted.delete(ext.id);
        }
        try {
          const cleanup = ext.mount(publicApi);
          mounted.set(ext.id, {
            id: ext.id,
            unmount: typeof cleanup === 'function' ? cleanup : (typeof ext.unmount === 'function' ? ext.unmount : null),
          });
          return true;
        } catch (err) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[LiveCanvas] extension mount failed:', ext.id, err);
          }
          return false;
        }
      },
    };

    let loadedOnce = false;
    let loadingPromise = null;

    async function loadDiscoveredExtensions() {
      if (loadedOnce) return true;
      if (loadingPromise) return loadingPromise;
      loadingPromise = (async () => {
        try {
          const data = await fetchJson('/api/extensions');
          const list = Array.isArray(data?.extensions) ? data.extensions : [];
          for (const ext of list) {
            const v = encodeURIComponent(ext.version || '1');
            for (const cssFile of ext.styles || []) {
              await loadStyle(`${getAssetUrl(ext.id, cssFile)}&v=${v}`);
            }
            for (const jsFile of ext.scripts || []) {
              await loadScript(`${getAssetUrl(ext.id, jsFile)}&v=${v}`);
            }
          }
          loadedOnce = true;
          return true;
        } catch (err) {
          // Older sidecar process without /api/extensions -> stay clean pure host and retry on next focus
          if (typeof console !== 'undefined' && console.info) {
            console.info('[LiveCanvas] /api/extensions unavailable (sidecar restart needed for sub-plugins):', err?.message || err);
          }
          return false;
        } finally {
          loadingPromise = null;
        }
      })();
      return loadingPromise;
    }

    window.LiveCanvasHost = publicApi;
    return { emit, emitAnticipation, loadDiscoveredExtensions, api: publicApi };
  }
  extHost = createExtensionHost();

  // ---------- Host Conversation Context ----------
  const pageParams = new URLSearchParams(window.location.search);
  const currentConv = () => window.sidecar?.conversationId || pageParams.get('conversationId') || '';

  function belongsToConv(scene, conv) {
    if (!conv) return true;
    return scene.conversationId === conv || scene.rootConversationId === conv;
  }

  async function fetchJson(url) {
    if (window.sidecar?.fetch) {
      try {
        const r = await window.sidecar.fetch(url, { method: 'GET', cache: 'no-store' });
        if (r.ok) return await r.json();
      } catch {
        // Fall through to standard fetch on transient bridge issues
      }
    }
    const r = await window.fetch(url, { method: 'GET', cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  }

  async function postJson(url, body) {
    const init = {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    };
    if (window.sidecar?.fetch) {
      try {
        const r = await window.sidecar.fetch(url, init);
        if (r.ok) return await r.json();
      } catch {
        // Fall through to standard fetch
      }
    }
    const r = await window.fetch(url, init);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  }

  // ---------- Generic View Presence Heartbeat (Clean Deterministic DOM Visibility) ----------
  const PRESENCE_HEARTBEAT_MS = 2000;
  const presenceViewId = `lc-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
  let presenceTimer = null;
  let lastPresenceVisible = null;
  let intersectionVisible = true;

  function isViewVisuallyOpen() {
    if (document.hidden) return false;
    if (!intersectionVisible) return false;
    if ((window.innerWidth || 0) <= 24 || (window.innerHeight || 0) <= 24) return false;
    if (viewport) {
      const r = viewport.getBoundingClientRect();
      if (r.width <= 24 || r.height <= 24) return false;
      if (typeof viewport.checkVisibility === 'function') {
        try {
          if (!viewport.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
        } catch {
          // ignore unsupported options
        }
      }
    }
    return true;
  }

  function reportPresence(visible, useBeacon = false) {
    const conv = currentConv();
    const isVis = Boolean(visible);
    lastPresenceVisible = isVis;
    if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      try {
        const payload = JSON.stringify({ viewId: presenceViewId, visible: isVis, conversationId: conv });
        const blob = new Blob([payload], { type: 'application/json' });
        const beaconTok = new URLSearchParams(window.location.search).get('token');
        const beaconUrl = beaconTok ? `/api/presence?token=${encodeURIComponent(beaconTok)}` : '/api/presence';
        navigator.sendBeacon(beaconUrl, blob);
      } catch {
        // ignore
      }
    }
    const qs = new URLSearchParams({
      action: isVis ? 'ping' : 'leave',
      viewId: presenceViewId,
      visible: isVis ? '1' : '0',
    });
    if (conv) qs.set('conversationId', conv);
    postJson('/api/presence', { viewId: presenceViewId, visible: isVis, conversationId: conv }).catch(() => {
      fetchJson(`/api/presence?${qs.toString()}`).catch(() => {});
    });
  }

  function syncVisualPresence(useBeacon = false) {
    const open = isViewVisuallyOpen();
    if (open) {
      reportPresence(true, false);
    } else if (lastPresenceVisible !== false) {
      reportPresence(false, useBeacon);
    }
  }

  function startPresenceHeartbeat() {
    clearInterval(presenceTimer);
    if (typeof IntersectionObserver === 'function' && viewport) {
      try {
        const io = new IntersectionObserver((entries) => {
          const entry = entries[entries.length - 1];
          if (!entry) return;
          intersectionVisible = Boolean(entry.isIntersecting && entry.boundingClientRect.width > 24 && entry.boundingClientRect.height > 24);
          syncVisualPresence(!intersectionVisible);
        }, { threshold: 0.01 });
        io.observe(viewport);
      } catch {
        // ignore
      }
    }
    syncVisualPresence(false);
    presenceTimer = setInterval(() => {
      syncVisualPresence(false);
    }, PRESENCE_HEARTBEAT_MS);
  }

  // ---------- State ----------
  const state = {
    windowSize: 18,
    exactRowH: TARGET_ROW_H,
    convId: currentConv(),
    lastSeq: 0,
    lastTx: 0,
    initialized: false,
    queue: [],
    processing: false,
    polling: false,
    currentFile: '',
    currentKind: 'code',
    currentLang: 'ts',
    currentSceneType: 'edit',
    currentReplaceKey: '',
    currentMedia: null,
    currentBaseOffset: 0,
    currentLines: [],
    visualDedent: 0,
    standbyCompact: false,
    winStart: 0,
    topPad: 18,
    slots: [],
    timers: [],
    runGen: 0,
    agentActive: false,
    agentStatus: 'idle',
    activity: null,
    thought: null,
    inFlight: [],
    plan: null,
    relay: null,
    relayConfig: null,
    lastActivitySig: '',
    playingSceneType: '',
    lastScene: null,
    recentScenes: [],
    snappedKey: '',
    dockCollapsed: false,
    rafIngressBuffer: [],
    rafIngressScheduled: false,
    backpressureTier: 0,
    pausedDeferredScenes: [],
    expandedTerminals: new Set(),
    lastWorkerPillSig: '',
  };

  // ---------- Band 3 Collapsible Dock & Sticky Auto-Scroll Lock ----------
  const DOCK_COLLAPSE_KEY = 'live-canvas:dock-collapsed';
  try {
    state.dockCollapsed = window.localStorage.getItem(DOCK_COLLAPSE_KEY) === '1';
  } catch {
    state.dockCollapsed = false;
  }
  function applyDockCollapsedUi() {
    if (!canvasBottomBar) return;
    canvasBottomBar.classList.toggle('is-collapsed', state.dockCollapsed);
    if (dockCollapseBtn) {
      dockCollapseBtn.setAttribute('aria-expanded', state.dockCollapsed ? 'false' : 'true');
      dockCollapseBtn.title = state.dockCollapsed ? '展开底部停靠带' : '折叠底部停靠带';
    }
  }
  applyDockCollapsedUi();
  if (dockCollapseBtn) {
    dockCollapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.dockCollapsed = !state.dockCollapsed;
      try { window.localStorage.setItem(DOCK_COLLAPSE_KEY, state.dockCollapsed ? '1' : '0'); } catch {}
      applyDockCollapsedUi();
      extHost.emit('layout:dock-change', { collapsed: state.dockCollapsed });
    });
  }

  function updateReturnLiveUi(st) {
    if (!returnLiveBtn || !canvasBottomBar) return;
    const paused = Boolean(st?.scrollPaused);
    const cnt = Number(st?.pausedNewCount) || 0;
    returnLiveBtn.classList.toggle('hidden', !paused);
    canvasBottomBar.classList.toggle('has-live-btn', paused);
    returnLiveBtn.textContent = cnt > 0 ? `↓ 回到实时 (+${cnt})` : '↓ 回到实时';
    renderWorkerPillBar();
  }

  const stickyScroll = flow
    ? flow.createStickyScrollController({
        tolerancePx: flow.STICKY_BOTTOM_TOLERANCE_PX,
        onStateChange: updateReturnLiveUi,
      })
    : {
        onScroll: () => ({ scrollPaused: false, pausedNewCount: 0 }),
        scrollToBottom: (fn) => { if (typeof fn === 'function') fn(); },
        recordPausedIncoming: () => {},
        resumeLive: (fn) => { if (typeof fn === 'function') fn(); },
        reset: () => {},
        isPaused: () => false,
        shouldPauseSubagentAutoSwitch: () => false,
        getState: () => ({ scrollPaused: false, pausedNewCount: 0 }),
      };

  function scrollViewportToBottom() {
    if (!viewport || stickyScroll.isPaused()) return;
    stickyScroll.scrollToBottom(() => {
      viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    });
  }

  function resumeLiveFromPause() {
    stickyScroll.resumeLive(() => {
      if (viewport) viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    });
    if (state.pausedDeferredScenes.length > 0) {
      const deferred = state.pausedDeferredScenes.splice(0);
      enqueueScenes(deferred);
    } else if (!state.polling) {
      clearTimeout(pollTimer);
      pollOnce();
    }
  }

  if (viewport) {
    viewport.addEventListener('scroll', () => {
      const wasPaused = stickyScroll.isPaused();
      const st = stickyScroll.onScroll({
        scrollHeight: viewport.scrollHeight,
        scrollTop: viewport.scrollTop,
        clientHeight: viewport.clientHeight,
      });
      if (wasPaused && !st.scrollPaused && state.pausedDeferredScenes.length > 0) {
        const deferred = state.pausedDeferredScenes.splice(0);
        enqueueScenes(deferred);
      }
    }, { passive: true });
  }
  if (returnLiveBtn) {
    returnLiveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      resumeLiveFromPause();
    });
  }

  function renderWorkerPillBar() {
    if (!workerPillBar || !flow) return;
    const pills = flow.buildWorkerPills({
      relay: state.relay,
      relayConfig: state.relayConfig,
      agentActive: state.agentActive,
      scrollPaused: stickyScroll.isPaused(),
    });
    const sig = JSON.stringify(pills);
    if (sig === state.lastWorkerPillSig) return;
    state.lastWorkerPillSig = sig;
    workerPillBar.innerHTML = '';
    if (pills.length === 0) {
      workerPillBar.classList.add('hidden');
      return;
    }
    workerPillBar.classList.remove('hidden');
    for (const p of pills) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `worker-pill ${p.focused ? 'is-focused' : ''} ${p.pinned ? 'is-pinned' : ''} ${p.active ? 'is-active' : ''}`;
      btn.style.setProperty('--pill-color', p.color);
      btn.dataset.workerId = p.id;
      const dot = document.createElement('span');
      dot.className = 'worker-pill-dot';
      const nameEl = document.createElement('span');
      nameEl.textContent = p.label;
      btn.appendChild(dot);
      btn.appendChild(nameEl);
      if (p.statusGlyph) {
        const glyph = document.createElement('span');
        glyph.className = 'worker-pill-glyph';
        glyph.textContent = p.statusGlyph;
        btn.appendChild(glyph);
      }
      if (p.isMain) {
        btn.title = p.autoSwitchPaused ? '主代理（阅读模式已暂停自动切镜；点击恢复主视图）' : '切回主代理（取消钉选）';
      } else {
        btn.title = p.pinned ? `已钉选 ${p.label}（再点取消）` : `点击钉选 ${p.label}`;
      }
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (p.isMain) {
          updateRelayConfig({ mode: 'auto_when_idle', pinnedConvId: '' });
        } else if (p.pinned) {
          updateRelayConfig({ mode: 'auto_when_idle', pinnedConvId: '' });
        } else {
          updateRelayConfig({ mode: 'pinned', pinnedConvId: p.convId });
        }
      });
      workerPillBar.appendChild(btn);
    }
  }

  registerDisplayToggle({
    id: 'thought-pill',
    group: 'thought',
    label: '顶部思考胶囊',
    description: '顶部悬浮条显示实时思考与状态',
    defaultValue: true,
    onChange: () => refreshFloatingBadge(),
  });

  function getMediaUrl(mediaId) {
    const qs = new URLSearchParams({ id: mediaId });
    const tok = pageParams.get('token');
    if (tok) qs.set('token', tok);
    return `/api/media?${qs.toString()}`;
  }

  function sceneUniqueKey(scene) {
    if (!scene) return '';
    if (typeof scene.seq === 'number' && scene.seq > 0) return `seq:${scene.seq}`;
    if (typeof scene.txSeq === 'number' && scene.txSeq > 0) return `tx:${scene.txSeq}`;
    return String(scene.id || '');
  }

  function sleep(ms, gen) {
    return new Promise((resolve) => {
      const id = setTimeout(() => {
        state.timers = state.timers.filter((t) => t !== id);
        resolve(gen === state.runGen);
      }, ms);
      state.timers.push(id);
    });
  }

  function setAccentDot(mode) {
    const colorMap = {
      idle: 'var(--lc-muted)',
      orig: 'var(--lc-info)',
      wait: 'var(--lc-warning)',
      del:  'var(--lc-error)',
      gen:  'var(--lc-success)',
      done: 'var(--lc-success)',
      thinking: 'var(--lc-gem-violet)',
      reading: 'var(--lc-info)',
      searching: 'var(--lc-info)',
      running: 'var(--lc-warning)',
      delegating: 'var(--lc-gem-pink)',
      browsing: 'var(--lc-gem-blue)',
      mcp: 'var(--lc-primary)',
      error: 'var(--lc-error)',
    };
    floatingDot.style.background = colorMap[mode] || colorMap.idle;
    floatingDot.classList.toggle('is-active', mode !== 'idle' && mode !== 'done');
  }

  let relayModeChoiceHandle = null;
  let relayGraceChoiceHandle = null;
  let relayStickyChoiceHandle = null;
  let relayBadgeToggleHandle = null;
  let relayUiMounted = false;

  function formatDurationLabel(ms) {
    const sec = Math.round(Number(ms || 0) / 100) / 10;
    return `${sec}s`;
  }

  async function updateRelayConfig(patch) {
    if (!patch || typeof patch !== 'object') return;
    try {
      const res = await postJson('/api/relay-config', patch);
      if (res && res.config) {
        applyRelayConfigUi(res.config, res.uiOptions || null);
      }
    } catch {
      // ignore transient sidecar errors
    }
  }

  function applyRelayConfigUi(cfg, uiOptions) {
    if (!cfg || typeof cfg !== 'object') return;
    state.relayConfig = cfg;
    const opts = uiOptions || {};
    const modeOptions = Array.isArray(opts.modes) && opts.modes.length > 0
      ? opts.modes
      : [
          { value: 'auto_when_idle', label: '主空闲接力', title: '主代理等待或空闲时自动切到活跃子代理' },
          { value: 'always_follow_active', label: '跟随最活跃', title: '主代理与子代理间自动聚焦最新活跃者' },
          { value: 'off', label: '关闭', title: '仅显示主代理，不接力子代理' },
        ];
    const gracePresets = Array.isArray(opts.mainIdleGracePresetsMs) && opts.mainIdleGracePresetsMs.length > 0
      ? opts.mainIdleGracePresetsMs
      : [1500, 3500, 8000];
    const stickyPresets = Array.isArray(opts.stickyFocusPresetsMs) && opts.stickyFocusPresetsMs.length > 0
      ? opts.stickyFocusPresetsMs
      : [2000, 5000, 10000];

    if (!relayUiMounted) {
      relayUiMounted = true;
      registerSettingsSection({ id: 'relay', title: '子代理接力', order: 25 });
      relayModeChoiceHandle = registerDisplayChoice({
        id: 'relay-mode',
        group: 'relay',
        label: '接力策略',
        options: modeOptions,
        value: cfg.mode === 'pinned' ? 'auto_when_idle' : cfg.mode,
        onChange: (val) => updateRelayConfig({ mode: val, pinnedConvId: '' }),
      });
      relayBadgeToggleHandle = registerDisplayToggle({
        id: 'relay-source-badge',
        group: 'relay',
        label: '显示来源标签',
        description: '顶部状态胶囊展示当前接力子代理名称',
        persistLocal: false,
        defaultValue: cfg.showSourceBadge !== false,
        onChange: (val) => updateRelayConfig({ showSourceBadge: Boolean(val) }),
      });
      relayGraceChoiceHandle = registerDisplayChoice({
        id: 'relay-idle-grace',
        group: 'relay',
        label: '主空闲切入延迟',
        options: gracePresets.map((ms) => ({ value: String(ms), label: formatDurationLabel(ms), title: `主代理静默 ${formatDurationLabel(ms)} 后切入子代理` })),
        value: String(cfg.mainIdleGraceMs),
        onChange: (val) => updateRelayConfig({ mainIdleGraceMs: Number(val) }),
      });
      relayStickyChoiceHandle = registerDisplayChoice({
        id: 'relay-sticky-focus',
        group: 'relay',
        label: '多子代理切镜粘滞',
        options: stickyPresets.map((ms) => ({ value: String(ms), label: formatDurationLabel(ms), title: `并发子代理至少驻留 ${formatDurationLabel(ms)}` })),
        value: String(cfg.stickyFocusMs),
        onChange: (val) => updateRelayConfig({ stickyFocusMs: Number(val) }),
      });
    } else {
      if (cfg.mode !== 'pinned') relayModeChoiceHandle?.set?.(cfg.mode, { silent: true });
      relayBadgeToggleHandle?.set?.(cfg.showSourceBadge !== false, { silent: true });
      relayGraceChoiceHandle?.set?.(String(cfg.mainIdleGraceMs), { silent: true });
      relayStickyChoiceHandle?.set?.(String(cfg.stickyFocusMs), { silent: true });
      renderSettingsPopover();
    }
    refreshFloatingBadge();
  }

  async function initRelayConfig() {
    try {
      const res = await fetchJson('/api/relay-config');
      if (res && res.config) {
        applyRelayConfigUi(res.config, res.uiOptions || null);
      }
    } catch {
      // Older sidecar process without /api/relay-config -> gracefully skip
    }
  }

  function refreshFloatingBadge() {
    const showThoughtPill = getDisplayToggle('thought-pill') !== false;
    const canOverrideWithLive = !state.processing || state.playingSceneType !== 'edit';
    const relayActive = Boolean(state.relay?.active);
    const showSource = relayActive && state.relay?.showSourceBadge !== false;
    const sourceLabel = showSource
      ? String(state.activity?.subagentName || state.relay?.target?.label || '').trim()
      : '';
    if (floatingSource) {
      if (sourceLabel) {
        floatingSource.textContent = sourceLabel;
        floatingSource.classList.remove('hidden');
      } else {
        floatingSource.textContent = '';
        floatingSource.classList.add('hidden');
      }
    }
    if (state.agentActive && showThoughtPill && canOverrideWithLive) {
      floatingFile.classList.remove('is-standby');
      if (state.inFlight.length > 0) {
        const top = state.inFlight[state.inFlight.length - 1];
        floatingName.textContent = top.label || '执行中…';
        floatingFile.classList.remove('hidden');
        setAccentDot(top.phase || 'running');
        renderWorkerPillBar();
        return;
      }
      if (state.activity && state.activity.label) {
        const useThoughtText = state.activity.phase === 'thinking' && state.thought && state.thought.text;
        floatingName.textContent = useThoughtText ? `💭 ${state.thought.text}` : state.activity.label;
        floatingFile.classList.remove('hidden');
        const dotMode = state.activity.stage === 'error' ? 'error' : (state.activity.phase || 'thinking');
        setAccentDot(dotMode);
        renderWorkerPillBar();
        return;
      }
      if (state.thought && state.thought.text) {
        floatingName.textContent = `💭 ${state.thought.text}`;
        floatingFile.classList.remove('hidden');
        setAccentDot(state.thought.phase || 'thinking');
        renderWorkerPillBar();
        return;
      }
    }
    if (state.currentFile) {
      const isFilePath = state.currentKind === 'code' || state.currentKind === 'media' || state.currentSceneType === 'edit' || state.currentSceneType === 'inspect';
      const display = isFilePath && state.currentFile.includes('/') ? state.currentFile.split('/').pop() : state.currentFile;
      floatingName.textContent = display;
      floatingFile.classList.remove('hidden', 'is-standby');
    } else {
      floatingName.textContent = '待机';
      floatingFile.classList.remove('hidden');
      floatingFile.classList.add('is-standby');
    }
    renderWorkerPillBar();
  }

  function syncAgentActivity(active, activity, extra = {}) {
    const cleanAct = active && activity && typeof activity === 'object' ? activity : null;
    const cleanThought = active && extra.thought && typeof extra.thought === 'object' ? extra.thought : null;
    const cleanInFlight = active && Array.isArray(extra.inFlight) ? extra.inFlight : [];
    const cleanPlan = extra.plan && typeof extra.plan === 'object' ? extra.plan : state.plan;
    const sig = JSON.stringify([
      Boolean(active),
      cleanAct ? (cleanAct.id || `${cleanAct.phase}:${cleanAct.label}`) : '',
      cleanThought ? (cleanThought.id || cleanThought.text) : '',
      cleanInFlight.map((f) => f.id).join(','),
      state.agentStatus,
    ]);
    const changed = sig !== state.lastActivitySig;
    state.activity = cleanAct;
    state.thought = cleanThought;
    state.inFlight = cleanInFlight;
    state.plan = cleanPlan;
    state.lastActivitySig = sig;
    refreshFloatingBadge();
    if (changed) {
      extHost.emit('agent:activity', {
        active: Boolean(active),
        activity: cleanAct,
        thought: cleanThought,
        inFlight: cleanInFlight,
        agentStatus: state.agentStatus,
        plan: cleanPlan,
      });
    }
  }

  function syncViewportDimensions() {
    const h = viewport.clientHeight;
    if (!h || h < 80) return false;
    const nextN = Math.max(6, Math.round(h / TARGET_ROW_H));
    const nextRowH = h / nextN;
    const changedN = nextN !== state.windowSize;
    state.windowSize = nextN;
    state.exactRowH = nextRowH;
    document.documentElement.style.setProperty('--row-h', `${nextRowH.toFixed(3)}px`);
    return changedN;
  }

  // Seamless distance-fading Gemini micro-starfield texture for short-file top padding (never steals focus)
  function formatPureTexture(distFromBoundary) {
    if (distFromBoundary === 0) {
      return '────────────────────────────────────────────────────────────';
    }
    const textures = [
      '·    ∘    ·         ·    ∘    ·         ·    ∘    ·',
      '   ·         ·   ✧    ·         ·    ∘    ·         ·',
      '·         ∘    ·         ·    ·         ∘    ·',
      '     ∘    ·         ·         ·    ✧    ·         ·',
    ];
    return textures[(distFromBoundary - 1) % textures.length];
  }

  // High-resolution Unicode Braille Gemini Star-Cat Symbol Art (2 tight sub-rows per 32px slot = seamless dot-matrix!)
  // Color tags: c=cat silhouette, r=Gemini starlight rim-light, b=blue, v=violet, p=pink, g=gold
  const GEMINI_CAT_BRAILLE_FULL = {
    lines: [
      '⠀⣀⡀⠀⠀⠀⠀⠀⠀⢀⣤⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⡀⠀⠀⠀⡄⠀⠀',
      '⢰⣿⣿⣆⠀⠀⠀⠀⢠⣿⣿⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢰⡇⠀⠀⠙⠟⠁⠀',
      '⢸⣿⣿⣿⣧⣤⣤⣴⣿⣿⣿⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣠⣿⣿⣄⠀⠀⠀⠀⠀',
      '⢸⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⡀⠀⠀⠀⠀⠀⠀⠰⠶⣿⣿⣿⣿⣿⣿⠶⠆⠀⠀',
      '⠈⣿⣿⣿⣿⠁⣨⠙⣿⣿⠡⢱⠀⠀⠀⠀⠀⠀⠀⠀⠀⠙⣿⣿⠋⠀⠀⠀⠀⠀',
      '⠀⣿⣿⣿⣿⠷⠤⢶⣿⣿⣷⣿⣖⡒⠒⠢⠀⠀⠀⠀⠀⠀⠸⡏⠀⠀⣠⣧⣀⠀',
      '⠀⢻⣿⣥⡴⢒⣡⣼⣿⣿⣿⡟⠀⠈⠑⠂⠀⠀⠀⠀⠀⠀⠀⠁⠀⠀⠙⠟⠁⠀',
      '⠀⠈⣿⣯⣴⣿⣿⣿⣿⣿⠋⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀',
      '⠀⢰⣿⣿⣿⣿⣿⣿⣿⣿⣦⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀',
      '⠀⣾⣿⣿⣿⣿⣿⣿⣿⣿⣿⣧⣄⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣠⣤⣶⣶⣤⡀',
      '⠀⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣦⡀⠀⠀⠀⠀⠀⠀⢀⣾⣿⡿⠿⠿⠿⠇',
      '⠀⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣆⠀⠀⠀⠀⠀⣾⣿⡟⠀⠀⠀⠀⠀',
      '⠀⠘⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣆⠀⠀⠀⠀⣿⣿⡇⠀⠀⠀⠀⠀',
      '⠀⠀⠹⣿⣿⣿⣿⣿⣿⣿⣿⢻⣿⣿⣿⣿⣿⣿⡀⠀⠀⠀⢻⣿⣧⠀⠀⠀⠀⠀',
      '⠀⠀⠀⢻⣿⣿⡟⣿⣿⣿⡟⢚⣥⣶⣿⣿⣿⣿⡇⠀⠀⠀⠈⢿⣿⡆⠀⠀⠀⠀',
      '⠀⠀⠀⠘⣿⣿⡇⣿⣿⣿⢣⣿⣿⣿⣿⣿⣿⣿⣷⠀⠀⠀⠀⢸⣿⣿⠀⠀⠀⠀',
      '⠀⠀⠀⠀⣿⣿⡇⣿⣿⡏⣾⣿⣿⣿⣿⣿⣿⣿⡿⠀⠀⠀⠀⢸⣿⣿⠀⠀⠀⠀',
      '⠀⠀⠀⠀⢸⣿⢳⣿⣿⢱⣿⣿⣿⣿⣿⣿⣿⣿⡇⠀⠀⢀⣠⣿⣿⠇⠀⠀⠀⠀',
      '⠀⠀⠀⣠⣾⢟⣼⣿⡟⡞⣩⣭⣿⣿⣿⣿⣿⣿⣷⣶⣾⣿⣿⡿⠋⠀⠀⠀⠀⠀',
      '⠀⠀⠀⠙⠛⠘⠿⠿⠃⠙⠛⠛⠛⠛⠛⠛⠛⠛⠛⠛⠛⠋⠁⠀⠀⠀⠀⠀⠀⠀',
    ],
    tags: [
      ' cc      cr            b   g  ',
      'cccc    ccr           bv  ggg ',
      'ccccccccccr          bvvv     ',
      'ccccccccccrr      bbvvvvpppp  ',
      'cccccccccccr         vvpp     ',
      ' cccccccccccccrr      pp  ppp ',
      ' ccccccccccc crr       p  ppp ',
      ' ccccccccrr                   ',
      ' ccccccccrr                   ',
      ' cccccccccrrrr          rrrrrr',
      ' ccccccccccccrrr      rccccccc',
      ' ccccccccccccccrr     ccc     ',
      ' cccccccccccccccrr    ccc     ',
      '  ccccccccccccccccc   ccc     ',
      '   cccccccccccccccc   cccc    ',
      '   cccccccccccccccc    ccc    ',
      '    ccccccccccccccc    ccc    ',
      '    ccccccccccccccc  ccccc    ',
      '   cccccccccccccccccccccc     ',
      '   cccccccccccccccccccc       ',
    ],
  };

  const GEMINI_CAT_BRAILLE_COMPACT = {
    lines: [
      '⢠⣄⠀⠀⠀⠀⢠⡆⠀⠀⠀⠀⠀⠀⠀⠀⡄⠀⢠⣄⠀',
      '⢸⣿⣷⣀⣀⣰⣿⡇⠀⠀⠀⠀⠀⠀⠀⣸⣧⡀⠀⠁⠀',
      '⢸⣿⣿⣿⢿⣿⣿⠧⠀⠀⠀⠀⠀⠲⢾⣿⣿⡿⠖⠂⠀',
      '⢸⣿⣿⣧⣐⣸⣿⣤⣆⠀⢀⠀⠀⠀⠀⠹⡟⠀⢀⡄⠀',
      '⠈⣿⣯⠕⣠⣽⣿⣿⠋⠀⠂⠀⠀⠀⠀⠀⠁⠀⠙⠏⠀',
      '⠀⣽⣷⣿⣿⣿⣿⡁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀',
      '⢀⣿⣿⣿⣿⣿⣿⣷⣄⠀⠀⠀⠀⠀⠀⠀⠀⣠⣤⣤⡀',
      '⢸⣿⣿⣿⣿⣿⣿⣿⣿⣿⣦⡀⠀⠀⠀⢀⣾⡿⠛⠛⠃',
      '⠀⢿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣷⡀⠀⠀⢸⣿⠀⠀⠀⠀',
      '⠀⠘⣿⣿⣿⣿⣿⣿⣿⢿⣿⣿⣧⠀⠀⠸⣿⡆⠀⠀⠀',
      '⠀⠀⢸⣿⡿⣿⣿⢇⣶⣿⣿⣿⣿⠀⠀⠀⢹⣿⠀⠀⠀',
      '⠀⠀⠈⣿⣧⣿⡟⣾⣿⣿⣿⣿⣿⠀⠀⠀⢸⣿⠀⠀⠀',
      '⠀⠀⠀⣿⢿⣿⣿⢿⣿⣿⣿⣿⣿⣀⣀⣴⣿⠏⠀⠀⠀',
      '⠀⠀⠺⠟⠿⠟⠑⠿⠿⠿⠿⠿⠿⠿⠿⠛⠁⠀⠀⠀⠀',
    ],
    tags: [
      'cc    rr        b gg ',
      'ccccccrr       vvv g ',
      'cccccccr     bvvvppp ',
      'cccccccrr r    vp pp ',
      'cccccccrr r     p pp ',
      ' cccccrr             ',
      'cccccccrr        rrrr',
      'cccccccccrrr   rccccc',
      ' ccccccccccrr  cc    ',
      ' cccccccccccc  ccc   ',
      '  ccccccccccc   cc   ',
      '  ccccccccccc   cc   ',
      '   ccccccccccccccc   ',
      '  ccccccccccccccc    ',
    ],
  };

  function shouldUseCompactStandby(N) {
    const vw = viewport.clientWidth || 440;
    return N < 12 || vw < 410;
  }

  // Group contiguous same-tag Braille cells; blank cells use hidden '⣿' so glyph advance width is 100% uniform on Windows Segoe UI Symbol
  function renderBrailleSubRowHtml(line, tagLine) {
    let out = '';
    let i = 0;
    const len = line.length;
    while (i < len) {
      const tag = tagLine[i] || ' ';
      let j = i + 1;
      while (j < len && (tagLine[j] || ' ') === tag) j++;
      if (tag === ' ') {
        out += `<i class="br-sp">${'⣿'.repeat(j - i)}</i>`;
      } else {
        out += `<span class="br-${tag}">${escapeHtml(line.slice(i, j))}</span>`;
      }
      i = j;
    }
    return `<span class="standby-braille-line">${out}</span>`;
  }

  function createStandbyArtSlot(art, pairIdx) {
    const el = document.createElement('div');
    el.className = 'slot-row is-filler is-standby-art';

    const gutterEl = document.createElement('span');
    gutterEl.className = 'slot-gutter';
    gutterEl.textContent = '~';

    const r0 = pairIdx * 2;
    const r1 = r0 + 1;
    const textEl = document.createElement('span');
    textEl.className = 'slot-text';
    textEl.innerHTML =
      renderBrailleSubRowHtml(art.lines[r0], art.tags[r0]) +
      renderBrailleSubRowHtml(art.lines[r1], art.tags[r1]);

    el.appendChild(gutterEl);
    el.appendChild(textEl);

    return {
      el, gutterEl, textEl, lineNo: null, isFiller: true, isStandbyArt: true, fillerPos: 'top',
      setFillerMeta() {},
      setLineNo() {},
      setState() {},
    };
  }

  function createFillerSlot(pos, distFromBoundary) {
    const el = document.createElement('div');
    const isBoundary = distFromBoundary === 0;
    el.className = `slot-row is-filler ${isBoundary ? 'is-boundary' : ''}`;
    if (!isBoundary) {
      el.style.opacity = Math.max(0.08, 0.28 - distFromBoundary * 0.016).toFixed(2);
    }

    const gutterEl = document.createElement('span');
    gutterEl.className = 'slot-gutter';
    gutterEl.textContent = isBoundary ? (pos === 'top' ? '╭' : '╰') : '~';

    const textEl = document.createElement('span');
    textEl.className = 'slot-text is-filler-text';
    textEl.textContent = formatPureTexture(distFromBoundary);

    el.appendChild(gutterEl);
    el.appendChild(textEl);

    return {
      el, gutterEl, textEl, lineNo: null, isFiller: true, fillerPos: pos,
      setFillerMeta(nextPos, nextDist) {
        this.fillerPos = nextPos;
        const b = nextDist === 0;
        el.classList.toggle('is-boundary', b);
        el.style.opacity = b ? '' : Math.max(0.08, 0.28 - nextDist * 0.016).toFixed(2);
        gutterEl.textContent = b ? (nextPos === 'top' ? '╭' : '╰') : '~';
        textEl.textContent = formatPureTexture(nextDist);
      },
      setLineNo() {}, setState() {},
    };
  }

  function computeVisualDedent(linesA, linesB, kind) {
    if (kind !== 'code') return 0;
    const vw = viewport.clientWidth || 420;
    if (vw >= 580) return 0; // Plenty of room on wide panes -> show full native indent
    let minIndent = Infinity;
    const scan = (arr) => {
      for (const l of arr || []) {
        if (!l || !l.trim().length) continue;
        let sp = 0;
        while (sp < l.length && l[sp] === ' ') sp++;
        if (sp < minIndent) minIndent = sp;
      }
    };
    scan(linesA);
    scan(linesB);
    if (!Number.isFinite(minIndent) || minIndent < 8) return 0;
    return minIndent - 2; // Preserve 2 spaces + exact relative indent inside slice
  }

  function currentBackpressureProfile() {
    if (!flow) return { tier: 0, speedMul: 1, skipTransitionGaps: false, fastSlide: false };
    return flow.resolveQueueBackpressureTier(state.queue.length);
  }

  function emitSceneDone(scene, sceneType) {
    extHost.emit('scene:done', {
      file: scene?.file || '',
      sceneType: sceneType || scene?.sceneType || 'edit',
      stats: scene?.stats || null,
      phase: scene?.phase || '',
      status: scene?.status || '',
      isRelay: Boolean(state.relay?.active),
      relayTarget: state.relay?.target?.label || '',
    });
  }

  function calcCharDelay(baseMs, totalChars, ch, maxLineMs) {
    const bp = currentBackpressureProfile();
    const effBase = Math.max(4, Math.round(baseMs * bp.speedMul));
    const effMax = Math.max(60, Math.round(maxLineMs * bp.speedMul));
    const scaled = totalChars > 0 ? Math.min(effBase, Math.max(6, Math.round(effMax / totalChars))) : effBase;
    return ch === ' ' ? Math.max(4, Math.round(scaled * 0.42)) : scaled;
  }

  function formatGutterGlyph(lineNo, kind, sceneType, rowIdx, lineText) {
    if (kind === 'terminal') {
      return rowIdx === 0 ? '›' : '·';
    }
    if (kind === 'card') {
      if (rowIdx === 0) {
        if (sceneType === 'search') return '⌕';
        if (sceneType === 'mcp') return '⌘';
        if (sceneType === 'delegate') return '✦';
        if (sceneType === 'error') return '!';
        return '◈';
      }
      return '·';
    }
    if (kind === 'media') {
      return rowIdx === 0 ? '◈' : '·';
    }
    return String(lineNo);
  }

  function createMediaFrameSlot(mediaInfo, rowSpan) {
    const el = document.createElement('div');
    el.className = 'slot-row is-media-frame';
    el.style.height = `${(rowSpan * state.exactRowH).toFixed(2)}px`;
    el.style.lineHeight = 'normal';

    const gutterEl = document.createElement('span');
    gutterEl.className = 'slot-gutter';
    gutterEl.textContent = '◈';

    const box = document.createElement('div');
    box.className = 'media-preview-box';
    const img = document.createElement('img');
    img.className = 'media-preview-img';
    img.alt = mediaInfo.file || 'image preview';
    img.src = getMediaUrl(mediaInfo.mediaId);
    img.decoding = 'async';
    box.appendChild(img);

    el.appendChild(gutterEl);
    el.appendChild(box);

    return {
      el,
      gutterEl,
      textEl: box,
      innerSpan: null,
      lineNo: null,
      text: mediaInfo.file || '',
      kind: 'media',
      lang: 'text',
      isFiller: false,
      isMediaFrame: true,
      rowSpan,
      setContent() {},
      setLineNo() {},
      setState(mode) {
        el.classList.remove('state-scanning', 'state-regenerated', 'state-card-accent');
        if (mode === 'scanning') el.classList.add('state-scanning');
        else if (mode === 'regenerated') el.classList.add('state-regenerated');
        else if (mode === 'card-accent') el.classList.add('state-card-accent');
      },
    };
  }

  function createRealSlot(text, lineNo, kind, lang, isContext = false, zeroH = false, sceneType = 'edit', rowIdx = 0) {
    const el = document.createElement('div');
    const isSoftWrap = kind === 'doc' || kind === 'card';
    el.className = `slot-row ${isContext ? 'is-context' : ''} ${isSoftWrap ? 'is-soft-wrap' : ''}`.trim();
    if (zeroH) {
      el.style.height = '0px';
      el.style.opacity = '0';
    }

    const gutterEl = document.createElement('span');
    gutterEl.className = 'slot-gutter';
    gutterEl.textContent = formatGutterGlyph(lineNo, kind, sceneType, rowIdx, text);

    const textEl = document.createElement('span');
    textEl.className = `slot-text ${kind === 'code' || kind === 'terminal' ? 'is-code' : ''}`;
    const innerSpan = document.createElement('span');
    innerSpan.className = 'slot-inner';
    textEl.appendChild(innerSpan);

    const slot = {
      el, gutterEl, textEl, innerSpan,
      lineNo, text, kind, lang, sceneType, rowIdx, isFiller: false, rowSpan: 1,
      lastOverflowPx: 0,
      setContent(str, caretCls = null, opts = null) {
        slot.text = str;
        innerSpan.innerHTML = formatRowInner(str, slot.kind, slot.lang, caretCls, state.visualDedent);
        if (slot.kind === 'terminal') {
          gutterEl.textContent = formatGutterGlyph(slot.lineNo, slot.kind, slot.sceneType, slot.rowIdx, str);
        }
        if (caretCls) {
          innerSpan.classList.remove('is-returning');
          const overflow = innerSpan.scrollWidth - textEl.clientWidth + 24;
          slot.lastOverflowPx = overflow > 0 ? overflow : 0;
          innerSpan.style.transform = overflow > 0 ? `translateX(-${overflow}px)` : 'translateX(0px)';
        } else if (opts && opts.keepPan) {
          innerSpan.classList.remove('is-returning');
        } else {
          if (opts && opts.smoothReturn) {
            innerSpan.classList.add('is-returning');
          } else {
            innerSpan.classList.remove('is-returning');
          }
          slot.lastOverflowPx = 0;
          innerSpan.style.transform = 'translateX(0px)';
        }
      },
      setLineNo(n, ord = slot.rowIdx) {
        slot.lineNo = n;
        slot.rowIdx = ord;
        gutterEl.textContent = formatGutterGlyph(n, slot.kind, slot.sceneType, ord, slot.text);
      },
      setState(mode) {
        el.classList.remove(
          'state-deleting', 'state-generating', 'state-regenerated', 'state-scanning',
          'state-card-error', 'state-card-running', 'state-card-accent', 'is-context'
        );
        if (mode === 'deleting') el.classList.add('state-deleting');
        else if (mode === 'generating') el.classList.add('state-generating');
        else if (mode === 'regenerated') el.classList.add('state-regenerated');
        else if (mode === 'scanning') el.classList.add('state-scanning');
        else if (mode === 'card-error') el.classList.add('state-card-error');
        else if (mode === 'card-running') el.classList.add('state-card-running');
        else if (mode === 'card-accent') el.classList.add('state-card-accent');
        else if (mode === 'context') el.classList.add('is-context');
      },
    };

    slot.setContent(text, null);
    el.appendChild(gutterEl);
    el.appendChild(textEl);
    return slot;
  }

  function createDividerSlot(label, isSameFile = false, asHistory = true) {
    const el = document.createElement('div');
    el.className = `file-divider-row ${isSameFile ? 'is-same-file' : ''} ${asHistory ? 'is-history' : ''}`;
    el.innerHTML = `<span>${escapeHtml(label)}</span><span class="file-divider-rule"></span>`;
    return {
      el,
      gutterEl: null,
      textEl: null,
      innerSpan: null,
      lineNo: null,
      text: label,
      kind: 'divider',
      lang: 'text',
      isFiller: true,
      isHistory: true,
      isDivider: true,
      rowSpan: 1,
      setFillerMeta() {},
      setLineNo() {},
      setState() {},
    };
  }

  function freezeSlotAsHistory(slot) {
    if (!slot || slot.isHistory) return slot;
    if (slot.isFiller) return slot; // keep pure top fillers as pure fillers
    slot.isFiller = true;
    slot.isHistory = true;
    slot.el.classList.remove('state-deleting', 'state-generating', 'state-scanning', 'state-card-running');
    slot.el.classList.add('is-history');
    slot.setFillerMeta = () => {};
    slot.setLineNo = () => {};
    return slot;
  }

  function totalRowUnits(slots) {
    let sum = 0;
    for (const s of slots) sum += s.rowSpan || 1;
    return sum;
  }

  function createTerminalFoldSlot(termKey, hiddenCount, expanded) {
    const el = document.createElement('div');
    el.className = 'term-fold-row';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'term-fold-btn';
    btn.textContent = expanded ? '▾ 收起终端输出' : `▸ 展开其余 ${hiddenCount} 行`;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.expandedTerminals.has(termKey)) {
        state.expandedTerminals.delete(termKey);
      } else {
        state.expandedTerminals.add(termKey);
      }
      if (state.lastScene && (state.lastScene.kind === 'terminal' || state.lastScene.sceneType === 'terminal')) {
        replaceActiveBlockInPlace(state.lastScene, state.lastScene.afterLines || state.currentLines);
      }
    });
    el.appendChild(btn);
    return {
      el,
      gutterEl: null,
      textEl: btn,
      innerSpan: null,
      lineNo: null,
      text: btn.textContent,
      kind: 'terminal',
      lang: 'text',
      isFiller: false,
      isFoldToggle: true,
      rowSpan: 1,
      setContent() {},
      setLineNo() {},
      setState() {},
    };
  }

  function buildActiveBlockSlots(lines, start, maxRows, kind, lang, baseOffset, extra = null) {
    if (kind === 'media' && extra?.media && extra.media.mediaId) {
      const captionLines = Array.isArray(lines) ? lines.slice(0, 2) : [];
      const mediaRowSpan = Math.max(3, Math.min(7, maxRows - captionLines.length));
      const out = [];
      for (let i = 0; i < captionLines.length; i++) {
        out.push(createRealSlot(captionLines[i], i + 1, 'media', 'text', false, false, 'media', i));
      }
      out.push(createMediaFrameSlot(extra.media, mediaRowSpan));
      return { slots: out, rowUnits: captionLines.length + mediaRowSpan };
    }

    const sceneType = extra?.sceneType || 'edit';
    if ((kind === 'terminal' || sceneType === 'terminal') && flow && Array.isArray(lines) && lines.length > flow.TERMINAL_COLLAPSE_LIMIT) {
      const termKey = String(extra?.replaceKey || extra?.file || 'terminal');
      const expanded = state.expandedTerminals.has(termKey);
      const part = flow.partitionTerminalLines(lines, flow.TERMINAL_COLLAPSE_LIMIT, expanded);
      const out = [];
      const limit = Math.min(part.visibleLines.length, Math.max(2, maxRows - 1));
      for (let k = 0; k < limit; k++) {
        out.push(createRealSlot(part.visibleLines[k], k + 1, 'terminal', 'text', false, false, 'terminal', k));
      }
      if (part.collapsible) {
        out.push(createTerminalFoldSlot(termKey, part.hiddenCount, part.expanded));
      }
      return { slots: out, rowUnits: out.length };
    }

    const out = [];
    const safeStart = Math.max(0, start);
    const limit = Math.min(lines.length - safeStart, maxRows);
    for (let k = 0; k < limit; k++) {
      const fileIdx = safeStart + k;
      out.push(createRealSlot(lines[fileIdx], baseOffset + fileIdx + 1, kind, lang, false, false, sceneType, fileIdx));
    }
    return { slots: out, rowUnits: out.length };
  }

  function trimSlotsToExactN(slots, N, removeDom = false) {
    let units = totalRowUnits(slots);
    while (units > N && slots.length > 0) {
      const excess = units - N;
      const first = slots[0];
      const span = first.rowSpan || 1;
      if (span <= excess) {
        if (removeDom && first.el && first.el.parentNode) first.el.remove();
        slots.shift();
        units -= span;
      } else if (first.isMediaFrame) {
        first.rowSpan = span - excess;
        first.el.style.height = `${(first.rowSpan * state.exactRowH).toFixed(2)}px`;
        units -= excess;
      } else {
        break;
      }
    }
    if (units < N) {
      const missing = N - units;
      const pads = [];
      for (let k = 0; k < missing; k++) {
        pads.push(createFillerSlot('top', missing - 1 - k));
      }
      if (removeDom) {
        const firstEl = track.firstChild;
        for (const p of pads) track.insertBefore(p.el, firstEl);
      }
      slots.unshift(...pads);
    }
    return slots;
  }

  function recordSceneInHistory(scene) {
    if (!scene) return;
    const key = sceneUniqueKey(scene);
    const rep = scene.replaceKey || '';
    state.recentScenes = state.recentScenes.filter((s) => {
      if (key && sceneUniqueKey(s) === key) return false;
      if (rep && s.replaceKey === rep) return false;
      return true;
    });
    state.recentScenes.push(scene);
    if (state.recentScenes.length > 8) {
      state.recentScenes = state.recentScenes.slice(-8);
    }
  }

  function buildStackedSlotsWithBackfill(activeScene, activeLines, startWin, N) {
    const mediaInfo = activeScene?.mediaId ? { mediaId: activeScene.mediaId, file: activeScene.file, mime: activeScene.mediaMime } : null;
    const activeBlock = buildActiveBlockSlots(
      activeLines,
      startWin,
      N,
      activeScene?.kind || state.currentKind || 'code',
      activeScene?.lang || state.currentLang || 'ts',
      activeScene?.baseLineOffset || 0,
      {
        sceneType: activeScene?.sceneType || state.currentSceneType || 'edit',
        media: mediaInfo,
        replaceKey: activeScene?.replaceKey || '',
        file: activeScene?.file || '',
      }
    );
    let combined = [...activeBlock.slots];
    let usedUnits = activeBlock.rowUnits;

    // Backfill upper rows from recent scenes so the canvas is 100% packed with zero bare void!
    if (usedUnits < N && state.recentScenes.length > 0) {
      const activeKey = sceneUniqueKey(activeScene);
      const activeRep = activeScene?.replaceKey || '';
      let nextBelowLabel = activeScene?.file || state.currentFile || '';
      const prefix = [];
      let remaining = N - usedUnits;

      for (let i = state.recentScenes.length - 1; i >= 0 && remaining > 1; i--) {
        const prev = state.recentScenes[i];
        if (!prev) continue;
        if (activeKey && sceneUniqueKey(prev) === activeKey) continue;
        if (activeRep && prev.replaceKey === activeRep) continue;
        const prevLines = prev.afterLines || prev.beforeLines || [];
        const prevMedia = prev.mediaId ? { mediaId: prev.mediaId, file: prev.file, mime: prev.mediaMime } : null;
        if (prevLines.length === 0 && !prevMedia) continue;

        const availForPrev = remaining - 1;
        // Skip oversized media frames when only 1-4 sliver rows remain at the very top
        if (prevMedia && availForPrev < 5) continue;

        const divSlot = createDividerSlot(nextBelowLabel, false, true);
        // Take the tail of long previous files so the transition into the divider feels natural
        const prevStart = prevMedia ? 0 : Math.max(0, prevLines.length - Math.min(prevLines.length, availForPrev));
        const prevBlock = buildActiveBlockSlots(
          prevLines,
          prevStart,
          availForPrev,
          prev.kind || 'code',
          prev.lang || 'ts',
          prev.baseLineOffset || 0,
          { sceneType: prev.sceneType || 'edit', media: prevMedia }
        );
        const frozenPrev = prevBlock.slots.map((s) => freezeSlotAsHistory(s));
        prefix.unshift(...frozenPrev, divSlot);
        nextBelowLabel = prev.file || '';
        remaining -= (prevBlock.rowUnits + 1);
      }

      if (prefix.length > 0) {
        combined = [...prefix, ...combined];
      }
    }

    trimSlotsToExactN(combined, N, false);
    const topPad = combined.length - activeBlock.slots.length;
    return { slots: combined, topPad };
  }

  function buildBottomAnchoredSlots(lines, start, N, kind, lang, baseOffset, allowStandbyArt = false, extra = null) {
    // True empty standby screen (0 real lines and no active file): center high-res Braille Gemini Star-Cat inside N fixed slots
    if (allowStandbyArt && (!lines || lines.length === 0) && !extra?.media) {
      const compact = shouldUseCompactStandby(N);
      state.standbyCompact = compact;
      const art = compact ? GEMINI_CAT_BRAILLE_COMPACT : GEMINI_CAT_BRAILLE_FULL;
      const artSlotCount = Math.floor(art.lines.length / 2);
      const artStart = Math.max(0, Math.floor((N - artSlotCount) / 2));
      const out = [];
      for (let k = 0; k < N; k++) {
        const pairIdx = k - artStart;
        if (pairIdx >= 0 && pairIdx < artSlotCount) {
          out.push(createStandbyArtSlot(art, pairIdx));
        } else {
          const dist = Math.max(1, k < artStart ? (artStart - k) : (k - (artStart + artSlotCount) + 1));
          out.push(createFillerSlot('top', dist));
        }
      }
      return { slots: out, topPad: N };
    }

    const activeBlock = buildActiveBlockSlots(lines, start, N, kind, lang, baseOffset, extra);
    const combined = [...activeBlock.slots];
    trimSlotsToExactN(combined, N, false);
    const topPad = combined.length - activeBlock.slots.length;
    return { slots: combined, topPad };
  }

  function refreshLineNumbersAndFillers() {
    let leadingTop = 0;
    while (leadingTop < state.slots.length && state.slots[leadingTop].isFiller) {
      leadingTop++;
    }
    state.topPad = leadingTop;

    // Boundary for pure texture fillers sits right above the first history OR active row
    let firstContentIdx = 0;
    while (firstContentIdx < state.slots.length && state.slots[firstContentIdx].isFiller && !state.slots[firstContentIdx].isHistory) {
      firstContentIdx++;
    }

    const hasContent = firstContentIdx < state.slots.length;
    const isStandbyScreen = !hasContent && state.slots.some((s) => s.isStandbyArt);
    let realOrdinal = 0;
    let bottomFillerDist = 0;

    if (!isStandbyScreen) {
      state.slots.forEach((s, i) => {
        if (i < firstContentIdx) {
          const dist = hasContent ? (firstContentIdx - 1 - i) : (firstContentIdx - i);
          s.setFillerMeta('top', dist);
        } else if (i < leadingTop) {
          // Frozen history / divider row: keep untouched
        } else if (!s.isFiller) {
          s.setLineNo(state.currentBaseOffset + state.winStart + realOrdinal + 1, state.winStart + realOrdinal);
          realOrdinal++;
        } else {
          s.setFillerMeta('bottom', bottomFillerDist++);
        }
      });
    }

    refreshFloatingBadge();
  }

  function reconcileApertureAtomic(preserveStack = false) {
    syncViewportDimensions();
    const N = state.windowSize;
    track.style.transition = 'none';
    track.style.transform = 'translateY(0px)';
    track.innerHTML = '';

    const maxStart = Math.max(0, state.currentLines.length - N);
    state.winStart = Math.max(0, Math.min(maxStart, state.winStart));

    let built;
    if (!state.currentFile && state.currentLines.length === 0 && !state.currentMedia) {
      built = buildBottomAnchoredSlots([], 0, N, 'code', 'ts', 0, true);
    } else if (preserveStack || state.recentScenes.length > 0) {
      const activeStub = {
        ...(state.lastScene || {}),
        file: state.currentFile,
        kind: state.currentKind,
        lang: state.currentLang,
        sceneType: state.currentSceneType,
        replaceKey: state.currentReplaceKey,
        baseLineOffset: state.currentBaseOffset,
        mediaId: state.currentMedia?.mediaId || null,
        mediaMime: state.currentMedia?.mime || null,
      };
      built = buildStackedSlotsWithBackfill(activeStub, state.currentLines, state.winStart, N);
    } else {
      built = buildBottomAnchoredSlots(
        state.currentLines,
        state.winStart,
        N,
        state.currentKind,
        state.currentLang,
        state.currentBaseOffset,
        false,
        { sceneType: state.currentSceneType, media: state.currentMedia }
      );
    }
    state.topPad = built.topPad;
    state.slots = built.slots;
    built.slots.forEach((s) => track.appendChild(s.el));
    refreshLineNumbersAndFillers();
    scrollViewportToBottom();
  }

  function computeWindowStart(totalLines, focusIdx, N) {
    if (totalLines <= N) return 0;
    // Place focal line slightly below mid-screen (~54%) so Row 0 top-right controls never obscure active edits
    const ideal = focusIdx - Math.max(2, Math.floor(N * 0.52));
    return Math.max(0, Math.min(totalLines - N, ideal));
  }

  // Strict Upward Reverse-Waterfall Window Glide (Bottom -> Top)
  // Short scenes stack continuously right below the previous scene with ZERO empty void between scenes!
  async function glideWindowTo(targetLines, targetStart, scene, gen, opts = null) {
    extHost.emit('window:glide', { isSameFile: Boolean(opts && opts.isSameFile), file: scene.file, sceneType: scene.sceneType || 'edit' });
    syncViewportDimensions();
    const N = state.windowSize;
    const isSameFile = Boolean(opts && opts.isSameFile);
    const bp = currentBackpressureProfile();
    const baseSlideDur = opts?.fastSlide || bp.fastSlide
      ? Math.round(320 * (bp.tier >= 2 ? 0.5 : 1))
      : (isSameFile ? PACE.sameFileSlideMs : PACE.slideMs);
    const mediaInfo = scene.mediaId ? { mediaId: scene.mediaId, file: scene.file, mime: scene.mediaMime } : null;
    const lineAnchor = (scene.baseLineOffset || 0) + targetStart + 1;
    const divLabel = isSameFile ? `⋮ L${lineAnchor}` : scene.file;

    const wasStandby = state.slots.some((s) => s.isStandbyArt) || (!state.currentFile && state.currentLines.length === 0 && !state.currentMedia);
    const activeBlock = buildActiveBlockSlots(
      targetLines,
      targetStart,
      N,
      scene.kind || 'code',
      scene.lang || 'ts',
      scene.baseLineOffset || 0,
      { sceneType: scene.sceneType || 'edit', media: mediaInfo, replaceKey: scene.replaceKey || '', file: scene.file || '' }
    );

    const shouldStackContinuously = !wasStandby && activeBlock.rowUnits < N;

    if (shouldStackContinuously) {
      // Zero-gap continuous stacking: append ONLY divider + new scene's real rows and push upward!
      const divSlot = createDividerSlot(divLabel, isSameFile, true);
      track.appendChild(divSlot.el);
      activeBlock.slots.forEach((s) => track.appendChild(s.el));

      const shiftRows = 1 + activeBlock.rowUnits;
      const shiftPx = shiftRows * state.exactRowH;
      const stackDur = Math.max(340, Math.min(baseSlideDur, Math.round(250 + shiftRows * 26)));

      track.style.transition = 'none';
      track.style.transform = 'translateY(0px)';
      void track.offsetHeight;

      track.style.transition = `transform ${stackDur}ms cubic-bezier(0.22, 0.85, 0.25, 1)`;
      track.style.transform = `translateY(-${shiftPx}px)`;

      if (!(await sleep(stackDur + 25, gen))) return false;

      track.style.transition = 'none';
      const frozenPrev = state.slots.map((s) => freezeSlotAsHistory(s));
      const combined = [...frozenPrev, divSlot, ...activeBlock.slots];
      trimSlotsToExactN(combined, N, true);
      track.style.transform = 'translateY(0px)';
      void track.offsetHeight;

      state.slots = combined;
      state.topPad = combined.length - activeBlock.slots.length;
    } else {
      // Full-height scene (or clean transition out of Standby Art)
      const divSlot = createDividerSlot(divLabel, isSameFile, false);
      track.appendChild(divSlot.el);

      const built = buildBottomAnchoredSlots(
        targetLines,
        targetStart,
        N,
        scene.kind || 'code',
        scene.lang || 'ts',
        scene.baseLineOffset || 0,
        false,
        { sceneType: scene.sceneType || 'edit', media: mediaInfo }
      );
      built.slots.forEach((s) => track.appendChild(s.el));

      const prevRowUnits = totalRowUnits(state.slots);
      const shiftRows = prevRowUnits + 1;
      const shiftPx = shiftRows * state.exactRowH;

      track.style.transition = 'none';
      track.style.transform = 'translateY(0px)';
      void track.offsetHeight;

      track.style.transition = `transform ${baseSlideDur}ms cubic-bezier(0.22, 0.85, 0.25, 1)`;
      track.style.transform = `translateY(-${shiftPx}px)`;

      if (!(await sleep(baseSlideDur + 25, gen))) return false;

      track.style.transition = 'none';
      while (track.children.length > built.slots.length) track.removeChild(track.firstChild);
      track.style.transform = 'translateY(0px)';
      void track.offsetHeight;

      state.slots = built.slots;
      state.topPad = built.topPad;
    }

    state.currentFile = scene.file;
    state.currentKind = scene.kind || 'code';
    state.currentLang = scene.lang || 'ts';
    state.currentSceneType = scene.sceneType || 'edit';
    state.currentReplaceKey = scene.replaceKey || '';
    state.currentMedia = mediaInfo;
    state.currentBaseOffset = scene.baseLineOffset || 0;
    state.currentLines = [...targetLines];
    state.winStart = targetStart;
    refreshLineNumbersAndFillers();
    scrollViewportToBottom();
    return true;
  }

  // Update the active bottom block in-place (for replaceKey updates like terminal running -> done) WITHOUT wiping upper stacked history!
  function replaceActiveBlockInPlace(scene, lines) {
    syncViewportDimensions();
    const N = state.windowSize;
    const mediaInfo = scene.mediaId ? { mediaId: scene.mediaId, file: scene.file, mime: scene.mediaMime } : null;
    const preservedHistory = state.slots.slice(0, state.topPad);
    const activeBlock = buildActiveBlockSlots(
      lines,
      0,
      N,
      scene.kind || 'card',
      scene.lang || 'text',
      0,
      { sceneType: scene.sceneType || 'card', media: mediaInfo, replaceKey: scene.replaceKey || '', file: scene.file || '' }
    );
    const combined = [...preservedHistory, ...activeBlock.slots];
    trimSlotsToExactN(combined, N, false);

    track.style.transition = 'none';
    track.style.transform = 'translateY(0px)';
    track.innerHTML = '';
    combined.forEach((s) => track.appendChild(s.el));

    state.slots = combined;
    state.topPad = combined.length - activeBlock.slots.length;
    state.currentFile = scene.file;
    state.currentKind = scene.kind || 'card';
    state.currentLang = scene.lang || 'text';
    state.currentSceneType = scene.sceneType || 'card';
    state.currentReplaceKey = scene.replaceKey || '';
    state.currentMedia = mediaInfo;
    state.currentLines = [...lines];
    state.winStart = 0;
    refreshLineNumbersAndFillers();
    scrollViewportToBottom();
  }

  async function ensureLineInWindow(targetFileIdx, scene, gen) {
    const N = state.windowSize;
    const visibleSlotIdx = state.topPad + (targetFileIdx - state.winStart);
    if (visibleSlotIdx >= state.topPad && visibleSlotIdx < state.slots.length) return true;
    const nextStart = computeWindowStart(Math.max(state.currentLines.length, targetFileIdx + 1), targetFileIdx, N);
    return await glideWindowTo(state.currentLines, nextStart, scene, gen, { isSameFile: true });
  }

  async function insertUpwardAt(targetFileIdx, gen) {
    const rowH = state.exactRowH;
    const rawSlotIdx = state.topPad + (targetFileIdx - state.winStart);
    const clampedSlotIdx = Math.max(0, Math.min(state.slots.length, rawSlotIdx));

    const newSlot = createRealSlot(
      '',
      state.currentBaseOffset + targetFileIdx + 1,
      state.currentKind,
      state.currentLang,
      false,
      true
    );

    const refEl = clampedSlotIdx < state.slots.length ? state.slots[clampedSlotIdx].el : null;
    track.insertBefore(newSlot.el, refEl);
    state.slots.splice(clampedSlotIdx, 0, newSlot);

    const filePos = Math.max(0, Math.min(state.currentLines.length, targetFileIdx));
    state.currentLines.splice(filePos, 0, '');

    const topSlot = state.slots[0];
    const bottomSlot = state.slots[state.slots.length - 1];
    const evictBottom = clampedSlotIdx === 0 || bottomSlot.isFiller;
    const shrinkTopMedia = !evictBottom && topSlot.isMediaFrame && (topSlot.rowSpan || 1) > 1;

    void track.offsetHeight;

    newSlot.el.style.height = `${rowH}px`;
    newSlot.el.style.opacity = '1';
    extHost.emit('line:insert', { slot: newSlot });
    if (evictBottom) {
      bottomSlot.el.style.height = '0px';
      bottomSlot.el.style.opacity = '0';
    } else if (shrinkTopMedia) {
      topSlot.rowSpan -= 1;
      topSlot.el.style.height = `${(topSlot.rowSpan * rowH).toFixed(2)}px`;
    } else {
      topSlot.el.style.marginTop = `-${rowH}px`;
      topSlot.el.style.opacity = '0';
    }

    if (!(await sleep(320, gen))) return null;

    newSlot.el.style.height = '';
    if (evictBottom) {
      bottomSlot.el.remove();
      state.slots.pop();
    } else if (!shrinkTopMedia) {
      const topWasFiller = topSlot.isFiller;
      topSlot.el.remove();
      state.slots.shift();
      if (topWasFiller) state.topPad = Math.max(0, state.topPad - 1);
      else state.winStart += 1;
    }

    refreshLineNumbersAndFillers();
    return newSlot;
  }

  async function deleteUpwardAt(delSlotIdx, gen) {
    const delSlot = state.slots[delSlotIdx];
    if (!delSlot || delSlot.isFiller) return true;

    const filePos = state.winStart + (delSlotIdx - state.topPad);
    if (filePos >= 0 && filePos < state.currentLines.length) {
      state.currentLines.splice(filePos, 1);
    }

    const incomingFileIdx = state.winStart + (state.slots.length - 1 - state.topPad);
    let incomingSlot;
    if (incomingFileIdx < state.currentLines.length) {
      incomingSlot = createRealSlot(
        state.currentLines[incomingFileIdx],
        state.currentBaseOffset + incomingFileIdx + 1,
        state.currentKind,
        state.currentLang,
        true
      );
    } else {
      const existingBottomFillers = state.slots.slice(state.topPad).filter((s) => s.isFiller).length;
      incomingSlot = createFillerSlot('bottom', existingBottomFillers);
    }
    track.appendChild(incomingSlot.el);
    state.slots.push(incomingSlot);

    void track.offsetHeight;

    extHost.emit('line:collapse', { slot: delSlot });
    delSlot.el.style.height = '0px';
    delSlot.el.style.opacity = '0';

    if (!(await sleep(320, gen))) return false;

    delSlot.el.remove();
    state.slots.splice(delSlotIdx, 1);

    refreshLineNumbersAndFillers();
    return true;
  }

  async function animateBackspace(slot, fromStr, prefixGraphemes, gen) {
    const g = splitGraphemes(fromStr);
    const delCount = Math.max(0, g.length - prefixGraphemes);
    slot.setState('deleting');
    slot.setContent(fromStr, 'caret-del');
    if (delCount === 0) return true;
    const waitMs = extHost.emitAnticipation('edit:seek', { slot, mode: 'del', text: fromStr });
    if (waitMs > 0) {
      if (!(await sleep(waitMs, gen))) return false;
    }
    extHost.emit('edit:char', { slot, mode: 'del', index: 0, total: delCount, ch: '', text: fromStr });
    if (!(await sleep(120, gen))) return false;

    for (let len = g.length - 1; len >= prefixGraphemes; len--) {
      slot.setContent(g.slice(0, len).join(''), 'caret-del');
      extHost.emit('edit:char', { slot, mode: 'del', index: g.length - len, total: delCount, ch: g[len], text: fromStr });
      const delay = calcCharDelay(PACE.delCharMs, delCount, g[len], PACE.maxDelLineMs);
      if (!(await sleep(delay, gen))) return false;
    }
    return true;
  }

  async function animateType(slot, fullStr, prefixGraphemes, gen) {
    const g = splitGraphemes(fullStr);
    const typeCount = Math.max(0, g.length - prefixGraphemes);
    slot.setState('generating');
    slot.setContent(g.slice(0, prefixGraphemes).join(''), 'caret-gen');
    const waitMs = extHost.emitAnticipation('edit:seek', { slot, mode: 'gen', text: fullStr });
    if (waitMs > 0) {
      if (!(await sleep(waitMs, gen))) return false;
    }
    extHost.emit('edit:char', { slot, mode: 'gen', index: 0, total: typeCount, ch: '', text: fullStr });

    for (let len = prefixGraphemes + 1; len <= g.length; len++) {
      slot.setContent(g.slice(0, len).join(''), 'caret-gen');
      extHost.emit('edit:char', { slot, mode: 'gen', index: len - prefixGraphemes, total: typeCount, ch: g[len - 1], text: fullStr });
      const delay = calcCharDelay(PACE.genCharMs, typeCount, g[len - 1], PACE.maxGenLineMs);
      if (!(await sleep(delay, gen))) return false;
    }

    extHost.emit('line:complete', { slot, text: fullStr });

    // If camera panned horizontally on a long line, pause briefly to read the ending before smoothly gliding back
    const hadPan = slot.lastOverflowPx > 0;
    if (hadPan) {
      slot.setContent(fullStr, null, { keepPan: true });
      slot.setState('regenerated');
      if (!(await sleep(PACE.panReturnHoldMs, gen))) return false;
      slot.setContent(fullStr, null, { smoothReturn: true });
    } else {
      slot.setContent(fullStr, null);
      slot.setState('regenerated');
    }
    return true;
  }

  function sceneTier(sc) {
    const st = sc?.sceneType || 'edit';
    if (st === 'edit') return 1;
    if (st === 'terminal' || st === 'checklist' || st === 'media' || st === 'error') return 2;
    return 3; // inspect, search, mcp, delegate, card
  }

  function applyCardRowStates(scene) {
    const st = scene.sceneType || 'card';
    const realSlots = state.slots.filter((s) => !s.isFiller && !s.isMediaFrame);
    realSlots.forEach((sl, idx) => {
      if (st === 'error') {
        sl.setState(idx === 0 ? 'card-error' : 'idle');
      } else if (st === 'terminal') {
        if (sl.text.startsWith('✗ ')) sl.setState('card-error');
        else if (sl.text.startsWith('⏳ ')) sl.setState('card-running');
        else if (sl.text.startsWith('✓ ')) sl.setState('regenerated');
        else sl.setState('idle');
      } else if (idx === 0) {
        sl.setState('card-accent');
      } else {
        sl.setState('idle');
      }
    });
  }

  async function playMediaScene(scene, gen) {
    syncViewportDimensions();
    const lines = scene.afterLines || [scene.file || 'image'];
    const wasStandby = !state.currentFile && state.currentLines.length === 0;
    state.visualDedent = 0;
    state.playingSceneType = 'media';

    setAccentDot(scene.phase || 'reading');
    if (!(await glideWindowTo(lines, 0, scene, gen, { fastSlide: true }))) return false;

    const mediaSlot = state.slots.find((s) => s.isMediaFrame) || state.slots.find((s) => !s.isFiller);
    if (mediaSlot) {
      extHost.emit('scene:start', { wasStandby, file: scene.file, previewSlot: mediaSlot, isInspect: true, sceneType: 'media', phase: scene.phase || 'reading' });
      mediaSlot.setState('scanning');
      extHost.emit('edit:scan', { slot: mediaSlot, index: 0, total: 1, file: scene.file, sceneType: 'media' });
      if (!(await sleep(420, gen))) return false;
      mediaSlot.setState('idle');
    }
    state.lastScene = scene;
    recordSceneInHistory(scene);
    state.snappedKey = sceneUniqueKey(scene);
    state.playingSceneType = '';
    setAccentDot('done');
    emitSceneDone(scene, 'media');
    refreshFloatingBadge();
    return true;
  }

  async function playStreamScene(scene, gen) {
    syncViewportDimensions();
    const lines = scene.afterLines || scene.beforeLines || [];
    if (lines.length === 0) return true;
    const st = scene.sceneType || 'card';
    const wasStandby = !state.currentFile && state.currentLines.length === 0;
    const isInPlaceUpdate = Boolean(
      scene.replaceKey &&
      scene.replaceKey === state.currentReplaceKey &&
      state.currentKind === (scene.kind || 'card')
    );

    state.visualDedent = 0;
    state.playingSceneType = st;
    setAccentDot(scene.phase || (st === 'error' ? 'error' : st === 'terminal' ? 'running' : 'searching'));

    if (isInPlaceUpdate) {
      replaceActiveBlockInPlace(scene, lines);
    } else {
      const isSameFile = Boolean(state.currentFile && scene.file === state.currentFile);
      if (!(await glideWindowTo(lines, 0, scene, gen, { isSameFile, fastSlide: true }))) return false;
    }

    const realSlots = state.slots.filter((s) => !s.isFiller);
    if (realSlots.length > 0) {
      extHost.emit('scene:start', {
        wasStandby,
        file: scene.file,
        previewSlot: realSlots[0],
        isInspect: true,
        sceneType: st,
        phase: scene.phase || '',
      });
      const scanCount = Math.min(realSlots.length, st === 'terminal' || st === 'error' ? 3 : 4);
      const stride = Math.max(1, Math.floor(realSlots.length / scanCount));
      for (let i = 0, k = 0; i < realSlots.length && k < scanCount; i += stride, k++) {
        if (sceneTier(scene) >= 3 && state.queue.some((q) => sceneTier(q) === 1)) break;
        const sl = realSlots[i];
        sl.setState('scanning');
        extHost.emit('edit:scan', { slot: sl, index: k, total: scanCount, file: scene.file, sceneType: st });
        if (!(await sleep(165, gen))) return false;
      }
      applyCardRowStates(scene);
    }

    state.currentLines = [...lines];
    state.lastScene = scene;
    recordSceneInHistory(scene);
    state.snappedKey = sceneUniqueKey(scene);
    state.playingSceneType = '';
    setAccentDot(scene.status === 'running' ? 'running' : (st === 'error' ? 'error' : 'done'));
    emitSceneDone(scene, st);
    refreshFloatingBadge();
    return true;
  }

  async function playInspectScene(scene, gen) {
    syncViewportDimensions();
    const lines = scene.afterLines || scene.beforeLines || [];
    if (lines.length === 0) return true;
    const wasStandby = !state.currentFile && state.currentLines.length === 0;
    const isSameFile = Boolean(state.currentFile && scene.file === state.currentFile);
    state.visualDedent = computeVisualDedent(lines, [], scene.kind || 'code');
    state.playingSceneType = 'inspect';

    setAccentDot('reading');
    if (!(await glideWindowTo(lines, 0, scene, gen, { isSameFile }))) return false;

    const realSlots = state.slots.filter((s) => !s.isFiller);
    if (realSlots.length === 0) return true;
    extHost.emit('scene:start', { wasStandby, file: scene.file, previewSlot: realSlots[0], isInspect: true, sceneType: 'inspect', phase: 'reading' });

    // Serene optical scan sweep over up to 5 focal lines (zero fake typing!)
    const stepStride = Math.max(1, Math.floor(realSlots.length / 5));
    const sampled = [];
    for (let i = 0; i < realSlots.length && sampled.length < 5; i += stepStride) {
      sampled.push(realSlots[i]);
    }
    for (let i = 0; i < sampled.length; i++) {
      // Yield immediately if a real edit arrived in the queue
      if (state.queue.some((q) => sceneTier(q) === 1)) break;
      const sl = sampled[i];
      sl.setState('scanning');
      extHost.emit('edit:scan', { slot: sl, index: i, total: sampled.length, file: scene.file, sceneType: 'inspect' });
      if (!(await sleep(220, gen))) return false;
      sl.setState('idle');
    }

    state.currentLines = [...lines];
    state.lastScene = scene;
    recordSceneInHistory(scene);
    state.snappedKey = sceneUniqueKey(scene);
    state.playingSceneType = '';
    emitSceneDone(scene, 'inspect');
    refreshFloatingBadge();
    return true;
  }

  async function playScene(scene, gen) {
    const st = scene.sceneType || 'edit';
    if (st === 'inspect') {
      return await playInspectScene(scene, gen);
    }
    if (st === 'media' && scene.mediaId) {
      return await playMediaScene(scene, gen);
    }
    if (st === 'terminal' || st === 'search' || st === 'mcp' || st === 'delegate' || st === 'error' || st === 'card') {
      return await playStreamScene(scene, gen);
    }
    if (st === 'checklist' && (!Array.isArray(scene.beforeLines) || scene.beforeLines.length === 0)) {
      return await playStreamScene(scene, gen);
    }
    state.playingSceneType = st;
    syncViewportDimensions();
    const N = state.windowSize;
    const beforeLines = scene.beforeLines || [];
    const afterLines = scene.afterLines || [];
    const wasStandby = !state.currentFile && state.currentLines.length === 0;
    const isSameFile = Boolean(state.currentFile && (scene.file === state.currentFile || (scene.replaceKey && scene.replaceKey === state.currentReplaceKey)));
    const isNewEmptyFile = beforeLines.length === 0;
    state.visualDedent = computeVisualDedent(beforeLines, afterLines, scene.kind || 'code');

    const ops = fastDiffLines(beforeLines, afterLines);
    const firstChange = ops.find((o) => o.type !== 'eq');
    const firstFocus = firstChange
      ? (firstChange.oldNo !== null ? firstChange.oldNo - 1 : Math.max(0, (firstChange.newNo ?? 1) - 1))
      : 0;
    const startWin = computeWindowStart(beforeLines.length, firstFocus, N);

    const sameVisibleSnapshot =
      isSameFile &&
      (scene.baseLineOffset || 0) === state.currentBaseOffset &&
      startWin === state.winStart &&
      beforeLines.length === state.currentLines.length &&
      beforeLines.every((l, idx) => l === state.currentLines[idx]) &&
      state.slots.slice(state.topPad).every((s) => !s.isFiller && !s.isMediaFrame);

    setAccentDot('orig');
    if (sameVisibleSnapshot) {
      state.currentFile = scene.file;
      state.slots.forEach((s) => {
        if (!s.isFiller) s.setState('idle');
      });
    } else {
      if (!(await glideWindowTo(beforeLines, startWin, scene, gen, { isSameFile }))) return false;
    }

    const bp = currentBackpressureProfile();
    const gapMs = bp.skipTransitionGaps
      ? 0
      : (isNewEmptyFile || st === 'checklist'
          ? PACE.newFileGapMs
          : (isSameFile ? PACE.sameFileGapMs : PACE.stageGapMs));
    setAccentDot('wait');
    const previewSlotIdx = Math.min(state.slots.length - 1, Math.max(0, state.topPad + (firstFocus - state.winStart)));
    const previewSlot = state.slots[previewSlotIdx] || null;
    extHost.emit('scene:start', { wasStandby, file: scene.file, previewSlot, isNewEmptyFile, sceneType: st });
    if (gapMs > 0 && !(await sleep(gapMs, gen))) return false;

    let i = 0;
    let liveDelta = 0;
    while (i < ops.length) {
      if (ops[i].type === 'eq') { i++; continue; }

      const dels = [];
      const adds = [];
      while (i < ops.length && ops[i].type !== 'eq') {
        if (ops[i].type === 'del') dels.push({ op: ops[i] });
        else adds.push({ op: ops[i] });
        i++;
      }

      const plan = planChangeBlockSteps(dels, adds);

      for (const step of plan) {
        if (step.kind === 'rewrite') {
          const { delItem, addItem } = step;
          const liveIdx = (delItem.op.oldNo - 1) + liveDelta;
          if (!(await ensureLineInWindow(liveIdx, scene, gen))) return false;

          const slotIdx = state.topPad + (liveIdx - state.winStart);
          const slot = state.slots[slotIdx];
          if (!slot || slot.isFiller) continue;

          const og = splitGraphemes(delItem.op.text);
          const ng = splitGraphemes(addItem.op.text);
          const prefixG = smartCommonPrefixGraphemes(og, ng);

          if (prefixG < og.length) {
            setAccentDot('del');
            if (!(await animateBackspace(slot, delItem.op.text, prefixG, gen))) return false;
            if (!(await sleep(PACE.turnBeatMs, gen))) return false;
          }

          setAccentDot('gen');
          if (!(await animateType(slot, addItem.op.text, prefixG, gen))) return false;
          state.currentLines[liveIdx] = addItem.op.text;
          if (!(await sleep(170, gen))) return false;
        } else if (step.kind === 'delete') {
          const { delItem } = step;
          const liveIdx = (delItem.op.oldNo - 1) + liveDelta;
          if (!(await ensureLineInWindow(liveIdx, scene, gen))) return false;

          const slotIdx = state.topPad + (liveIdx - state.winStart);
          const slot = state.slots[slotIdx];
          if (!slot || slot.isFiller) continue;

          setAccentDot('del');
          if (!(await animateBackspace(slot, delItem.op.text, 0, gen))) return false;
          slot.setContent('', null);
          if (!(await sleep(140, gen))) return false;
          if (!(await deleteUpwardAt(slotIdx, gen))) return false;
          liveDelta -= 1;
          if (!(await sleep(170, gen))) return false;
        } else if (step.kind === 'insert') {
          const { addItem, beforeDel } = step;
          const targetIdx = beforeDel
            ? (beforeDel.op.oldNo - 1) + liveDelta
            : (addItem.op.newNo - 1);

          const targetSlotIdx = state.topPad + (targetIdx - state.winStart);
          if (targetSlotIdx < 0 || targetSlotIdx > state.windowSize) {
            if (!(await ensureLineInWindow(Math.max(0, targetIdx - 1), scene, gen))) return false;
          }

          setAccentDot('gen');
          const newSlot = await insertUpwardAt(targetIdx, gen);
          if (!newSlot) return false;
          liveDelta += 1;

          const isBlankInsert = !addItem.op.text || !addItem.op.text.trim().length;
          if (!isBlankInsert) {
            if (!(await animateType(newSlot, addItem.op.text, 0, gen))) return false;
          } else {
            newSlot.setContent('', null);
            newSlot.setState('idle');
          }
          const actualSlot = state.slots.indexOf(newSlot);
          const actualFileIdx = state.winStart + (actualSlot - state.topPad);
          if (actualFileIdx >= 0 && actualFileIdx < state.currentLines.length) {
            state.currentLines[actualFileIdx] = addItem.op.text;
          }
          if (!(await sleep(isBlankInsert ? 60 : 140, gen))) return false;
        }
      }
    }

    state.currentLines = [...afterLines];
    state.lastScene = scene;
    recordSceneInHistory(scene);
    state.snappedKey = sceneUniqueKey(scene);
    state.playingSceneType = '';
    setAccentDot('done');
    emitSceneDone(scene, st);
    refreshLineNumbersAndFillers();
    return true;
  }

  function cancelOngoingAnimation() {
    state.runGen += 1;
    state.timers.forEach((id) => clearTimeout(id));
    state.timers = [];
    state.queue = [];
    state.processing = false;
  }

  // Instant, clean "Finale" render when AI stops or no active listener is running
  function snapToFinale(scene, { animateFade = true } = {}) {
    if (!scene) {
      if (state.processing || state.queue.length > 0) {
        cancelOngoingAnimation();
        extHost.emit('scene:finale', { animateFade: Boolean(animateFade) });
        reconcileApertureAtomic();
        setAccentDot(state.currentLines.length > 0 ? 'done' : 'idle');
      }
      return;
    }

    cancelOngoingAnimation();
    extHost.emit('scene:finale', { animateFade: Boolean(animateFade) });
    syncViewportDimensions();
    const N = state.windowSize;
    const st = scene.sceneType || 'edit';
    const beforeLines = scene.beforeLines || [];
    const afterLines = scene.afterLines || [];

    state.currentFile = scene.file || '';
    state.currentKind = scene.kind || 'code';
    state.currentLang = scene.lang || 'ts';
    state.currentSceneType = st;
    state.currentReplaceKey = scene.replaceKey || '';
    state.currentMedia = scene.mediaId ? { mediaId: scene.mediaId, file: scene.file, mime: scene.mediaMime } : null;
    state.currentBaseOffset = scene.baseLineOffset || 0;
    state.currentLines = [...afterLines];
    state.visualDedent = computeVisualDedent(beforeLines, afterLines, state.currentKind);
    state.lastScene = scene;
    recordSceneInHistory(scene);
    state.snappedKey = sceneUniqueKey(scene);

    if (st === 'media' || st === 'terminal' || st === 'search' || st === 'mcp' || st === 'delegate' || st === 'error' || st === 'card') {
      state.winStart = 0;
      reconcileApertureAtomic(true);
      if (st !== 'media') applyCardRowStates(scene);
    } else {
      const ops = fastDiffLines(beforeLines, afterLines);
      const changedNewNos = new Set();
      let focusIdx = Math.max(0, afterLines.length - 1);
      let firstChangedIdx = -1;
      for (const op of ops) {
        if (op.type === 'add' && typeof op.newNo === 'number') {
          changedNewNos.add(op.newNo - 1);
          if (firstChangedIdx < 0) firstChangedIdx = op.newNo - 1;
        }
      }
      if (firstChangedIdx >= 0) {
        focusIdx = firstChangedIdx;
      } else if (afterLines.length > 0) {
        const firstDel = ops.find((o) => o.type === 'del');
        if (firstDel && typeof firstDel.oldNo === 'number') {
          focusIdx = Math.min(afterLines.length - 1, Math.max(0, firstDel.oldNo - 1));
        } else {
          focusIdx = 0;
        }
      }
      state.winStart = computeWindowStart(afterLines.length, focusIdx, N);
      reconcileApertureAtomic(true);
      state.slots.forEach((slot, idx) => {
        if (slot.isFiller || slot.isMediaFrame) return;
        const fileIdx = state.winStart + (idx - state.topPad);
        slot.setState(changedNewNos.has(fileIdx) ? 'regenerated' : 'idle');
      });
    }

    if (animateFade) {
      track.style.opacity = '0.72';
      track.style.transition = 'opacity 220ms ease-out';
      void track.offsetHeight;
      track.style.opacity = '1';
    } else {
      track.style.transition = 'none';
      track.style.opacity = '1';
    }

    setAccentDot(st === 'error' ? 'error' : 'done');
  }

  function flushRafIngressBuffer() {
    state.rafIngressScheduled = false;
    if (state.rafIngressBuffer.length === 0) return;
    const batch = state.rafIngressBuffer.splice(0);

    if (stickyScroll.isPaused()) {
      state.pausedDeferredScenes.push(...batch);
      if (state.pausedDeferredScenes.length > MAX_PENDING_QUEUE * 2) {
        state.pausedDeferredScenes = state.pausedDeferredScenes.slice(-MAX_PENDING_QUEUE * 2);
      }
      stickyScroll.recordPausedIncoming(batch.length);
      return;
    }

    if (flow) {
      const res = flow.applyBurstBackpressure(state.queue, batch, { maxPending: MAX_PENDING_QUEUE });
      state.queue = res.queue;
      state.backpressureTier = res.tierInfo.tier;
      const latest = batch[batch.length - 1];
      if (latest) state.lastScene = latest;
    } else {
      state.queue.push(...batch);
      while (state.queue.length > MAX_PENDING_QUEUE) state.queue.shift();
    }
    drainQueue();
  }

  function enqueueScenes(scenes) {
    if (!Array.isArray(scenes) || scenes.length === 0) return;
    if (stickyScroll.isPaused()) {
      state.pausedDeferredScenes.push(...scenes);
      if (state.pausedDeferredScenes.length > MAX_PENDING_QUEUE * 2) {
        state.pausedDeferredScenes = state.pausedDeferredScenes.slice(-MAX_PENDING_QUEUE * 2);
      }
      stickyScroll.recordPausedIncoming(scenes.length);
      return;
    }
    state.rafIngressBuffer.push(...scenes);
    if (!state.rafIngressScheduled) {
      state.rafIngressScheduled = true;
      if (!document.hidden && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(flushRafIngressBuffer);
      } else {
        setTimeout(flushRafIngressBuffer, 16);
      }
    }
  }

  async function drainQueue() {
    if (state.processing || stickyScroll.isPaused()) return;
    state.processing = true;
    const gen = state.runGen;

    try {
      while (state.queue.length > 0 && gen === state.runGen && !stickyScroll.isPaused()) {
        const next = state.queue.shift();
        let ok = false;
        try {
          ok = await playScene(next, gen);
        } catch {
          // Never let a malformed scene freeze the queue permanently
          reconcileApertureAtomic();
          ok = true;
        }
        if (!ok || gen !== state.runGen || stickyScroll.isPaused()) break;
        if (state.queue.length > 0) {
          const bp = currentBackpressureProfile();
          const gap = bp.skipTransitionGaps ? 32 : (sceneTier(next) >= 2 ? 320 : PACE.nextMs);
          if (!(await sleep(gap, gen))) break;
        }
      }
    } finally {
      if (gen === state.runGen) {
        state.processing = false;
        if (state.queue.length > 0 && !stickyScroll.isPaused()) {
          setTimeout(drainQueue, 32);
        }
      }
    }
  }

  function resetForConversation(nextConv) {
    cancelOngoingAnimation();
    extHost.emit('conversation:reset', { convId: nextConv });
    state.convId = nextConv;
    state.lastSeq = 0;
    state.lastTx = 0;
    state.snappedKey = '';
    state.lastScene = null;
    state.recentScenes = [];
    state.agentActive = false;
    state.agentStatus = 'idle';
    state.activity = null;
    state.thought = null;
    state.inFlight = [];
    state.plan = null;
    state.lastActivitySig = '';
    state.playingSceneType = '';
    state.initialized = false;
    state.currentFile = '';
    state.currentKind = 'code';
    state.currentSceneType = 'edit';
    state.currentReplaceKey = '';
    state.currentMedia = null;
    state.currentLines = [];
    state.currentBaseOffset = 0;
    state.visualDedent = 0;
    state.winStart = 0;
    state.pausedDeferredScenes = [];
    state.rafIngressBuffer = [];
    state.expandedTerminals.clear();
    stickyScroll.reset();
    setAccentDot('idle');
    reconcileApertureAtomic();
  }

  function inferAgentActive(data, candidateScene) {
    if (typeof data?.agentActive === 'boolean') {
      return { active: data.agentActive, status: String(data.agentStatus || (data.agentActive ? 'running' : 'stopped')) };
    }
    // Backward-compatible fallback if older main.mjs hasn't restarted yet
    const ts = Number(candidateScene?.timestamp) || Number(state.lastScene?.timestamp) || 0;
    const fresh = ts > 0 && (Date.now() - ts) <= CLIENT_STALE_FALLBACK_MS;
    return { active: fresh, status: fresh ? 'inferred_active' : 'idle' };
  }

  // ---------- Polling Loop (Strict Main-Conversation Isolation + Dual-Channel Sync) ----------
  let pollTimer = null;
  function scheduleNextPoll() {
    clearTimeout(pollTimer);
    let interval = POLL_ACTIVE_MS;
    if (document.hidden) {
      interval = POLL_HIDDEN_MS;
    } else if (!state.agentActive && !state.processing && state.queue.length === 0) {
      interval = POLL_IDLE_MS;
    }
    pollTimer = setTimeout(pollOnce, interval);
  }

  async function pollOnce() {
    if (state.polling) return;
    state.polling = true;
    try {
      const conv = currentConv();
      if (conv !== state.convId) {
        resetForConversation(conv);
      }

      if (!state.initialized) {
        // Cold open: strictly fetch only scenes belonging to this main conversation (+ its own subagents)
        const params = new URLSearchParams();
        if (conv) params.set('conversationId', conv);
        const convData = await fetchJson(`/api/scenes?${params.toString()}`);
        if (Array.isArray(convData.recentScenes)) {
          for (const rs of convData.recentScenes) {
            if (belongsToConv(rs, conv)) recordSceneInHistory(rs);
          }
        }
        const mine = Array.isArray(convData.scenes)
          ? convData.scenes.filter((s) => belongsToConv(s, conv))
          : [];
        const finaleCandidate =
          (convData.finaleScene && belongsToConv(convData.finaleScene, conv) ? convData.finaleScene : null) ||
          (mine.length > 0 ? mine[mine.length - 1] : null);
        let maxSeq = typeof convData.latestSeq === 'number' ? convData.latestSeq : 0;
        const maxTx = typeof convData.latestTx === 'number' ? convData.latestTx : 0;

        // Also sync global watermark once so subsequent delta polls never replay older other-conv scenes
        if (conv) {
          try {
            const globalData = await fetchJson('/api/scenes');
            if (typeof globalData.latestSeq === 'number' && globalData.latestSeq > maxSeq) {
              maxSeq = globalData.latestSeq;
            }
          } catch {
            // ignore
          }
        }

        const lc = inferAgentActive(convData, finaleCandidate);
        state.agentActive = lc.active;
        state.agentStatus = lc.status;
        state.relay = convData.relay || null;
        state.lastSeq = maxSeq;
        state.lastTx = maxTx;
        state.initialized = true;
        syncAgentActivity(lc.active, convData.activity || null, {
          thought: convData.thought || null,
          inFlight: convData.inFlight || [],
          plan: convData.plan || null,
        });

        if (!lc.active) {
          // AI is already stopped or no active listener -> snap straight to zero-gap stacked finale!
          if (finaleCandidate) {
            snapToFinale(finaleCandidate, { animateFade: false });
          }
        } else if (mine.length > 0) {
          // Seed preceding history silently so the incoming live scene stacks onto real context with zero void!
          const liveTarget = mine[mine.length - 1];
          const liveKey = sceneUniqueKey(liveTarget);
          const backdrop = [...state.recentScenes].reverse().find((s) => sceneUniqueKey(s) !== liveKey && (!liveTarget.replaceKey || s.replaceKey !== liveTarget.replaceKey));
          if (backdrop) {
            snapToFinale(backdrop, { animateFade: false });
          }
          enqueueScenes([liveTarget]);
        } else if (finaleCandidate) {
          snapToFinale(finaleCandidate, { animateFade: false });
        }
      } else {
        // Dual-cursor delta poll (afterSeq + afterTx + delta=1)
        const params = new URLSearchParams();
        if (conv) params.set('rootConversationId', conv);
        params.set('delta', '1');
        params.set('afterSeq', String(state.lastSeq));
        params.set('afterTx', String(state.lastTx));
        const data = await fetchJson(`/api/scenes?${params.toString()}`);

        if (typeof data.latestSeq === 'number' && data.latestSeq > state.lastSeq) {
          state.lastSeq = data.latestSeq;
        }
        if (typeof data.latestTx === 'number' && data.latestTx > state.lastTx) {
          state.lastTx = data.latestTx;
        }
        const fresh = Array.isArray(data.scenes) ? data.scenes : [];
        const mine = fresh.filter((s) => belongsToConv(s, conv));
        for (const s of fresh) {
          if (typeof s.seq === 'number' && s.seq > state.lastSeq) state.lastSeq = s.seq;
          if (typeof s.txSeq === 'number' && s.txSeq > state.lastTx) state.lastTx = s.txSeq;
        }

        const finaleCandidate =
          (data.finaleScene && belongsToConv(data.finaleScene, conv) ? data.finaleScene : null) ||
          (mine.length > 0 ? mine[mine.length - 1] : null) ||
          (state.queue.length > 0 ? state.queue[state.queue.length - 1] : null) ||
          state.lastScene;

        const lc = inferAgentActive(data, finaleCandidate);
        const prevRelayTarget = state.relay?.target?.convId || '';
        const nextRelayTarget = data.relay?.active ? (data.relay?.target?.convId || '') : '';
        const isAutoRelaySwitch = Boolean(
          data.relay?.active &&
          data.relay?.mode !== 'pinned' &&
          nextRelayTarget !== prevRelayTarget
        );

        // Pause automatic subagent camera switching while user has scrolled up to read code!
        const pauseAutoSwitch = stickyScroll.shouldPauseSubagentAutoSwitch() && isAutoRelaySwitch;
        state.agentActive = lc.active;
        state.agentStatus = lc.status;
        const prevCandCount = state.relay?.candidates?.length || 0;
        if (!pauseAutoSwitch) {
          state.relay = data.relay || null;
        } else if (data.relay && state.relay) {
          // Still update candidate badges without switching camera focus
          state.relay = { ...state.relay, candidates: data.relay.candidates || [] };
        }
        if (settingsPopover?.classList.contains('is-open') && (state.relay?.candidates?.length || 0) !== prevCandCount) {
          renderSettingsPopover();
        }
        renderWorkerPillBar();
        if (!pauseAutoSwitch) {
          syncAgentActivity(lc.active, data.activity || null, {
            thought: data.thought || null,
            inFlight: data.inFlight || [],
            plan: data.plan || null,
          });
        }

        if (mine.length > 0) {
          if (pauseAutoSwitch || stickyScroll.isPaused()) {
            state.pausedDeferredScenes.push(...mine);
            stickyScroll.recordPausedIncoming(mine.length);
          } else {
            // Always play newly captured live scenes even if Stop fired right before this poll!
            enqueueScenes(mine);
          }
        } else if (!lc.active && !stickyScroll.isPaused()) {
          // Let any in-flight real edit finish playing gracefully before snapping to finale
          const targetKey = sceneUniqueKey(finaleCandidate);
          if (!state.processing && state.queue.length === 0 && finaleCandidate && targetKey !== state.snappedKey) {
            snapToFinale(finaleCandidate, { animateFade: true });
          }
        }
      }
    } catch {
      // ignore transient network errors
    } finally {
      state.polling = false;
      scheduleNextPoll();
    }
  }

  document.addEventListener('visibilitychange', () => {
    syncVisualPresence(document.hidden);
    extHost.emit('visibility:change', { hidden: document.hidden });
    if (!document.hidden) {
      extHost.loadDiscoveredExtensions();
      if (!state.polling) {
        clearTimeout(pollTimer);
        pollOnce();
      }
    }
  });

  window.addEventListener('pagehide', () => {
    reportPresence(false, true);
  });
  window.addEventListener('beforeunload', () => {
    reportPresence(false, true);
  });

  let resizeDebounce = null;
  const ro = new ResizeObserver(() => {
    syncVisualPresence(false);
    clearTimeout(resizeDebounce);
    resizeDebounce = setTimeout(() => {
      const changedN = syncViewportDimensions();
      extHost.emit('viewport:resize', { width: viewport.clientWidth, height: viewport.clientHeight, rowHeight: state.exactRowH });
      const nextDedent = computeVisualDedent(state.currentLines, [], state.currentKind);
      const changedDedent = nextDedent !== state.visualDedent;
      if (changedDedent) state.visualDedent = nextDedent;
      const isStandby = !state.currentFile && state.currentLines.length === 0;
      const changedStandby = isStandby && shouldUseCompactStandby(state.windowSize) !== state.standbyCompact;
      if (!state.processing && (changedN || changedDedent || changedStandby)) {
        reconcileApertureAtomic();
      }
    }, 80);
  });
  ro.observe(viewport);

  reconcileApertureAtomic();
  startPresenceHeartbeat();
  initRelayConfig();
  // Wait briefly for sub-plugins to mount before first scene playback so scene:start is never missed
  Promise.race([
    extHost.loadDiscoveredExtensions(),
    new Promise((r) => setTimeout(r, 800)),
  ]).finally(() => {
    pollOnce();
  });
})();
