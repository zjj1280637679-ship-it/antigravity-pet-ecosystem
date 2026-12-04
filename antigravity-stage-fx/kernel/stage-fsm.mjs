/**
 * Pure Data-Driven Full-Body Chasing Stage FX Microkernel FSM (Zero OS IO).
 * Driven entirely by specs/stage-fx-fsm.json, specs/skins-catalog.json,
 * specs/fx-choreography.json, and specs/chasing-kinematics.json.
 */
import { createActorKinematicsState, solvePoliteAnchor, dist2D } from "./chasing-solver.mjs";

export class StageFxFsm {
  constructor(specs, options = {}) {
    this.specs = specs;
    this.fsmSpec = specs.fsm;
    this.skinsSpec = specs.skins;
    this.choreoSpec = specs.choreography;
    this.kinSpec = specs.kinematics;

    this.state = this.fsmSpec.initialState; // "DORMANT"
    this.config = {
      ...this.choreoSpec.defaults,
      variants: { ...(this.choreoSpec.defaults.variants || {}) },
      allowedInjectedTags: [...(this.choreoSpec.defaults.allowedInjectedTags || ["0x4147594355413031"])],
      ...(options.config || {}),
    };
    if (options.config?.variants && typeof options.config.variants === "object") {
      this.config.variants = {
        ...(this.choreoSpec.defaults.variants || {}),
        ...options.config.variants,
      };
    }
    this._normalizeInitialSkinAndVariant();
    this.screen = options.screen || { width: 1920, height: 1080, dpiScale: 1 };
    this.mood = "idle";
    this.actionPose = "standby";
    this.held = false;
    this.maskToken = null;
    this.maskExpiresAtMs = 0;
    this.activeUntilMs = 0;

    this.activeTarget = {
      x: Math.round(this.screen.width * 0.5),
      y: Math.round(this.screen.height * 0.5),
      kind: "standby",
      source: "init",
    };
    this.actor = createActorKinematicsState(
      Math.round(this.screen.width * 0.6),
      Math.round(this.screen.height * 0.6)
    );
    this.pendingArrivalKind = "move";

    this.eventCount = 0;
    this.traceCounter = 0;
    this.traces = [];
    this.maxTraces = options.maxTraces || 80;

    this.transitionMap = new Map();
    for (const t of this.fsmSpec.transitions) {
      this.transitionMap.set(`${t.from}::${t.event}`, t);
    }
  }

  isMasked(nowMs = Date.now()) {
    if (this.state !== "MASKED_FOR_CAPTURE") return false;
    if (this.maskExpiresAtMs > 0 && nowMs >= this.maskExpiresAtMs) {
      this.expireMask(nowMs);
      return false;
    }
    return true;
  }

  effectiveAlpha(nowMs = Date.now()) {
    if (this.isMasked(nowMs)) return 0; // SFX-INV-03
    if (this.state === "DORMANT" || !this.config.enabled) return 0;
    // SFX-INV-11: In AI-only auto-hide mode (default), armed STANDBY is 100% invisible (alpha=0) until AI acts!
    if (this.state === "STANDBY" && this.config.aiOnlyAutoHide) return 0;
    return this.config.opacity;
  }

  /**
   * SFX-INV-12: OS system cursor may ONLY be temporarily suppressed during active AI-driven
   * performing/chasing states when cursorMode is "fx_pointer" or "hidden".
   * NEVER suppressed in DORMANT, STANDBY, MANUAL_TAKEOVER_CUE, MASKED_FOR_CAPTURE, or "native".
   */
  shouldSuppressOsCursor(nowMs = Date.now()) {
    if (this.effectiveAlpha(nowMs) <= 0) return false;
    if (this.config.cursorMode !== "fx_pointer" && this.config.cursorMode !== "hidden") return false;
    if (
      this.state === "PERFORMING_TYPING" &&
      this.config.cursorMode === "fx_pointer" &&
      this.config.typingPointerPolicy === "hide_during_typing"
    ) {
      return false;
    }
    return (
      this.state === "CHASING_TARGET" ||
      this.state === "PERFORMING_MOVE" ||
      this.state === "PERFORMING_HOLD" ||
      this.state === "PERFORMING_TYPING" ||
      this.state === "PERFORMING_VERDICT"
    );
  }

