(() => {
  const host = window.LiveCanvasHost;
  const registry = window.LiveCanvasPetRegistry;
  if (!host || !registry) return;

  const STORAGE_PET_KEY = 'lc-pet-fx:selected';
  const STORAGE_VARIANT_KEY = 'lc-pet-fx:variants';
  const MAX_PARTICLES = 110;

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeCssColor(val, fallback = '#60a5fa') {
    const s = String(val ?? '').trim();
    return /^#[0-9a-f]{3,8}$/i.test(s) ? s : fallback;
  }

  host.registerExtension({
    id: 'pet-stage-fx',
    mount(api) {
      const overlayRoot = api.getOverlayRoot();
      const dockRoot = typeof api.getDockRoot === 'function' ? api.getDockRoot() : null;
      const controlsRoot = api.getControlsRoot();
      if (!overlayRoot && !dockRoot) return () => {};

      const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const policy = window.LiveCanvasPetPolicy;
      const dockPolicySpec = window.LiveCanvasPetSpecs?.displayPolicy?.petDockPolicy || {
        defaultMode: 'bottom_dock',
        sideMarginMinWidthPx: 520,
        dockHeightPx: 58,
        modes: [
          { id: 'bottom_dock', label: '底部停靠', title: '默认零遮挡：宠物停靠在底部专属带中，0 像素覆盖代码行' },
          { id: 'side_margin', label: '侧栏伴随', title: '宽屏（≥520px）时在代码右侧空白处轻伴随，窄屏自动回退底部停靠' },
        ],
      };

      // Own isolated Retina <canvas> mounted in bottom dock (default, zero occlusion) or side overlay (wide panes >=520px)
      const canvas = document.createElement('canvas');
      canvas.className = 'petfx-canvas';
      const ctx = canvas.getContext('2d');

      let petDockMode = dockPolicySpec.defaultMode || 'bottom_dock';
      let activeMountHost = null;
      let vw = api.getViewport().width || 420;
      let vh = api.getViewport().height || 560;
      let dpr = Math.min(window.devicePixelRatio || 1, 2);

      function getEffectiveDockMode() {
        if (!dockRoot) return 'side_margin';
        const vpW = api.getViewport().width || 420;
        if (policy && typeof policy.resolveEffectivePetDockMode === 'function') {
          return policy.resolveEffectivePetDockMode({ petDockMode }, vpW);
        }
        return petDockMode === 'side_margin' && vpW >= (dockPolicySpec.sideMarginMinWidthPx || 520)
          ? 'side_margin'
          : 'bottom_dock';
      }

      function isBottomDocked() {
        return getEffectiveDockMode() === 'bottom_dock' && Boolean(dockRoot);
      }

      function syncCanvasMount(forceResize = false) {
        const docked = isBottomDocked();
        const targetHost = docked ? dockRoot : overlayRoot;
        if (targetHost && activeMountHost !== targetHost) {
          targetHost.appendChild(canvas);
          activeMountHost = targetHost;
          canvas.classList.toggle('is-docked', docked);
          forceResize = true;
        }
        if (typeof api.setDockActive === 'function') {
          api.setDockActive(docked && shouldShowCanvasNow());
        }
        if (!docked && typeof api.setDockStatus === 'function') {
          api.setDockStatus({ text: '', visible: false });
        }
        if (forceResize) resizeCanvas();
      }

      function resizeCanvas() {
        const docked = isBottomDocked();
        if (docked && dockRoot) {
          const layout = typeof api.getLayoutInfo === 'function' ? api.getLayoutInfo() : null;
          vw = dockRoot.clientWidth || layout?.dockWidth || 88;
          vh = dockRoot.clientHeight || dockPolicySpec.dockHeightPx || 58;
        } else {
          const v = api.getViewport();
          vw = v.width || 420;
          vh = v.height || 560;
        }
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.max(1, Math.round(vw * dpr));
        canvas.height = Math.max(1, Math.round(vh * dpr));
        if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      if (dockRoot) {
        dockRoot.appendChild(canvas);
        activeMountHost = dockRoot;
        canvas.classList.add('is-docked');
      } else {
        overlayRoot.appendChild(canvas);
        activeMountHost = overlayRoot;
      }
      resizeCanvas();

      // Load saved pet choice ('off' or canonical Art Class id); default flagship is 'sprite-hero' ('gemini-neon')
      const DEFAULT_PET_ID = 'sprite-hero';
      const DEFAULT_VARIANT_ID = 'gemini-neon';
      const DEFAULT_MIGRATE_KEY = 'lc-pet-fx:taxonomy-v2';
      let selectedId = DEFAULT_PET_ID;
      let selectedVariants = { [DEFAULT_PET_ID]: DEFAULT_VARIANT_ID };
      const collapsedGroups = new Set();

      function migrateVariantsMap(rawMap) {
        const out = {};
        if (!rawMap || typeof rawMap !== 'object') return out;
        for (const [k, v] of Object.entries(rawMap)) {
          if (typeof v !== 'string' || !v.trim()) continue;
          if (k === 'spider') {
            if (!out.arthropod) out.arthropod = v.trim();
          } else if (k === 'gemini-neon') {
            if (!out['sprite-hero']) out['sprite-hero'] = v.trim() === 'blackcat' ? 'blackcat' : 'gemini-neon';
          } else {
            out[k] = v.trim();
          }
        }
        return out;
      }

      function resolveSelection(rawId, rawVariant = '') {
        if (rawId === 'off') return { id: 'off', variant: '' };
        if (typeof registry.resolveAlias === 'function') {
          const aliased = registry.resolveAlias(rawId, rawVariant);
          if (aliased) return aliased;
        }
        if (rawId && registry.has?.(rawId)) {
          const pet = registry.get(rawId);
          return { id: pet.id, variant: registry.getVariant(pet, rawVariant)?.id || '' };
        }
        return null;
      }

      try {
        let rawParsedVars = {};
        const rawVars = window.localStorage.getItem(STORAGE_VARIANT_KEY);
        if (rawVars) {
          const parsed = JSON.parse(rawVars);
          if (parsed && typeof parsed === 'object') {
            rawParsedVars = parsed;
            selectedVariants = { ...selectedVariants, ...migrateVariantsMap(parsed) };
          }
        }
        const saved = window.localStorage.getItem(STORAGE_PET_KEY);
        const migrated = window.localStorage.getItem(DEFAULT_MIGRATE_KEY) === '1';
        if (!saved) {
          selectedId = DEFAULT_PET_ID;
          selectedVariants[DEFAULT_PET_ID] = selectedVariants[DEFAULT_PET_ID] || DEFAULT_VARIANT_ID;
          window.localStorage.setItem(STORAGE_PET_KEY, selectedId);
          window.localStorage.setItem(STORAGE_VARIANT_KEY, JSON.stringify(selectedVariants));
          window.localStorage.setItem(DEFAULT_MIGRATE_KEY, '1');
        } else if (saved === 'off') {
          selectedId = 'off';
        } else {
          const preResolved = resolveSelection(saved, '');
          const rawVar =
            (typeof rawParsedVars[saved] === 'string' && rawParsedVars[saved]) ||
            (preResolved && selectedVariants[preResolved.id]) ||
            '';
          const resolved = resolveSelection(saved, rawVar);
          if (resolved && resolved.id) {
            selectedId = resolved.id;
            if (resolved.variant) selectedVariants[resolved.id] = resolved.variant;
            if (!migrated || resolved.id !== saved) {
              window.localStorage.setItem(STORAGE_PET_KEY, selectedId);
              window.localStorage.setItem(STORAGE_VARIANT_KEY, JSON.stringify(selectedVariants));
              window.localStorage.setItem(DEFAULT_MIGRATE_KEY, '1');
            }
          }
        }
      } catch {
        // ignore
      }

      function getActiveVariant(pet) {
        if (!pet || !Array.isArray(pet.variants) || pet.variants.length === 0) return null;
        return registry.getVariant(pet, selectedVariants[pet.id]);
      }

      function getActiveVariantId(pet) {
        return getActiveVariant(pet)?.id || '';
      }

      function getPetDisplayMeta(pet) {
        if (!pet) return null;
        const v = getActiveVariant(pet);
        return {
          name: v?.name || pet.name,
          shortName: v?.shortName || pet.shortName,
          tagline: v?.tagline || pet.tagline,
          accent: v?.accent || pet.accent,
          accentLight: v?.accentLight || pet.accentLight || v?.accent || pet.accent,
          icon: v?.icon || pet.icon,
          variantId: v?.id || '',
        };
      }

      if (window.LiveCanvasPetAssets) {
        window.LiveCanvasPetAssets.configure({
          resolveExtAsset: (rel, id = 'pet-stage-fx') =>
            typeof api.getAssetUrl === 'function' ? api.getAssetUrl(id, rel) : `/api/ext-asset?id=${encodeURIComponent(id)}&file=${encodeURIComponent(rel)}`,
          resolveBundleAsset: (slug, rel) =>
            typeof api.getCustomBundleAssetUrl === 'function'
              ? api.getCustomBundleAssetUrl(slug, rel)
              : `/api/custom-bundle-asset?slug=${encodeURIComponent(slug)}&file=${encodeURIComponent(rel)}`,
        });
      }

      // Canvas-only prefs owned by Live Canvas Code Pet (Desktop Pet is now a 100% separate plugin: desktop-pet!)
      let thoughtBubbleEnabled = true;
      let patrolEnabled = false;
      let canvasPetEnabled = true;
      let desktopPetEnabled = false;
      let autoHideDesktopOnCanvas = false;
      let lastPrefsRev = 0;
      let suppressingSync = false;

      function currentPolicySnapshot() {
        return {
          selectedId,
          variants: { ...selectedVariants },
          thoughtBubble: thoughtBubbleEnabled,
          patrolEnabled,
          petDockMode,
          canvasVisible: canvasPetEnabled,
          desktopVisible: desktopPetEnabled,
          hideDesktopWhenCanvasOpen: autoHideDesktopOnCanvas,
        };
      }

      function getDisplayMode() {
        return policy ? policy.resolveMode(currentPolicySnapshot()) : 'both';
      }

      function pushSharedPrefsPatch(patch) {
        if (suppressingSync || !patch || typeof patch !== 'object' || typeof api.setExtPrefs !== 'function') return;
        api.setExtPrefs('pet-stage-fx', patch).then((rec) => {
          if (rec && typeof rec.rev === 'number' && rec.rev > lastPrefsRev) {
            lastPrefsRev = rec.rev;
          }
        }).catch(() => {});
      }

      // Data-driven Engine-synced toggle & choice controls (minimal scoped patches — never clobber sibling surface prefs!)
      const sharedSettings = window.LiveCanvasPetSpecs?.displayPolicy?.sharedSettings || {};
      const bubbleMeta = sharedSettings.thoughtBubble || { id: 'thought-bubble', group: 'thought', label: '角色漫画气泡', description: '角色头顶浮现思考漫画气泡' };
      const modeMeta = sharedSettings.displayMode || { id: 'display-mode', group: 'display', label: '画布与桌宠显示模式' };
      const patrolMeta = sharedSettings.patrolEnabled || { id: 'desktop-patrol', group: 'display', label: '桌宠底部巡游', description: '待机时在桌面底边轻缓踱步' };

      // 1) Thought section: comic bubble toggle (minimal single-key patch)
      const bubbleToggleHandle = typeof api.registerDisplayToggle === 'function'
        ? api.registerDisplayToggle({
            id: bubbleMeta.id,
            group: bubbleMeta.group,
            label: bubbleMeta.label,
            description: bubbleMeta.description,
            defaultValue: true,
            persistLocal: false,
            onChange: (val) => {
              thoughtBubbleEnabled = Boolean(val);
              if (!thoughtBubbleEnabled) rt.thoughtAlpha = 0;
              pushSharedPrefsPatch({ thoughtBubble: thoughtBubbleEnabled });
              ensureLoop();
            },
          })
        : null;

      // 2) Display section: Pure Canvas Code-Pet toggle (Desktop Pet has its own standalone plugin & settings UI!)
      const displayModeHandle = typeof api.registerDisplayToggle === 'function'
        ? api.registerDisplayToggle({
            id: 'canvas-pet-visible',
            group: 'display',
            label: '画布代码宠物',
            description: '在 Live Canvas 代码区显示独立代码宠物（桌宠由独立插件 desktop-pet 管理）',
            defaultValue: true,
            persistLocal: false,
            onChange: (val) => {
              applyDisplayMode(val ? 'canvas' : 'none', { previewIfEnabled: Boolean(val) });
            },
          })
        : null;
      const dockMeta = sharedSettings.petDockMode || {
        id: 'pet-dock-mode',
        group: 'display',
        label: '画布宠物停靠位置',
        description: '默认底部专属带零遮挡，宽屏 ≥520px 可切换侧栏伴随',
      };
      const dockModeHandle = typeof api.registerDisplayChoice === 'function'
        ? api.registerDisplayChoice({
            id: dockMeta.id,
            group: dockMeta.group,
            label: dockMeta.label,
            description: dockMeta.description,
            options: (dockPolicySpec.modes || []).map((m) => ({
              value: m.id,
              label: m.label,
              title: m.title,
            })),
            value: petDockMode,
            onChange: (val) => {
              petDockMode = val === 'side_margin' ? 'side_margin' : 'bottom_dock';
              syncCanvasMount(true);
              pushSharedPrefsPatch({ petDockMode });
              if (rt.active) {
                rt.petState = null;
                enterIdlePerch({ snap: true, silent: true });
              }
            },
          })
        : null;
      const patrolToggleHandle = null;

      // Runtime stage state owned 100% by this sub-plugin (lifecycle governed by LiveCanvasCompanionFsm)
      const perchSolver = window.LiveCanvasPerchSolver;
      const fsm = window.LiveCanvasCompanionFsm.createCompanionFsm({
        surface: 'canvas',
        initialPrefs: currentPolicySnapshot(),
        initialRuntime: {
          hydrated: false,
          docHidden: Boolean(document.hidden),
          canvasOpen: !document.hidden,
        },
        nowMs: Date.now(),
      });

      const rt = {
        active: false,
        fadingOut: false,
        alpha: 0,
        mode: 'idle', // 'idle' | 'seek' | 'gen' | 'del' | 'insert' | 'done'
        casting: false,
        time: 0,
        prefsHydrated: false,
        pointerX: vw * 0.4,
        pointerY: vh * 0.5,
        pointerSeenAt: -99,
        openTopHorizon: 0,
        horizonCheckedAt: -99,
        lastPerch: null,
        target: { x: vw * 0.5, y: vh * 0.5, rowTop: vh * 0.5 - 16, rowHeight: 32, rowY: vh * 0.5, rowLeft: 56, rowRight: vw - 16, text: '' },
        anchor: { x: vw * 0.55, y: vh * 0.5, lookX: vw * 0.5, lookY: vh * 0.5 },
        lastRowY: -999,
        anchorFrozenUntil: 0,
        lastRelayTarget: '',
        milestoneReaction: null, // { kind, phase, label, until }
        petId: selectedId,
        petVariant: '',
        petState: null,
        demoTimer: null,
        demoRunId: 0,
        demoActive: false,
        activityPhase: '',
        thoughtText: '',
        thoughtPhase: 'thinking',
        thoughtAlpha: 0,
        thoughtUntil: 0,
        scanRow: null,
        scanUntil: 0,
        particles: [],
        rings: [],
        waves: [],
      };

      let rafId = 0;
      let lastTs = 0;

      function isLight() {
        return api.getTheme() === 'light';
      }

      function shouldShowCanvasNow() {
        return policy ? policy.shouldShowCanvas(currentPolicySnapshot(), { docHidden: Boolean(document.hidden) }) : (canvasPetEnabled && selectedId !== 'off' && !document.hidden);
      }

      function currentPet() {
        if (!shouldShowCanvasNow()) {
          return null;
        }
        return registry.get(selectedId);
      }

      function selectedPetDef() {
        if (selectedId === 'off') return null;
        return registry.get(selectedId);
      }

      function stopDemo() {
        rt.demoRunId += 1;
        rt.demoActive = false;
        if (rt.demoTimer) { clearTimeout(rt.demoTimer); rt.demoTimer = null; }
      }

      function clearTransientOverlay() {
        rt.casting = false;
        rt.activityPhase = '';
        rt.thoughtText = '';
        rt.thoughtUntil = 0;
        rt.scanRow = null;
        rt.scanUntil = 0;
      }

      function ensureLoop() {
        if (rafId || document.hidden) return;
        lastTs = performance.now();
        rafId = requestAnimationFrame(tick);
      }

      function stopAndClear() {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        if (ctx) ctx.clearRect(0, 0, vw, vh);
      }

      // Shared FX helper passed to every pet archetype
      const fxHelper = {
        reducedMotion,
        pushParticle(p) {
          if (reducedMotion || selectedId === 'off') return;
          if (rt.particles.length >= MAX_PARTICLES) rt.particles.shift();
          rt.particles.push(p);
          ensureLoop();
        },
        emitBurst(x, y, count, colors, opts = null) {
          if (reducedMotion || selectedId === 'off') return;
          const spdMul = opts?.speed ?? 1;
          const kind = opts?.kind || 'mix';
          const gravity = opts?.gravity ?? 24;
          for (let i = 0; i < count; i++) {
            const ang = (Math.PI * 2 * i) / Math.max(1, count) + (Math.random() - 0.5) * 0.55;
            const spd = (24 + Math.random() * 44) * spdMul;
            const k = kind === 'mix' ? (i % 2 === 0 ? 'star' : 'mote') : kind;
            fxHelper.pushParticle({
              kind: k,
              x,
              y,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - (opts?.lift ?? 8),
              gravity,
              drag: opts?.drag ?? 0.92,
              size: k === 'star' ? (3.0 + Math.random() * 2.3) : k === 'feather' ? (5.0 + Math.random() * 2.5) : (1.5 + Math.random() * 1.2),
              rot: Math.random() * Math.PI,
              vrot: (Math.random() - 0.5) * 4.5,
              life: 0,
              maxLife: (opts?.life ?? 0.42) + Math.random() * 0.24,
              color: colors[i % colors.length],
              glyph: opts?.glyph || null,
            });
          }
        },
        emitRing(x, y, color, maxR = 14) {
          if (reducedMotion || selectedId === 'off') return;
          rt.rings.push({ x, y, r: 2.5, maxR, life: 0, maxLife: 0.4, color });
          ensureLoop();
        },
        emitWave(y, x0, x1, color) {
          if (reducedMotion || selectedId === 'off') return;
          rt.waves.push({ y, x0, x1, life: 0, maxLife: 0.45, color });
          ensureLoop();
        },
      };

      function measureOpenTopHorizon(force = false) {
        if (!force && (rt.time - rt.horizonCheckedAt) < 0.28) {
          return rt.openTopHorizon;
        }
        rt.horizonCheckedAt = rt.time;
        const el = api.getViewport().el;
        if (!el || typeof el.querySelector !== 'function') {
          rt.openTopHorizon = 0;
          return 0;
        }
        const realRow = el.querySelector('.slot-row:not(.is-filler)');
        if (!realRow) {
          rt.openTopHorizon = 0;
          return 0;
        }
        const vr = el.getBoundingClientRect();
        const rr = realRow.getBoundingClientRect();
        rt.openTopHorizon = Math.max(0, rr.top - vr.top);
        return rt.openTopHorizon;
      }

      function computeIdlePerch(pet, time = rt.time, forceMeasure = false) {
        const topHorizon = measureOpenTopHorizon(forceMeasure);
        const solved = perchSolver.solveIdlePerch({
          petId: pet?.id || '',
          variantId: getActiveVariantId(pet),
          isCustomAtlas: Boolean(pet?.isCustomAtlas),
          viewport: { width: vw, height: vh },
          openTopHorizon: topHorizon,
          time,
          reducedMotion,
          pointer: { x: rt.pointerX, y: rt.pointerY, seenAt: rt.pointerSeenAt },
        });
        rt.lastPerch = solved;
        return solved;
      }

      function ensurePetSpawned(fromStandby = false, opts = null) {
        const pet = currentPet();
        if (!pet) return null;
        rt.fadingOut = false;
        syncCanvasMount(false);
        const vp = isBottomDocked() ? { width: vw, height: vh } : api.getViewport();
        vw = vp.width || vw;
        vh = vp.height || vh;

        const activeVarId = getActiveVariantId(pet);
        if (!rt.active || rt.petId !== pet.id || rt.petVariant !== activeVarId || !rt.petState) {
          const spawnPos = opts?.spawnPos
            ? { x: opts.spawnPos.x, y: opts.spawnPos.y }
            : (fromStandby
                ? { x: vw * 0.68, y: vh * 0.34 }
                : { x: Math.max(80, vw - 66), y: Math.min(vh * 0.35, 160) });
          rt.petId = pet.id;
          rt.petVariant = activeVarId;
          rt.petState = pet.createState(spawnPos, { width: vw, height: vh }, activeVarId);
          rt.active = true;
          rt.alpha = 0.05;
          if (!opts?.silent) {
            const dm = getPetDisplayMeta(pet);
            const accent = isLight() ? dm.accentLight : dm.accent;
            fxHelper.emitBurst(spawnPos.x, spawnPos.y, 7, [accent, '#60a5fa', '#c4b5fd'], { speed: 0.8 });
          }
        }
        ensureLoop();
        return pet;
      }

      function enterIdlePerch(opts = null) {
        if (!shouldShowCanvasNow()) {
          dismiss(false);
          return;
        }
        rt.fadingOut = false;
        clearTransientOverlay();
        rt.mode = 'idle';

        const pet = currentPet();
        if (!pet) return;
        const vp = api.getViewport();
        vw = vp.width || vw;
        vh = vp.height || vh;
        const perch = computeIdlePerch(pet, rt.time, true);
        const activeVarId = getActiveVariantId(pet);
        const alreadyAlive = rt.active && rt.petId === pet.id && rt.petVariant === activeVarId && Boolean(rt.petState);

        if (!alreadyAlive || opts?.snap) {
          rt.active = false;
          rt.petState = null;
          ensurePetSpawned(false, { spawnPos: { x: perch.x, y: perch.y }, silent: Boolean(opts?.silent) });
        } else {
          ensureLoop();
        }

        rt.anchor = perch;
        rt.target = {
          ...rt.target,
          x: perch.lookX,
          y: perch.lookY,
          rowY: perch.lookY,
        };
      }

      // Single authoritative reconciler turning every FSM transition outcome into stage rendering state
      function applyFsmOutcome(res, opts = null) {
        if (!res) return;
        const intent = res.renderIntent;
        const phase = res.state.phase;
        rt.prefsHydrated = Boolean(res.state.runtime.hydrated);

        if (!intent.shouldRender) {
          dismiss(false);
          return;
        }

        if (phase === 'idle') {
          if (res.transition?.ruleId === 'T_TIMER_SETTLE_TO_IDLE' && res.transition?.from === 'celebrating' && rt.active && rt.petState) {
            const pet = currentPet();
            if (pet) {
              const pos = rt.petState.pos || rt.anchor;
              const accent = isLight() ? (pet.accentLight || pet.accent) : pet.accent;
              fxHelper.emitBurst(pos.x, pos.y, 6, [accent, '#60a5fa', '#fde047'], { speed: 0.72 });
            }
          }
          enterIdlePerch({ snap: Boolean(opts?.snap) || !rt.active, silent: opts?.silent !== false });
          return;
        }

        if (phase === 'celebrating') {
          rt.casting = false;
          rt.mode = 'done';
          ensurePetSpawned(false, { silent: true });
          return;
        }

        if (phase === 'editing') {
          rt.casting = true;
          ensurePetSpawned(false, { silent: Boolean(opts?.silent) });
          return;
        }

        if (phase === 'scanning' || phase === 'thinking' || phase === 'waiting' || phase === 'failed') {
          rt.casting = false;
          rt.mode = 'seek';
          ensurePetSpawned(Boolean(opts?.fromStandby), { silent: Boolean(opts?.silent) });
          return;
        }

        if (phase === 'showcase') {
          ensureLoop();
        }
      }

      function syncAnchor(pet) {
        if (!pet || !rt.petState) return;
        rt.anchor = pet.computeAnchor(rt.target, { width: vw, height: vh }, rt.petState);
      }

      function updateCommonFx(dt) {
        // 1. Horizontal weave waves
        for (let i = rt.waves.length - 1; i >= 0; i--) {
          const w = rt.waves[i];
          w.life += dt;
          if (w.life >= w.maxLife) { rt.waves.splice(i, 1); continue; }
          const p = w.life / w.maxLife;
          const ease = 1 - Math.pow(1 - p, 3);
          const curX = w.x0 + (w.x1 - w.x0) * ease;
          const grad = ctx.createLinearGradient(w.x0, w.y, curX, w.y);
          grad.addColorStop(0, 'rgba(0,0,0,0)');
          grad.addColorStop(0.72, w.color);
          grad.addColorStop(1, isLight() ? w.color : '#ffffff');
          ctx.save();
          ctx.globalAlpha = (1 - p) * (isLight() ? 0.36 : 0.48);
          ctx.strokeStyle = grad;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.moveTo(w.x0, w.y);
          ctx.lineTo(curX, w.y);
          ctx.stroke();
          ctx.restore();
        }

        // 2. Expanding spell rings
        for (let i = rt.rings.length - 1; i >= 0; i--) {
          const rg = rt.rings[i];
          rg.life += dt;
          if (rg.life >= rg.maxLife) { rt.rings.splice(i, 1); continue; }
          const p = rg.life / rg.maxLife;
          const rad = rg.r + (rg.maxR - rg.r) * (1 - Math.pow(1 - p, 3));
          ctx.save();
          ctx.strokeStyle = rg.color;
          ctx.globalAlpha = (1 - p) * 0.56;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.arc(rg.x, rg.y, rad, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // 3. Particles (stars, feathers, glyphs, paws, embers, motes)
        for (let i = rt.particles.length - 1; i >= 0; i--) {
          const pt = rt.particles[i];
          pt.life += dt;
          if (pt.life >= pt.maxLife) { rt.particles.splice(i, 1); continue; }
          pt.vx *= Math.pow(pt.drag, dt * 60);
          pt.vy = pt.vy * Math.pow(pt.drag, dt * 60) + pt.gravity * dt;
          pt.x += pt.vx * dt;
          pt.y += pt.vy * dt;
          pt.rot += pt.vrot * dt;

          const p = pt.life / pt.maxLife;
          const alpha = p < 0.14 ? (p / 0.14) : (1 - (p - 0.14) / 0.86);
          ctx.save();
          ctx.globalAlpha = Math.max(0, alpha * (isLight() ? 0.88 : 0.95));
          ctx.fillStyle = pt.color;
          if (pt.kind === 'star' || pt.kind === 'ember') {
            registry.draw.drawSparkStar(ctx, pt.x, pt.y, pt.size * (1 - p * 0.3), pt.rot);
          } else if (pt.kind === 'feather') {
            ctx.translate(pt.x, pt.y);
            ctx.rotate(pt.rot);
            ctx.beginPath();
            ctx.ellipse(0, 0, pt.size, pt.size * 0.34, 0, 0, Math.PI * 2);
            ctx.fill();
          } else if (pt.kind === 'glyph' && pt.glyph) {
            ctx.font = `700 ${Math.max(9, Math.round(pt.size * 2.8))}px Consolas, monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(pt.glyph, pt.x, pt.y);
          } else if (pt.kind === 'slash') {
            ctx.strokeStyle = pt.color;
            ctx.lineWidth = 2.0;
            ctx.lineCap = 'round';
            ctx.translate(pt.x, pt.y);
            ctx.rotate(pt.rot);
            ctx.beginPath();
            ctx.arc(0, 0, pt.size * 2.6, -0.7, 0.7);
            ctx.stroke();
          } else {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, Math.max(0.7, pt.size * (1 - p * 0.38)), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }

      function drawRoundedRectPath(c, x, y, w, h, r) {
        const rr = Math.min(r, w * 0.5, h * 0.5);
        c.beginPath();
        c.moveTo(x + rr, y);
        c.lineTo(x + w - rr, y);
        c.quadraticCurveTo(x + w, y, x + w, y + rr);
        c.lineTo(x + w, y + h - rr);
        c.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
        c.lineTo(x + rr, y + h);
        c.quadraticCurveTo(x, y + h, x, y + h - rr);
        c.lineTo(x, y + rr);
        c.quadraticCurveTo(x, y, x + rr, y);
        c.closePath();
      }

      function wrapBubbleLines(c, rawText, maxW) {
        const clean = String(rawText || '').replace(/\s+/g, ' ').trim();
        if (!clean) return [];
        const chars = Array.from(clean);
        const lines = [];
        let cur = '';
        for (let i = 0; i < chars.length; i++) {
          const next = cur + chars[i];
          if (c.measureText(next).width > maxW && cur.length > 0) {
            if (lines.length === 1) {
              // Second and final line: fit with ellipsis
              let trimmed = cur;
              while (trimmed.length > 1 && c.measureText(trimmed + '…').width > maxW) {
                trimmed = trimmed.slice(0, -1);
              }
              lines.push(trimmed + '…');
              return lines;
            }
            lines.push(cur);
            cur = chars[i] === ' ' ? '' : chars[i];
          } else {
            cur = next;
          }
        }
        if (cur) lines.push(cur);
        return lines.slice(0, 2);
      }

      function phaseDotColor(phase, accent, light) {
        if (phase === 'error') return light ? '#dc2626' : '#fb7185';
        if (phase === 'running') return light ? '#d97706' : '#fbbf24';
        if (phase === 'searching' || phase === 'browsing' || phase === 'reading') return light ? '#0284c7' : '#38bdf8';
        if (phase === 'delegating') return light ? '#db2777' : '#f472b6';
        if (phase === 'mcp') return light ? '#4f46e5' : '#818cf8';
        return accent || (light ? '#7c3aed' : '#a78bfa');
      }

      function drawComicThoughtBubble(c, headX, headY, text, alpha, accent, light, time) {
        if (!text || alpha <= 0.02) return;
        c.save();
        c.globalAlpha = alpha;
        c.font = '500 11.5px "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
        const maxTextW = Math.min(184, Math.max(108, vw - 56));
        const lines = wrapBubbleLines(c, text, maxTextW);
        if (lines.length === 0) {
          c.restore();
          return;
        }
        let widest = 0;
        for (const ln of lines) widest = Math.max(widest, c.measureText(ln).width);

        const padX = 12;
        const padY = 8;
        const dotLeadW = 12;
        const lineH = 15.5;
        const boxW = Math.max(66, Math.ceil(widest + padX * 2 + dotLeadW));
        const boxH = Math.ceil(lines.length * lineH + padY * 2);

        const bob = reducedMotion ? 0 : Math.sin(time * 3.1) * 1.8;
        // Prefer floating above head; flip below if head is near top edge
        const flipBelow = headY < boxH + 74;
        let bx = headX - boxW * 0.5;
        let by = flipBelow ? (headY + 46 + bob) : (headY - 48 - boxH + bob);

        // Clamp inside viewport and politely clear top-right floating controls
        bx = Math.max(12, Math.min(vw - boxW - 12, bx));
        if (!flipBelow && by < 44 && bx + boxW > vw - 224) {
          bx = Math.max(12, Math.min(bx, vw - 228 - boxW));
          if (bx + boxW > vw - 224) by = Math.max(44, by);
        }
        by = Math.max(12, Math.min(vh - boxH - 12, by));

        const phaseCol = phaseDotColor(rt.thoughtPhase, accent, light);
        const fillCol = light ? 'rgba(255, 255, 255, 0.95)' : 'rgba(20, 24, 35, 0.92)';
        const strokeCol = light ? 'rgba(100, 116, 139, 0.34)' : phaseCol;
        const textCol = light ? '#1e293b' : '#f1f5f9';

        // 1. Classic 3-dot ascending comic thought trail from pet head toward bubble
        const anchorX = Math.max(bx + 18, Math.min(bx + boxW - 18, headX));
        const d0x = headX + (anchorX - headX) * 0.16;
        const d0y = flipBelow ? (headY + 25 + bob * 0.2) : (headY - 27 + bob * 0.2);
        const d1x = headX + (anchorX - headX) * 0.44;
        const d1y = flipBelow ? (headY + 33 + bob * 0.45) : (headY - 35 + bob * 0.45);
        const d2x = headX + (anchorX - headX) * 0.74;
        const d2y = flipBelow ? (by - 6.5) : (by + boxH + 6.5);

        c.shadowColor = light ? 'rgba(15, 23, 42, 0.15)' : 'rgba(0, 0, 0, 0.46)';
        c.shadowBlur = 12;
        c.shadowOffsetY = 3;

        for (const [dx, dy, rad] of [[d0x, d0y, 2.0], [d1x, d1y, 3.1], [d2x, d2y, 4.6]]) {
          c.fillStyle = fillCol;
          c.strokeStyle = strokeCol;
          c.lineWidth = light ? 1.15 : 1.3;
          c.beginPath();
          c.arc(dx, dy, rad, 0, Math.PI * 2);
          c.fill();
          c.stroke();
        }

        // 2. Crisp anime/manga thought pill body with subtle double-rim sheen
        c.fillStyle = fillCol;
        c.strokeStyle = strokeCol;
        c.lineWidth = light ? 1.3 : 1.45;
        drawRoundedRectPath(c, bx, by, boxW, boxH, 16);
        c.fill();
        c.stroke();

        c.shadowBlur = 0;
        c.shadowOffsetY = 0;
        drawRoundedRectPath(c, bx + 2, by + 2, boxW - 4, boxH - 4, 14);
        c.strokeStyle = light ? 'rgba(255, 255, 255, 0.9)' : 'rgba(255, 255, 255, 0.08)';
        c.lineWidth = 1;
        c.stroke();

        // 3. Glowing phase indicator dot + crisp thought lines
        const dotX = bx + padX + 3.5;
        const dotY = by + padY + lineH * 0.5;
        c.fillStyle = phaseCol;
        c.beginPath();
        c.arc(dotX, dotY, 3.0, 0, Math.PI * 2);
        c.fill();

        c.fillStyle = textCol;
        c.textAlign = 'left';
        c.textBaseline = 'middle';
        for (let i = 0; i < lines.length; i++) {
          c.fillText(lines[i], bx + padX + dotLeadW, by + padY + lineH * (i + 0.5));
        }

        c.restore();
      }

      function tick(now) {
        rafId = 0;
        if (document.hidden || !ctx) return;

        // Deterministic FSM clock tick drives all bounded settle timers & watchdogs
        const tickRes = fsm.tick(Date.now());
        if (tickRes.changed) {
          applyFsmOutcome(tickRes, { silent: true });
        }
        if (!fsm.getRenderIntent().shouldRender) {
          stopAndClear();
          return;
        }

        const v = api.getViewport();
        if (v.width !== vw || v.height !== vh) resizeCanvas();

        const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
        lastTs = now;
        rt.time += dt;

        ctx.clearRect(0, 0, vw, vh);

        const pet = currentPet();
        const fsmPhase = fsm.getState().phase;
        if (rt.active && pet && rt.petState) {
          if (rt.fadingOut) {
            rt.alpha = Math.max(0, rt.alpha - dt * 2.6);
            if (rt.alpha <= 0.01) {
              rt.active = false;
              rt.fadingOut = false;
              rt.thoughtAlpha = 0;
            }
          } else {
            rt.alpha = Math.min(1, rt.alpha + dt * 5.5);
          }

          if (rt.active) {
            const docked = isBottomDocked();
            if (docked) {
              // Dedicated zero-occlusion bottom dock posture (0px overlap over code lines)
              const dockCenterX = vw * 0.5;
              const dockCenterY = vh * 0.56;
              const milestoneActive = rt.milestoneReaction && rt.time < rt.milestoneReaction.until;
              const bob = (reducedMotion || !milestoneActive) ? 0 : Math.sin(rt.time * 9) * 2.2;
              rt.anchor = { x: dockCenterX, y: dockCenterY + bob, lookX: dockCenterX + 18, lookY: dockCenterY };
              rt.target = { ...rt.target, x: dockCenterX + 18, y: dockCenterY, rowY: dockCenterY };
              if (rt.petState?.pos) {
                rt.petState.pos.x += (rt.anchor.x - rt.petState.pos.x) * Math.min(1, dt * 10);
                rt.petState.pos.y += (rt.anchor.y - rt.petState.pos.y) * Math.min(1, dt * 10);
              }
            } else if (rt.time < rt.anchorFrozenUntil) {
              // Cross-file glide anchor freeze: hold current coordinates to prevent backward row jump
              if (rt.petState?.pos) {
                rt.anchor = { ...rt.anchor, x: rt.petState.pos.x, y: rt.petState.pos.y };
              }
            } else if (!rt.casting && !rt.demoActive && !rt.fadingOut && fsmPhase === 'idle') {
              const perch = computeIdlePerch(pet, rt.time);
              rt.anchor = perch;
              rt.target.x = perch.lookX;
              rt.target.y = perch.lookY;
              rt.target.rowY = perch.lookY;
            } else if (!rt.casting && rt.activityPhase && rt.mode === 'seek' && !rt.demoActive) {
              // Gentle contemplative drift (or pet-specific patrol) while AI is thinking/running non-edit tools
              if (typeof pet.computeActivityAnchor === 'function') {
                const customAnchor = pet.computeActivityAnchor(
                  rt.petState,
                  { el: v.el, width: vw, height: vh, rowHeight: v.rowHeight },
                  rt.time,
                  rt.activityPhase
                );
                if (customAnchor) rt.anchor = customAnchor;
              } else {
                const cx = vw * 0.72 + Math.cos(rt.time * 1.4) * Math.min(48, vw * 0.11);
                const cy = vh * 0.34 + Math.sin(rt.time * 2.1) * Math.min(28, vh * 0.06);
                rt.anchor = { x: cx, y: cy, lookX: vw * 0.45, lookY: cy };
              }
            }
            const env = {
              dt,
              time: rt.time,
              mode: docked ? (rt.milestoneReaction && rt.time < rt.milestoneReaction.until ? rt.milestoneReaction.kind : 'idle') : rt.mode,
              casting: docked ? false : rt.casting,
              activityPhase: rt.activityPhase || '',
              variant: getActiveVariantId(pet),
              target: rt.target,
              anchor: rt.anchor,
              viewport: { el: v.el, width: vw, height: vh, rowHeight: v.rowHeight },
              isLight: isLight(),
              reducedMotion,
            };
            pet.step(rt.petState, env, fxHelper);
            ctx.save();
            ctx.globalAlpha = rt.alpha;

            if (docked) {
              // Fit pet cleanly inside 58px dock strip with zero clipping and zero code overlap
              const fitScale = Math.min(0.62, Math.max(0.42, (vh - 8) / 86));
              ctx.translate(rt.anchor.x, rt.anchor.y);
              ctx.scale(fitScale, fitScale);
              ctx.translate(-(rt.petState?.pos?.x || rt.anchor.x), -(rt.petState?.pos?.y || rt.anchor.y));
              pet.render(ctx, rt.petState, env, fxHelper);
              ctx.restore();

              // Single-line semantic status/bubble inside Band 3 dock strip (never overlaps code!)
              if (typeof api.setDockStatus === 'function') {
                const milestoneActive = rt.milestoneReaction && rt.time < rt.milestoneReaction.until;
                const statusText = milestoneActive
                  ? rt.milestoneReaction.label
                  : (thoughtBubbleEnabled && rt.thoughtText && rt.time < rt.thoughtUntil ? rt.thoughtText : '');
                const statusPhase = milestoneActive
                  ? rt.milestoneReaction.phase
                  : (rt.thoughtPhase || rt.activityPhase || 'thinking');
                api.setDockStatus({ text: statusText, phase: statusPhase, visible: Boolean(statusText) });
              }
            } else {
              // Optical cyan scanner cone during read_file / inspect / card / media scan sweeps
              if (rt.scanRow && rt.time < rt.scanUntil && rt.petState?.pos) {
                const head = rt.petState.pos;
                const sr = rt.scanRow;
                const sweep = 0.5 + 0.5 * Math.sin(rt.time * 7.5);
                const sx = sr.rowLeft + (sr.rowRight - sr.rowLeft) * sweep;
                const beamGrad = ctx.createLinearGradient(head.x, head.y, sx, sr.rowY);
                beamGrad.addColorStop(0, isLight() ? 'rgba(2, 132, 199, 0.28)' : 'rgba(56, 189, 248, 0.34)');
                beamGrad.addColorStop(1, 'rgba(56, 189, 248, 0.03)');
                ctx.fillStyle = beamGrad;
                ctx.beginPath();
                ctx.moveTo(head.x, head.y);
                ctx.lineTo(Math.max(sr.rowLeft, sx - 24), sr.rowY - 12);
                ctx.lineTo(Math.min(sr.rowRight, sx + 24), sr.rowY + 12);
                ctx.closePath();
                ctx.fill();

                ctx.strokeStyle = isLight() ? 'rgba(2, 132, 199, 0.75)' : 'rgba(56, 189, 248, 0.85)';
                ctx.lineWidth = 1.4;
                ctx.beginPath();
                ctx.moveTo(sx, sr.rowY - 11);
                ctx.lineTo(sx, sr.rowY + 11);
                ctx.stroke();
              }

              pet.render(ctx, rt.petState, env, fxHelper);

              // Comic thought bubble floating above pet head (toggleable independently from top pill!)
              const wantBubble = Boolean(
                thoughtBubbleEnabled &&
                rt.thoughtText &&
                !rt.casting &&
                !rt.fadingOut &&
                rt.time < rt.thoughtUntil
              );
              const targetBubbleA = wantBubble ? 1 : 0;
              rt.thoughtAlpha += (targetBubbleA - rt.thoughtAlpha) * Math.min(1, dt * (wantBubble ? 8.5 : 10));
              if (rt.thoughtAlpha > 0.02 && rt.petState?.pos) {
                const accent = isLight() ? (pet.accentLight || pet.accent) : pet.accent;
                const anchorHead = rt.petState.headScreenPos || rt.petState.pos;
                drawComicThoughtBubble(
                  ctx,
                  anchorHead.x,
                  anchorHead.y,
                  rt.thoughtText,
                  rt.thoughtAlpha * rt.alpha,
                  accent,
                  isLight(),
                  rt.time
                );
              }
              ctx.restore();
            }
          }
        }

        updateCommonFx(dt);

        const alive = rt.active || rt.particles.length > 0 || rt.rings.length > 0 || rt.waves.length > 0;
        if (alive) {
          rafId = requestAnimationFrame(tick);
        }
      }

      function dismiss(withBurst = false) {
        stopDemo();
        clearTransientOverlay();
        rt.milestoneReaction = null;
        if (typeof api.setDockStatus === 'function') {
          api.setDockStatus({ text: '', visible: false });
        }
        if (typeof api.setDockActive === 'function' && !shouldShowCanvasNow()) {
          api.setDockActive(false);
        }
        const pet = currentPet();
        if (rt.active && withBurst && pet && rt.petState) {
          const pos = rt.petState.pos || rt.anchor;
          const accent = isLight() ? (pet.accentLight || pet.accent) : pet.accent;
          fxHelper.emitBurst(pos.x, pos.y, 8, [accent, '#60a5fa', '#fde047'], { speed: 0.85 });
          rt.fadingOut = true;
          ensureLoop();
        } else {
          rt.active = false;
          rt.fadingOut = false;
          rt.alpha = 0;
          rt.thoughtAlpha = 0;
          rt.particles.length = 0;
          rt.rings.length = 0;
          rt.waves.length = 0;
          stopAndClear();
        }
      }

      // Non-destructive local showcase demo when user clicks "试演" or previews a character while idle!
      function playLocalShowcase() {
        const pet = currentPet();
        if (!pet) return;
        stopDemo();
        const runId = ++rt.demoRunId;
        rt.demoActive = true;
        fsm.dispatch('SHOWCASE_START', {}, Date.now());
        const v = api.getViewport();
        vw = v.width || vw;
        vh = v.height || vh;

        rt.petState = null;
        rt.active = false;
        ensurePetSpawned(false);
        rt.mode = 'seek';
        rt.casting = false;

        const row1Y = Math.round(vh * 0.42);
        const row2Y = Math.round(vh * 0.62);
        const leftX = Math.max(76, Math.round(vw * 0.24));
        const rightX = Math.min(vw - 74, Math.round(vw * 0.72));

        const schedule = (ms, fn) => {
          rt.demoTimer = setTimeout(() => {
            if (runId !== rt.demoRunId) return;
            fn();
          }, ms);
        };

        // Phase 1: Fly/breach/hop to row 1 with a brief comic thought bubble & delete spell
        rt.thoughtText = '正在推演重构方案，准备星光施法…';
        rt.thoughtPhase = 'thinking';
        rt.thoughtUntil = rt.time + 2.2;
        rt.target = { x: rightX, y: row1Y, rowTop: row1Y - 16, rowHeight: 32, rowY: row1Y, rowLeft: leftX, rowRight: rightX + 30, text: 'legacyAura("dim")' };
        syncAnchor(pet);
        pet.onEvent?.(rt.petState, 'seek', { mode: 'del', target: rt.target }, fxHelper);

        const delChars = ['"', 'm', 'i', 'd', '"'];
        let stepMs = 760;
        for (let i = 0; i < delChars.length; i++) {
          const idx = i;
          setTimeout(() => {
            if (runId !== rt.demoRunId) return;
            rt.mode = 'del';
            rt.casting = true;
            const cx = rightX - idx * 14;
            rt.target = { ...rt.target, x: cx };
            syncAnchor(pet);
            pet.onEvent?.(rt.petState, 'char', { mode: 'del', index: idx, ch: delChars[idx], target: rt.target }, fxHelper);
          }, stepMs + idx * 95);
        }

        // Phase 2: Move to row 2 (triggers long-distance special transit: portal warp / whale wormhole / ODM grapple / hop!)
        stepMs += delChars.length * 95 + 240;
        setTimeout(() => {
          if (runId !== rt.demoRunId) return;
          rt.mode = 'insert';
          rt.casting = true;
          rt.target = { x: leftX, y: row2Y, rowTop: row2Y - 16, rowHeight: 32, rowY: row2Y, rowLeft: leftX, rowRight: rightX + 30, text: 'castMagic("starlight")' };
          syncAnchor(pet);
          pet.onEvent?.(rt.petState, 'insert', { target: rt.target }, fxHelper);
        }, stepMs);

        // Phase 3: Cast generate spell sweeping across row 2
        const genChars = 'castMagic("starlight")';
        stepMs += 460;
        for (let i = 0; i < genChars.length; i++) {
          const idx = i;
          setTimeout(() => {
            if (runId !== rt.demoRunId) return;
            rt.mode = 'gen';
            rt.casting = true;
            const cx = leftX + (rightX - leftX) * (idx / Math.max(1, genChars.length - 1));
            rt.target = { ...rt.target, x: cx };
            syncAnchor(pet);
            pet.onEvent?.(rt.petState, 'char', { mode: 'gen', index: idx, ch: genChars[idx], target: rt.target }, fxHelper);
          }, stepMs + idx * 65);
        }

        // Phase 4: Finale bow -> FSM celebrating -> bounded timer settles peacefully into idle perch
        stepMs += genChars.length * 65 + 160;
        schedule(stepMs, () => {
          rt.demoActive = false;
          rt.casting = false;
          rt.mode = 'done';
          pet.onEvent?.(rt.petState, 'done', { target: rt.target }, fxHelper);
          applyFsmOutcome(fsm.dispatch('SHOWCASE_DONE', {}, Date.now()), { silent: true });
        });
      }

      // ---------- Subscribe ONLY to Parent Host's Generic Lifecycle Events ----------
      const unsubs = [];

      unsubs.push(api.on('scene:start', (ev) => {
        stopDemo();
        applyFsmOutcome(fsm.dispatch('SCENE_START', { phase: ev?.phase || '' }, Date.now()), { fromStandby: Boolean(ev?.wasStandby) });
        const pet = currentPet();
        if (!pet || !rt.active) return;
        if (!ev?.isInspect) rt.activityPhase = '';
        else if (ev?.phase) rt.activityPhase = ev.phase;
        rt.mode = 'seek';
        rt.casting = false;
        const m = ev?.previewSlot ? api.measureSlot(ev.previewSlot) : null;
        if (m) {
          rt.target = m;
          syncAnchor(pet);
          pet.onEvent?.(rt.petState, 'seek', { mode: 'seek', target: m }, fxHelper);
          if (ev?.sceneType === 'error') {
            fxHelper.emitRing(m.rowLeft + 22, m.rowY, '#fb7185', 18);
          } else if (ev?.sceneType === 'terminal') {
            fxHelper.emitRing(m.rowLeft + 22, m.rowY, '#fbbf24', 16);
          } else if (ev?.sceneType === 'media') {
            fxHelper.emitRing(m.x, m.y, '#00f0ff', 22);
          }
        }
      }));

      unsubs.push(api.on('window:glide', (ev) => {
        stopDemo();
        rt.casting = false;
        const isSameFile = Boolean(ev && ev.isSameFile);
        if (!isSameFile) {
          // Cross-file switch: freeze old row anchor so pet never jumps backward to previous file's line
          rt.lastRowY = -999;
          rt.anchorFrozenUntil = rt.time + 0.45;
          if (rt.petState?.pos) {
            rt.anchor = { ...rt.anchor, x: rt.petState.pos.x, y: rt.petState.pos.y };
          }
        }
        if (rt.active) {
          rt.mode = 'seek';
          const pet = currentPet();
          pet?.onEvent?.(rt.petState, 'glide', { isSameFile, file: ev?.file || '' }, fxHelper);
        }
      }));

      unsubs.push(api.on('edit:seek', (ev) => {
        stopDemo();
        const pet = ensurePetSpawned(false);
        if (!pet || !ev?.slot) return 0;
        const m = api.measureSlot(ev.slot);
        if (!m) return 0;
        rt.target = m;
        syncAnchor(pet);
        const curPos = rt.petState?.pos || rt.anchor;
        const travelDist = Math.hypot(rt.anchor.x - curPos.x, rt.anchor.y - curPos.y);
        const jumpedRow = Math.abs(m.rowY - rt.lastRowY) > 12;
        rt.lastRowY = m.rowY;
        pet.onEvent?.(rt.petState, 'seek', { mode: ev.mode, target: m, travelDist }, fxHelper);
        if (travelDist > 52 && jumpedRow && !reducedMotion) {
          rt.casting = false;
          rt.mode = 'seek';
          ensureLoop();
          return Math.min(250, Math.max(110, Math.round(travelDist * 0.65)));
        }
        rt.mode = ev.mode || 'seek';
        ensureLoop();
        return 0;
      }));

      unsubs.push(api.on('edit:scan', (ev) => {
        stopDemo();
        applyFsmOutcome(fsm.dispatch('EDIT_SCAN', {}, Date.now()));
        const pet = currentPet();
        if (!pet || !rt.active || !ev?.slot) return;
        // Calm technology: routine reads stay serene & low-distraction in bottom_dock mode
        if (isBottomDocked()) {
          rt.activityPhase = 'reading';
          rt.casting = false;
          ensureLoop();
          return;
        }
        const m = api.measureSlot(ev.slot);
        if (!m) return;
        rt.activityPhase = '';
        rt.target = m;
        rt.lastRowY = m.rowY;
        rt.scanRow = m;
        rt.scanUntil = rt.time + 0.55;
        rt.casting = false;
        rt.mode = 'seek';
        syncAnchor(pet);
        pet.onEvent?.(rt.petState, 'scan', { target: m, index: ev.index, total: ev.total, file: ev.file }, fxHelper);
        fxHelper.emitWave(m.rowY, m.rowLeft, Math.min(m.rowRight, m.rowLeft + 240), isLight() ? '#0284c7' : '#38bdf8');
        fxHelper.emitRing(m.rowLeft + 24, m.rowY, '#38bdf8', 11);
        ensureLoop();
      }));

      unsubs.push(api.on('agent:activity', (ev) => {
        const pet = currentPet();
        if (!pet) return;
        if (!ev?.active) {
          rt.activityPhase = '';
          rt.thoughtText = '';
          rt.thoughtUntil = 0;
          rt.scanRow = null;
          if (!rt.demoActive) {
            applyFsmOutcome(fsm.dispatch('AGENT_IDLE', {}, Date.now()), { silent: true });
          }
          return;
        }
        const act = ev.activity || null;
        const th = ev.thought || null;
        const inFlight = Array.isArray(ev.inFlight) ? ev.inFlight : [];
        const liveBubbleText =
          (inFlight.length > 0 ? inFlight[inFlight.length - 1].label : '') ||
          (th && th.text ? th.text : '') ||
          (act && act.label ? act.label : '');
        const livePhase =
          (inFlight.length > 0 ? inFlight[inFlight.length - 1].phase : '') ||
          (act && act.stage === 'error' ? 'error' : '') ||
          (act && act.phase ? act.phase : '') ||
          (th && th.phase ? th.phase : 'thinking');

        if (liveBubbleText) {
          rt.thoughtText = liveBubbleText;
          rt.thoughtPhase = livePhase;
          rt.thoughtUntil = rt.time + 14;
        }
        if (!act && !th && inFlight.length === 0) return;

        // Never disrupt live character-level editing magic
        if (rt.casting && (rt.mode === 'gen' || rt.mode === 'del' || rt.mode === 'insert')) return;
        stopDemo();
        applyFsmOutcome(fsm.dispatch('AGENT_ACTIVITY', { phase: livePhase || 'thinking', inFlightCount: inFlight.length }, Date.now()));
        if (!rt.active) return;
        rt.activityPhase = livePhase || 'thinking';
        rt.mode = 'seek';
        rt.casting = false;
        pet.onEvent?.(rt.petState, 'activity', { phase: rt.activityPhase, label: liveBubbleText }, fxHelper);

        const pos = rt.petState?.pos || { x: vw * 0.72, y: vh * 0.34 };
        if (livePhase === 'error') {
          fxHelper.emitRing(pos.x, pos.y, '#fb7185', 22);
          fxHelper.emitBurst(pos.x, pos.y, 5, ['#fb7185', '#f472b6'], { speed: 0.7 });
        } else if (livePhase === 'running') {
          fxHelper.emitRing(pos.x, pos.y, '#fbbf24', 20);
          fxHelper.emitBurst(pos.x, pos.y, 5, ['#fbbf24', '#4ade80', '#38bdf8'], { speed: 0.75 });
        } else if (livePhase === 'searching' || livePhase === 'browsing' || livePhase === 'delegating' || livePhase === 'mcp') {
          fxHelper.emitRing(pos.x, pos.y, '#38bdf8', 24);
          fxHelper.emitRing(pos.x, pos.y, '#c4b5fd', 15);
        } else if (livePhase === 'thinking') {
          fxHelper.emitRing(pos.x, pos.y, '#a78bfa', 18);
        }
        ensureLoop();
      }));

      unsubs.push(api.on('edit:char', (ev) => {
        stopDemo();
        rt.activityPhase = '';
        rt.scanRow = null;
        applyFsmOutcome(fsm.dispatch('EDIT_CHAR', { mode: ev?.mode || 'gen' }, Date.now()));
        const pet = currentPet();
        if (!pet || !rt.active || !ev?.slot) return;
        const m = api.measureSlot(ev.slot);
        if (!m) return;
        rt.target = m;
        rt.lastRowY = m.rowY;
        syncAnchor(pet);
        rt.mode = ev.mode || 'gen';
        rt.casting = true;
        pet.onEvent?.(rt.petState, 'char', { mode: rt.mode, index: ev.index || 0, ch: ev.ch || '', target: m }, fxHelper);
        ensureLoop();
      }));

      unsubs.push(api.on('line:insert', (ev) => {
        stopDemo();
        applyFsmOutcome(fsm.dispatch('LINE_INSERT', {}, Date.now()));
        const pet = currentPet();
        if (!pet || !rt.active || !ev?.slot) return;
        const m = api.measureSlot(ev.slot);
        if (!m) return;
        rt.target = m;
        rt.lastRowY = m.rowY;
        syncAnchor(pet);
        rt.mode = 'insert';
        rt.casting = true;
        pet.onEvent?.(rt.petState, 'insert', { target: m }, fxHelper);
        ensureLoop();
      }));

      unsubs.push(api.on('line:collapse', (ev) => {
        const pet = currentPet();
        if (!pet || !ev?.slot) return;
        const m = api.measureSlot(ev.slot);
        if (!m) return;
        rt.casting = false;
        pet.onEvent?.(rt.petState, 'collapse', { target: m }, fxHelper);
        ensureLoop();
      }));

      unsubs.push(api.on('line:complete', (ev) => {
        const pet = currentPet();
        if (!pet || !ev?.slot) return;
        rt.casting = false;
        const m = api.measureSlot(ev.slot);
        if (m) {
          rt.target = m;
          pet.onEvent?.(rt.petState, 'lineComplete', { target: m }, fxHelper);
          ensureLoop();
        }
      }));

      unsubs.push(api.on('scene:done', (ev) => {
        const pet = currentPet();
        if (!pet) return;
        const relayTarget = String(ev?.relayTarget || '');
        const relayChanged = Boolean(ev?.isRelay && relayTarget && relayTarget !== rt.lastRelayTarget);
        if (relayTarget) rt.lastRelayTarget = relayTarget;
        const reaction = policy && typeof policy.classifySceneMilestone === 'function'
          ? policy.classifySceneMilestone({ ...(ev || {}), relayChanged })
          : { trigger: false, kind: 'calm', phase: 'done', label: '', durationMs: 0 };

        // Calm technology: routine reads keep quiet posture; only genuine milestones trigger bounded <1.8s reaction
        if (!reaction.trigger) {
          rt.casting = false;
          if (ev?.sceneType === 'edit') {
            applyFsmOutcome(fsm.dispatch('SCENE_DONE', {}, Date.now()), { silent: true });
          }
          return;
        }

        const boundedSec = Math.min(1.75, Math.max(0.6, (Number(reaction.durationMs) || 1500) / 1000));
        rt.milestoneReaction = {
          kind: reaction.kind,
          phase: reaction.phase,
          label: reaction.label,
          until: rt.time + boundedSec,
        };
        applyFsmOutcome(fsm.dispatch('SCENE_DONE', {}, Date.now()), { silent: true });
        if (rt.active && rt.petState) {
          pet.onEvent?.(rt.petState, 'done', { target: rt.target, milestone: reaction }, fxHelper);
          const pos = rt.petState.pos || rt.anchor;
          if (!reducedMotion) {
            if (reaction.kind === 'celebrate') {
              fxHelper.emitBurst(pos.x, pos.y, 6, ['#4ade80', '#60a5fa', '#fde047'], { speed: 0.72 });
            } else if (reaction.kind === 'error') {
              fxHelper.emitRing(pos.x, pos.y, '#fb7185', 18);
            } else if (reaction.kind === 'handoff') {
              fxHelper.emitRing(pos.x, pos.y, '#f472b6', 16);
            } else if (reaction.kind === 'pending') {
              fxHelper.emitRing(pos.x, pos.y, '#fbbf24', 15);
            }
          }
          ensureLoop();
        }
      }));

      unsubs.push(api.on('scene:finale', () => {
        stopDemo();
        clearTransientOverlay();
        applyFsmOutcome(fsm.dispatch('SCENE_FINALE', {}, Date.now()), { silent: true });
      }));

      unsubs.push(api.on('conversation:reset', () => {
        stopDemo();
        clearTransientOverlay();
        rt.particles.length = 0;
        rt.rings.length = 0;
        rt.waves.length = 0;
        applyFsmOutcome(fsm.dispatch('CONVERSATION_RESET', {}, Date.now()), { snap: !rt.active, silent: true });
      }));

      unsubs.push(api.on('viewport:resize', () => {
        syncCanvasMount(true);
        const pet = currentPet();
        if (rt.active && pet && fsm.getState().phase === 'idle' && !isBottomDocked()) {
          const perch = computeIdlePerch(pet, rt.time, true);
          rt.anchor = perch;
          rt.target.x = perch.lookX;
          rt.target.y = perch.lookY;
          rt.target.rowY = perch.lookY;
        }
      }));

      unsubs.push(api.on('layout:dock-change', () => {
        syncCanvasMount(true);
      }));

      unsubs.push(api.on('theme:change', () => {
        updateControlUi();
      }));

      async function refreshCustomBundles() {
        if (typeof api.listCustomBundles !== 'function' || !window.LiveCanvasSpritePet) return;
        try {
          const bundles = await api.listCustomBundles();
          window.LiveCanvasSpritePet.registerFromBundles(bundles, (slug, file) =>
            typeof api.getCustomBundleAssetUrl === 'function'
              ? api.getCustomBundleAssetUrl(slug, file)
              : `/api/custom-bundle-asset?slug=${encodeURIComponent(slug)}&file=${encodeURIComponent(file)}`
          );
          updateControlUi();
        } catch {
          // ignore
        }
      }

      function syncFsmHydrateOrPrefs(opts = null) {
        const snap = currentPolicySnapshot();
        const event = rt.prefsHydrated ? 'PREFS_UPDATE' : 'HYDRATE';
        const payload = rt.prefsHydrated
          ? snap
          : { prefs: snap, docHidden: Boolean(document.hidden), canvasOpen: !document.hidden };
        applyFsmOutcome(fsm.dispatch(event, payload, Date.now()), opts);
      }

      async function pullSharedPrefs(seedIfEmpty = false) {
        if (typeof api.getExtPrefs !== 'function') {
          syncFsmHydrateOrPrefs({ silent: true });
          return;
        }
        try {
          const rec = await api.getExtPrefs('pet-stage-fx');
          if (!rec || typeof rec !== 'object') {
            syncFsmHydrateOrPrefs({ silent: true });
            return;
          }
          const serverRev = Number(rec.rev) || 0;
          const prefs = rec.prefs && typeof rec.prefs === 'object' ? rec.prefs : {};
          if (serverRev === 0) {
            if (seedIfEmpty) pushSharedPrefsPatch(currentPolicySnapshot());
            syncFsmHydrateOrPrefs({ silent: true });
            return;
          }
          if (serverRev <= lastPrefsRev) {
            syncFsmHydrateOrPrefs({ silent: true });
            return;
          }
          lastPrefsRev = serverRev;
          suppressingSync = true;
          try {
            const norm = policy ? policy.normalizePrefs(prefs) : prefs;
            const rawIncomingVars = norm.variants && typeof norm.variants === 'object' ? norm.variants : {};
            if (Object.keys(rawIncomingVars).length > 0) {
              selectedVariants = { ...selectedVariants, ...migrateVariantsMap(rawIncomingVars) };
              try { window.localStorage.setItem(STORAGE_VARIANT_KEY, JSON.stringify(selectedVariants)); } catch {}
            }
            if (typeof norm.thoughtBubble === 'boolean' && norm.thoughtBubble !== thoughtBubbleEnabled) {
              thoughtBubbleEnabled = norm.thoughtBubble;
              bubbleToggleHandle?.set?.(thoughtBubbleEnabled, { silent: true });
            }
            if (typeof norm.patrolEnabled === 'boolean' && norm.patrolEnabled !== patrolEnabled) {
              patrolEnabled = norm.patrolEnabled;
              patrolToggleHandle?.set?.(patrolEnabled, { silent: true });
            }
            if (typeof norm.petDockMode === 'string' && norm.petDockMode !== petDockMode) {
              petDockMode = norm.petDockMode;
              dockModeHandle?.set?.(petDockMode, { silent: true });
              syncCanvasMount(true);
            }
            if (typeof norm.canvasVisible === 'boolean' && norm.canvasVisible !== canvasPetEnabled) {
              canvasPetEnabled = norm.canvasVisible;
            }
            desktopPetEnabled = false;
            autoHideDesktopOnCanvas = false;
            displayModeHandle?.set?.(Boolean(canvasPetEnabled), { silent: true });
            const rawNextId = typeof norm.selectedId === 'string' ? norm.selectedId : '';
            const preNext = resolveSelection(rawNextId, '');
            const rawNextVar =
              (typeof rawIncomingVars[rawNextId] === 'string' && rawIncomingVars[rawNextId]) ||
              (preNext && selectedVariants[preNext.id]) ||
              selectedVariants[rawNextId] ||
              '';
            const resolvedNext = resolveSelection(rawNextId, rawNextVar);
            if (resolvedNext) {
              const nextId = resolvedNext.id;
              const nextVar = resolvedNext.variant || selectedVariants[nextId] || null;
              if (nextId !== selectedId || (nextVar && rt.petVariant !== nextVar)) {
                setSelectedPet(nextId, false, nextVar, { skipRemoteSync: true });
              }
            }
            syncFsmHydrateOrPrefs({ silent: true });
            updateControlUi();
          } finally {
            suppressingSync = false;
          }
        } catch {
          syncFsmHydrateOrPrefs({ silent: true });
        }
      }

      unsubs.push(api.on('visibility:change', (ev) => {
        const hidden = Boolean(ev?.hidden);
        applyFsmOutcome(fsm.dispatch('PAGE_VISIBILITY', { hidden }, Date.now()), { silent: true });
        if (!hidden) {
          refreshCustomBundles().then(() => pullSharedPrefs(false));
        }
      }));

      // ---------- Mount Clean Character Picker Pill inside Parent's Generic #extControls ----------
      let wrap = null;
      let pillBtn = null;
      let popover = null;
      let docClickHandler = null;

      function applyDisplayMode(mode, opts = null) {
        const prevCanvas = shouldShowCanvasNow();
        const patch = policy ? policy.modeToPatch(mode, currentPolicySnapshot()) : null;
        if (!patch) return;
        if (typeof patch.selectedId === 'string') selectedId = patch.selectedId;
        canvasPetEnabled = patch.canvasVisible;
        desktopPetEnabled = false;
        autoHideDesktopOnCanvas = false;
        displayModeHandle?.set?.(Boolean(canvasPetEnabled), { silent: true });

        const res = fsm.dispatch('PREFS_UPDATE', currentPolicySnapshot(), Date.now());
        if (!res.renderIntent.shouldRender) {
          applyFsmOutcome(res, { silent: true });
        } else if (!prevCanvas && opts?.previewIfEnabled) {
          playLocalShowcase();
        } else {
          applyFsmOutcome(res, { silent: false });
        }
        if (!opts?.skipRemoteSync) pushSharedPrefsPatch(patch);
        updateControlUi();
      }

      function setSelectedPet(rawNextId, triggerShowcase = false, rawNextVariantId = null, opts = null) {
        const resolved = resolveSelection(rawNextId, rawNextVariantId || '');
        const nextId = resolved ? resolved.id : rawNextId;
        const nextVariantId = rawNextVariantId || resolved?.variant || null;

        selectedId = nextId;
        const remotePatch = { selectedId: nextId };
        if (nextId && nextId !== 'off' && nextVariantId) {
          selectedVariants[nextId] = nextVariantId;
          remotePatch.variants = { [nextId]: nextVariantId };
          try {
            window.localStorage.setItem(STORAGE_VARIANT_KEY, JSON.stringify(selectedVariants));
          } catch {
            // ignore
          }
        }
        if (nextId && nextId !== 'off') {
          collapsedGroups.delete(nextId);
          // Picking a character when both displays are off wakes up the active canvas cleanly
          if (!canvasPetEnabled && !desktopPetEnabled && !opts?.skipRemoteSync) {
            canvasPetEnabled = true;
            remotePatch.canvasVisible = true;
            displayModeHandle?.set?.(Boolean(canvasPetEnabled), { silent: true });
          }
        }
        try {
          window.localStorage.setItem(STORAGE_PET_KEY, nextId);
        } catch {
          // ignore
        }
        if (!opts?.skipRemoteSync) {
          pushSharedPrefsPatch(remotePatch);
        }
        const res = fsm.dispatch('PREFS_UPDATE', currentPolicySnapshot(), Date.now());
        if (nextId === 'off' || !res.renderIntent.shouldRender) {
          applyFsmOutcome(res, { silent: true });
        } else {
          const keepLiveAction = rt.active && !rt.fadingOut && (rt.casting || Boolean(rt.activityPhase));
          rt.petState = null;
          rt.petVariant = '';
          if (triggerShowcase && !keepLiveAction) {
            playLocalShowcase();
          } else if (keepLiveAction) {
            rt.active = false;
            ensurePetSpawned(false);
          } else {
            applyFsmOutcome(res, { snap: true, silent: Boolean(opts?.skipRemoteSync) });
          }
        }
        updateControlUi();
      }

      const NOOP_PREVIEW_FX = {
        reducedMotion: true,
        pushParticle() {},
        emitBurst() {},
        emitRing() {},
        emitWave() {},
      };

      function buildClassPreviewNode(pet, activeVar, dm, light) {
        const box = document.createElement('span');
        box.className = 'petfx-class-preview';

        if (activeVar?.previewAsset) {
          const img = document.createElement('img');
          img.className = 'petfx-preview-img';
          img.alt = activeVar.shortName || pet.shortName || '';
          img.decoding = 'async';
          img.src = window.LiveCanvasPetAssets?.extAsset
            ? window.LiveCanvasPetAssets.extAsset(activeVar.previewAsset, 'pet-stage-fx')
            : `/api/ext-asset?id=pet-stage-fx&file=${encodeURIComponent(activeVar.previewAsset)}`;
          img.onerror = () => {
            img.remove();
            box.textContent = dm.icon;
          };
          box.appendChild(img);
          return box;
        }

        // Crisp procedural mini-canvas preview using the class's authentic Canvas2D renderer
        try {
          const c = document.createElement('canvas');
          c.width = 64;
          c.height = 64;
          c.className = 'petfx-preview-canvas';
          const pctx = c.getContext('2d');
          if (pctx && typeof pet.createState === 'function' && typeof pet.render === 'function') {
            const vid = activeVar?.id || pet.defaultVariant || '';
            const scale =
              pet.id === 'arthropod'
                ? 0.42
                : pet.id === 'glyph-blueprint' && vid === 'whale'
                  ? 0.36
                  : 0.92;
            const centerX = 32 / scale;
            const centerY = (pet.id === 'arthropod' ? 38 : 34) / scale;
            const tmpVp = { width: Math.round(64 / scale), height: Math.round(64 / scale) };
            const tmpSt = pet.createState({ x: centerX, y: centerY }, tmpVp, vid);
            const tmpAnchor = { x: centerX, y: centerY, lookX: centerX + 40, lookY: centerY };
            const tmpEnv = {
              dt: 0.016,
              time: 1.25,
              mode: 'idle',
              casting: false,
              activityPhase: '',
              variant: vid,
              target: { x: centerX + 40, y: centerY },
              anchor: tmpAnchor,
              viewport: tmpVp,
              isLight: light,
              reducedMotion: true,
            };
            if (typeof pet.step === 'function') {
              pet.step(tmpSt, tmpEnv, NOOP_PREVIEW_FX);
              pet.step(tmpSt, { ...tmpEnv, time: 1.27 }, NOOP_PREVIEW_FX);
            }
            pctx.save();
            pctx.scale(scale, scale);
            pet.render(pctx, tmpSt, tmpEnv, NOOP_PREVIEW_FX);
            pctx.restore();
            box.appendChild(c);
            return box;
          }
        } catch {
          // fallback to icon
        }

        box.textContent = dm.icon;
        return box;
      }

      function renderPopoverItems() {
        if (!popover) return;
        popover.innerHTML = '';

        const allPets = registry.list();
        const totalObjects = allPets.reduce((acc, p) => acc + (Array.isArray(p.variants) && p.variants.length > 0 ? p.variants.length : 1), 0);

        const head = document.createElement('div');
        head.className = 'petfx-pop-head';
        const title = document.createElement('span');
        title.className = 'petfx-pop-title';
        title.textContent = `5 大美术大类 · ${totalObjects} 个角色`;
        const demoBtn = document.createElement('button');
        demoBtn.type = 'button';
        demoBtn.className = 'petfx-demo-btn';
        demoBtn.textContent = '试演';
        demoBtn.title = '在当前画布试演一次当前角色效果';
        demoBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (selectedId === 'off') setSelectedPet(DEFAULT_PET_ID, false, DEFAULT_VARIANT_ID);
          if (!canvasPetEnabled) applyDisplayMode(desktopPetEnabled ? 'both' : 'canvas');
          popover.classList.remove('is-open');
          playLocalShowcase();
        });
        head.appendChild(title);
        head.appendChild(demoBtn);
        popover.appendChild(head);

        const groups = typeof registry.categories === 'function'
          ? registry.categories()
          : [{ id: 'all', label: '', pets: allPets }];
        const light = isLight();

        for (let gIdx = 0; gIdx < groups.length; gIdx++) {
          const grp = groups[gIdx];
          if (grp.label) {
            const catEl = document.createElement('div');
            catEl.className = 'petfx-cat-label';
            catEl.textContent = grp.label;
            popover.appendChild(catEl);
          }

          for (const pet of grp.pets) {
            const hasVariants = Array.isArray(pet.variants) && pet.variants.length > 0;
            const activeVar = hasVariants ? getActiveVariant(pet) : null;
            const isSelected = selectedId === pet.id;
            const isExpanded = hasVariants && !collapsedGroups.has(pet.id);
            const dm = getPetDisplayMeta(pet);
            const accent = sanitizeCssColor(light ? dm.accentLight : dm.accent);

            if (hasVariants) {
              const card = document.createElement('div');
              card.className = `petfx-class-card ${isSelected ? 'is-active' : ''} ${isExpanded ? 'is-expanded' : ''}`;
              card.dataset.petId = pet.id;
              card.style.setProperty('--item-accent', accent);

              const cardHead = document.createElement('button');
              cardHead.type = 'button';
              cardHead.className = 'petfx-class-head';
              cardHead.dataset.petId = pet.id;

              const previewNode = buildClassPreviewNode(pet, activeVar, dm, light);
              const body = document.createElement('span');
              body.className = 'petfx-item-body';
              const shortTitle = (pet.name || '').split('·')[0].trim() || pet.name;
              body.innerHTML =
                `<span class="petfx-item-title-row">` +
                  `<span class="petfx-item-name">${escapeHtml(shortTitle)}</span>` +
                  `<span class="petfx-count-pill">${pet.variants.length} 款</span>` +
                `</span>` +
                `<span class="petfx-item-sub">${isSelected ? '当前' : '默认'}: ${escapeHtml(activeVar?.name || pet.shortName)}</span>`;

              const chev = document.createElement('span');
              chev.className = 'petfx-expand-tag';
              chev.title = '展开/收起子形态';
              chev.textContent = isExpanded ? '▾' : '▸';

              cardHead.appendChild(previewNode);
              cardHead.appendChild(body);
              cardHead.appendChild(chev);

              cardHead.addEventListener('click', (e) => {
                e.stopPropagation();
                const hitChevron = e.target && e.target.closest && e.target.closest('.petfx-expand-tag');
                if (hitChevron) {
                  if (collapsedGroups.has(pet.id)) collapsedGroups.delete(pet.id);
                  else collapsedGroups.add(pet.id);
                  renderPopoverItems();
                  return;
                }
                collapsedGroups.delete(pet.id);
                setSelectedPet(pet.id, true, activeVar?.id || pet.defaultVariant || pet.variants[0].id);
              });
              card.appendChild(cardHead);

              if (isExpanded) {
                const chipGrid = document.createElement('div');
                chipGrid.className = 'petfx-chip-grid';
                for (const v of pet.variants) {
                  const vAccent = sanitizeCssColor(light ? (v.accentLight || v.accent || accent) : (v.accent || accent), accent);
                  const vActive = isSelected && activeVar && activeVar.id === v.id;
                  const chip = document.createElement('button');
                  chip.type = 'button';
                  chip.className = `petfx-variant-chip ${vActive ? 'is-active' : ''}`;
                  chip.dataset.petId = pet.id;
                  chip.dataset.variantId = v.id;
                  chip.title = `${v.name} — ${v.tagline || ''}`;
                  chip.style.setProperty('--chip-accent', vAccent);
                  const defaultBadge = (v.isDefault || v.id === pet.defaultVariant)
                    ? `<span class="petfx-chip-default">默认</span>`
                    : '';
                  chip.innerHTML =
                    `<span class="petfx-chip-dot"></span>` +
                    `<span class="petfx-chip-label">${escapeHtml(v.shortName || v.name)}</span>` +
                    defaultBadge +
                    (vActive ? `<span class="petfx-chip-check">✓</span>` : '');
                  chip.addEventListener('click', (e) => {
                    e.stopPropagation();
                    popover.classList.remove('is-open');
                    setSelectedPet(pet.id, true, v.id);
                  });
                  chipGrid.appendChild(chip);
                }
                card.appendChild(chipGrid);
              }

              popover.appendChild(card);
            } else {
              // Single custom Codex sprite-pet bundle row
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = `petfx-item ${isSelected ? 'is-active' : ''}`;
              btn.dataset.petId = pet.id;
              btn.style.setProperty('--item-accent', accent);
              btn.innerHTML =
                `<span class="petfx-item-icon">${escapeHtml(dm.icon)}</span>` +
                `<span class="petfx-item-body">` +
                  `<span class="petfx-item-name">${escapeHtml(pet.name)}</span>` +
                  `<span class="petfx-item-sub">${escapeHtml(pet.tagline)}</span>` +
                `</span>` +
                `<span class="petfx-item-check">✓</span>`;
              btn.addEventListener('click', (e) => {
                e.stopPropagation();
                popover.classList.remove('is-open');
                setSelectedPet(pet.id, true);
              });
              popover.appendChild(btn);
            }
          }
        }
      }

      function updateControlUi() {
        if (!pillBtn) return;
        const pet = selectedPetDef();
        const mode = getDisplayMode();
        if (!pet || mode === 'none') {
          pillBtn.classList.add('is-off');
          pillBtn.style.removeProperty('--petfx-accent');
          pillBtn.innerHTML = `<span class="petfx-pill-dot"></span><span>已关闭</span><span class="petfx-pill-caret">▾</span>`;
        } else {
          const dm = getPetDisplayMeta(pet);
          const accent = sanitizeCssColor(isLight() ? dm.accentLight : dm.accent);
          pillBtn.classList.toggle('is-off', !canvasPetEnabled);
          pillBtn.style.setProperty('--petfx-accent', accent);
          if (popover) popover.style.setProperty('--petfx-accent', accent);
          pillBtn.innerHTML = `<span class="petfx-pill-dot"></span><span>${escapeHtml(dm.shortName)}</span><span class="petfx-pill-caret">▾</span>`;
        }
        renderPopoverItems();
      }

      let docKeyHandler = null;
      if (controlsRoot) {
        wrap = document.createElement('div');
        wrap.className = 'petfx-control-wrap';

        pillBtn = document.createElement('button');
        pillBtn.type = 'button';
        pillBtn.className = 'petfx-pill';
        pillBtn.title = '切换角色与形态（显示模式请在右侧 ⚙ 设置 中调整）';
        pillBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!popover) return;
          const willOpen = !popover.classList.contains('is-open');
          if (willOpen) api.notifyPopoverOpen?.('pet-picker');
          popover.classList.toggle('is-open', willOpen);
        });

        popover = document.createElement('div');
        popover.className = 'petfx-popover';
        popover.addEventListener('click', (e) => e.stopPropagation());

        wrap.appendChild(pillBtn);
        wrap.appendChild(popover);
        controlsRoot.appendChild(wrap);

        docClickHandler = () => {
          if (popover) popover.classList.remove('is-open');
        };
        docKeyHandler = (e) => {
          if (e.key === 'Escape' && popover) popover.classList.remove('is-open');
        };
        document.addEventListener('click', docClickHandler);
        document.addEventListener('keydown', docKeyHandler);
        unsubs.push(api.on('ui:popover-open', (ev) => {
          if (ev?.source !== 'pet-picker' && popover) popover.classList.remove('is-open');
        }));
        updateControlUi();
      }

      // Passive pointer-gaze tracking while Canvas pet is resting in idle perch
      const viewportEl = api.getViewport().el || document;
      const pointerMoveHandler = (e) => {
        if (document.hidden || !rt.active || !fsm.getRenderIntent().allowPointerGaze) return;
        const rect = viewportEl && typeof viewportEl.getBoundingClientRect === 'function'
          ? viewportEl.getBoundingClientRect()
          : { left: 0, top: 0 };
        rt.pointerX = e.clientX - rect.left;
        rt.pointerY = e.clientY - rect.top;
        rt.pointerSeenAt = rt.time;
      };
      viewportEl.addEventListener('pointermove', pointerMoveHandler, { passive: true });

      const detachProbe = window.LiveCanvasPetProbe
        ? window.LiveCanvasPetProbe.attach({
            surface: 'canvas',
            fsm,
            getLastPerch: () => rt.lastPerch,
            getPetMeta: () => ({ id: selectedId, variant: getActiveVariantId(currentPet()), displayMode: getDisplayMode() }),
          })
        : null;

      // Allow external/test triggers cleanly via shared store (still zero parent coupling)
      api.setStore('pet-stage-fx', {
        selectPet: (id, demo = false, variantId = null) => setSelectedPet(id, demo, variantId),
        selectVariant: (petId, variantId, demo = false) => setSelectedPet(petId, demo, variantId),
        getVariant: (petId) => getActiveVariantId(registry.get(petId)),
        setDisplayMode: (mode) => applyDisplayMode(mode),
        getDisplayMode: () => getDisplayMode(),
        getRuntimeSnapshot: () => ({
          active: rt.active,
          mode: rt.mode,
          fsmPhase: fsm.getState().phase,
          alpha: rt.alpha,
          fadingOut: rt.fadingOut,
          prefsHydrated: rt.prefsHydrated,
          petId: rt.petId,
          petVariant: rt.petVariant,
          pos: rt.petState?.pos ? { x: rt.petState.pos.x, y: rt.petState.pos.y } : null,
          anchor: { ...rt.anchor },
          perchMeta: rt.lastPerch?.meta || null,
          displayMode: getDisplayMode(),
          invariantsOk: fsm.checkInvariants().ok,
        }),
        inspectKernel: () => window.LiveCanvasPetProbe?.snapshot?.() || fsm.explain(Date.now()),
        explainState: () => fsm.explain(Date.now()),
        checkInvariants: () => fsm.checkInvariants(),
        simulateEvent: (event, payload) => window.LiveCanvasPetProbe?.simulate?.(event, payload) || null,
        listPets: () => registry.list().map((p) => p.id),
        listCategories: () => registry.categories().map((g) => ({
          id: g.id,
          label: g.label,
          pets: g.pets.map((p) => ({ id: p.id, variants: (p.variants || []).map((v) => v.id) })),
        })),
        syncPrefsNow: () => pullSharedPrefs(false),
        refreshCustomBundles: () => refreshCustomBundles(),
        playShowcase: () => playLocalShowcase(),
      });

      const unsubReg = registry.onRegister(() => {
        updateControlUi();
        if (rt.prefsHydrated && !rt.active && shouldShowCanvasNow()) {
          applyFsmOutcome(fsm.dispatch('RECONCILE', {}, Date.now()), { silent: true });
        }
      });
      // Hydrate custom bundles first, then pull shared prefs (or seed server prefs if brand new) and wake idle perch
      refreshCustomBundles()
        .then(() => pullSharedPrefs(true))
        .finally(() => {
          if (!rt.prefsHydrated) syncFsmHydrateOrPrefs({ silent: true });
        });

      // Live sync timer so mode/character switches made on Desktop Pet or Tray reflect in open Canvas
      const prefsSyncTimer = setInterval(() => {
        if (!document.hidden) pullSharedPrefs(false);
      }, 1800);

      // Full clean teardown if sub-plugin is unmounted
      return () => {
        clearInterval(prefsSyncTimer);
        detachProbe?.();
        dismiss(false);
        unsubs.forEach((u) => u());
        unsubReg();
        bubbleToggleHandle?.unregister?.();
        displayModeHandle?.unregister?.();
        patrolToggleHandle?.unregister?.();
        viewportEl.removeEventListener('pointermove', pointerMoveHandler);
        if (docClickHandler) document.removeEventListener('click', docClickHandler);
        if (docKeyHandler) document.removeEventListener('keydown', docKeyHandler);
        if (canvas.parentNode) canvas.remove();
        if (wrap && wrap.parentNode) wrap.remove();
      };
    },
  });
})();
