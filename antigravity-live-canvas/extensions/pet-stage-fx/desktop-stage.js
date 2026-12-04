(() => {
  const desktopFxApi = window.LiveCanvasDesktopFxEngine;
  const policy = window.LiveCanvasPetPolicy;
  const engineFactory = window.LiveCanvasEngineClient;
  if (!desktopFxApi || !policy || !engineFactory) return;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const qs = new URLSearchParams(window.location.search);
  const boot = (window.__LC_DESKTOP_BOOT__ && typeof window.__LC_DESKTOP_BOOT__ === 'object')
    ? window.__LC_DESKTOP_BOOT__
    : {};
  const PREVIEW_MODE = qs.get('preview') === '1';
  const EXT_ID = String(boot.extId || 'pet-stage-fx');
  const fxSpec = desktopFxApi.getSpec();

  const canvas = document.getElementById('petCanvas');
  const ctx = canvas.getContext('2d');
  const menuEl = document.getElementById('contextMenu');
  const previewBar = document.getElementById('previewBar');

  if (PREVIEW_MODE) {
    document.body.classList.add('is-preview');
  }

  // ---------- Clean Native Shell IPC Adapter ----------
  function invokeNative(cmd, args = {}) {
    const fn = window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke;
    if (!fn) return Promise.resolve(null);
    return fn(cmd, args).catch(() => null);
  }

  function listenNative(eventName, handler) {
    if (window.__TAURI__?.event?.listen) {
      window.__TAURI__.event.listen(eventName, (ev) => handler(ev?.payload));
    }
  }

  // ---------- Codex work-pets 9-State + 16-Direction Runtime ----------
  const PHASE_BADGES = {
    thinking: { label: '思考中', color: '#818cf8', light: '#4f46e5' },
    working:  { label: '进行中', color: '#38bdf8', light: '#2563eb' },
    waiting:  { label: '等待中', color: '#fbbf24', light: '#b45309' },
    review:   { label: '核对中', color: '#2dd4bf', light: '#0f766e' },
    failed:   { label: '未成功', color: '#fb7185', light: '#be123c' },
    done:     { label: '已完成', color: '#34d399', light: '#047857' },
  };

  const state = {
    vw: window.innerWidth || 280,
    vh: window.innerHeight || 260,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    theme: qs.get('theme') === 'light' ? 'light' : 'dark',

    // Normalized Engine prefs (owned by LiveCanvasPetPolicy)
    prefs: policy.normalizePrefs({}),
    prefsRev: 0,

    // Presence & window state
    canvasOpen: false,
    manualHidden: false,
    visible: false,
    bridgeConnected: false,

    // Active pet runtime
    petId: '',
    petVariant: '',
    petState: null,

    // Codex 9-state behavioral controller
    codexState: 'waving',
    overrideState: '',
    oneShotState: 'waving',
    oneShotUntil: performance.now() + 1400,
    reviewUntil: 0,
    failedUntil: 0,

    // Agent live signals from Engine /api/scenes
    agentActive: false,
    prevAgentActive: false,
    agentPhase: '',
    thoughtText: '',
    thoughtBadge: 'thinking',
    thoughtStep: null,
    thoughtTotal: null,
    thoughtAlpha: 0,

    // Stage coordinates & patrol
    petX: 140,
    petY: 174,
    petVx: 0,
    petVy: 0,
    patrolTargetX: 140,
    patrolNextSwitchAt: performance.now() + 5500,
    jumpPhase: 0,
    wavePhase: 0,

    // Global pointer for 16-direction clockwise gaze & click-through
    pointerX: 140,
    pointerY: 140,
    pointerSeenAt: 0,
    hoveringPet: false,
    dragging: false,
    menuOpen: false,
    lastClickAt: 0,
    lastInteractiveSent: null,

    particles: [],
    rings: [],
    time: 0,
    stageAlpha: 0,
    visibleSinceMs: 0,
  };

  const fsm = window.LiveCanvasCompanionFsm.createCompanionFsm({
    surface: 'desktop',
    initialPrefs: state.prefs,
    initialRuntime: { hydrated: false, canvasOpen: false, manualHidden: false },
    nowMs: Date.now(),
  });

  const reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function applyTheme(t) {
    state.theme = t === 'light' ? 'light' : 'dark';
    document.body.setAttribute('data-theme', state.theme);
  }
  applyTheme(state.theme);

  function getStageBaseY() {
    const geo = fxSpec.stageGeometry || {};
    return Math.round(state.vh * (PREVIEW_MODE ? (geo.previewBaseYRatio || 0.56) : (geo.baseYRatio || 0.67)));
  }

  function resize() {
    state.vw = Math.max(200, window.innerWidth || 280);
    state.vh = Math.max(200, window.innerHeight || 260);
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(state.vw * state.dpr);
    canvas.height = Math.round(state.vh * state.dpr);
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    const bounds = desktopFxApi.computeDesktopFxBounds(state.vw, state.vh, state.petX === 140 ? Math.round(state.vw * 0.5) : state.petX, getStageBaseY(), fxSpec);
    state.petX = bounds.cx;
    state.petY = getStageBaseY();
  }
  resize();
  window.addEventListener('resize', resize);

  let desktopFxEngine = null;
  function getFxEngine() {
    if (!desktopFxEngine) {
      desktopFxEngine = desktopFxApi.createDesktopFxEngine({
        resolveExtAsset: (rel) => engine.buildUrl('/api/ext-asset', { id: EXT_ID, file: rel }),
      });
    }
    return desktopFxEngine;
  }

  function getCurrentPet() {
    const id = state.prefs.selectedId;
    if (id === 'off') return null;
    return getFxEngine().getEntry(id);
  }

  function getActiveVariantId(pet) {
    if (!pet || !Array.isArray(pet.variants) || pet.variants.length === 0) return '';
    return getFxEngine().getVariant(pet, state.prefs.variants[pet.id])?.id || pet.variants[0].id;
  }

  function getPetDisplayMeta(pet) {
    if (!pet) return null;
    return getFxEngine().getDisplayMeta(pet, state.prefs.variants[pet.id]);
  }

  // ---------- Stage-Bounded Local Micro-FX (strictly inside safeMarginPx) ----------
  const fxHelper = {
    reducedMotion,
    pushParticle(p) {
      if (reducedMotion || state.particles.length >= 36) return;
      state.particles.push(p);
    },
    emitBurst(x, y, count, colors, opts = null) {
      if (reducedMotion || state.prefs.desktopAmbientStyle === 'minimal') return;
      const spdMul = opts?.speed ?? 0.65;
      for (let i = 0; i < Math.min(count, 10); i++) {
        const ang = (Math.PI * 2 * i) / Math.max(1, count) + (Math.random() - 0.5) * 0.5;
        const spd = (14 + Math.random() * 24) * spdMul;
        fxHelper.pushParticle({
          kind: i % 2 === 0 ? 'star' : 'mote',
          x,
          y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd - 10,
          gravity: opts?.gravity ?? 22,
          drag: 0.90,
          size: i % 2 === 0 ? 3.0 : 1.7,
          rot: Math.random() * Math.PI,
          vrot: (Math.random() - 0.5) * 3.5,
          life: 0,
          maxLife: 0.42 + Math.random() * 0.2,
          color: colors[i % colors.length],
        });
      }
    },
    emitRing(x, y, color, maxR = 24) {
      if (reducedMotion || state.rings.length >= 5 || state.prefs.desktopAmbientStyle === 'minimal') return;
      state.rings.push({ x, y, r: 4, maxR: Math.min(maxR, 38), life: 0, maxLife: 0.42, color });
    },
  };

  function ensurePetState() {
    const pet = getCurrentPet();
    if (!pet) {
      state.petState = null;
      state.petId = 'off';
      state.petVariant = '';
      return null;
    }
    const varId = getActiveVariantId(pet);
    if (!state.petState || state.petId !== pet.id || state.petVariant !== varId) {
      state.petId = pet.id;
      state.petVariant = varId;
      state.petState = getFxEngine().createActorState(state.petX, state.petY);
      const dm = getPetDisplayMeta(pet);
      fxHelper.emitBurst(state.petX, state.petY - 8, 8, [dm.accent, '#60a5fa', '#e2e8f0']);
    }
    return pet;
  }

  // ---------- Single-Source Visibility Controller ----------
  let rafId = 0;
  let lastTs = 0;
  let nativeVisSent = null;

  function syncNativeVisibility(vis) {
    if (nativeVisSent === vis) return;
    nativeVisSent = vis;
    invokeNative('set_pet_visible', { visible: vis });
  }

  function triggerOneShot(codexName) {
    const ev = codexName === 'jumping' ? 'ONE_SHOT_JUMP' : 'ONE_SHOT_WAVE';
    const res = fsm.dispatch(ev, {}, Date.now());
    if (codexName === 'jumping') state.jumpPhase = 0;
    if (codexName === 'waving') state.wavePhase = 0;
    syncDesktopFromFsm(res);
  }

  function syncDesktopFromFsm(res, force = false) {
    if (!res) return;
    const intent = res.renderIntent;
    const nextVis = Boolean(intent.shouldRender);
    state.codexState = intent.codexState;

    if (res.transition?.to === 'waving') state.wavePhase = 0;
    if (res.transition?.to === 'celebrating') state.jumpPhase = 0;

    if (!force && nextVis === state.visible && nativeVisSent === nextVis) {
      updatePreviewBar();
      return;
    }
    state.visible = nextVis;

    if (!nextVis) {
      closeContextMenu();
      state.stageAlpha = 0;
      canvas.classList.add('is-vanished');
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      ctx.clearRect(0, 0, state.vw, state.vh);
      syncNativeVisibility(false);
    } else {
      state.visibleSinceMs = performance.now();
      state.stageAlpha = reducedMotion ? 1 : 0.02;
      canvas.classList.remove('is-vanished');
      syncNativeVisibility(true);
      startLoop();
    }
    updatePreviewBar();
  }

  function reconcileVisibility(force = false) {
    const st = fsm.getState();
    const now = Date.now();
    fsm.dispatch('PRESENCE_UPDATE', { canvasOpen: state.canvasOpen }, now);
    fsm.dispatch('MANUAL_HIDE_SET', { hidden: state.manualHidden }, now);
    const res = fsm.dispatch(
      st.runtime.hydrated ? 'PREFS_UPDATE' : 'RECONCILE',
      st.runtime.hydrated ? state.prefs : {},
      now
    );
    syncDesktopFromFsm(res, force);
  }

  // ---------- Engine Client (API-Only Decoupled Transport) ----------
  function applyPrefsRecord(rec) {
    if (!rec || typeof rec !== 'object') return;
    const rev = Number(rec.rev) || 0;
    if (rev > 0 && rev < state.prefsRev) return;
    state.prefsRev = rev;
    const next = policy.normalizePrefs(rec.prefs || {});
    if (next.desktopVisible && !state.prefs.desktopVisible) {
      state.manualHidden = false;
    }
    state.prefs = next;
    ensurePetState();
    syncDesktopFromFsm(fsm.dispatch('PREFS_UPDATE', state.prefs, Date.now()));
    if (state.menuOpen) renderContextMenu();
  }

  function applySceneSnapshot(data) {
    if (!data || typeof data !== 'object') return;
    if (data.presence && typeof data.presence.canvasOpen === 'boolean') {
      state.canvasOpen = data.presence.canvasOpen;
      syncDesktopFromFsm(fsm.dispatch('PRESENCE_UPDATE', { canvasOpen: state.canvasOpen }, Date.now()));
    }

    const now = performance.now();
    const wallNow = Date.now();
    const active = Boolean(data.agentActive);
    const phase = String(data.activity?.phase || data.thought?.phase || '');
    const latestScene = Array.isArray(data.scenes) && data.scenes.length > 0
      ? data.scenes[data.scenes.length - 1]
      : data.finaleScene;
    const hasError = phase === 'error' || latestScene?.sceneType === 'error' || latestScene?.phase === 'error';
    const inFlightCount = Array.isArray(data.inFlight) ? data.inFlight.length : 0;

    if (active) {
      if (hasError) state.failedUntil = now + 3500;
      syncDesktopFromFsm(fsm.dispatch('AGENT_ACTIVITY', { phase: hasError ? 'error' : (phase || 'running'), inFlightCount }, wallNow));
    } else if (state.prevAgentActive && !active) {
      if (hasError) {
        state.failedUntil = now + 4800;
        syncDesktopFromFsm(fsm.dispatch('AGENT_ACTIVITY', { phase: 'error', inFlightCount: 0 }, wallNow));
      } else {
        state.reviewUntil = now + 4500;
        syncDesktopFromFsm(fsm.dispatch('AGENT_IDLE', {}, wallNow));
        const dm = getPetDisplayMeta(getCurrentPet());
        fxHelper.emitBurst(state.petX, state.petY - 22, 10, [dm?.accent || '#38bdf8', '#34d399', '#fde68a']);
      }
    } else {
      syncDesktopFromFsm(fsm.dispatch('AGENT_IDLE', {}, wallNow));
    }
    state.prevAgentActive = active;
    state.agentActive = active;
    state.agentPhase = phase;

    const plan = data.plan && typeof data.plan === 'object' ? data.plan : null;
    state.thoughtStep = plan && Number.isFinite(plan.done) && Number.isFinite(plan.total) && plan.total > 0
      ? Math.min(plan.total, plan.done + (active ? 1 : 0))
      : null;
    state.thoughtTotal = plan && Number.isFinite(plan.total) && plan.total > 0 ? plan.total : null;

    if (active) {
      state.thoughtText = String(data.thought?.text || data.activity?.label || plan?.activeTitle || '').trim();
      if (phase === 'error') state.thoughtBadge = 'failed';
      else if (phase === 'waiting') state.thoughtBadge = 'waiting';
      else if (phase === 'reading' || phase === 'searching') state.thoughtBadge = 'review';
      else if (phase === 'thinking') state.thoughtBadge = 'thinking';
      else state.thoughtBadge = 'working';
    } else if (now < state.failedUntil) {
      state.thoughtBadge = 'failed';
      state.thoughtText = String(latestScene?.summary || '执行遇到异常').trim();
    } else if (now < state.reviewUntil) {
      state.thoughtBadge = 'done';
      state.thoughtText = String(latestScene?.summary || '当前步骤已完成').trim();
    } else {
      state.thoughtText = '';
    }
  }

  const engine = engineFactory.createEngineClient({
    extId: EXT_ID,
    initialUrl: boot.url || qs.get('bridge') || '',
    initialToken: boot.token || qs.get('token') || '',
    resolveBridgeConfig: typeof boot.resolveBridgeConfig === 'function' ? boot.resolveBridgeConfig : null,
    onPresence: (snap) => {
      if (snap && typeof snap.canvasOpen === 'boolean') {
        state.canvasOpen = snap.canvasOpen;
        reconcileVisibility();
      }
    },
    onPrefs: applyPrefsRecord,
    onScenes: applySceneSnapshot,
    onBundles: (bundles) => {
      getFxEngine().syncCustomBundles(bundles, (slug, file) =>
        engine.buildUrl('/api/custom-bundle-asset', { slug, file })
      );
      if (state.menuOpen) renderContextMenu();
    },
    onConnectionChange: (isConn) => {
      state.bridgeConnected = isConn;
    },
  });

  function updatePrefsAndSync(patch) {
    state.prefs = policy.normalizePrefs({ ...state.prefs, ...patch });
    ensurePetState();
    reconcileVisibility(true);
    if (state.menuOpen) renderContextMenu();
    engine.savePrefs(patch).then((rec) => {
      if (rec && typeof rec.rev === 'number') state.prefsRev = rec.rev;
    });
  }

  function applyDisplayMode(mode) {
    const patch = policy.modeToPatch(mode, state.prefs);
    if (!patch) return;
    state.manualHidden = false;
    updatePrefsAndSync(patch);
  }

  function selectPetAndSync(petId, variantId = null) {
    const nextVariants = { ...state.prefs.variants };
    if (petId && petId !== 'off' && variantId) nextVariants[petId] = variantId;
    state.petState = null;
    triggerOneShot('waving', 1100);
    updatePrefsAndSync({ selectedId: petId, variants: nextVariants });
  }

  // ---------- Codex 9-State Resolution Driven by Companion FSM ----------
  function stepDesktopFsmAndPatrol(now) {
    const wallNow = Date.now();
    const tickRes = fsm.tick(wallNow);
    if (tickRes.changed) syncDesktopFromFsm(tickRes);

    const phase = fsm.getState().phase;
    const patrolAllowed = state.prefs.patrolEnabled && !reducedMotion && !state.dragging && !state.menuOpen;

    if (phase === 'patrol_right' || phase === 'patrol_left') {
      if (!patrolAllowed || Math.abs(state.patrolTargetX - state.petX) <= 4) {
        syncDesktopFromFsm(fsm.dispatch('PATROL_ARRIVE', {}, wallNow));
      }
    } else if (phase === 'idle' && patrolAllowed && !state.overrideState) {
      const dx = state.patrolTargetX - state.petX;
      if (Math.abs(dx) > 4) {
        syncDesktopFromFsm(fsm.dispatch('PATROL_START', { dir: dx > 0 ? 1 : -1 }, wallNow));
      } else if (now >= state.patrolNextSwitchAt) {
        const bnd = desktopFxApi.computeDesktopFxBounds(state.vw, state.vh, state.petX, getStageBaseY(), fxSpec);
        const span = Math.max(16, bnd.maxPatrolX - bnd.minPatrolX);
        if (Math.random() < 0.55) {
          state.patrolTargetX = clamp(bnd.minPatrolX + Math.random() * span, bnd.minPatrolX, bnd.maxPatrolX);
          const nextDx = state.patrolTargetX - state.petX;
          if (Math.abs(nextDx) > 4) {
            syncDesktopFromFsm(fsm.dispatch('PATROL_START', { dir: nextDx > 0 ? 1 : -1 }, wallNow));
          }
        }
        state.patrolNextSwitchAt = now + 5200 + Math.random() * 6800;
      }
    }
    return fsm.getRenderIntent();
  }

  function updateBehavior(dt, now) {
    const intent = stepDesktopFsmAndPatrol(now);
    const codex = intent.codexState;
    state.codexState = codex;

    const baseY = getStageBaseY();
    let targetX = state.petX;
    let targetY = baseY;

    const bnd = desktopFxApi.computeDesktopFxBounds(state.vw, state.vh, state.petX, baseY, fxSpec);
    if (codex === 'running-right' || codex === 'running-left') {
      const dx = state.patrolTargetX - state.petX;
      const step = Math.sign(dx) * Math.min(Math.abs(dx), 48 * dt);
      state.petVx = step / Math.max(0.008, dt);
      state.petX = clamp(state.petX + step, bnd.minPatrolX, bnd.maxPatrolX);
      targetX = state.petX;
    } else {
      state.petX = clamp(state.petX, bnd.minPatrolX, bnd.maxPatrolX);
      targetX = state.petX;
      state.petVx *= Math.pow(0.75, dt * 60);
    }

    if (codex === 'jumping') {
      state.jumpPhase += dt * 4.4;
      targetY = baseY - Math.abs(Math.sin(state.jumpPhase * Math.PI)) * 26;
    } else if (codex === 'waving') {
      state.wavePhase += dt * 7.5;
      targetY = baseY - Math.sin(state.wavePhase) * 3.5;
    } else if (codex === 'failed') {
      targetX += Math.sin(now * 0.045) * 3.2;
    } else if (codex === 'waiting') {
      targetY = baseY + Math.sin(now * 0.0045) * 2.5;
    }

    state.petVy = (targetY - state.petY) / Math.max(0.008, dt);
    state.petY = targetY;

    // Smooth declarative handover fade-in (avoids harsh overlap flash on Canvas -> Desktop transition)
    const enterFadeMs = Math.max(40, Number(fxSpec.handover?.enterFadeMs) || 220);
    state.stageAlpha = reducedMotion ? 1 : clamp((now - state.visibleSinceMs) / enterFadeMs, 0.02, 1);

    const freshPointer = (now - state.pointerSeenAt) < 12000;
    const lookX = freshPointer ? state.pointerX : (codex === 'running-left' ? state.petX - 70 : state.petX + 70);
    const lookY = freshPointer ? state.pointerY : (state.petY - 12);

    const pet = ensurePetState();
    if (!pet || !state.petState) return;

    getFxEngine().step(state.petState, {
      dt,
      time: state.time,
      x: targetX,
      y: targetY,
      lookX,
      lookY,
      codexState: codex,
      entry: pet,
      reducedMotion,
    });

    for (let i = state.rings.length - 1; i >= 0; i--) {
      const rg = state.rings[i];
      rg.life += dt;
      if (rg.life >= rg.maxLife) state.rings.splice(i, 1);
    }
    for (let i = state.particles.length - 1; i >= 0; i--) {
      const pt = state.particles[i];
      pt.life += dt;
      if (pt.life >= pt.maxLife) { state.particles.splice(i, 1); continue; }
      pt.vx *= Math.pow(pt.drag, dt * 60);
      pt.vy = pt.vy * Math.pow(pt.drag, dt * 60) + pt.gravity * dt;
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.rot += pt.vrot * dt;
    }

    const wantBubble = state.prefs.thoughtBubble && Boolean(state.thoughtText);
    state.thoughtAlpha += ((wantBubble ? 1 : 0) - state.thoughtAlpha) * Math.min(1, dt * 8);
  }

  // ---------- Hit-Test & Dynamic Click-Through ----------
  function getPetHitBounds() {
    const cx = state.petState?.pos?.x ?? state.petX;
    const cy = state.petState?.pos?.y ?? state.petY;
    return { left: cx - 54, right: cx + 54, top: cy - 62, bottom: cy + 52 };
  }

  function isPointInteractive(x, y) {
    if (state.menuOpen || state.dragging || PREVIEW_MODE) return true;
    const b = getPetHitBounds();
    return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
  }

  function updateClickThrough(x, y) {
    const interactive = isPointInteractive(x, y);
    state.hoveringPet = interactive && !state.menuOpen;
    canvas.classList.toggle('is-hover-pet', state.hoveringPet);
    if (interactive !== state.lastInteractiveSent) {
      state.lastInteractiveSent = interactive;
      invokeNative('set_click_through', { ignore: !interactive });
    }
  }

  if (window.LiveCanvasPetProbe) {
    window.LiveCanvasPetProbe.attach({
      surface: 'desktop',
      fsm,
      getPetMeta: () => ({ id: state.prefs.selectedId, variant: state.petVariant, displayMode: policy.resolveMode(state.prefs) }),
    });
  }

  window.__LC_DESKTOP_PET__ = {
    getState: () => ({
      selectedId: state.prefs.selectedId,
      variantId: state.petVariant,
      codexState: state.codexState,
      fsmPhase: fsm.getState().phase,
      displayMode: policy.resolveMode(state.prefs),
      canvasVisible: state.prefs.canvasVisible,
      desktopVisible: state.prefs.desktopVisible,
      hideDesktopWhenCanvasOpen: state.prefs.hideDesktopWhenCanvasOpen,
      canvasOpen: state.canvasOpen,
      visible: state.visible,
      invariantsOk: fsm.checkInvariants().ok,
      thoughtBubble: state.prefs.thoughtBubble,
      thoughtText: state.thoughtText,
      thoughtBadge: state.thoughtBadge,
      lookSlot: state.petState?.lookSlot ?? -1,
      petX: Math.round(state.petX),
      petY: Math.round(state.petY),
      bridgeConnected: state.bridgeConnected,
      pets: getFxEngine().listEntries().map((p) => p.id),
      desktopAmbientStyle: state.prefs.desktopAmbientStyle,
    }),
    setCanvasOpen: (open) => { state.canvasOpen = Boolean(open); reconcileVisibility(); },
    setDisplayMode: (mode) => applyDisplayMode(mode),
    setOverrideState: (s) => {
      state.overrideState = s || '';
      syncDesktopFromFsm(fsm.dispatch('SET_OVERRIDE_STATE', { state: state.overrideState }, Date.now()));
      updatePreviewBar();
    },
    setPointer: (x, y) => { state.pointerX = x; state.pointerY = y; state.pointerSeenAt = performance.now(); updateClickThrough(x, y); },
    selectPet: (id, variantId = null) => selectPetAndSync(id, variantId),
    inspectKernel: () => window.LiveCanvasPetProbe?.snapshot?.() || fsm.explain(Date.now()),
    explain: () => fsm.explain(Date.now()),
    checkInvariants: () => fsm.checkInvariants(),
    simulate: (event, payload) => window.LiveCanvasPetProbe?.simulate?.(event, payload) || null,
    hitTest: isPointInteractive,
  };

  // ---------- Compact Comic Thought Bubble ----------
  function drawRoundedRect(c, x, y, w, h, r) {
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

  function wrapLines(c, text, maxW) {
    const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim());
    const lines = [];
    let cur = '';
    for (let i = 0; i < chars.length; i++) {
      const next = cur + chars[i];
      if (c.measureText(next).width > maxW && cur.length > 0) {
        if (lines.length === 1) {
          let t = cur;
          while (t.length > 1 && c.measureText(t + '…').width > maxW) t = t.slice(0, -1);
          lines.push(t + '…');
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

  function drawComicBubble(c) {
    if (state.thoughtAlpha <= 0.02 || !state.thoughtText) return;
    const light = state.theme === 'light';
    const meta = PHASE_BADGES[state.thoughtBadge] || PHASE_BADGES.thinking;
    const accent = light ? meta.light : meta.color;
    const padX = 11;
    const padY = 7;
    const maxW = Math.min(236, state.vw - 20);

    c.save();
    c.globalAlpha = clamp(state.thoughtAlpha, 0, 1);
    c.font = '600 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", sans-serif';
    const lines = wrapLines(c, state.thoughtText, maxW - padX * 2);
    if (lines.length === 0) { c.restore(); return; }

    let textW = 0;
    for (const l of lines) textW = Math.max(textW, c.measureText(l).width);
    const stepStr = state.thoughtStep && state.thoughtTotal ? `${state.thoughtStep}/${state.thoughtTotal}` : '';
    const headerW = 54 + (stepStr ? 34 : 0);
    const boxW = Math.min(maxW, Math.max(headerW, textW) + padX * 2);
    const boxH = padY * 2 + 15 + lines.length * 15;

    const headX = state.petState?.headScreenPos?.x ?? state.petX;
    const headY = state.petState?.headScreenPos?.y ?? (state.petY - 54);
    const bx = clamp(headX - boxW * 0.5, 10, state.vw - boxW - 10);
    const by = clamp(headY - boxH - 16, 8, Math.max(8, state.petY - boxH - 42));

    c.shadowColor = light ? 'rgba(15, 23, 42, 0.16)' : 'rgba(2, 6, 23, 0.55)';
    c.shadowBlur = 14;
    c.shadowOffsetY = 4;
    drawRoundedRect(c, bx, by, boxW, boxH, 11);
    c.fillStyle = light ? 'rgba(255, 255, 255, 0.96)' : 'rgba(15, 23, 42, 0.90)';
    c.fill();
    c.shadowColor = 'transparent';
    c.lineWidth = 1.25;
    c.strokeStyle = accent;
    c.stroke();

    const tailX = clamp(headX, bx + 16, bx + boxW - 16);
    c.beginPath();
    c.moveTo(tailX - 6, by + boxH - 1);
    c.lineTo(tailX, by + boxH + 7);
    c.lineTo(tailX + 6, by + boxH - 1);
    c.closePath();
    c.fillStyle = light ? 'rgba(255, 255, 255, 0.96)' : 'rgba(15, 23, 42, 0.90)';
    c.fill();
    c.strokeStyle = accent;
    c.lineWidth = 1.1;
    c.stroke();

    c.fillStyle = accent;
    c.beginPath();
    c.arc(bx + padX + 3, by + padY + 5, 3, 0, Math.PI * 2);
    c.fill();
    c.font = '700 10px -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", sans-serif';
    c.textBaseline = 'top';
    c.fillText(meta.label, bx + padX + 10, by + padY);
    if (stepStr) {
      c.textAlign = 'right';
      c.fillStyle = light ? '#64748b' : '#94a3b8';
      c.fillText(stepStr, bx + boxW - padX, by + padY);
      c.textAlign = 'left';
    }

    c.font = '500 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", sans-serif';
    c.fillStyle = light ? '#0f172a' : '#f1f5f9';
    lines.forEach((line, idx) => {
      c.fillText(line, bx + padX, by + padY + 15 + idx * 15);
    });
    c.restore();
  }

  // ---------- Render Loop (100% Decoupled Desktop FX Engine) ----------
  function drawLocalStar(c, x, y, r, rot) {
    const inner = r * 0.28;
    c.save();
    c.translate(x, y);
    c.rotate(rot);
    c.beginPath();
    for (let i = 0; i < 8; i++) {
      const rad = i % 2 === 0 ? r : inner;
      const a = (i * Math.PI) / 4;
      if (i === 0) c.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
      else c.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
    }
    c.closePath();
    c.fill();
    c.restore();
  }

  function render() {
    ctx.clearRect(0, 0, state.vw, state.vh);
    if (!state.visible) return;

    const pet = getCurrentPet();
    if (!pet || !state.petState) return;
    const isLight = state.theme === 'light';
    const stageAlpha = clamp(state.stageAlpha || 1, 0, 1);

    getFxEngine().render(ctx, state.petState, {
      vw: state.vw,
      vh: state.vh,
      time: state.time,
      entry: pet,
      variantId: state.petVariant,
      codexState: state.codexState,
      ambientStyle: state.prefs.desktopAmbientStyle,
      wavePhase: state.wavePhase,
      jumpPhase: state.jumpPhase,
      isLight,
      reducedMotion,
      alpha: stageAlpha,
    });

    for (const rg of state.rings) {
      const p = rg.life / rg.maxLife;
      const rad = rg.r + (rg.maxR - rg.r) * (1 - Math.pow(1 - p, 3));
      ctx.save();
      ctx.strokeStyle = rg.color;
      ctx.globalAlpha = (1 - p) * 0.52 * stageAlpha;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(rg.x, rg.y, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    for (const pt of state.particles) {
      const p = pt.life / pt.maxLife;
      const alpha = p < 0.15 ? p / 0.15 : 1 - (p - 0.15) / 0.85;
      ctx.save();
      ctx.globalAlpha = Math.max(0, alpha * 0.88 * stageAlpha);
      ctx.fillStyle = pt.color;
      if (pt.kind === 'star') {
        drawLocalStar(ctx, pt.x, pt.y, pt.size * (1 - p * 0.3), pt.rot);
      } else {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.size * (1 - p * 0.3), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = stageAlpha;
    drawComicBubble(ctx);
    ctx.restore();
  }

  function tick(now) {
    if (!state.visible) {
      rafId = 0;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    state.time += dt;
    updateBehavior(dt, now);
    render();
    rafId = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (rafId || !state.visible) return;
    lastTs = performance.now();
    rafId = requestAnimationFrame(tick);
  }

  // ---------- Right-Click Menu ----------
  function closeContextMenu() {
    state.menuOpen = false;
    menuEl.classList.remove('is-open');
    updateClickThrough(state.pointerX, state.pointerY);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderContextMenu() {
    menuEl.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'dp-menu-head';
    head.innerHTML = `<span class="dp-menu-title">界宠引擎 · 显示与角色</span><span class="dp-status-pill">${escapeHtml(state.codexState)}</span>`;
    menuEl.appendChild(head);

    const curMode = policy.resolveMode(state.prefs);
    const modeBar = document.createElement('div');
    modeBar.className = 'dp-mode-bar';
    for (const m of policy.DISPLAY_MODES) {
      const mb = document.createElement('button');
      mb.type = 'button';
      mb.className = `dp-mode-btn ${curMode === m.id ? 'is-active' : ''}`;
      mb.textContent = m.label;
      mb.title = m.title;
      mb.addEventListener('click', (e) => {
        e.stopPropagation();
        applyDisplayMode(m.id);
        if (m.id === 'canvas' || m.id === 'none') closeContextMenu();
      });
      modeBar.appendChild(mb);
    }
    menuEl.appendChild(modeBar);

    const groups = getFxEngine().getCategories();

    for (const grp of groups) {
      if (grp.label) {
        const cat = document.createElement('div');
        cat.className = 'dp-cat';
        cat.textContent = grp.label;
        menuEl.appendChild(cat);
      }
      for (const pet of grp.pets) {
        const active = state.prefs.selectedId === pet.id;
        const hasVars = Array.isArray(pet.variants) && pet.variants.length > 0;
        const dm = getPetDisplayMeta(pet);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `dp-item ${active ? 'is-active' : ''}`;
        btn.style.setProperty('--item-accent', dm?.accent || '#60a5fa');
        btn.innerHTML = `<span class="dp-item-dot"></span><span class="dp-item-label">${escapeHtml(pet.name)}</span><span class="dp-item-check">✓</span>`;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          selectPetAndSync(pet.id, hasVars ? getActiveVariantId(pet) : null);
          if (!hasVars) closeContextMenu();
        });
        menuEl.appendChild(btn);

        if (hasVars && active) {
          const sub = document.createElement('div');
          sub.className = 'dp-sublist';
          const curVar = getActiveVariantId(pet);
          for (const v of pet.variants) {
            const vBtn = document.createElement('button');
            vBtn.type = 'button';
            vBtn.className = `dp-subitem ${curVar === v.id ? 'is-active' : ''}`;
            vBtn.style.setProperty('--item-accent', v.accent || dm?.accent || '#60a5fa');
            vBtn.innerHTML = `<span class="dp-item-dot"></span><span class="dp-item-label">${escapeHtml(v.name)}</span><span class="dp-item-check">✓</span>`;
            vBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              selectPetAndSync(pet.id, v.id);
              closeContextMenu();
            });
            sub.appendChild(vBtn);
          }
          menuEl.appendChild(sub);
        }
      }
    }

    const sep = document.createElement('div');
    sep.className = 'dp-sep';
    menuEl.appendChild(sep);

    // Negative Liberty: user freely chooses Desktop Pet ambient FX style from specs/desktop-fx.json
    const fxStyles = Array.isArray(fxSpec.ambientStyles) ? fxSpec.ambientStyles : [];
    if (fxStyles.length > 0) {
      const fxBar = document.createElement('div');
      fxBar.className = 'dp-mode-bar';
      const curStyle = state.prefs.desktopAmbientStyle || fxSpec.defaultAmbientStyle || 'aura_orbit';
      for (const st of fxStyles) {
        const sb = document.createElement('button');
        sb.type = 'button';
        sb.className = `dp-mode-btn ${curStyle === st.id ? 'is-active' : ''}`;
        sb.textContent = st.label;
        sb.title = st.description || st.label;
        sb.addEventListener('click', (e) => {
          e.stopPropagation();
          updatePrefsAndSync({ desktopAmbientStyle: st.id });
        });
        fxBar.appendChild(sb);
      }
      menuEl.appendChild(fxBar);
    }

    const toggles = [
      {
        label: state.prefs.thoughtBubble ? '✓ 漫画进度气泡' : '○ 漫画进度气泡',
        onClick: () => updatePrefsAndSync({ thoughtBubble: !state.prefs.thoughtBubble }),
      },
      {
        label: state.prefs.patrolEnabled ? '✓ 底部巡游踱步' : '○ 底部巡游踱步',
        onClick: () => updatePrefsAndSync({ patrolEnabled: !state.prefs.patrolEnabled }),
      },
      {
        label: state.theme === 'dark' ? '☀ 切换浅色气泡' : '☾ 切换深色气泡',
        onClick: () => { applyTheme(state.theme === 'dark' ? 'light' : 'dark'); renderContextMenu(); },
      },
      {
        label: '暂时隐藏桌宠',
        onClick: () => {
          state.manualHidden = true;
          closeContextMenu();
          reconcileVisibility(true);
        },
      },
    ];

    for (const item of toggles) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'dp-item';
      b.innerHTML = `<span class="dp-item-label">${item.label}</span>`;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        item.onClick();
      });
      menuEl.appendChild(b);
    }
  }

  function openContextMenu(clientX, clientY) {
    renderContextMenu();
    state.menuOpen = true;
    menuEl.classList.add('is-open');
    menuEl.style.left = `${clamp(clientX, 8, Math.max(8, state.vw - 234))}px`;
    menuEl.style.top = `${clamp(clientY, 8, Math.max(8, state.vh - 240))}px`;
    updateClickThrough(clientX, clientY);
  }

  // ---------- Pointer Interaction ----------
  let dragStart = null;
  let dragged = false;

  canvas.addEventListener('pointermove', (e) => {
    state.pointerX = e.clientX;
    state.pointerY = e.clientY;
    state.pointerSeenAt = performance.now();
    if (dragStart && !dragged && Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) > 5) {
      dragged = true;
      state.dragging = true;
      canvas.classList.add('is-dragging');
      invokeNative('start_pet_drag');
    }
    updateClickThrough(e.clientX, e.clientY);
  });

  canvas.addEventListener('pointerdown', (e) => {
    if (state.menuOpen) { closeContextMenu(); return; }
    if (e.button === 0 && isPointInteractive(e.clientX, e.clientY)) {
      dragStart = { x: e.clientX, y: e.clientY };
      dragged = false;
    }
  });

  window.addEventListener('pointerup', (e) => {
    if (dragStart && !dragged && e.button === 0) {
      const now = performance.now();
      const dm = getPetDisplayMeta(getCurrentPet());
      if (now - state.lastClickAt < 340) {
        triggerOneShot('jumping', 1100);
        fxHelper.emitBurst(state.petX, state.petY - 14, 8, [dm?.accent || '#38bdf8', '#fde68a', '#ffffff']);
      } else {
        triggerOneShot('waving', 1100);
        fxHelper.emitRing(state.petX, state.petY - 6, dm?.accent || '#38bdf8', 32);
      }
      state.lastClickAt = now;
    }
    dragStart = null;
    dragged = false;
    state.dragging = false;
    canvas.classList.remove('is-dragging');
  });

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (isPointInteractive(e.clientX, e.clientY) || PREVIEW_MODE) {
      openContextMenu(e.clientX, e.clientY);
    }
  });

  document.addEventListener('click', (e) => {
    if (state.menuOpen && !menuEl.contains(e.target)) closeContextMenu();
  });

  listenNative('pet://global-cursor', (payload) => {
    if (!payload || typeof payload.localX !== 'number' || typeof payload.localY !== 'number') return;
    state.pointerX = payload.localX;
    state.pointerY = payload.localY;
    state.pointerSeenAt = performance.now();
    updateClickThrough(payload.localX, payload.localY);
  });

  listenNative('pet://tray-toggle', (payload) => {
    if (payload && typeof payload.show === 'boolean') {
      if (payload.show) {
        state.manualHidden = false;
        const blockedByAuto = state.prefs.hideDesktopWhenCanvasOpen && state.canvasOpen;
        if (!state.prefs.desktopVisible || state.prefs.selectedId === 'off' || blockedByAuto) {
          updatePrefsAndSync({
            selectedId: state.prefs.selectedId === 'off' ? policy.DEFAULT_PET_ID : state.prefs.selectedId,
            desktopVisible: true,
            ...(blockedByAuto ? { hideDesktopWhenCanvasOpen: false } : {}),
          });
          return;
        }
      } else {
        state.manualHidden = true;
      }
      reconcileVisibility(true);
    }
  });

  listenNative('pet://display-mode', (payload) => {
    const mode = String(payload?.mode || '');
    if (policy.VALID_MODES.has(mode)) applyDisplayMode(mode);
  });

  // ---------- Preview-only State Strip ----------
  function updatePreviewBar() {
    if (!PREVIEW_MODE || !previewBar) return;
    const states = [
      ['', 'Auto'],
      ['idle', 'idle'],
      ['running', 'working'],
      ['waiting', 'waiting'],
      ['review', 'review'],
      ['waving', 'wave'],
      ['jumping', 'jump'],
      ['failed', 'failed'],
    ];
    previewBar.innerHTML = '';
    for (const [key, label] of states) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `dp-preview-btn ${state.overrideState === key ? 'is-on' : ''}`;
      b.textContent = label;
      b.addEventListener('click', () => {
        state.overrideState = key;
        syncDesktopFromFsm(fsm.dispatch('SET_OVERRIDE_STATE', { state: key }, Date.now()));
        if (key === 'waiting') { state.thoughtBadge = 'waiting'; state.thoughtText = '等待你的确认…'; }
        else if (key === 'running') { state.thoughtBadge = 'working'; state.thoughtText = '正在编写桌面宠核心代码'; }
        else if (key === 'review') { state.thoughtBadge = 'review'; state.thoughtText = '正在核对 16 方向凝视连续性'; }
        else if (key === 'failed') { state.thoughtBadge = 'failed'; state.thoughtText = '构建出现错误，等待重试'; }
        else if (key === 'jumping') { state.thoughtBadge = 'done'; state.thoughtText = '当前任务圆满完成！'; }
        else { state.thoughtText = ''; }
        updatePreviewBar();
      });
      previewBar.appendChild(b);
    }
  }
  updatePreviewBar();

  // ---------- Boot ----------
  engine.start().finally(() => {
    ensurePetState();
    syncDesktopFromFsm(
      fsm.dispatch('HYDRATE', {
        prefs: state.prefs,
        canvasOpen: state.canvasOpen,
        manualHidden: state.manualHidden,
      }, Date.now()),
      true
    );
  });
})();