  _transition(event) {
    const edge =
      this.transitionMap.get(`${this.state}::${event}`) ||
      this.transitionMap.get(`*::${event}`);
    if (!edge) return null;
    const prev = this.state;
    this.state = edge.to;
    return { id: edge.id, from: prev, event, to: this.state };
  }

  _record(entry, nowMs) {
    const item = {
      trace_id: `sfx_${String(++this.traceCounter).padStart(5, "0")}`,
      ts: nowMs,
      ...entry,
    };
    this.traces.push(item);
    if (this.traces.length > this.maxTraces) this.traces.shift();
    return item;
  }

  _normalizeVariantForSkin(skinId, rawVariant) {
    const trimmed = String(rawVariant || "").trim();
    if (!trimmed) return "";
    const lower = trimmed.toLowerCase();
    const map = this.skinsSpec.legacyVariantAliases?.[skinId];
    if (map && typeof map === "object") {
      if (map[trimmed]) return map[trimmed];
      if (map[lower]) return map[lower];
    }
    return lower;
  }

  _normalizeInitialSkinAndVariant() {
    const rawVariants = this.config.variants && typeof this.config.variants === "object"
      ? { ...this.config.variants }
      : {};
    const normalizedVariants = { ...(this.choreoSpec.defaults.variants || {}) };
    for (const [k, v] of Object.entries(rawVariants)) {
      if (typeof v !== "string" || !v.trim()) continue;
      let targetSkin = k;
      if (!this.skinsSpec.skins[targetSkin]) {
        const mapped = this.skinsSpec.legacyAliases?.[targetSkin];
        if (mapped?.skin) targetSkin = mapped.skin;
      }
      const normV = this._normalizeVariantForSkin(targetSkin, v);
      const def = this.skinsSpec.skins[targetSkin];
      if (!def || !Array.isArray(def.variants) || def.variants.some((item) => item.id === normV)) {
        normalizedVariants[targetSkin] = normV;
      }
    }
    this.config.variants = normalizedVariants;

    const rawSkin = String(this.config.skin || this.skinsSpec.defaultSkin || "sprite-hero").trim();
    const explicitVar = typeof this.config.variant === "string" ? this.config.variant.trim() : "";
    const aliasEntry = this.skinsSpec.legacyAliases?.[rawSkin];
    if (aliasEntry && typeof aliasEntry === "object") {
      if (aliasEntry.skin) this.config.skin = aliasEntry.skin;
      const normExplicit = explicitVar ? this._normalizeVariantForSkin(this.config.skin, explicitVar) : "";
      const def = this.skinsSpec.skins[this.config.skin];
      const validIds = Array.isArray(def?.variants) ? def.variants.map((item) => item.id) : [];
      if (normExplicit && (validIds.length === 0 || validIds.includes(normExplicit))) {
        this.config.variants[this.config.skin] = normExplicit;
      } else if (aliasEntry.variant) {
        this.config.variants[this.config.skin] = aliasEntry.variant;
      }
    } else if (explicitVar) {
      const normExplicit = this._normalizeVariantForSkin(this.config.skin, explicitVar);
      const def = this.skinsSpec.skins[this.config.skin];
      const validIds = Array.isArray(def?.variants) ? def.variants.map((item) => item.id) : [];
      if (normExplicit && (validIds.length === 0 || validIds.includes(normExplicit))) {
        this.config.variants[this.config.skin] = normExplicit;
      }
    }
    this._syncActiveVariant(this.config);
  }

  _syncActiveVariant(cfg) {
    const skinDef = this.skinsSpec.skins[cfg.skin];
    if (skinDef && Array.isArray(skinDef.variants) && skinDef.variants.length > 0) {
      const validIds = skinDef.variants.map((v) => v.id);
      const curRaw = cfg.variants?.[cfg.skin];
      const cur = curRaw ? this._normalizeVariantForSkin(cfg.skin, curRaw) : "";
      if (cur && validIds.includes(cur)) {
        cfg.variant = cur;
        cfg.variants[cfg.skin] = cur;
      } else {
        const defId = skinDef.defaultVariant && validIds.includes(skinDef.defaultVariant)
          ? skinDef.defaultVariant
          : skinDef.variants[0].id;
        cfg.variant = defId;
        cfg.variants[cfg.skin] = defId;
      }
    } else {
      cfg.variant = "";
    }
  }

