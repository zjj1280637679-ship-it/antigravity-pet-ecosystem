(() => {
  const STICKY_BOTTOM_TOLERANCE_PX = 32;
  const TERMINAL_COLLAPSE_LIMIT = 6;
  const BURST_ACCEL_THRESHOLD = 3;
  const BURST_COLLAPSE_THRESHOLD = 6;

  const READ_ONLY_SCENE_TYPES = new Set(['inspect', 'search', 'mcp', 'card']);
  const HIGH_PRIORITY_SCENE_TYPES = new Set(['edit', 'error', 'terminal', 'checklist']);

  function scenePriority(sc) {
    const st = sc?.sceneType || 'edit';
    if (st === 'edit') return 1;
    if (st === 'error' || st === 'terminal' || st === 'checklist' || st === 'media') return 2;
    return 3;
  }

  function isCollapsibleReadScene(sc) {
    if (!sc || typeof sc !== 'object') return false;
    const st = sc.sceneType || 'edit';
    if (!READ_ONLY_SCENE_TYPES.has(st)) return false;
    if (sc.phase === 'error' || sc.status === 'error') return false;
    return true;
  }

  function resolveQueueBackpressureTier(queueLen) {
    const n = Math.max(0, Math.floor(Number(queueLen) || 0));
    if (n <= 2) {
      return {
        tier: 0,
        label: 'smooth',
        speedMul: 1.0,
        skipTransitionGaps: false,
        fastSlide: false,
        collapseReadOnly: false,
      };
    }
    if (n <= BURST_COLLAPSE_THRESHOLD) {
      return {
        tier: 1,
        label: 'accelerated',
        speedMul: 0.35,
        skipTransitionGaps: true,
        fastSlide: true,
        collapseReadOnly: false,
      };
    }
    return {
      tier: 2,
      label: 'burst_collapse',
      speedMul: 0.2,
      skipTransitionGaps: true,
      fastSlide: true,
      collapseReadOnly: true,
    };
  }

  function shortDisplayFile(file) {
    const raw = String(file || '').trim();
    if (!raw) return '';
    const norm = raw.replace(/\\/g, '/');
    const idx = norm.lastIndexOf('/');
    return idx >= 0 ? norm.slice(idx + 1) : norm;
  }

  function buildCollapsedReadSummaryCard(readScenes) {
    const files = [];
    const seen = new Set();
    let latestTs = 0;
    let latestSeq = 0;
    let latestTx = 0;
    for (const sc of readScenes) {
      const label = shortDisplayFile(sc.file || sc.summary || '');
      if (label && !seen.has(label)) {
        seen.add(label);
        files.push(label);
      }
      if (Number(sc.timestamp) > latestTs) latestTs = Number(sc.timestamp);
      if (Number(sc.seq) > latestSeq) latestSeq = Number(sc.seq);
      if (Number(sc.txSeq) > latestTx) latestTx = Number(sc.txSeq);
    }
    const count = Math.max(files.length, readScenes.length);
    const headline = `已扫描 ${count} 个文件`;
    const recentTail = files.slice(-4).map((f) => `· ${f}`);
    const lastRef = readScenes[readScenes.length - 1] || {};
    return {
      id: `burst-scan-${latestTx || latestSeq || latestTs || Date.now()}`,
      seq: latestSeq || undefined,
      txSeq: latestTx || undefined,
      timestamp: latestTs || Date.now(),
      conversationId: lastRef.conversationId || '',
      rootConversationId: lastRef.rootConversationId || '',
      sceneType: 'card',
      kind: 'card',
      lang: 'text',
      phase: 'reading',
      file: headline,
      summary: headline,
      replaceKey: 'burst-scan-summary',
      beforeLines: [],
      afterLines: [headline, ...recentTail],
      stats: {
        collapsedCount: count,
        files,
        burstSummary: true,
      },
    };
  }

  function applyBurstBackpressure(existingQueue = [], incomingScenes = [], opts = {}) {
    const maxPending = Math.max(4, Number(opts.maxPending) || 12);
    const merged = Array.isArray(existingQueue) ? [...existingQueue] : [];
    const incoming = Array.isArray(incomingScenes) ? incomingScenes : [];

    for (const sc of incoming) {
      if (!sc || typeof sc !== 'object') continue;
      if (sc.replaceKey) {
        const idx = merged.findIndex((q) => q.replaceKey === sc.replaceKey);
        if (idx >= 0) {
          const prev = merged[idx];
          merged[idx] = sc.sceneType === 'checklist' && prev.beforeLines?.length
            ? { ...sc, beforeLines: prev.beforeLines }
            : sc;
          continue;
        }
      }
      const last = merged[merged.length - 1];
      if (
        scenePriority(sc) === 1 &&
        last &&
        scenePriority(last) === 1 &&
        last.file === sc.file &&
        (last.baseLineOffset || 0) === (sc.baseLineOffset || 0)
      ) {
        merged[merged.length - 1] = { ...sc, beforeLines: last.beforeLines };
      } else {
        merged.push(sc);
      }
    }

    const rawDepth = merged.length;
    const tierInfo = resolveQueueBackpressureTier(rawDepth);
    let collapsedCount = 0;
    let out = merged;

    if (tierInfo.collapseReadOnly) {
      // Collapse contiguous read-only bursts into a single live summary card and jump straight to latest edit/error/terminal
      const readBucket = [];
      const important = [];
      for (const sc of merged) {
        if (isCollapsibleReadScene(sc)) {
          readBucket.push(sc);
        } else {
          important.push(sc);
        }
      }
      if (readBucket.length > 0) {
        collapsedCount = readBucket.length;
        const summaryCard = buildCollapsedReadSummaryCard(readBucket);
        // Keep only the latest high-priority items (jump directly to latest Diff/Error/Test result)
        const latestImportant = important.slice(-3);
        out = latestImportant.length > 0 ? [summaryCard, ...latestImportant] : [summaryCard];
      } else if (important.length > maxPending) {
        // Pure edit/terminal storm: keep the newest items up to a snappy cap
        out = important.slice(-4);
      }
    } else if (out.length > maxPending) {
      while (out.length > maxPending) {
        const dropIdx = out.findIndex((q) => scenePriority(q) >= 3);
        if (dropIdx >= 0) out.splice(dropIdx, 1);
        else out.shift();
      }
    }

    return {
      queue: out,
      tierInfo,
      rawDepth,
      collapsedCount,
    };
  }

  function createStickyScrollController(opts = {}) {
    const tolerancePx = Math.max(4, Number(opts.tolerancePx) || STICKY_BOTTOM_TOLERANCE_PX);
    const scheduleRaf = typeof opts.scheduleRaf === 'function'
      ? opts.scheduleRaf
      : (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16));
    const onStateChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : null;

    let isAtBottom = true;
    let isProgrammaticScroll = false;
    let scrollPaused = false;
    let pausedNewCount = 0;

    function notify() {
      if (!onStateChange) return;
      try {
        onStateChange(getState());
      } catch {
        // isolate UI callback errors
      }
    }

    function evaluateAtBottom(metrics) {
      if (!metrics || typeof metrics !== 'object') return true;
      const sh = Number(metrics.scrollHeight) || 0;
      const st = Number(metrics.scrollTop) || 0;
      const ch = Number(metrics.clientHeight) || 0;
      if (sh <= ch + tolerancePx) return true;
      return (sh - st - ch) <= tolerancePx;
    }

    function onScroll(metrics) {
      if (isProgrammaticScroll) return getState();
      const atBottom = evaluateAtBottom(metrics);
      const prevPaused = scrollPaused;
      isAtBottom = atBottom;
      if (!atBottom) {
        scrollPaused = true;
      } else if (scrollPaused) {
        scrollPaused = false;
        pausedNewCount = 0;
      }
      if (prevPaused !== scrollPaused) {
        notify();
      }
      return getState();
    }

    function scrollToBottom(applyScrollFn) {
      isProgrammaticScroll = true;
      isAtBottom = true;
      try {
        if (typeof applyScrollFn === 'function') applyScrollFn();
      } finally {
        scheduleRaf(() => {
          isProgrammaticScroll = false;
        });
      }
      return getState();
    }

    function recordPausedIncoming(count = 1) {
      if (!scrollPaused) return getState();
      const delta = Math.max(0, Math.floor(Number(count) || 0));
      if (delta > 0) {
        pausedNewCount += delta;
        notify();
      }
      return getState();
    }

    function resumeLive(applyScrollFn) {
      const wasPaused = scrollPaused || pausedNewCount > 0;
      scrollPaused = false;
      pausedNewCount = 0;
      isAtBottom = true;
      scrollToBottom(applyScrollFn);
      if (wasPaused) notify();
      return getState();
    }

    function reset() {
      scrollPaused = false;
      pausedNewCount = 0;
      isAtBottom = true;
      isProgrammaticScroll = false;
      notify();
      return getState();
    }

    function getState() {
      return {
        isAtBottom,
        isProgrammaticScroll,
        scrollPaused,
        pausedNewCount,
        pauseSubagentAutoSwitch: scrollPaused,
        tolerancePx,
      };
    }

    return {
      evaluateAtBottom,
      onScroll,
      scrollToBottom,
      recordPausedIncoming,
      resumeLive,
      reset,
      getState,
      isPaused: () => scrollPaused,
      shouldPauseSubagentAutoSwitch: () => scrollPaused,
    };
  }

  function partitionTerminalLines(lines, maxVisible = TERMINAL_COLLAPSE_LIMIT, expanded = false) {
    const src = Array.isArray(lines) ? lines : [];
    const cap = Math.max(2, Math.floor(Number(maxVisible) || TERMINAL_COLLAPSE_LIMIT));
    if (src.length <= cap) {
      return {
        visibleLines: [...src],
        hiddenCount: 0,
        collapsible: false,
        expanded: false,
        totalCount: src.length,
      };
    }
    if (expanded) {
      return {
        visibleLines: [...src],
        hiddenCount: 0,
        collapsible: true,
        expanded: true,
        totalCount: src.length,
      };
    }
    const hasPromptHead = typeof src[0] === 'string' && src[0].startsWith('$ ');
    const visibleLines = hasPromptHead
      ? [src[0], ...src.slice(-(cap - 1))]
      : src.slice(0, cap);
    return {
      visibleLines,
      hiddenCount: src.length - visibleLines.length,
      collapsible: true,
      expanded: false,
      totalCount: src.length,
    };
  }

  const WORKER_PALETTE = [
    '#60a5fa', // blue
    '#34d399', // emerald
    '#f472b6', // pink
    '#fbbf24', // amber
    '#a78bfa', // violet
    '#22d3ee', // cyan
    '#fb7185', // rose
    '#a3e635', // lime
  ];

  function stableWorkerColor(name) {
    const s = String(name || '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return WORKER_PALETTE[Math.abs(h) % WORKER_PALETTE.length];
  }

  function buildWorkerPills({ relay = null, relayConfig = null, agentActive = false, scrollPaused = false } = {}) {
    const candidates = Array.isArray(relay?.candidates) ? relay.candidates : [];
    if (candidates.length === 0) return [];

    const relayActive = Boolean(relay?.active);
    const activeTargetId = relayActive ? String(relay?.target?.convId || '') : '';
    const pinnedConvId = relayConfig?.mode === 'pinned' ? String(relayConfig?.pinnedConvId || '') : '';

    const pills = [
      {
        id: '__main__',
        convId: '',
        label: '主',
        isMain: true,
        active: Boolean(agentActive && !relayActive),
        focused: !relayActive && !pinnedConvId,
        pinned: false,
        statusGlyph: agentActive && !relayActive ? '●' : (!relayActive ? '○' : ''),
        color: '#818cf8',
        autoSwitchPaused: Boolean(scrollPaused),
      },
    ];

    for (const cand of candidates.slice(0, 6)) {
      const cid = String(cand.convId || '');
      if (!cid) continue;
      const label = String(cand.label || cid.slice(0, 8));
      const isFocused = Boolean(activeTargetId && activeTargetId === cid);
      const isPinned = Boolean(pinnedConvId && pinnedConvId === cid);
      const isLive = Boolean(cand.active);
      const deltaCount = Number(cand.pendingCount || cand.sceneCount || 0);
      let statusGlyph = '✓';
      if (cand.hasError) statusGlyph = '!';
      else if (deltaCount > 0 && isLive) statusGlyph = `+${Math.min(99, deltaCount)}`;
      else if (isLive) statusGlyph = '●';

      pills.push({
        id: cid,
        convId: cid,
        label,
        isMain: false,
        active: isLive,
        focused: isFocused,
        pinned: isPinned,
        statusGlyph,
        color: stableWorkerColor(label),
        autoSwitchPaused: Boolean(scrollPaused),
      });
    }

    return pills;
  }

  const api = {
    STICKY_BOTTOM_TOLERANCE_PX,
    TERMINAL_COLLAPSE_LIMIT,
    BURST_ACCEL_THRESHOLD,
    BURST_COLLAPSE_THRESHOLD,
    HIGH_PRIORITY_SCENE_TYPES,
    READ_ONLY_SCENE_TYPES,
    scenePriority,
    isCollapsibleReadScene,
    resolveQueueBackpressureTier,
    applyBurstBackpressure,
    createStickyScrollController,
    partitionTerminalLines,
    stableWorkerColor,
    buildWorkerPills,
  };

  if (typeof window !== 'undefined') window.LiveCanvasFlow = api;
  if (typeof globalThis !== 'undefined') globalThis.LiveCanvasFlow = api;
})();
