import { createLeaseLedger } from "./lease-ledger.mjs";
import { loadSpecs, validateConfig } from "./spec-loader.mjs";

const BIT_CANVAS = 1;
const BIT_DESKTOP = 2;
const BIT_STAGE = 4;

/**
 * Compute surface-online bitmask (0..7) from booleans or numeric mask.
 * Bits: canvas=1, desktop=2, stage=4.
 * @param {number|{ canvas?: boolean, desktop?: boolean, stage?: boolean }} online
 * @returns {number}
 */
export function computeSurfaceMask(online) {
  if (typeof online === "number" && Number.isInteger(online)) {
    return online & 7;
  }
  if (!online || typeof online !== "object") {
    return 0;
  }
  let mask = 0;
  if (online.canvas) mask |= BIT_CANVAS;
  if (online.desktop) mask |= BIT_DESKTOP;
  if (online.stage) mask |= BIT_STAGE;
  return mask;
}

function maskToOnline(mask) {
  return {
    canvas: Boolean(mask & BIT_CANVAS),
    desktop: Boolean(mask & BIT_DESKTOP),
    stage: Boolean(mask & BIT_STAGE)
  };
}

/**
 * Pure O(N) acyclic channel-attention focus-stack fold (#109 v3-A).
 * Channels are sorted strictly by descending priority, so higher-priority active channels
 * preempt lower-priority surfaces according to each surface's negative-liberty yieldPolicies.
 * @param {Set<string>|string[]} activeChannelIds
 * @param {object} attentionSpec - specs/attention-channels.json
 * @param {object} [yieldOverrides] - per-surface onPreempt overrides (e.g. from user config)
 */
export function resolveFocusStack(activeChannelIds, attentionSpec, yieldOverrides = null) {
  const activeSet = activeChannelIds instanceof Set ? activeChannelIds : new Set(activeChannelIds || []);
  const sortedChannels = [...(attentionSpec?.channels || [])].sort((a, b) => b.priority - a.priority);
  const aliases = attentionSpec?.policyAliases || {};
  const baseYield = attentionSpec?.yieldPolicies || {};

  let dominant = null;
  const decisions = {};
  const activeOrdered = [];

  for (const ch of sortedChannels) {
    const isActive = activeSet.has(ch.id);
    if (isActive) {
      activeOrdered.push(ch);
    }
    const surf = ch.surface;
    if (!dominant) {
      if (isActive && ch.focusMode !== "AMBIENT") {
        dominant = ch;
      }
      if (surf) {
        decisions[surf] = { action: "coexist", preemptedBy: null, focusMode: ch.focusMode };
      }
      continue;
    }

    if (surf) {
      const overrideMap = yieldOverrides?.[surf]?.onPreempt || {};
      const baseMap = baseYield?.[surf]?.onPreempt || {};
      const rawPolicy = overrideMap[dominant.focusMode] ?? baseMap[dominant.focusMode] ?? "coexist";
      const normalized = aliases[rawPolicy] ?? rawPolicy;
      decisions[surf] = {
        action: normalized,
        preemptedBy: normalized === "coexist" ? null : dominant.id,
        focusMode: dominant.focusMode
      };
    }
  }

  return {
    dominantChannel: dominant,
    activeChannels: activeOrdered.map((c) => c.id),
    decisions
  };
}

const BATON_CUE_LOCALIZED = Object.freeze({
  wave: { triggerKind: "celebrate", text: "交棒回来啦" },
  jump: { triggerKind: "celebrate", text: "任务完成 ✓" },
  work: { triggerKind: "greeting", text: "交棒回来啦" }
});

/**
 * Create a pure deterministic Pet Director FSM.
 * @param {{ fsm: object, presets?: object, endpoints?: object, kg?: object }|null} [specs]
 * @param {object} [initialConfig]
 * @param {{ twoPhaseRelease?: boolean, defaultLeaseTtlMs?: number|null }} [options]
 */