  _cloneConfig() {
    return {
      ...this.config,
      variants: { ...(this.config.variants || {}) },
      allowedInjectedTags: Array.isArray(this.config.allowedInjectedTags)
        ? [...this.config.allowedInjectedTags]
        : ["0x4147594355413031"],
    };
  }

  setConfig(patch = {}, nowMs = Date.now()) {
    const next = this._cloneConfig();
    if (typeof patch.customSpritePath === "string") {
      next.customSpritePath = patch.customSpritePath;
    }
    if (typeof patch.customAtlasPath === "string") {
      next.customAtlasPath = patch.customAtlasPath;
    }
    if (patch.variants && typeof patch.variants === "object" && !Array.isArray(patch.variants)) {
      for (const [skinKey, variantVal] of Object.entries(patch.variants)) {
        if (typeof variantVal === "string" && variantVal.trim()) {
          let targetSkin = String(skinKey).trim();
          if (!this.skinsSpec.skins[targetSkin]) {
            const aliasMap = this.skinsSpec.legacyAliases?.[targetSkin];
            if (aliasMap?.skin) targetSkin = aliasMap.skin;
          }
          const normalizedVal = this._normalizeVariantForSkin(targetSkin, variantVal);
          const def = this.skinsSpec.skins[targetSkin];
          if (def && Array.isArray(def.variants) && def.variants.length > 0) {
            const validIds = def.variants.map((v) => v.id);
            if (!validIds.includes(normalizedVal)) {
              throw new Error(`未知角色变体 ${variantVal.trim()}（${targetSkin} 可选：${validIds.join(", ")}）`);
            }
          }
          next.variants[targetSkin] = normalizedVal;
        }
      }
    }
    const hasExplicitVariant = typeof patch.variant === "string" && patch.variant.trim().length > 0;
    if (patch.skin !== undefined) {
      let requestedSkin = String(patch.skin).trim();
      let aliasVariant = null;
      const aliasEntry = this.skinsSpec.legacyAliases?.[requestedSkin];
      if (aliasEntry && typeof aliasEntry === "object") {
        requestedSkin = aliasEntry.skin || requestedSkin;
        if (aliasEntry.variant) aliasVariant = aliasEntry.variant;
      }
      const hasCustomAsset = Boolean(next.customAtlasPath || next.customSpritePath);
      const isValidBuiltin = Boolean(this.skinsSpec.skins[requestedSkin]);
      const isValidCustom = requestedSkin === "custom" && hasCustomAsset;
      if (!isValidBuiltin && !isValidCustom && !hasCustomAsset) {
        throw new Error(`未知角色皮肤 ${patch.skin}，可选：${Object.keys(this.skinsSpec.skins).join(", ")}`);
      }
      next.skin = requestedSkin;
      if (aliasVariant && !hasExplicitVariant) {
        next.variants[next.skin] = aliasVariant;
      }
    }
    if (hasExplicitVariant) {
      const normalized = this._normalizeVariantForSkin(next.skin, patch.variant);
      const skinDef = this.skinsSpec.skins[next.skin];
      if (skinDef && Array.isArray(skinDef.variants) && skinDef.variants.length > 0) {
        const validIds = skinDef.variants.map((v) => v.id);
        if (!validIds.includes(normalized)) {
          throw new Error(`未知角色变体 ${patch.variant.trim()}（${next.skin} 可选：${validIds.join(", ")}）`);
        }
        next.variants[next.skin] = normalized;
      }
    }
    this._syncActiveVariant(next);
    if (patch.watchMode !== undefined) {
      if (!this.fsmSpec.watchModes.includes(patch.watchMode)) {
        throw new Error(`无效 watchMode ${patch.watchMode}，可选：${this.fsmSpec.watchModes.join(", ")}`);
      }
      next.watchMode = patch.watchMode;
    }
    if (patch.injectedSourceFilter !== undefined) {
      const allowedFilters =
        this.fsmSpec.injectedSourceFilters || ["signed_or_api", "mouse_gated_injected", "any_injected"];
      if (!allowedFilters.includes(patch.injectedSourceFilter)) {
        throw new Error(
          `无效 injectedSourceFilter ${patch.injectedSourceFilter}，可选：${allowedFilters.join(", ")}`
        );
      }
      next.injectedSourceFilter = patch.injectedSourceFilter;
    }
    if (Array.isArray(patch.allowedInjectedTags)) {
      const cleaned = patch.allowedInjectedTags
        .slice(0, 16)
        .map((v) => String(v || "").trim())
        .filter((v) => v.length > 0);
      if (cleaned.length > 0) {
        next.allowedInjectedTags = [...new Set(cleaned)];
      }
    }
    if (patch.followMode !== undefined) {
      if (!["chase_target", "reticle_only"].includes(patch.followMode)) {
        throw new Error(`无效 followMode ${patch.followMode}，可选：chase_target, reticle_only`);
      }
      next.followMode = patch.followMode;
    }
    if (patch.cursorMode !== undefined) {
      const validModes = (this.skinsSpec.cursorModes || []).map((m) => m.id);
      if (!validModes.includes(patch.cursorMode)) {
        throw new Error(`无效 cursorMode ${patch.cursorMode}，可选：${validModes.join(", ")}`);
      }
      next.cursorMode = patch.cursorMode;
    }
    if (patch.cursorSkin !== undefined) {
      const validSkins = (this.skinsSpec.cursorSkins || []).map((s) => s.id);
      if (!validSkins.includes(patch.cursorSkin)) {
        throw new Error(`无效 cursorSkin ${patch.cursorSkin}，可选：${validSkins.join(", ")}`);
      }
      next.cursorSkin = patch.cursorSkin;
    }
    if (patch.standoffSidePolicy !== undefined) {
      const validSides = (this.kinSpec.placement?.sidePolicies || []).map((p) => p.id);
      if (validSides.length > 0 && !validSides.includes(patch.standoffSidePolicy)) {
        throw new Error(`无效 standoffSidePolicy ${patch.standoffSidePolicy}，可选：${validSides.join(", ")}`);
      }
      next.standoffSidePolicy = patch.standoffSidePolicy;
    }
    if (patch.typingPointerPolicy !== undefined) {
      const validTyp = (this.choreoSpec.typingPointerPolicies || []).map((p) => p.id);
      if (validTyp.length > 0 && !validTyp.includes(patch.typingPointerPolicy)) {
        throw new Error(`无效 typingPointerPolicy ${patch.typingPointerPolicy}，可选：${validTyp.join(", ")}`);
      }
      next.typingPointerPolicy = patch.typingPointerPolicy;
    }
    if (patch.actorFxPolicy !== undefined) {
      const validActorFx = (
        this.choreoSpec.actorFxPolicies ||
        this.skinsSpec.actorFxPolicies ||
        []
      ).map((p) => p.id);
      const allowed = validActorFx.length > 0 ? validActorFx : ["auto", "character_only", "stage_enhanced"];
      if (!allowed.includes(patch.actorFxPolicy)) {
        throw new Error(`无效 actorFxPolicy ${patch.actorFxPolicy}，可选：${allowed.join(", ")}`);
      }
      next.actorFxPolicy = patch.actorFxPolicy;
    }
    if (patch.typingIdleHideMs !== undefined) {
      next.typingIdleHideMs = Math.max(400, Math.min(5000, Number(patch.typingIdleHideMs) || 1050));
    }
    if (patch.yieldMode !== undefined) {
      const allowedYieldModes = ["island_retry", "immediate_cancel"];
      if (!allowedYieldModes.includes(patch.yieldMode)) {
        throw new Error(`无效 yieldMode ${patch.yieldMode}，可选：${allowedYieldModes.join(", ")}`);
      }
      next.yieldMode = patch.yieldMode;
    }
    if (typeof patch.yieldQuietWaitMs === "number" && Number.isFinite(patch.yieldQuietWaitMs)) {
      next.yieldQuietWaitMs = Math.max(800, Math.min(10000, Math.round(patch.yieldQuietWaitMs)));
    }
    if (typeof patch.yieldMaxRetries === "number" && Number.isFinite(patch.yieldMaxRetries)) {
      next.yieldMaxRetries = Math.max(1, Math.min(5, Math.round(patch.yieldMaxRetries)));
    }
    for (const boolKey of [
      "enabled",
      "aiOnlyAutoHide",
      "showActor",
      "showBeamToTarget",
      "showCursorTrail",
      "showClickRipples",
      "showEdgeAura",
      "showKeySparks",
      "showStatusPill",
      "showAiBadge",
      "subscribeCuaTelemetry",
      "excludeFromCapture",
    ]) {
      if (typeof patch[boolKey] === "boolean") next[boolKey] = patch[boolKey];
    }
    if (typeof patch.aiIdleHideMs === "number" && Number.isFinite(patch.aiIdleHideMs)) {
      next.aiIdleHideMs = Math.max(400, Math.min(10000, Math.round(patch.aiIdleHideMs)));
    }
    if (typeof patch.actorScale === "number" && Number.isFinite(patch.actorScale)) {
      next.actorScale = Math.max(0.65, Math.min(1.5, Number(patch.actorScale.toFixed(2))));
    }
    if (typeof patch.standoffDx === "number" && Number.isFinite(patch.standoffDx)) {
      next.standoffDx = Math.max(48, Math.min(120, Math.round(patch.standoffDx)));
    }
    if (typeof patch.opacity === "number" && Number.isFinite(patch.opacity)) {
      next.opacity = Math.max(0.15, Math.min(1.0, patch.opacity));
    }
    this.config = next;
    if (!this.config.enabled && this.state !== "DORMANT" && this.state !== "MASKED_FOR_CAPTURE") {
      this.held = false;
      this._transition("HIDE_OR_STOP");
    }
    const trace = this._record(
      {
        action: "set_config",
        state: this.state,
        skin: this.config.skin,
        variant: this.config.variant,
        watchMode: this.config.watchMode,
      },
      nowMs
    );
    return { config: this._cloneConfig(), trace };
  }

