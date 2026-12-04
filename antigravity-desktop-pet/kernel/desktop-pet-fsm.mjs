/**
 * Pure Data-Driven Standalone Desktop Pet FSM (Zero OS IO).
 * Driven entirely by specs/desktop-pet-fsm.json and specs/desktop-pet-catalog.json.
 */

export class DesktopPetFsm {
  constructor(specs, options = {}) {
    this.specs = specs;
    this.fsmSpec = specs.fsm;
    this.catalogSpec = specs.catalog;
    this.state = this.fsmSpec.initialState; // "HIDDEN"
    this.config = {
      ...this.catalogSpec.defaults,
      ...(options.config || {}),
    };
    this.timerExpiresAtMs = 0;
    this.eventCount = 0;
    this.traces = [];
    this.maxTraces = options.maxTraces || 60;
    this.transitionMap = new Map();
    for (const t of this.fsmSpec.transitions) {
      this.transitionMap.set(`${t.from}::${t.event}`, t);
    }
  }

  isVisible() {
    return this.state !== "HIDDEN" && this.config.enabled !== false && this.config.visible !== false;
  }

  effectiveAlpha() {
    if (!this.isVisible()) return 0; // DPET-INV-03
    return this.config.opacity;
  }

  codexState() {
    return this.fsmSpec.codexStateMap?.[this.state] || "idle";
  }

  _record(entry, nowMs) {
    this.traces.push({ ts: nowMs, ...entry });
    if (this.traces.length > this.maxTraces) this.traces.shift();
  }

  dispatch(event, nowMs = Date.now()) {
    // DPET-INV-05: Patrol transitions respect patrolEnabled preference
    if ((event === "PATROL_LEFT" || event === "PATROL_RIGHT") && !this.config.patrolEnabled) {
      return { changed: false, state: this.state, reason: "patrol_disabled" };
    }
    const edge =
      this.transitionMap.get(`${this.state}::${event}`) ||
      this.transitionMap.get(`*::${event}`);
    if (!edge) return { changed: false, state: this.state, reason: "no_edge" };
    if (edge.requiresVisible && this.state === "HIDDEN") {
      return { changed: false, state: this.state, reason: "hidden" };
    }
    const prev = this.state;
    this.state = edge.to;
    this.eventCount += 1;
    const timers = this.fsmSpec.timersMs || {};
    if (this.state === "WAVING") this.timerExpiresAtMs = nowMs + (timers.waving || 1150);
    else if (this.state === "CELEBRATING") this.timerExpiresAtMs = nowMs + (timers.celebrating || 1250);
    else if (this.state === "FAILED") this.timerExpiresAtMs = nowMs + (timers.failed || 3800);
    else this.timerExpiresAtMs = 0;

    this._record({ id: edge.id, from: prev, event, to: this.state }, nowMs);
    return { changed: prev !== this.state, from: prev, to: this.state, ruleId: edge.id };
  }

  tick(nowMs = Date.now()) {
    if (this.timerExpiresAtMs > 0 && nowMs >= this.timerExpiresAtMs) {
      return this.dispatch("TIMER_EXPIRE", nowMs);
    }
    return { changed: false, state: this.state };
  }

  normalizeVariant(charId, rawVariant) {
    const cleaned = String(rawVariant || "").trim().toLowerCase();
    if (!cleaned) return "";
    const mapped = this.catalogSpec.variantAliases?.[charId]?.[cleaned] || cleaned;
    const def = this.catalogSpec.characters?.[charId];
    if (def && Array.isArray(def.variants) && def.variants.length > 0) {
      const hit = def.variants.find((v) => String(v.id).toLowerCase() === mapped);
      if (hit) return hit.id;
      return def.defaultVariant || def.variants[0].id;
    }
    return mapped;
  }