export function createDirectorFsm(specs = null, initialConfig = {}, options = {}) {
  const activeSpecs = specs ?? loadSpecs();
  const { config: validatedConfig, errors } = validateConfig(initialConfig, activeSpecs);
  if (errors.length > 0) {
    throw new Error(`Invalid initial director config: ${errors.join("; ")}`);
  }

  const twoPhaseRelease = Boolean(options.twoPhaseRelease);
  const focusHysteresis = Boolean(options.focusHysteresis);
  const defaultLeaseTtlMs =
    typeof options.defaultLeaseTtlMs === "number" && options.defaultLeaseTtlMs > 0
      ? options.defaultLeaseTtlMs
      : null;

  const leasePatches = activeSpecs.fsm.leasePatches;
  const attentionSpec = activeSpecs.attentionChannels;
  const timing = {
    enterDelayMs: Number(attentionSpec?.timing?.enterDelayMs ?? 0),
    exitHoldMs: Number(options.exitHoldMs ?? attentionSpec?.timing?.exitHoldMs ?? 450),
    minDwellMs: Number(options.minDwellMs ?? attentionSpec?.timing?.minDwellMs ?? 350),
    manualOverrideQuietReleaseMs: Number(
      options.manualOverrideQuietReleaseMs ?? attentionSpec?.timing?.manualOverrideQuietReleaseMs ?? 5000
    ),
    manualOverrideMaxMs: Number(
      options.manualOverrideMaxMs ?? attentionSpec?.timing?.manualOverrideMaxMs ?? 15000
    )
  };
  const ledger = createLeaseLedger({ bootId: options.bootId });

  let state = activeSpecs.fsm.initialState; // "BOOTING"
  let config = { ...validatedConfig };
  let surfaceMask = 0;
  let canvasOpen = false;
  let aiControlActive = false;
  let celebrationUntilMs = null;
  let manualOverrideReason = null;
  let manualOverrideEnteredAtMs = null;
  let manualOverrideQuietSinceMs = null;
  let manualOverrideLocked = false;
  let focusChannelEnteredAtMs = null;
  let focusChannelExitPendingSinceMs = null;
  let activePresetId = null;
  let lastFocusStack = { dominantChannel: null, activeChannels: [], decisions: {} };

  function isDesktopOnline() {
    return Boolean(surfaceMask & BIT_DESKTOP);
  }

  function steadyIdleState() {
    return surfaceMask === 7 ? "IDLE_MONITORING" : "DEGRADED_PARTIAL";
  }

  function applyDesktopPolicyLease(policyName, reason, desktopState, nowMs, effects) {
    const patch = leasePatches[policyName] ?? null;
    if (!patch || !isDesktopOnline()) {
      return false;
    }
    const res = ledger.acquireLease({
      surface: "desktop",
      reason,
      preLeaseState: desktopState,
      patch,
      nowMs,
      ttlMs: defaultLeaseTtlMs
    });
    if (res.applyEffect) {
      effects.push(res.applyEffect);
    }
    return true;
  }

  function releaseDesktopLeaseIfActive(reason, effects, nowMs = 0) {
    const existing = ledger.getLease("desktop");
    if (!existing) {
      return { released: false, preLeaseState: null, leaseId: null };
    }
    if (twoPhaseRelease) {
      if (!existing.active) {
        return {
          released: false,
          preLeaseState: existing.preLeaseState ?? null,
          leaseId: existing.leaseId ?? null
        };
      }
      const res = ledger.markReleasePending("desktop", reason, nowMs);
      if (res.pending && res.restoreEffect) {
        effects.push(res.restoreEffect);
      }
      return {
        released: res.pending,
        preLeaseState: res.preLeaseState ?? null,
        leaseId: res.leaseId ?? null
      };
    }

    const res = ledger.releaseLease("desktop", reason);
    if (res.released && res.restoreEffect) {
      effects.push(res.restoreEffect);
    }
    return {
      released: res.released,
      preLeaseState: res.previousLease?.preLeaseState ?? null,
      leaseId: res.previousLease?.leaseId ?? null
    };
  }

  function releaseAllActiveLeases(reason, effects, nowMs = 0) {
    if (twoPhaseRelease) {
      const pending = ledger.markAllReleasesPending(reason, nowMs);
      effects.push(...pending.restoreEffects);
      return pending.pendingCount;
    }
    const released = ledger.releaseAllLeases(reason);
    effects.push(...released.restoreEffects);
    return released.releasedCount;
  }

  function releaseOfflineSurfaceLeases(effects, nowMs = 0) {
    const online = maskToOnline(surfaceMask);
    for (const surface of ["desktop", "stage", "canvas"]) {
      if (!online[surface] && ledger.hasActiveLease(surface)) {
        if (twoPhaseRelease) {
          const res = ledger.markReleasePending(surface, "surface_offline", nowMs);
          if (res.pending && res.restoreEffect) {
            effects.push({
              ...res.restoreEffect,
              bestEffortOffline: true
            });
          }
        } else {
          const res = ledger.releaseLease(surface, "surface_offline");
          if (res.released && res.restoreEffect) {
            effects.push({
              ...res.restoreEffect,
              bestEffortOffline: true
            });
          }
        }
      }
    }
  }

  function maybePushBatonCue(effects, releaseInfo, desktopState) {
    if (config.batonReturnCue === "none" || !isDesktopOnline()) {
      return;
    }
    // SC-02: NEVER wake a pet that the user intentionally had hidden before the relay
    const wasHiddenBeforeRelay = releaseInfo?.preLeaseState
      ? releaseInfo.preLeaseState.visible === false
      : (desktopState?.visible === false);
    if (wasHiddenBeforeRelay) {
      return;
    }
    const loc = BATON_CUE_LOCALIZED[config.batonReturnCue] || BATON_CUE_LOCALIZED.wave;
    effects.push({
      type: "desktop_trigger",
      surface: "desktop",
      cue: config.batonReturnCue,
      triggerKind: loc.triggerKind,
      text: loc.text,
      reason: loc.text,
      requiresRestoreAck: Boolean(releaseInfo?.released),
      leaseId: releaseInfo?.leaseId ?? null
    });
  }

  function buildActiveChannels() {
    const active = new Set();
    if (aiControlActive) active.add("desktop_stage");
    if (canvasOpen && Boolean(surfaceMask & BIT_CANVAS)) active.add("ide_focus");
    if (isDesktopOnline()) active.add("ambient_desktop");
    return active;
  }

  function buildEffectiveYieldOverrides() {
    return {
      desktop: {
        onPreempt: {
          TRANSIENT_EXCLUSIVE: config.aiControlDesktopPolicy,
          AMBIENT_MAY_DUCK: config.canvasOpenDesktopPolicy === "keep_both" ? "coexist" : config.canvasOpenDesktopPolicy
        }
      }
    };
  }

  function evaluateSteadyState(nowMs, desktopState, effects, { allowHysteresis = false } = {}) {
    if (!config.enabled) {
      releaseAllActiveLeases("director_disabled", effects, nowMs);
      celebrationUntilMs = null;
      focusChannelEnteredAtMs = null;
      focusChannelExitPendingSinceMs = null;
      lastFocusStack = { dominantChannel: null, activeChannels: [], decisions: {} };
      return steadyIdleState();
    }

    const activeChannels = buildActiveChannels();
    const stack = resolveFocusStack(activeChannels, attentionSpec, buildEffectiveYieldOverrides());
    lastFocusStack = stack;
    const desktopDecision = stack.decisions.desktop || { action: "coexist", preemptedBy: null };

    if (stack.dominantChannel?.id === "desktop_stage") {
      focusChannelEnteredAtMs = null;
      focusChannelExitPendingSinceMs = null;
      if (desktopDecision.action === "coexist") {
        releaseDesktopLeaseIfActive("ai_control_coexist", effects, nowMs);
      } else {
        applyDesktopPolicyLease(desktopDecision.action, "ai_control_relay", desktopState, nowMs, effects);
      }
      return "STAGE_CHASING_RELAY";
    }

    if (stack.dominantChannel?.id === "ide_focus" && isDesktopOnline() && desktopDecision.action !== "coexist") {
      if (state !== "CANVAS_FOCUS_TUCK" || focusChannelEnteredAtMs === null) {
        focusChannelEnteredAtMs = nowMs;
      }
      focusChannelExitPendingSinceMs = null;
      applyDesktopPolicyLease(desktopDecision.action, "canvas_focus_tuck", desktopState, nowMs, effects);
      return "CANVAS_FOCUS_TUCK";
    }

    // Asymmetric hysteresis (#109 v3-A): hold CANVAS_FOCUS_TUCK exit for minDwellMs + exitHoldMs
    if (allowHysteresis && focusHysteresis && state === "CANVAS_FOCUS_TUCK" && isDesktopOnline() && config.canvasOpenDesktopPolicy !== "keep_both") {
      if (focusChannelExitPendingSinceMs === null) {
        focusChannelExitPendingSinceMs = nowMs;
      }
      const dwellOk = focusChannelEnteredAtMs === null || (nowMs - focusChannelEnteredAtMs >= timing.minDwellMs);
      const holdOk = (nowMs - focusChannelExitPendingSinceMs) >= timing.exitHoldMs;
      if (!dwellOk || !holdOk) {
        return "CANVAS_FOCUS_TUCK";
      }
    }

    focusChannelEnteredAtMs = null;
    focusChannelExitPendingSinceMs = null;
    releaseDesktopLeaseIfActive("steady_idle", effects, nowMs);
    return steadyIdleState();
  }

  function maybeAutoReleaseManualOverride(nowMs, desktopState, effects) {
    if (state !== "MANUAL_OVERRIDE" || manualOverrideLocked || manualOverrideEnteredAtMs === null) {
      return false;
    }
    if (!aiControlActive) {
      if (manualOverrideQuietSinceMs === null) {
        manualOverrideQuietSinceMs = nowMs;
      }
    } else {
      manualOverrideQuietSinceMs = null;
    }
    const quietElapsed = manualOverrideQuietSinceMs !== null ? (nowMs - manualOverrideQuietSinceMs) : 0;
    const totalElapsed = nowMs - manualOverrideEnteredAtMs;
    if (quietElapsed >= timing.manualOverrideQuietReleaseMs || totalElapsed >= timing.manualOverrideMaxMs) {
      manualOverrideReason = null;
      manualOverrideEnteredAtMs = null;
      manualOverrideQuietSinceMs = null;
      manualOverrideLocked = false;
      // Bumpless Transfer: evaluate steady state using fresh resampled desktopState
      state = evaluateSteadyState(nowMs, desktopState, effects);
      return true;
    }
    return false;
  }

  function getState() {
    return {
      state,
      config: { ...config },
      surfaceMask,
      online: maskToOnline(surfaceMask),
      canvasOpen,
      aiControlActive,
      celebrationUntilMs,
      manualOverrideReason,
      manualOverrideLocked,
      manualOverrideEnteredAtMs,
      activePresetId,
      focusStack: {
        dominantChannel: lastFocusStack.dominantChannel?.id ?? null,
        activeChannels: [...(lastFocusStack.activeChannels || [])],
        decisions: structuredClone(lastFocusStack.decisions || {})
      },
      leases: ledger.getSnapshot()
    };
  }

  function ackLeaseRelease(surface, leaseId = null) {
    return ledger.commitRelease(surface, leaseId);
  }

  function getPendingReleaseEffects() {
    return ledger.getPendingReleases().map((entry) => entry.restoreEffect);
  }

  function getLeaseHeartbeatEffects(nowMs, renewAfterMs = 2000, ttlMs = defaultLeaseTtlMs || 5000) {
    const effects = [];
    for (const lease of ledger.getActiveLeases()) {
      if (nowMs - lease.updatedAt >= renewAfterMs) {
        const res = ledger.renewLease(lease.surface, nowMs, ttlMs);
        if (res.renewed && res.renewEffect) {
          effects.push(res.renewEffect);
        }
      }
    }
    return effects;
  }

  function step(event, nowMs = 0) {
    const prevState = state;
    const effects = [];
    const ev = event && typeof event === "object" ? event : { type: "noop" };
    let decision = "noop";

    if (state === "SHUTTING_DOWN") {
      return {
        state,
        prevState,
        effects,
        leases: ledger.getSnapshot(),
        decision: "terminal_shutting_down"
      };
    }

    // Update observed flags if supplied on event
    if (ev.surfaceMask !== undefined || ev.online !== undefined) {
      surfaceMask = computeSurfaceMask(ev.surfaceMask !== undefined ? ev.surfaceMask : ev.online);
      releaseOfflineSurfaceLeases(effects, nowMs);
    }
    if (typeof ev.canvasOpen === "boolean") {
      canvasOpen = ev.canvasOpen;
    }
    if (typeof ev.aiControlActive === "boolean") {
      aiControlActive = ev.aiControlActive;
    }

    const desktopState = ev.desktopState ?? null;

    switch (ev.type) {
      case "quit":
      case "shutdown": {
        releaseAllActiveLeases("shutdown", effects, nowMs);
        config = { ...config, enabled: false };
        celebrationUntilMs = null;
        activePresetId = null;
        manualOverrideReason = null;
        manualOverrideEnteredAtMs = null;
        manualOverrideQuietSinceMs = null;
        manualOverrideLocked = false;
        focusChannelEnteredAtMs = null;
        focusChannelExitPendingSinceMs = null;
        state = "SHUTTING_DOWN";
        decision = "shutdown_release_all";
        break;
      }

      case "disable": {
        releaseAllActiveLeases("disable", effects, nowMs);
        config = { ...config, enabled: false };
        celebrationUntilMs = null;
        activePresetId = null;
        manualOverrideReason = null;
        manualOverrideEnteredAtMs = null;
        manualOverrideQuietSinceMs = null;
        manualOverrideLocked = false;
        focusChannelEnteredAtMs = null;
        focusChannelExitPendingSinceMs = null;
        state = steadyIdleState();
        decision = "disabled_release_all";
        break;
      }

      case "enable": {
        config = { ...config, enabled: true };
        if (state !== "BOOTING") {
          state = evaluateSteadyState(nowMs, desktopState, effects);
        }
        decision = "enabled";
        break;
      }

      case "boot_complete": {
        state = evaluateSteadyState(nowMs, desktopState, effects);
        decision = "boot_complete";
        break;
      }

      case "manual_override": {
        const active = ev.active !== false;
        if (active) {
          releaseAllActiveLeases("manual_override", effects, nowMs);
          celebrationUntilMs = null;
          focusChannelEnteredAtMs = null;
          focusChannelExitPendingSinceMs = null;
          manualOverrideReason = typeof ev.reason === "string" && ev.reason.trim() ? ev.reason.trim() : "user_override";
          manualOverrideEnteredAtMs = nowMs;
          manualOverrideQuietSinceMs = !aiControlActive ? nowMs : null;
          manualOverrideLocked = Boolean(ev.locked);
          state = "MANUAL_OVERRIDE";
          decision = manualOverrideLocked ? "manual_override_locked" : "manual_override_enter";
        } else {
          manualOverrideReason = null;
          manualOverrideEnteredAtMs = null;
          manualOverrideQuietSinceMs = null;
          manualOverrideLocked = false;
          state = evaluateSteadyState(nowMs, desktopState, effects);
          decision = "manual_override_exit";
        }
        break;
      }

      case "manual_override_end": {
        manualOverrideReason = null;
        manualOverrideEnteredAtMs = null;
        manualOverrideQuietSinceMs = null;
        manualOverrideLocked = false;
        state = evaluateSteadyState(nowMs, desktopState, effects);
        decision = "manual_override_exit";
        break;
      }

      case "preset_begin": {
        activePresetId = ev.presetId ?? null;
        celebrationUntilMs = null;
        state = "PRESET_TRANSITION";
        if (activePresetId) {
          effects.push({
            type: "apply_preset",
            presetId: activePresetId
          });
        }
        decision = "preset_begin";
        break;
      }

      case "preset_end": {
        activePresetId = null;
        if (state === "PRESET_TRANSITION") {
          state = evaluateSteadyState(nowMs, desktopState, effects);
        }
        decision = "preset_end";
        break;
      }

      case "config_update": {
        const merged = { ...config, ...(ev.config ?? {}) };
        const { config: nextConfig, errors: cfgErrors } = validateConfig(merged, activeSpecs);
        if (cfgErrors.length > 0) {
          decision = `config_rejected:${cfgErrors[0]}`;
          break;
        }
        config = nextConfig;
        if (!config.enabled) {
          releaseAllActiveLeases("config_disabled", effects, nowMs);
          celebrationUntilMs = null;
          state = steadyIdleState();
          decision = "config_disabled";
          break;
        }
        if (state !== "BOOTING" && state !== "MANUAL_OVERRIDE" && state !== "PRESET_TRANSITION" && state !== "RELAY_CELEBRATION") {
          state = evaluateSteadyState(nowMs, desktopState, effects);
        }
        decision = "config_updated";
        break;
      }

      case "ai_control_active": {
        aiControlActive = true;
        if (!config.enabled || state === "BOOTING" || state === "MANUAL_OVERRIDE" || state === "PRESET_TRANSITION") {
          decision = "ai_control_active_deferred";
          break;
        }
        celebrationUntilMs = null;
        if (config.aiControlDesktopPolicy === "coexist") {
          releaseDesktopLeaseIfActive("ai_control_coexist", effects, nowMs);
        } else {
          applyDesktopPolicyLease(config.aiControlDesktopPolicy, "ai_control_relay", desktopState, nowMs, effects);
        }
        state = "STAGE_CHASING_RELAY";
        decision = "enter_stage_chasing_relay";
        break;
      }

      case "ai_control_idle": {
        aiControlActive = false;
        if (!config.enabled || state === "BOOTING" || state === "MANUAL_OVERRIDE" || state === "PRESET_TRANSITION") {
          decision = "ai_control_idle_deferred";
          break;
        }
        if (state === "STAGE_CHASING_RELAY") {
          const rel = releaseDesktopLeaseIfActive("baton_return_restore", effects, nowMs);
          maybePushBatonCue(effects, rel, desktopState);
          celebrationUntilMs = nowMs + config.celebrationMs;
          state = "RELAY_CELEBRATION";
          decision = "enter_relay_celebration";
        } else {
          state = evaluateSteadyState(nowMs, desktopState, effects);
          decision = "ai_control_idle_steady";
        }
        break;
      }

      case "celebration_complete": {
        if (state === "RELAY_CELEBRATION") {
          celebrationUntilMs = null;
          state = evaluateSteadyState(nowMs, desktopState, effects);
          decision = "celebration_complete";
        }
        break;
      }

      case "canvas_open": {
        canvasOpen = true;
        if (state !== "BOOTING" && state !== "MANUAL_OVERRIDE" && state !== "PRESET_TRANSITION" && state !== "STAGE_CHASING_RELAY" && state !== "RELAY_CELEBRATION") {
          state = evaluateSteadyState(nowMs, desktopState, effects);
        }
        decision = "canvas_open";
        break;
      }

      case "canvas_close": {
        canvasOpen = false;
        if (state !== "BOOTING" && state !== "MANUAL_OVERRIDE" && state !== "PRESET_TRANSITION" && state !== "STAGE_CHASING_RELAY" && state !== "RELAY_CELEBRATION") {
          state = evaluateSteadyState(nowMs, desktopState, effects, { allowHysteresis: true });
        }
        decision = "canvas_close";
        break;
      }

      case "surface_poll": {
        if (state === "BOOTING") {
          state = evaluateSteadyState(nowMs, desktopState, effects);
          decision = "poll_boot_complete";
          break;
        }
        if (state === "PRESET_TRANSITION") {
          decision = "poll_preserved_override";
          break;
        }
        if (state === "MANUAL_OVERRIDE") {
          if (maybeAutoReleaseManualOverride(nowMs, desktopState, effects)) {
            decision = "manual_override_auto_released";
          } else {
            decision = "poll_preserved_override";
          }
          break;
        }
        if (state === "RELAY_CELEBRATION") {
          if (celebrationUntilMs !== null && nowMs >= celebrationUntilMs) {
            celebrationUntilMs = null;
            state = evaluateSteadyState(nowMs, desktopState, effects);
            decision = "poll_celebration_expired";
          } else {
            decision = "poll_celebrating";
          }
          break;
        }
        if (state === "STAGE_CHASING_RELAY" && !aiControlActive && config.enabled) {
          const rel = releaseDesktopLeaseIfActive("baton_return_restore", effects, nowMs);
          maybePushBatonCue(effects, rel, desktopState);
          celebrationUntilMs = nowMs + config.celebrationMs;
          state = "RELAY_CELEBRATION";
          decision = "poll_enter_relay_celebration";
          break;
        }
        state = evaluateSteadyState(nowMs, desktopState, effects, { allowHysteresis: true });
        decision = "surface_poll";
        break;
      }

      case "tick": {
        const expired = ledger.findExpiredLeases(nowMs);
        for (const surf of expired) {
          if (twoPhaseRelease) {
            const rel = ledger.markReleasePending(surf, "lease_ttl_expired", nowMs);
            if (rel.pending && rel.restoreEffect) {
              effects.push(rel.restoreEffect);
            }
          } else {
            const rel = ledger.releaseLease(surf, "lease_ttl_expired");
            if (rel.released && rel.restoreEffect) {
              effects.push(rel.restoreEffect);
            }
          }
        }
        if (state === "MANUAL_OVERRIDE" && maybeAutoReleaseManualOverride(nowMs, desktopState, effects)) {
          decision = "manual_override_auto_released";
        } else if (state === "CANVAS_FOCUS_TUCK" && focusHysteresis && focusChannelExitPendingSinceMs !== null) {
          state = evaluateSteadyState(nowMs, desktopState, effects, { allowHysteresis: true });
          decision = state === "CANVAS_FOCUS_TUCK" ? "tick_hysteresis_hold" : "tick_hysteresis_release";
        } else if (state === "RELAY_CELEBRATION" && celebrationUntilMs !== null && nowMs >= celebrationUntilMs) {
          celebrationUntilMs = null;
          state = evaluateSteadyState(nowMs, desktopState, effects);
          decision = "celebration_timeout";
        } else {
          decision = expired.length > 0 ? "tick_expired_leases" : "tick";
        }
        break;
      }

      default: {
        decision = `ignored:${ev.type ?? "unknown"}`;
      }
    }

    return {
      state,
      prevState,
      effects,
      leases: ledger.getSnapshot(),
      decision
    };
  }

  return {
    bootId: ledger.bootId,
    nextFence: ledger.nextFence,
    getState,
    step,
    ackLeaseRelease,
    getPendingReleaseEffects,
    getLeaseHeartbeatEffects
  };
}