  show(nowMs = Date.now()) {
    this.config = { ...this.config, enabled: true };
    const edge = this.state === "DORMANT" ? this._transition("SHOW") : null;
    this.mood = "idle";
    const trace = this._record({ action: "show", edge, state: this.state }, nowMs);
    return { state: this.state, alpha: this.effectiveAlpha(nowMs), trace };
  }

  hide(nowMs = Date.now()) {
    this.held = false;
    this.maskToken = null;
    this.maskExpiresAtMs = 0;
    const edge = this._transition("HIDE_OR_STOP");
    this.mood = "idle";
    const trace = this._record({ action: "hide", edge, state: this.state }, nowMs);
    return { state: this.state, alpha: this.effectiveAlpha(nowMs), trace };
  }

  beginMask(token, ttlMs = null, nowMs = Date.now()) {
    const maxTtl = this.fsmSpec.maskPolicy.maxMaskTtlMs || 8000;
    const effTtl = Math.max(100, Math.min(maxTtl, Number(ttlMs || maxTtl)));
    this.held = false;
    const edge = this._transition("MASK_BEGIN");
    this.maskToken = String(token || `mask_${nowMs}`);
    this.maskExpiresAtMs = nowMs + effTtl;
    const trace = this._record(
      { action: "mask_begin", token: this.maskToken, ttlMs: effTtl, edge, state: this.state },
      nowMs
    );
    return { state: this.state, token: this.maskToken, alpha: this.effectiveAlpha(nowMs), trace };
  }