  setConfig(patch = {}, nowMs = Date.now()) {
    const next = { ...this.config, variants: { ...(this.config.variants || {}) } };
    if (patch.variants && typeof patch.variants === "object") {
      for (const [rawKey, rawVal] of Object.entries(patch.variants)) {
        if (!rawVal) continue;
        const keyLower = String(rawKey).trim().toLowerCase();
        const keyAlias = this.catalogSpec.legacyAliases?.[keyLower];
        const targetChar = keyAlias ? keyAlias.character : keyLower;
        const normVal = this.normalizeVariant(targetChar, rawVal);
        if (normVal) next.variants[targetChar] = normVal;
      }
    }
    const explicitVariantRaw = patch.variant !== undefined ? String(patch.variant).trim() : "";
    if (patch.character !== undefined) {
      const rawChar = String(patch.character).trim();
      const alias = this.catalogSpec.legacyAliases?.[rawChar] || this.catalogSpec.legacyAliases?.[rawChar.toLowerCase()];
      const resolvedChar = alias ? alias.character : rawChar;
      const hasBuiltIn = Boolean(this.catalogSpec.characters?.[resolvedChar]);
      const isCustom = resolvedChar === "custom" || String(resolvedChar).startsWith("custom:");
      if (!hasBuiltIn && !isCustom) {
        throw new Error(`未知桌宠角色: ${patch.character}`);
      }
      next.character = resolvedChar;
      if (alias?.variant && !explicitVariantRaw) {
        next.variants[resolvedChar] = alias.variant;
      } else if (hasBuiltIn && !next.variants[resolvedChar]) {
        const def = this.catalogSpec.characters[resolvedChar];
        if (def?.defaultVariant) next.variants[resolvedChar] = def.defaultVariant;
      }
    }
    if (explicitVariantRaw && next.character) {
      const normVar = this.normalizeVariant(next.character, explicitVariantRaw);
      if (normVar) next.variants[next.character] = normVar;
    }
    if (patch.ambientStyle !== undefined) {
      const valid = (this.catalogSpec.ambientStyles || []).map((s) => s.id);
      if (!valid.includes(patch.ambientStyle)) {
        throw new Error(`无效桌面特效风格: ${patch.ambientStyle}`);
      }
      next.ambientStyle = patch.ambientStyle;
    }
    if (patch.shadowMode !== undefined) {
      const valid = (this.catalogSpec.shadowModes || []).map((s) => s.id);
      if (!valid.includes(patch.shadowMode)) {
        throw new Error(`无效阴影分层模式: ${patch.shadowMode}`);
      }
      next.shadowMode = patch.shadowMode;
    }
    if (patch.bubbleTheme !== undefined) {
      const valid = (this.catalogSpec.bubbleThemes || []).map((b) => b.id);
      if (!valid.includes(patch.bubbleTheme)) {
        throw new Error(`无效气泡主题: ${patch.bubbleTheme}`);
      }
      next.bubbleTheme = patch.bubbleTheme;
    }
    for (const k of ["enabled", "visible", "patrolEnabled", "thoughtBubble", "alwaysOnTop", "excludeFromCapture"]) {
      if (patch[k] !== undefined) next[k] = Boolean(patch[k]);
    }
    if (patch.petScale !== undefined) {
      next.petScale = Math.max(0.65, Math.min(1.6, Number(patch.petScale) || 1.0));
    }
    if (patch.opacity !== undefined) {
      next.opacity = Math.max(0.2, Math.min(1.0, Number(patch.opacity) || 0.98));
    }
    if (patch.customAtlasPath !== undefined) {
      next.customAtlasPath = String(patch.customAtlasPath || "");
    }
    this.config = next;
    if (!next.patrolEnabled && (this.state === "PATROL_LEFT" || this.state === "PATROL_RIGHT")) {
      this.dispatch("PATROL_ARRIVE", nowMs);
    }
    if (!next.enabled || !next.visible) {
      if (this.state !== "HIDDEN") this.dispatch("HIDE", nowMs);
    }
    return { ok: true, config: { ...this.config } };
  }
}
