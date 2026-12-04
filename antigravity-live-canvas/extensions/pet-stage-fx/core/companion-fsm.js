(() => {
  // Pure, zero-DOM, table-driven Companion Lifecycle FSM with virtual clock,
  // explainable trace ring-buffer, and live invariant checking.
  // Driven 100% by specs/companion-fsm.json + core/display-policy.js.

  function matchList(specVal, actual) {
    if (specVal === '*') return true;
    if (Array.isArray(specVal)) return specVal.includes('*') || specVal.includes(actual);
    return specVal === actual;
  }

  function createCompanionFsm({
    surface = 'canvas',
    spec = null,
    policy = null,
    initialPrefs = null,
    initialRuntime = null,
    nowMs = 0,
    traceLimit = 64,
  } = {}) {
    const fsmSpec = spec || (typeof globalThis !== 'undefined' && globalThis.LiveCanvasPetSpecs?.companionFsm);
    const pol = policy || (typeof globalThis !== 'undefined' && globalThis.LiveCanvasPetPolicy);
    if (!fsmSpec || !pol) {
      throw new Error('LiveCanvasCompanionFsm requires companionFsm spec and LiveCanvasPetPolicy');
    }
    const surfaceName = surface === 'desktop' ? 'desktop' : 'canvas';
    const maxTrace = Math.max(8, Number(traceLimit) || 64);

    let state = {
      surface: surfaceName,
      phase: 'hidden',
      prevPhase: 'hidden',
      prefs: pol.normalizePrefs(initialPrefs || {}),
      runtime: {
        hydrated: Boolean(initialRuntime?.hydrated),
        docHidden: Boolean(initialRuntime?.docHidden),
        canvasOpen: Boolean(initialRuntime?.canvasOpen),
        manualHidden: Boolean(initialRuntime?.manualHidden),
        agentActive: Boolean(initialRuntime?.agentActive),
        agentPhase: String(initialRuntime?.agentPhase || ''),
        inFlightCount: Number(initialRuntime?.inFlightCount || 0),
        patrolDir: Number(initialRuntime?.patrolDir || 0),
        overrideState: String(initialRuntime?.overrideState || ''),
      },
      deadline: null, // { ruleId, event, atMs, delayMs, reasonCode }
      lastEvent: 'BOOT_INIT',
      lastRuleId: 'INIT',
      lastReasonCode: 'BOOT_INIT',
      lastExplain: '微核心已初始化，等待引擎配置水合',
      lastUpdatedAt: Number(nowMs) || 0,
      seq: 0,
      trace: [],
    };

    function evaluateSurfaceVisibility(st = state) {
      const full = pol.explainVisibility(st.prefs, {
        canvasOpen: st.runtime.canvasOpen,
        docHidden: st.runtime.docHidden,
        manualHidden: st.runtime.manualHidden,
      });
      const own = st.surface === 'canvas' ? full.canvas : full.desktop;
      if (!st.runtime.hydrated) {
        return {
          full,
          own: {
            visible: false,
            reasonCode: 'AWAITING_HYDRATE',
            explain: '正在等待引擎配置水合，避免冷启动闪烁',
            mode: full.mode,
            modeLabel: full.modeLabel,
          },
        };
      }
      return { full, own };
    }

    const GUARDS = {
      surfaceMustHide(st) {
        return !evaluateSurfaceVisibility(st).own.visible;
      },
      surfaceMustShow(st) {
        return evaluateSurfaceVisibility(st).own.visible;
      },
      isErrorPhaseAndShow(st, payload) {
        return evaluateSurfaceVisibility(st).own.visible && (payload?.phase === 'error' || st.runtime.agentPhase === 'error');
      },
      isWaitingPhaseAndShow(st, payload) {
        return evaluateSurfaceVisibility(st).own.visible && (payload?.phase === 'waiting' || st.runtime.agentPhase === 'waiting');
      },
      isReviewPhaseAndShow(st, payload) {
        const ph = payload?.phase || st.runtime.agentPhase;
        return evaluateSurfaceVisibility(st).own.visible && (ph === 'reading' || ph === 'searching' || ph === 'review');
      },
      isActiveNonEditAndShow(st, payload) {
        const ph = payload?.phase || st.runtime.agentPhase;
        return (
          evaluateSurfaceVisibility(st).own.visible &&
          st.runtime.agentActive &&
          ph !== 'error' &&
          ph !== 'waiting' &&
          ph !== 'reading' &&
          ph !== 'searching' &&
          ph !== 'review'
        );
      },
      canPatrolRight(st, payload) {
        const dir = payload && typeof payload.dir === 'number' ? payload.dir : st.runtime.patrolDir;
        return evaluateSurfaceVisibility(st).own.visible && st.prefs.patrolEnabled && dir > 0;
      },
      canPatrolLeft(st, payload) {
        const dir = payload && typeof payload.dir === 'number' ? payload.dir : st.runtime.patrolDir;
        return evaluateSurfaceVisibility(st).own.visible && st.prefs.patrolEnabled && dir < 0;
      },
    };

    function resolveTimerDelayMs(timerKey, st) {
      if (!timerKey || timerKey === 'clear') return null;
      const timers = fsmSpec.timers || {};
      if (timerKey === 'thinkingActiveOrInFlight') {
        return st.runtime.inFlightCount > 0
          ? (timers.thinkingInFlightMs ?? 18000)
          : (timers.thinkingIdleMs ?? 10000);
      }
      const val = timers[timerKey];
      return typeof val === 'number' && val > 0 ? val : null;
    }

    function applyEventFacts(event, payload) {
      const p = payload && typeof payload === 'object' ? payload : {};
      if (event === 'HYDRATE') {
        state.runtime.hydrated = true;
        if (p.prefs && typeof p.prefs === 'object') {
          state.prefs = pol.normalizePrefs({ ...state.prefs, ...p.prefs });
        }
        if (typeof p.canvasOpen === 'boolean') state.runtime.canvasOpen = p.canvasOpen;
        if (typeof p.docHidden === 'boolean') state.runtime.docHidden = p.docHidden;
        if (typeof p.manualHidden === 'boolean') state.runtime.manualHidden = p.manualHidden;
      } else if (event === 'PREFS_UPDATE') {
        const nextPrefs = p.prefs && typeof p.prefs === 'object' ? p.prefs : p;
        const prevDesktop = state.prefs.desktopVisible;
        state.prefs = pol.normalizePrefs({ ...state.prefs, ...nextPrefs });
        if (state.surface === 'desktop' && state.prefs.desktopVisible && !prevDesktop) {
          state.runtime.manualHidden = false;
        }
      } else if (event === 'PRESENCE_UPDATE') {
        if (typeof p.canvasOpen === 'boolean') state.runtime.canvasOpen = p.canvasOpen;
      } else if (event === 'PAGE_VISIBILITY') {
        state.runtime.docHidden = Boolean(p.hidden);
      } else if (event === 'MANUAL_HIDE_SET') {
        state.runtime.manualHidden = Boolean(p.hidden);
      } else if (event === 'AGENT_ACTIVITY') {
        state.runtime.agentActive = true;
        state.runtime.agentPhase = String(p.phase || 'thinking');
        if (typeof p.inFlightCount === 'number') state.runtime.inFlightCount = Math.max(0, p.inFlightCount);
      } else if (event === 'AGENT_IDLE') {
        state.runtime.agentActive = false;
        state.runtime.agentPhase = '';
        state.runtime.inFlightCount = 0;
      } else if (event === 'PATROL_START') {
        state.runtime.patrolDir = Number(p.dir || 0);
      } else if (event === 'PATROL_ARRIVE') {
        state.runtime.patrolDir = 0;
      } else if (event === 'SET_OVERRIDE_STATE') {
        state.runtime.overrideState = String(p.state || '');
      }
    }

    function getRenderIntent(st = state) {
      const def = fsmSpec.states[st.phase] || fsmSpec.states.hidden;
      const override = st.surface === 'desktop' && st.runtime.overrideState && st.phase !== 'hidden'
        ? st.runtime.overrideState
        : '';
      return {
        phase: st.phase,
        phaseLabel: def.label || st.phase,
        shouldRender: Boolean(def.shouldRender),
        rafActive: Boolean(def.rafActive),
        codexState: override || def.codexState || 'idle',
        procMode: def.procMode || 'idle',
        casting: Boolean(def.casting),
        allowPointerGaze: Boolean(def.allowPointerGaze),
        transient: Boolean(def.transient),
      };
    }

    function checkInvariants(st = state) {
      const vis = evaluateSurfaceVisibility(st);
      const intent = getRenderIntent(st);
      const checks = [];

      // INV-01: PersistentIdlePresence
      const inv01 = !vis.own.visible || (st.phase !== 'hidden' && intent.shouldRender && intent.rafActive);
      checks.push({
        id: 'INV-01',
        ok: inv01,
        detail: !vis.own.visible
          ? '当前策略要求隐藏（由 INV-02 约束）'
          : (inv01 ? `可见策略允许时处于 ${st.phase}（永不误隐身）` : `违规：策略允许显示但状态处于 ${st.phase}`),
      });

      // INV-02: ZeroCpuSilence
      const inv02 = vis.own.visible || (st.phase === 'hidden' && !intent.shouldRender && !intent.rafActive && !st.deadline);
      checks.push({
        id: 'INV-02',
        ok: inv02,
        detail: vis.own.visible
          ? '当前策略允许渲染（由 INV-01 约束）'
          : (inv02 ? '不可见时已彻底停帧并清空定时器（0% CPU）' : `违规：策略禁止显示但 phase=${st.phase}, raf=${intent.rafActive}, deadline=${Boolean(st.deadline)}`),
      });

      // INV-06: BoundedTransientLiveness
      const timedTransients = new Set(['waving', 'celebrating', 'scanning', 'thinking', 'failed', 'showcase', 'editing']);
      const inv06 = !timedTransients.has(st.phase) || Boolean(st.deadline && st.deadline.event === 'TIMER_EXPIRE');
      checks.push({
        id: 'INV-06',
        ok: inv06,
        detail: inv06
          ? (st.deadline ? `瞬态 ${st.phase} 绑定有界回落定时 (${st.deadline.delayMs}ms)` : `稳态 ${st.phase} 无需倒计时`)
          : `违规：瞬态 ${st.phase} 缺少有界回落定时器`,
      });

      // INV-07: FullTransitionExplainability
      const inv07 = Boolean(st.lastRuleId && st.lastReasonCode && st.lastExplain);
      checks.push({
        id: 'INV-07',
        ok: inv07,
        detail: inv07 ? `当前状态已由规则 ${st.lastRuleId} 完整解释` : '违规：缺少转移解释元数据',
      });

      const passed = checks.filter((c) => c.ok).length;
      const failed = checks.length - passed;
      return { ok: failed === 0, passed, failed, checks };
    }

    function pushTrace(entry) {
      state.trace.push(entry);
      if (state.trace.length > maxTrace) {
        state.trace.splice(0, state.trace.length - maxTrace);
      }
    }

    function dispatch(event, payload = {}, nowMsArg = null) {
      const ts = typeof nowMsArg === 'number' && Number.isFinite(nowMsArg) ? nowMsArg : Date.now();
      const prevPhase = state.phase;
      applyEventFacts(event, payload);

      let matched = null;
      for (let i = 0; i < fsmSpec.transitions.length; i++) {
        const rule = fsmSpec.transitions[i];
        if (!matchList(rule.surfaces, state.surface)) continue;
        if (!matchList(rule.from, prevPhase)) continue;
        if (!matchList(rule.event, event)) continue;
        if (rule.guard) {
          const guardFn = GUARDS[rule.guard];
          if (!guardFn || !guardFn(state, payload)) continue;
        }
        matched = rule;
        break;
      }

      const vis = evaluateSurfaceVisibility(state);
      let changed = false;
      let transition = null;

      if (matched) {
        const nextPhase = matched.to;
        const delayMs = resolveTimerDelayMs(matched.timer, state);
        const nextDeadline = delayMs
          ? { ruleId: matched.id, event: 'TIMER_EXPIRE', atMs: ts + delayMs, delayMs, reasonCode: matched.reasonCode }
          : null;

        const meaningfulChange =
          nextPhase !== prevPhase ||
          Boolean(nextDeadline) !== Boolean(state.deadline) ||
          (nextDeadline && state.deadline && nextDeadline.ruleId !== state.deadline.ruleId) ||
          event === 'PREFS_UPDATE' ||
          event === 'PRESENCE_UPDATE' ||
          event === 'HYDRATE';

        state.prevPhase = prevPhase;
        state.phase = nextPhase;
        state.deadline = nextDeadline;
        state.lastEvent = event;
        state.lastRuleId = matched.id;
        state.lastReasonCode = matched.id === 'T_FORCE_HIDE_NOT_VISIBLE' ? vis.own.reasonCode : matched.reasonCode;
        state.lastExplain = matched.id === 'T_FORCE_HIDE_NOT_VISIBLE' ? vis.own.explain : matched.explain;
        state.lastUpdatedAt = ts;
        changed = nextPhase !== prevPhase;

        if (meaningfulChange) {
          state.seq += 1;
          transition = {
            seq: state.seq,
            atMs: ts,
            surface: state.surface,
            event,
            from: prevPhase,
            to: nextPhase,
            ruleId: state.lastRuleId,
            reasonCode: state.lastReasonCode,
            explain: state.lastExplain,
            mode: vis.full.mode,
            timerMs: delayMs,
          };
          pushTrace(transition);
        }
      } else {
        // Explicit no-op event (e.g. AGENT_ACTIVITY while already live-editing): keep current state clean
        state.lastUpdatedAt = ts;
      }

      return {
        state: getState(),
        changed,
        transition,
        renderIntent: getRenderIntent(),
        visibility: vis,
        invariants: checkInvariants(),
      };
    }

    function tick(nowMsArg = null) {
      const ts = typeof nowMsArg === 'number' && Number.isFinite(nowMsArg) ? nowMsArg : Date.now();
      if (state.deadline && ts >= state.deadline.atMs) {
        return dispatch(state.deadline.event, { expiredRuleId: state.deadline.ruleId }, ts);
      }
      return {
        state: getState(),
        changed: false,
        transition: null,
        renderIntent: getRenderIntent(),
        visibility: evaluateSurfaceVisibility(state),
        invariants: checkInvariants(),
      };
    }

    function getState() {
      const vis = evaluateSurfaceVisibility(state);
      return {
        surface: state.surface,
        phase: state.phase,
        prevPhase: state.prevPhase,
        prefs: { ...state.prefs, variants: { ...state.prefs.variants } },
        runtime: { ...state.runtime },
        deadline: state.deadline ? { ...state.deadline } : null,
        lastEvent: state.lastEvent,
        lastRuleId: state.lastRuleId,
        lastReasonCode: state.lastReasonCode,
        lastExplain: state.lastExplain,
        lastUpdatedAt: state.lastUpdatedAt,
        seq: state.seq,
        renderIntent: getRenderIntent(state),
        visibility: vis,
      };
    }

    function getTrace(limit = 32) {
      const n = Math.max(1, Number(limit) || 32);
      return state.trace.slice(-n).map((t) => ({ ...t }));
    }

    function explain(nowMsArg = null) {
      const ts = typeof nowMsArg === 'number' && Number.isFinite(nowMsArg) ? nowMsArg : Date.now();
      const snap = getState();
      const inv = checkInvariants();
      const remainingMs = snap.deadline ? Math.max(0, Math.round(snap.deadline.atMs - ts)) : null;
      return {
        surface: snap.surface,
        phase: snap.phase,
        phaseLabel: snap.renderIntent.phaseLabel,
        displayMode: snap.visibility.full.mode,
        displayModeLabel: snap.visibility.full.modeLabel,
        shouldRender: snap.renderIntent.shouldRender,
        rafActive: snap.renderIntent.rafActive,
        codexState: snap.renderIntent.codexState,
        visibilityReasonCode: snap.visibility.own.reasonCode,
        visibilityExplain: snap.visibility.own.explain,
        lastTransition: {
          event: snap.lastEvent,
          from: snap.prevPhase,
          to: snap.phase,
          ruleId: snap.lastRuleId,
          reasonCode: snap.lastReasonCode,
          explain: snap.lastExplain,
        },
        pendingTimer: snap.deadline
          ? { event: snap.deadline.event, remainingMs, delayMs: snap.deadline.delayMs, ruleId: snap.deadline.ruleId }
          : null,
        invariants: inv,
        summary: `[${snap.surface}] ${snap.phase}(${snap.renderIntent.phaseLabel}) · 模式=${snap.visibility.full.modeLabel} · 规则=${snap.lastRuleId} · ${snap.lastExplain}`,
      };
    }

    function clone() {
      const copy = createCompanionFsm({
        surface: state.surface,
        spec: fsmSpec,
        policy: pol,
        initialPrefs: state.prefs,
        initialRuntime: state.runtime,
        nowMs: state.lastUpdatedAt,
        traceLimit: maxTrace,
      });
      copy.__restoreInternal({
        ...state,
        prefs: { ...state.prefs, variants: { ...state.prefs.variants } },
        runtime: { ...state.runtime },
        deadline: state.deadline ? { ...state.deadline } : null,
        trace: state.trace.map((t) => ({ ...t })),
      });
      return copy;
    }

    return {
      dispatch,
      tick,
      getState,
      getRenderIntent,
      getTrace,
      checkInvariants,
      explain,
      clone,
      __restoreInternal(next) { state = next; },
    };
  }

  const api = { createCompanionFsm };
  if (typeof window !== 'undefined') window.LiveCanvasCompanionFsm = api;
  if (typeof globalThis !== 'undefined') globalThis.LiveCanvasCompanionFsm = api;
})();