  endMask(token = null, nowMs = Date.now()) {
    if (this.state !== "MASKED_FOR_CAPTURE") {
      return { ended: false, state: this.state, alpha: this.effectiveAlpha(nowMs) };
    }
    if (token && this.maskToken && token !== this.maskToken) {
      return { ended: false, reason: "token_mismatch", state: this.state, alpha: 0 };
    }
    this.maskToken = null;
    this.maskExpiresAtMs = 0;
    this.held = false;
    const edge = this._transition("MASK_END");
    const trace = this._record({ action: "mask_end", edge, state: this.state }, nowMs);
    return { ended: true, state: this.state, alpha: this.effectiveAlpha(nowMs), trace };
  }

  expireMask(nowMs = Date.now()) {
    if (this.state !== "MASKED_FOR_CAPTURE") return false;
    this.maskToken = null;
    this.maskExpiresAtMs = 0;
    this.held = false;
    const edge = this._transition("MASK_TIMEOUT");
    this._record({ action: "mask_timeout_auto_restore", edge, state: this.state }, nowMs);
    return true;
  }

  endTakeover(nowMs = Date.now()) {
    if (this.state !== "MANUAL_TAKEOVER_CUE") {
      return { ended: false, state: this.state, alpha: this.effectiveAlpha(nowMs) };
    }
    this.held = false;
    this.mood = "idle";
    const edge = this._transition("TAKEOVER_END");
    const trace = this._record({ action: "takeover_end", edge, state: this.state }, nowMs);
    return { ended: true, state: this.state, alpha: this.effectiveAlpha(nowMs), trace };
  }

