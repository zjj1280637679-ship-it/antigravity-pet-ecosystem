(() => {
  // Data-driven, pure, zero-DOM display policy & explainable visibility model.
  // Driven by specs/display-policy.json (loaded via LiveCanvasPetSpecs).
  const FALLBACK_SPEC = {
    defaultPetId: 'sprite-hero',
    modes: [
      { id: 'both',    label: '同显',   title: '画布与桌宠同时出现', patch: { canvasVisible: true, desktopVisible: true, hideDesktopWhenCanvasOpen: false } },
      { id: 'canvas',  label: '仅画布', title: '只在画布显示，隐藏桌宠', patch: { canvasVisible: true, desktopVisible: false, hideDesktopWhenCanvasOpen: false } },
      { id: 'desktop', label: '仅桌宠', title: '只显示桌面宠，画布纯净', patch: { canvasVisible: false, desktopVisible: true, hideDesktopWhenCanvasOpen: false } },
      { id: 'auto',    label: '避让',   title: '开画布时自动隐桌宠，关画布后恢复', patch: { canvasVisible: true, desktopVisible: true, hideDesktopWhenCanvasOpen: true } },
      { id: 'none',    label: '全关',   title: '画布与桌宠都不出现（引擎待命）', patch: { canvasVisible: false, desktopVisible: false, hideDesktopWhenCanvasOpen: false } },
    ],
    reasonCatalog: {
      PET_OFF: '角色已设为关闭（selectedId = off）',
      DOC_HIDDEN: '画布所在标签页/侧栏已不可见，暂停渲染以保持 0% CPU',
      CANVAS_DISABLED_BY_MODE: '当前显示模式关闭了画布角色渲染',
      CANVAS_ENABLED: '画布角色已启用，保持持久待机或跟随响应',
      MANUAL_HIDE: '用户通过托盘或右键菜单手动隐藏了桌宠',
      DESKTOP_DISABLED_BY_MODE: '当前显示模式关闭了桌宠渲染',
      AUTO_YIELD_TO_CANVAS: '避让模式生效：画布处于打开状态，桌宠自动隐身让位',
      DESKTOP_ENABLED: '桌宠已启用，独立运行并订阅后台引擎事件',
    },
    legacyKeyAliases: {
      canvasVisible: 'canvasPetEnabled',
      desktopVisible: 'desktopPetEnabled',
      hideDesktopWhenCanvasOpen: 'autoHideDesktopOnCanvas',
    },
    petDockPolicy: {
      defaultMode: 'bottom_dock',
      sideMarginMinWidthPx: 520,
      dockHeightPx: 58,
      modes: [
        { id: 'bottom_dock', label: '底部停靠', title: '默认零遮挡：宠物停靠在底部专属带中，0 像素覆盖代码行' },
        { id: 'side_margin', label: '侧栏伴随', title: '宽屏（≥520px）时在代码右侧空白处轻伴随，窄屏自动回退底部停靠' },
      ],
    },
  };

  function getSpec() {
    return (typeof globalThis !== 'undefined' && globalThis.LiveCanvasPetSpecs?.displayPolicy) || FALLBACK_SPEC;
  }

  const spec = getSpec();
  const DEFAULT_PET_ID = spec.defaultPetId || 'sprite-hero';
  const DISPLAY_MODES = Object.freeze(
    spec.modes.map((m) => Object.freeze({
      id: m.id,
      label: m.label,
      title: m.title,
      summary: m.summary || m.title,
      patch: Object.freeze({ ...m.patch }),
    }))
  );
  const MODE_BY_ID = new Map(DISPLAY_MODES.map((m) => [m.id, m]));
  const VALID_MODES = new Set(DISPLAY_MODES.map((m) => m.id));

  function getReasonText(code) {
    const cat = getSpec().reasonCatalog || FALLBACK_SPEC.reasonCatalog;
    return cat[code] || String(code || '');
  }

  function normalizePrefs(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const aliases = getSpec().legacyKeyAliases || FALLBACK_SPEC.legacyKeyAliases;

    const selectedId = typeof src.selectedId === 'string' && src.selectedId.trim()
      ? src.selectedId.trim()
      : DEFAULT_PET_ID;

    const variants = src.variants && typeof src.variants === 'object' && !Array.isArray(src.variants)
      ? { ...src.variants }
      : {};

    const canvasVisible = typeof src.canvasVisible === 'boolean'
      ? src.canvasVisible
      : (typeof src[aliases.canvasVisible] === 'boolean' ? src[aliases.canvasVisible] : true);

    const desktopVisible = typeof src.desktopVisible === 'boolean'
      ? src.desktopVisible
      : (typeof src[aliases.desktopVisible] === 'boolean' ? src[aliases.desktopVisible] : true);

    const hideDesktopWhenCanvasOpen = typeof src.hideDesktopWhenCanvasOpen === 'boolean'
      ? src.hideDesktopWhenCanvasOpen
      : (typeof src[aliases.hideDesktopWhenCanvasOpen] === 'boolean' ? src[aliases.hideDesktopWhenCanvasOpen] : false);

    const desktopAmbientStyle = typeof src.desktopAmbientStyle === 'string' && src.desktopAmbientStyle.trim()
      ? src.desktopAmbientStyle.trim()
      : 'aura_orbit';

    const dockSpec = getSpec().petDockPolicy || FALLBACK_SPEC.petDockPolicy;
    const validDockIds = new Set((dockSpec.modes || []).map((m) => m.id));
    const defaultDockMode = dockSpec.defaultMode || 'bottom_dock';
    const rawDockMode = typeof src.petDockMode === 'string' ? src.petDockMode.trim() : '';
    const petDockMode = validDockIds.has(rawDockMode) ? rawDockMode : defaultDockMode;

    return {
      selectedId,
      variants,
      thoughtBubble: typeof src.thoughtBubble === 'boolean' ? src.thoughtBubble : true,
      patrolEnabled: typeof src.patrolEnabled === 'boolean' ? src.patrolEnabled : true,
      desktopAmbientStyle,
      petDockMode,
      canvasVisible: selectedId === 'off' ? false : canvasVisible,
      desktopVisible: selectedId === 'off' ? false : desktopVisible,
      hideDesktopWhenCanvasOpen,
    };
  }

  function resolveEffectivePetDockMode(prefs, viewportWidth = 420) {
    const dockSpec = getSpec().petDockPolicy || FALLBACK_SPEC.petDockPolicy;
    const minWidth = Number(dockSpec.sideMarginMinWidthPx) || 520;
    const p = normalizePrefs(prefs);
    if (p.petDockMode === 'side_margin' && Number(viewportWidth) >= minWidth) {
      return 'side_margin';
    }
    return 'bottom_dock';
  }

  function classifySceneMilestone(ev = {}) {
    const sceneType = String(ev?.sceneType || 'edit').toLowerCase();
    const phase = String(ev?.phase || '').toLowerCase();
    const status = String(ev?.status || '').toLowerCase();
    const stats = ev?.stats && typeof ev.stats === 'object' ? ev.stats : {};
    const file = String(ev?.file || '');
    const shortName = file.includes('/') ? file.split('/').pop() : file;

    if (sceneType === 'error' || phase === 'error' || status === 'error' || (typeof stats.exitCode === 'number' && stats.exitCode !== 0) || Number(stats.failed) > 0) {
      return { trigger: true, kind: 'error', phase: 'error', label: shortName ? `报错 · ${shortName}` : '发现报错', durationMs: 1600 };
    }
    if (ev?.relayChanged || sceneType === 'delegate') {
      const target = String(ev?.relayTarget || '').trim();
      return { trigger: true, kind: 'handoff', phase: 'delegating', label: target ? `接力 ${target}` : '蜂群交棒', durationMs: 1500 };
    }
    if (phase === 'waiting' || status === 'pending') {
      return { trigger: true, kind: 'pending', phase: 'running', label: '等待处理', durationMs: 1500 };
    }
    if (sceneType === 'terminal' && (status === 'done' || status === 'pass' || stats.exitCode === 0 || Number(stats.passed) > 0)) {
      return { trigger: true, kind: 'celebrate', phase: 'celebrate', label: '测试全绿 ✓', durationMs: 1600 };
    }
    // Routine reads / scans / media / summary cards stay calm & low-distraction
    if (sceneType === 'inspect' || sceneType === 'search' || sceneType === 'media' || sceneType === 'card' || sceneType === 'mcp') {
      return { trigger: false, kind: 'calm', phase: 'reading', label: shortName || '', durationMs: 0 };
    }
    if (sceneType === 'edit' && (Number(stats.added) > 0 || Number(stats.removed) > 0)) {
      return { trigger: true, kind: 'edit_done', phase: 'done', label: shortName ? `已更新 ${shortName}` : '编辑完成', durationMs: 1400 };
    }
    return { trigger: false, kind: 'calm', phase: 'done', label: shortName || '', durationMs: 0 };
  }

  function resolveMode(prefs) {
    const p = normalizePrefs(prefs);
    if (p.selectedId === 'off' || (!p.canvasVisible && !p.desktopVisible)) return 'none';
    if (p.canvasVisible && p.desktopVisible) {
      return p.hideDesktopWhenCanvasOpen ? 'auto' : 'both';
    }
    if (p.canvasVisible) return 'canvas';
    return 'desktop';
  }

  function modeToPatch(mode, currentPrefs = null) {
    const def = MODE_BY_ID.get(mode);
    if (!def) return null;
    const cur = normalizePrefs(currentPrefs);
    const activeId = cur.selectedId === 'off' ? DEFAULT_PET_ID : cur.selectedId;
    if (mode === 'none') {
      return { ...def.patch };
    }
    return { selectedId: activeId, ...def.patch };
  }

  function explainCanvasVisibility(prefs, runtime = null) {
    const p = normalizePrefs(prefs);
    const mode = resolveMode(p);
    const modeDef = MODE_BY_ID.get(mode) || DISPLAY_MODES[0];
    if (p.selectedId === 'off') {
      return { visible: false, reasonCode: 'PET_OFF', explain: getReasonText('PET_OFF'), mode, modeLabel: modeDef.label };
    }
    if (runtime?.docHidden) {
      return { visible: false, reasonCode: 'DOC_HIDDEN', explain: getReasonText('DOC_HIDDEN'), mode, modeLabel: modeDef.label };
    }
    if (!p.canvasVisible) {
      return {
        visible: false,
        reasonCode: 'CANVAS_DISABLED_BY_MODE',
        explain: `${getReasonText('CANVAS_DISABLED_BY_MODE')}（当前模式：${modeDef.label}）`,
        mode,
        modeLabel: modeDef.label,
      };
    }
    return {
      visible: true,
      reasonCode: 'CANVAS_ENABLED',
      explain: `${getReasonText('CANVAS_ENABLED')}（当前模式：${modeDef.label}）`,
      mode,
      modeLabel: modeDef.label,
    };
  }

  function explainDesktopVisibility(prefs, runtime = null) {
    const p = normalizePrefs(prefs);
    const mode = resolveMode(p);
    const modeDef = MODE_BY_ID.get(mode) || DISPLAY_MODES[0];
    if (runtime?.manualHidden) {
      return { visible: false, reasonCode: 'MANUAL_HIDE', explain: getReasonText('MANUAL_HIDE'), mode, modeLabel: modeDef.label };
    }
    if (p.selectedId === 'off') {
      return { visible: false, reasonCode: 'PET_OFF', explain: getReasonText('PET_OFF'), mode, modeLabel: modeDef.label };
    }
    if (!p.desktopVisible) {
      return {
        visible: false,
        reasonCode: 'DESKTOP_DISABLED_BY_MODE',
        explain: `${getReasonText('DESKTOP_DISABLED_BY_MODE')}（当前模式：${modeDef.label}）`,
        mode,
        modeLabel: modeDef.label,
      };
    }
    if (p.hideDesktopWhenCanvasOpen && runtime?.canvasOpen) {
      return {
        visible: false,
        reasonCode: 'AUTO_YIELD_TO_CANVAS',
        explain: getReasonText('AUTO_YIELD_TO_CANVAS'),
        mode,
        modeLabel: modeDef.label,
      };
    }
    return {
      visible: true,
      reasonCode: 'DESKTOP_ENABLED',
      explain: `${getReasonText('DESKTOP_ENABLED')}（当前模式：${modeDef.label}）`,
      mode,
      modeLabel: modeDef.label,
    };
  }

  function explainVisibility(prefs, runtime = null) {
    const p = normalizePrefs(prefs);
    const mode = resolveMode(p);
    const modeDef = MODE_BY_ID.get(mode) || DISPLAY_MODES[0];
    const rt = {
      canvasOpen: Boolean(runtime?.canvasOpen),
      docHidden: Boolean(runtime?.docHidden),
      manualHidden: Boolean(runtime?.manualHidden),
    };
    return {
      mode,
      modeLabel: modeDef.label,
      modeSummary: modeDef.summary,
      canvas: explainCanvasVisibility(p, rt),
      desktop: explainDesktopVisibility(p, rt),
      inputs: {
        selectedId: p.selectedId,
        canvasVisible: p.canvasVisible,
        desktopVisible: p.desktopVisible,
        hideDesktopWhenCanvasOpen: p.hideDesktopWhenCanvasOpen,
        ...rt,
      },
    };
  }

  function shouldShowCanvas(prefs, runtime = null) {
    return explainCanvasVisibility(prefs, runtime).visible;
  }

  function shouldShowDesktop(prefs, runtime = null) {
    return explainDesktopVisibility(prefs, runtime).visible;
  }

  const api = {
    DEFAULT_PET_ID,
    DISPLAY_MODES,
    VALID_MODES,
    getReasonText,
    normalizePrefs,
    resolveMode,
    resolveEffectivePetDockMode,
    classifySceneMilestone,
    modeToPatch,
    shouldShowCanvas,
    shouldShowDesktop,
    explainCanvasVisibility,
    explainDesktopVisibility,
    explainVisibility,
  };

  if (typeof window !== 'undefined') window.LiveCanvasPetPolicy = api;
  if (typeof globalThis !== 'undefined') globalThis.LiveCanvasPetPolicy = api;
})();