  arriveChase(nowMs = Date.now()) {
    if (this.state !== "CHASING_TARGET") {
      return { arrived: false, state: this.state };
    }
    const anchor = solvePoliteAnchor(this.activeTarget, this.screen, this.kinSpec, this.screen.dpiScale);
    this.actor.x = anchor.x;
    this.actor.y = anchor.y;
    this.actor.chasing = false;

    const ev =
      this.pendingArrivalKind === "down"
        ? "CHASE_ARRIVE_HOLD"
        : this.pendingArrivalKind === "key_pulse"
          ? "CHASE_ARRIVE_KEY"
          : "CHASE_ARRIVE_MOVE";
    const edge = this._transition(ev);
    if (this.state === "PERFORMING_HOLD") this.held = true;
    const trace = this._record({ action: "chase_arrive", ev, edge, state: this.state }, nowMs);
    return { arrived: true, state: this.state, anchor, trace };
  }

  applyCue({ kind, x = null, y = null, delta = 0, source = "api", targetSource = null }, nowMs = Date.now()) {
    this.isMasked(nowMs);
    if (this.state === "MASKED_FOR_CAPTURE") {
      return { applied: false, reason: "masked_for_capture", state: this.state, alpha: 0 };
    }
    if (!this.config.enabled) {
      return { applied: false, reason: "disabled", state: this.state, alpha: 0 };
    }
    // SFX-INV-11: Physical human input NEVER activates FX in injected_only mode!
    if (source === "os_physical" && this.config.watchMode === "injected_only") {
      return { applied: false, reason: "human_input_ignored_ai_only", state: this.state, alpha: this.effectiveAlpha(nowMs) };
    }

    const choreo = this.choreoSpec.eventChoreography[kind];
    if (!choreo) {
      throw new Error(`未知表演事件类型：${kind}`);
    }

    if (typeof x === "number" && typeof y === "number") {
      this.activeTarget = {
        x: Math.round(x),
        y: Math.round(y),
        kind,
        source: targetSource || source,
      };
    }

    const anchor = solvePoliteAnchor(this.activeTarget, this.screen, this.kinSpec, this.screen.dpiScale);
    const hopThreshold = this.kinSpec.locomotion.hopTriggerDistLogicalPx * (this.screen.dpiScale || 1);
    const needsChase =
      choreo.chasePriority === "immediate" &&
      this.state !== "MANUAL_TAKEOVER_CUE" &&
      !this.held &&
      dist2D(this.actor.x, this.actor.y, anchor.x, anchor.y) > hopThreshold;

    let edge = null;
    if (kind === "down") {
      if (this.state !== "MANUAL_TAKEOVER_CUE") {
        edge = this._transition("INPUT_HOLD");
        if (this.state === "PERFORMING_HOLD") this.held = true;
      }
    } else if (kind === "up") {
      this.held = false;
      edge = this._transition("INPUT_RELEASE") || this._transition("INPUT_MOVE");
    } else if (kind === "preempt") {
      this.held = false;
      edge = this._transition("HUMAN_PREEMPT");
    } else if (kind === "takeover") {
      this.held = false;
      edge = this._transition("TAKEOVER_BEGIN");
    } else if (kind === "success" || kind === "error") {
      this.held = false;
      edge = this._transition("VERDICT");
    } else if (needsChase) {
      this.pendingArrivalKind = kind;
      this.actor.chasing = true;
      edge = this._transition("CHASE_START");
    } else if (kind === "move" || kind === "click" || kind === "wheel") {
      edge = this.held ? null : this._transition("INPUT_MOVE");
    } else if (kind === "key_pulse") {
      edge = this.held ? null : this._transition("INPUT_KEY");
    }

    this.mood = choreo.mood;
    this.actionPose = choreo.actionPose || "standby";
    this.activeUntilMs = Math.max(this.activeUntilMs, nowMs + (choreo.holdMs || 1800));
    this.eventCount += 1;

    const command = {
      kind,
      mood: choreo.mood,
      actionPose: this.actionPose,
      x: this.activeTarget.x,
      y: this.activeTarget.y,
      delta: Number(delta || 0),
      beamToTarget: Boolean(choreo.beamToTarget && this.config.showBeamToTarget),
      blinkCount: choreo.blinkCount || 0,
      ripple: Boolean(choreo.ripple),
      rippleStyle: choreo.rippleStyle || "click_burst",
      edgeAura: Boolean(choreo.edgeAura && this.config.showEdgeAura),
      banner: choreo.banner || "",
      holdMs: choreo.holdMs || 1800,
      held: this.held,
      source,
    };

    const trace = this._record(
      { action: "cue", kind, mood: choreo.mood, pose: this.actionPose, needsChase, source, edge, state: this.state },
      nowMs
    );
    return { applied: true, state: this.state, alpha: this.effectiveAlpha(nowMs), anchor, command, trace };
  }

  tickIdle(nowMs = Date.now()) {
    this.isMasked(nowMs);
    if (
      (this.state === "CHASING_TARGET" ||
        this.state === "PERFORMING_MOVE" ||
        this.state === "PERFORMING_TYPING" ||
        this.state === "PERFORMING_VERDICT") &&
      !this.held &&
      this.activeUntilMs > 0 &&
      nowMs >= this.activeUntilMs
    ) {
      const edge = this._transition("IDLE_DECAY");
      this.mood = "idle";
      this.actionPose = "standby";
      this.actor.chasing = false;
      this._record({ action: "idle_decay", edge, state: this.state }, nowMs);
      return true;
    }
    return false;
  }

  probeSnapshot(nowMs = Date.now()) {
    this.isMasked(nowMs);
    const anchor = solvePoliteAnchor(this.activeTarget, this.screen, this.kinSpec, this.screen.dpiScale);
    return {
      state: this.state,
      mood: this.mood,
      actionPose: this.actionPose,
      held: this.held,
      effectiveAlpha: this.effectiveAlpha(nowMs),
      osCursorSuppressed: this.shouldSuppressOsCursor(nowMs),
      masked: this.state === "MASKED_FOR_CAPTURE",
      maskRemainingMs: this.state === "MASKED_FOR_CAPTURE" ? Math.max(0, this.maskExpiresAtMs - nowMs) : 0,
      eventCount: this.eventCount,
      activeTarget: { ...this.activeTarget },
      actor: { x: Math.round(this.actor.x), y: Math.round(this.actor.y), chasing: this.actor.chasing },
      politeAnchor: { x: Math.round(anchor.x), y: Math.round(anchor.y), clearanceLogicalPx: Math.round(anchor.clearanceLogicalPx) },
      config: this._cloneConfig(),
      skinInfo: this.skinsSpec.skins[this.config.skin] || null,
      kpiTargets: this.kinSpec.kpiTargets,
      recentTraces: this.traces.slice(-20),
    };
  }
}
