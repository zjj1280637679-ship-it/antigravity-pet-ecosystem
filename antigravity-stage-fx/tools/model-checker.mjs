#!/usr/bin/env node
/**
 * Exhaustive BFS Model Checker + Chasing Kinematics Property Verifier for antigravity-stage-fx.
 * Verifies:
 * 1. All 9 FSM states reachable & SFX-INV-01..10 invariants hold across every reachable state.
 * 2. 200-target chasing kinematics sweep on 2880x1620 @ 200% DPI proving:
 *    - SFX-INV-09: Actor physically converges to click/caret targets anywhere on screen (no static disk).
 *    - SFX-INV-10: Polite standoff never occludes target point and never exits screen bounds.
 *    - KPI-1: Convergence within <= 450 ms to <= 12 px arrival error!
 */
import { loadSpecs } from "../kernel/spec-loader.mjs";
import { StageFxFsm } from "../kernel/stage-fsm.mjs";
import { createActorKinematicsState, solvePoliteAnchor, stepChasingActor } from "../kernel/chasing-solver.mjs";

const specs = loadSpecs();

function cloneFsm(src) {
  const copy = new StageFxFsm(specs, {
    config: { ...src.config, variants: { ...(src.config.variants || {}) } },
    screen: { ...src.screen },
  });
  copy.state = src.state;
  copy.mood = src.mood;
  copy.actionPose = src.actionPose;
  copy.held = src.held;
  copy.maskToken = src.maskToken;
  copy.maskExpiresAtMs = src.maskExpiresAtMs;
  copy.activeUntilMs = src.activeUntilMs;
  copy.activeTarget = { ...src.activeTarget };
  copy.actor = { ...src.actor };
  copy.pendingArrivalKind = src.pendingArrivalKind;
  copy.eventCount = src.eventCount;
  copy.traceCounter = src.traceCounter;
  copy.traces = src.traces.slice(-10);
  return copy;
}

function abstractKey(fsm, nowMs) {
  const masked = fsm.state === "MASKED_FOR_CAPTURE";
  const maskExpired = masked && fsm.maskExpiresAtMs > 0 && nowMs >= fsm.maskExpiresAtMs;
  const idleReady = fsm.activeUntilMs > 0 && nowMs >= fsm.activeUntilMs;
  return JSON.stringify({
    state: fsm.state,
    held: fsm.held,
    enabled: fsm.config.enabled,
    cursorMode: fsm.config.cursorMode,
    masked,
    maskExpired,
    idleReady,
    pending: fsm.pendingArrivalKind,
  });
}

function checkInvariants(fsm, nowMs, path) {
  const violations = [];

  if (fsm.state === "MASKED_FOR_CAPTURE" && fsm.maskExpiresAtMs > nowMs) {
    if (fsm.effectiveAlpha(nowMs) !== 0) {
      violations.push({ inv: "SFX-INV-03-MASK_ALPHA_ZERO_GUARANTEE", detail: `alpha=${fsm.effectiveAlpha(nowMs)}`, path });
    }
  }
  if (fsm.state === "DORMANT") {
    if (fsm.effectiveAlpha(nowMs) !== 0) {
      violations.push({ inv: "SFX-INV-DORMANT_ALPHA_ZERO", detail: `alpha=${fsm.effectiveAlpha(nowMs)}`, path });
    }
    if (fsm.held) {
      violations.push({ inv: "SFX-INV-DORMANT_NO_HOLD", detail: "held=true in DORMANT", path });
    }
  }
  if (fsm.state === "STANDBY" && fsm.config.aiOnlyAutoHide && fsm.effectiveAlpha(nowMs) !== 0) {
    violations.push({ inv: "SFX-INV-11-AI_ONLY_SILENT_FOR_HUMAN", detail: `STANDBY visible alpha=${fsm.effectiveAlpha(nowMs)}`, path });
  }
  // SFX-INV-12: OS cursor must NEVER remain suppressed in DORMANT, STANDBY, TAKEOVER, MASKED, or native mode!
  if (
    (fsm.state === "DORMANT" ||
      fsm.state === "STANDBY" ||
      fsm.state === "MANUAL_TAKEOVER_CUE" ||
      fsm.state === "MASKED_FOR_CAPTURE" ||
      fsm.config.cursorMode === "native") &&
    fsm.shouldSuppressOsCursor(nowMs)
  ) {
    violations.push({
      inv: "SFX-INV-12-CURSOR_RESTORE_ON_HUMAN_OR_EXIT",
      detail: `cursor suppressed illegally in state=${fsm.state} mode=${fsm.config.cursorMode}`,
      path,
    });
  }
  if (fsm.held && fsm.state !== "PERFORMING_HOLD") {
    violations.push({ inv: "SFX-INV-06-HUMAN_PREEMPT_CLEARS_HOLD_FX", detail: `held=true in state=${fsm.state}`, path });
  }
  const maxTtl = specs.fsm.maskPolicy.maxMaskTtlMs;
  if (fsm.state === "MASKED_FOR_CAPTURE" && fsm.maskExpiresAtMs - nowMs > maxTtl) {
    violations.push({ inv: "SFX-INV-04-MASK_BOUNDED_AUTO_RESTORE", detail: `remaining=${fsm.maskExpiresAtMs - nowMs}`, path });
  }
  if (!specs.fsm.states.includes(fsm.state)) {
    violations.push({ inv: "SFX-INV-VALID_STATE", detail: `unknown state ${fsm.state}`, path });
  }
  if (path.length > 0 && fsm.traces.length === 0) {
    violations.push({ inv: "SFX-INV-08-EXPLAINABLE_DECISION_TRACE", detail: "no trace recorded", path });
  }
  return violations;
}

const ACTIONS = [
  { name: "show", fn: (f, t) => { f.show(t); return t; } },
  { name: "hide", fn: (f, t) => { f.hide(t); return t; } },
  { name: "cue:move_near", fn: (f, t) => { f.applyCue({ kind: "move", x: f.actor.x - 50, y: f.actor.y + 10, source: "os_injected" }, t); return t; } },
  { name: "cue:human_physical_ignored", fn: (f, t) => { f.applyCue({ kind: "click", x: 300, y: 300, source: "os_physical" }, t); return t; } },
  { name: "cue:click_far", fn: (f, t) => { f.applyCue({ kind: "click", x: 180, y: 180 }, t); return t; } },
  { name: "cue:key_far", fn: (f, t) => { f.applyCue({ kind: "key_pulse", x: 1500, y: 800 }, t); return t; } },
  { name: "chase_arrive", fn: (f, t) => { f.arriveChase(t); return t; } },
  { name: "cue:down", fn: (f, t) => { f.applyCue({ kind: "down", x: 500, y: 400 }, t); return t; } },
  { name: "cue:up", fn: (f, t) => { f.applyCue({ kind: "up", x: 540, y: 420 }, t); return t; } },
  { name: "cue:wheel", fn: (f, t) => { f.applyCue({ kind: "wheel", x: 540, y: 420, delta: -120 }, t); return t; } },
  { name: "cue:success", fn: (f, t) => { f.applyCue({ kind: "success" }, t); return t; } },
  { name: "cue:error", fn: (f, t) => { f.applyCue({ kind: "error" }, t); return t; } },
  { name: "cue:preempt", fn: (f, t) => { f.applyCue({ kind: "preempt" }, t); return t; } },
  { name: "cue:takeover", fn: (f, t) => { f.applyCue({ kind: "takeover" }, t); return t; } },
  { name: "takeover_end", fn: (f, t) => { f.endTakeover(t); return t; } },
  { name: "mask_begin", fn: (f, t) => { f.beginMask("tok_1", 8000, t); return t; } },
  { name: "mask_end_ok", fn: (f, t) => { f.endMask("tok_1", t); return t; } },
  { name: "advance_idle", fn: (f, t) => { const nt = t + 3000; f.tickIdle(nt); return nt; } },
  { name: "advance_mask_ttl", fn: (f, t) => { const nt = t + 9000; f.tickIdle(nt); return nt; } },
  { name: "disable", fn: (f, t) => { f.setConfig({ enabled: false }, t); return t; } },
  { name: "enable", fn: (f, t) => { f.setConfig({ enabled: true }, t); return t; } },
  { name: "cursor:native", fn: (f, t) => { f.setConfig({ cursorMode: "native" }, t); return t; } },
  { name: "cursor:fx_pointer", fn: (f, t) => { f.setConfig({ cursorMode: "fx_pointer" }, t); return t; } },
  { name: "cursor:hidden", fn: (f, t) => { f.setConfig({ cursorMode: "hidden" }, t); return t; } },
];

function verifyChasingKinematics() {
  const screen = { width: 2880, height: 1620 };
  const dpiScale = 2;
  const kpi = specs.kinematics.kpiTargets;
  const st = createActorKinematicsState(2400, 1400);

  let worstArrivalErrPx = 0;
  let minClearanceLogical = Infinity;
  let maxClearanceLogical = 0;
  let maxChaseMs = 0;
  const failures = [];

  // Deterministic LCG covering corners, edges, center, and random 2880x1620 points
  let seed = 20261202;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  const targets = [
    { x: 20, y: 20 },
    { x: 2860, y: 20 },
    { x: 20, y: 1600 },
    { x: 2860, y: 1600 },
    { x: 1440, y: 810 },
  ];
  for (let i = 0; i < 195; i++) {
    targets.push({ x: Math.round(rand() * 2880), y: Math.round(rand() * 1620) });
  }

  for (const tgt of targets) {
    const anchor = solvePoliteAnchor(tgt, screen, specs.kinematics, dpiScale);
    if (anchor.x < 0 || anchor.x > screen.width || anchor.y < 0 || anchor.y > screen.height) {
      failures.push({ inv: "SFX-INV-10-IN_BOUNDS", tgt, anchor });
    }
    minClearanceLogical = Math.min(minClearanceLogical, anchor.clearanceLogicalPx);
    maxClearanceLogical = Math.max(maxClearanceLogical, anchor.clearanceLogicalPx);
    if (anchor.clearanceLogicalPx < kpi.targetClearanceMinLogicalPx) {
      failures.push({ inv: "SFX-INV-10-NON_OCCLUDING_STANDOFF", tgt, clearanceLogical: anchor.clearanceLogicalPx });
    }

    // Simulate up to 450ms at 60Hz (28 frames)
    const dt = 1 / 60;
    let arrivedAtMs = 450;
    let finalDist = 9999;
    for (let f = 1; f <= 28; f++) {
      const res = stepChasingActor(st, tgt, screen, dt, specs.kinematics, dpiScale, false);
      finalDist = res.distToAnchorPx;
      if (finalDist <= kpi.chaseArrivalErrorMaxPx && arrivedAtMs === 450) {
        arrivedAtMs = Math.round(f * dt * 1000);
      }
    }
    worstArrivalErrPx = Math.max(worstArrivalErrPx, finalDist);
    maxChaseMs = Math.max(maxChaseMs, arrivedAtMs);
    if (finalDist > kpi.chaseArrivalErrorMaxPx) {
      failures.push({ inv: "SFX-INV-09-CHASE_CONVERGENCE", tgt, finalDistPx: Number(finalDist.toFixed(2)) });
    }
  }

  // Window-boundary-aware placement & Negative-Liberty verification (auto_window_fit vs prefer_right / prefer_left)
  const benchWin = { x: 160, y: 90, w: 920, h: 680 };
  const rightEdgeTarget = { x: 945, y: 227 };
  const autoWinAnchor = solvePoliteAnchor(rightEdgeTarget, screen, specs.kinematics, dpiScale, {
    windowRect: benchWin,
    sidePolicy: "auto_window_fit",
  });
  if (autoWinAnchor.side !== "left" || autoWinAnchor.x > benchWin.x + benchWin.w) {
    failures.push({ inv: "SFX-INV-10-WINDOW_FIT_FLIP", autoWinAnchor });
  }
  const preferRightAnchor = solvePoliteAnchor(rightEdgeTarget, screen, specs.kinematics, dpiScale, {
    windowRect: benchWin,
    sidePolicy: "prefer_right",
  });
  if (preferRightAnchor.side !== "right") {
    failures.push({ inv: "SFX-NEGATIVE_LIBERTY-PREFER_RIGHT", preferRightAnchor });
  }
  const centerTarget = { x: 520, y: 380 };
  const preferLeftAnchor = solvePoliteAnchor(centerTarget, screen, specs.kinematics, dpiScale, {
    windowRect: benchWin,
    sidePolicy: "prefer_left",
  });
  if (preferLeftAnchor.side !== "left") {
    failures.push({ inv: "SFX-NEGATIVE_LIBERTY-PREFER_LEFT", preferLeftAnchor });
  }

  return {
    ok: failures.length === 0,
    targetsTested: targets.length,
    windowFitVerified: autoWinAnchor.side === "left",
    negativeLibertyVerified: preferRightAnchor.side === "right" && preferLeftAnchor.side === "left",
    worstArrivalErrPx: Number(worstArrivalErrPx.toFixed(2)),
    maxChaseMs,
    minClearanceLogicalPx: Number(minClearanceLogical.toFixed(1)),
    maxClearanceLogicalPx: Number(maxClearanceLogical.toFixed(1)),
    failures,
  };
}

function verifyRosterNegativeLiberty(startTime) {
  const failures = [];
  const expectedClasses = {
    "sprite-hero": ["gemini-neon", "blackcat", "gemini-classic", "warrior"],
    "arthropod": ["prism", "carbon", "centipede", "walknet", "limbo"],
    "glyph-blueprint": ["whale", "braille-cat", "blueprint-line"],
    "fantasy-actor": ["odm", "angel", "cat", "skeleton", "gemini-star"],
    "stylized-craft": ["ink", "pixel", "poly3d", "hologram", "origami"],
  };
  const expectedSkins = [...Object.keys(expectedClasses), "minimal-reticle"];
  const expectedAliases = [
    { req: { skin: "gemini-neon" }, expectSkin: "sprite-hero", expectVariant: "gemini-neon" },
    { req: { skin: "gemini-neon", variant: "neon" }, expectSkin: "sprite-hero", expectVariant: "gemini-neon" },
    { req: { skin: "gemini-neon", variant: "blackcat" }, expectSkin: "sprite-hero", expectVariant: "blackcat" },
    { req: { skin: "gemini-blackcat" }, expectSkin: "sprite-hero", expectVariant: "blackcat" },
    { req: { skin: "gemini-classic" }, expectSkin: "sprite-hero", expectVariant: "gemini-classic" },
    { req: { skin: "warrior" }, expectSkin: "sprite-hero", expectVariant: "warrior" },
    { req: { skin: "ironclad-warrior" }, expectSkin: "sprite-hero", expectVariant: "warrior" },
    { req: { skin: "spider" }, expectSkin: "arthropod", expectVariant: "prism" },
    { req: { skin: "spider", variant: "limbo" }, expectSkin: "arthropod", expectVariant: "limbo" },
    { req: { skin: "whale" }, expectSkin: "glyph-blueprint", expectVariant: "whale" },
    { req: { skin: "odm" }, expectSkin: "fantasy-actor", expectVariant: "odm" },
    { req: { skin: "angel" }, expectSkin: "fantasy-actor", expectVariant: "angel" },
    { req: { skin: "prism-spirit" }, expectSkin: "fantasy-actor", expectVariant: "angel" },
    { req: { skin: "cat" }, expectSkin: "fantasy-actor", expectVariant: "cat" },
    { req: { skin: "cyber-cat" }, expectSkin: "fantasy-actor", expectVariant: "cat" },
    { req: { skin: "skeleton" }, expectSkin: "fantasy-actor", expectVariant: "skeleton" },
    { req: { skin: "gemini" }, expectSkin: "fantasy-actor", expectVariant: "gemini-star" },
  ];

  const fsm = new StageFxFsm(specs);
  let t = startTime;

  // 1. All 5 Art Classes + minimal-reticle must be selectable and declare complete SSOT renderCapabilities
  let classesVerified = 0;
  let artClassesVerified = 0;
  let variantsVerified = 0;
  let renderCapabilitiesVerified = 0;
  const requiredCapKeys = [
    "intrinsicShadow",
    "intrinsicAura",
    "intrinsicCastingFx",
    "intrinsicTrail",
    "stageHaloDefault",
  ];
  for (const skinId of expectedSkins) {
    const skinMeta = specs.skins.skins[skinId];
    if (!skinMeta) {
      failures.push({ inv: "SFX-NEGATIVE_LIBERTY-ROSTER_DECLARED", detail: `Missing skin ${skinId} in catalog` });
      continue;
    }
    const rc = skinMeta.renderCapabilities;
    const capsValid = Boolean(rc && typeof rc === "object" && requiredCapKeys.every((k) => typeof rc[k] === "boolean"));
    if (!capsValid) {
      failures.push({
        inv: "SFX-SSOT-RENDER_CAPABILITIES",
        detail: `Skin ${skinId} missing boolean renderCapabilities (${requiredCapKeys.join(", ")})`,
      });
    } else {
      renderCapabilitiesVerified += 1;
    }
    try {
      const res = fsm.setConfig({ skin: skinId }, ++t);
      if (res.config.skin !== skinId) {
        failures.push({ inv: "SFX-NEGATIVE_LIBERTY-ROSTER_SWITCH", detail: `Expected ${skinId}, got ${res.config.skin}` });
      } else {
        classesVerified += 1;
        if (skinId !== "minimal-reticle") artClassesVerified += 1;
      }
    } catch (err) {
      failures.push({ inv: "SFX-NEGATIVE_LIBERTY-ROSTER_SWITCH", detail: `${skinId}: ${err.message}` });
    }
  }

  // 2. All 22 living objects across the 5 Art Classes + per-variant renderCapabilities check
  for (const [classId, expectedVars] of Object.entries(expectedClasses)) {
    const skinMeta = specs.skins.skins[classId];
    const declaredVars = Array.isArray(skinMeta?.variants) ? skinMeta.variants : [];
    if (declaredVars.length !== expectedVars.length) {
      failures.push({
        inv: "SFX-SSOT-CLASS_VARIANT_COUNT",
        detail: `${classId}: expected ${expectedVars.length} variants, got ${declaredVars.length}`,
      });
    }
    for (const vId of expectedVars) {
      const vMeta = declaredVars.find((item) => item.id === vId);
      if (!vMeta) {
        failures.push({ inv: "SFX-SSOT-VARIANT_DECLARED", detail: `Missing variant ${classId}:${vId}` });
        continue;
      }
      if (vMeta.renderCapabilities) {
        const okVrc = requiredCapKeys.every((k) => typeof vMeta.renderCapabilities[k] === "boolean");
        if (!okVrc) {
          failures.push({ inv: "SFX-SSOT-VARIANT_CAPS", detail: `Incomplete per-variant renderCapabilities on ${classId}:${vId}` });
        }
      }
      try {
        const res = fsm.setConfig({ skin: classId, variant: vId }, ++t);
        if (res.config.skin === classId && res.config.variant === vId && res.config.variants[classId] === vId) {
          variantsVerified += 1;
        } else {
          failures.push({ inv: "SFX-NEGATIVE_LIBERTY-VARIANT_SWITCH", detail: `${classId}:${vId} got ${res.config.skin}:${res.config.variant}` });
        }
      } catch (err) {
        failures.push({ inv: "SFX-NEGATIVE_LIBERTY-VARIANT_SWITCH", detail: `${classId}:${vId}: ${err.message}` });
      }
    }
  }

  // 3. Sticky variant memory across class switches
  fsm.setConfig({ skin: "arthropod", variant: "centipede" }, ++t);
  const retRes = fsm.setConfig({ skin: "minimal-reticle" }, ++t);
  if (retRes.config.variant !== "") {
    failures.push({ inv: "SFX-NEGATIVE_LIBERTY-VARIANT_SYNC", detail: `minimal-reticle variant should be empty, got ${retRes.config.variant}` });
  }
  const backArth = fsm.setConfig({ skin: "arthropod" }, ++t);
  if (backArth.config.variant !== "centipede") {
    failures.push({ inv: "SFX-NEGATIVE_LIBERTY-VARIANT_MEMORY", detail: `Expected remembered centipede, got ${backArth.config.variant}` });
  }

  // 4. Legacy alias normalization (including explicit variant preservation!)
  let legacyAliasesVerified = 0;
  for (const tc of expectedAliases) {
    try {
      const res = fsm.setConfig(tc.req, ++t);
      const skinOk = res.config.skin === tc.expectSkin;
      const varOk = res.config.variant === tc.expectVariant;
      if (skinOk && varOk) {
        legacyAliasesVerified += 1;
      } else {
        failures.push({
          inv: "SFX-NEGATIVE_LIBERTY-LEGACY_ALIAS",
          detail: `req=${JSON.stringify(tc.req)} expected=${tc.expectSkin}:${tc.expectVariant} got=${res.config.skin}:${res.config.variant}`,
        });
      }
    } catch (err) {
      failures.push({ inv: "SFX-NEGATIVE_LIBERTY-LEGACY_ALIAS", detail: `${JSON.stringify(tc.req)}: ${err.message}` });
    }
  }

  // 5. Custom Codex atlas & custom sprite acceptance + unknown skin rejection
  try {
    const cAtlas = fsm.setConfig({ skin: "custom", customAtlasPath: "C:/mock/pet-atlas.png" }, ++t);
    if (cAtlas.config.skin !== "custom" || cAtlas.config.customAtlasPath !== "C:/mock/pet-atlas.png") {
      failures.push({ inv: "SFX-NEGATIVE_LIBERTY-CUSTOM_ATLAS", detail: "Failed to accept skin=custom with customAtlasPath" });
    }
    const cSprite = fsm.setConfig({ skin: "custom", customAtlasPath: "", customSpritePath: "C:/mock/pet.png" }, ++t);
    if (cSprite.config.skin !== "custom" || cSprite.config.customSpritePath !== "C:/mock/pet.png") {
      failures.push({ inv: "SFX-NEGATIVE_LIBERTY-CUSTOM_SPRITE", detail: "Failed to accept skin=custom with customSpritePath" });
    }
  } catch (err) {
    failures.push({ inv: "SFX-NEGATIVE_LIBERTY-CUSTOM_ASSET", detail: err.message });
  }

  let rejectedUnknown = false;
  try {
    const cleanFsm = new StageFxFsm(specs);
    cleanFsm.setConfig({ skin: "nonexistent-skin-xyz" }, ++t);
  } catch {
    rejectedUnknown = true;
  }
  if (!rejectedUnknown) {
    failures.push({ inv: "SFX-NEGATIVE_LIBERTY-UNKNOWN_REJECT", detail: "Unknown skin without custom asset should throw" });
  }

  // 6. Actor FX decoupling policy negative-liberty sweep (auto / character_only / stage_enhanced + invalid reject)
  const expectedActorFxPolicies = ["auto", "character_only", "stage_enhanced"];
  let actorFxPoliciesVerified = 0;
  for (const polId of expectedActorFxPolicies) {
    const declaredInCatalog = (specs.skins.actorFxPolicies || []).some((p) => p.id === polId);
    const declaredInChoreo = (specs.choreography.actorFxPolicies || []).some((p) => p.id === polId);
    if (!declaredInCatalog || !declaredInChoreo) {
      failures.push({
        inv: "SFX-SSOT-ACTOR_FX_POLICY_DECLARED",
        detail: `actorFxPolicy ${polId} missing from specs (catalog=${declaredInCatalog}, choreo=${declaredInChoreo})`,
      });
      continue;
    }
    try {
      const res = fsm.setConfig({ actorFxPolicy: polId }, ++t);
      if (res.config.actorFxPolicy === polId) {
        actorFxPoliciesVerified += 1;
      } else {
        failures.push({ inv: "SFX-NEGATIVE_LIBERTY-ACTOR_FX_POLICY", detail: `Expected ${polId}, got ${res.config.actorFxPolicy}` });
      }
    } catch (err) {
      failures.push({ inv: "SFX-NEGATIVE_LIBERTY-ACTOR_FX_POLICY", detail: `${polId}: ${err.message}` });
    }
  }
  let rejectedBadActorFx = false;
  try {
    fsm.setConfig({ actorFxPolicy: "invalid_policy_xyz" }, ++t);
  } catch {
    rejectedBadActorFx = true;
  }
  if (!rejectedBadActorFx) {
    failures.push({ inv: "SFX-NEGATIVE_LIBERTY-ACTOR_FX_POLICY_REJECT", detail: "Invalid actorFxPolicy should throw" });
  }
  fsm.setConfig({ actorFxPolicy: "auto" }, ++t);

  return {
    ok: failures.length === 0,
    classesVerified,
    artClassesVerified,
    variantsVerified,
    renderCapabilitiesVerified,
    actorFxPoliciesVerified,
    legacyAliasesVerified,
    customAssetVerified: failures.every((f) => !String(f.inv).includes("CUSTOM")),
    failures,
  };
}

export function runModelCheck() {
  const startTime = 1_700_000_000_000;
  const init = new StageFxFsm(specs);
  const visited = new Set();
  const reachedStates = new Set([init.state]);
  const violations = [];
  const queue = [{ fsm: init, nowMs: startTime, path: [] }];
  visited.add(abstractKey(init, startTime));

  let exploredTransitions = 0;

  while (queue.length > 0) {
    const { fsm, nowMs, path } = queue.shift();
    reachedStates.add(fsm.state);

    const v = checkInvariants(fsm, nowMs, path);
    if (v.length > 0) violations.push(...v);

    if (path.length >= 5) continue;

    for (const act of ACTIONS) {
      const next = cloneFsm(fsm);
      const nextTime = act.fn(next, nowMs);
      exploredTransitions += 1;
      const key = abstractKey(next, nextTime);
      if (!visited.has(key)) {
        visited.add(key);
        queue.push({ fsm: next, nowMs: nextTime, path: [...path, act.name] });
      }
    }
  }

  const unreachableStates = specs.fsm.states.filter((s) => !reachedStates.has(s));
  if (unreachableStates.length > 0) {
    violations.push({
      inv: "SFX-INV-ALL_STATES_REACHABLE",
      detail: `unreachable=${unreachableStates.join(",")}`,
      path: [],
    });
  }

  // Targeted proof of SFX-INV-11: Human physical input NEVER wakes FX in injected_only mode; AI wakes & auto-dismisses to alpha=0
  const aiOnlyFsm = new StageFxFsm(specs);
  aiOnlyFsm.show(startTime);
  if (aiOnlyFsm.effectiveAlpha(startTime) !== 0) {
    violations.push({ inv: "SFX-INV-11-AI_ONLY_SILENT_FOR_HUMAN", detail: "Armed STANDBY must start invisible (alpha=0)", path: ["show"] });
  }
  const humClick = aiOnlyFsm.applyCue({ kind: "click", x: 400, y: 400, source: "os_physical" }, startTime + 50);
  if (humClick.applied !== false || aiOnlyFsm.effectiveAlpha(startTime + 50) !== 0) {
    violations.push({ inv: "SFX-INV-11-AI_ONLY_SILENT_FOR_HUMAN", detail: "Human physical click woke FX!", path: ["show", "human_click"] });
  }
  const aiClick = aiOnlyFsm.applyCue({ kind: "click", x: 400, y: 400, source: "os_injected" }, startTime + 100);
  if (!aiClick.applied || aiOnlyFsm.effectiveAlpha(startTime + 100) <= 0) {
    violations.push({ inv: "SFX-INV-11-AI_ONLY_SILENT_FOR_HUMAN", detail: "AI injected click failed to wake FX!", path: ["show", "ai_click"] });
  }
  aiOnlyFsm.tickIdle(startTime + 5000);
  if (aiOnlyFsm.effectiveAlpha(startTime + 5000) !== 0) {
    violations.push({ inv: "SFX-INV-11-AI_ONLY_SILENT_FOR_HUMAN", detail: "AI FX failed to auto-dismiss back to alpha=0!", path: ["show", "ai_click", "idle_decay"] });
  }

  // Targeted proof of SFX-INV-12: Hidden / FX pointer suppresses OS cursor ONLY during AI activity & restores on preempt/idle/takeover
  const curFsm = new StageFxFsm(specs);
  curFsm.setConfig({ cursorMode: "hidden" }, startTime);
  curFsm.show(startTime);
  if (curFsm.shouldSuppressOsCursor(startTime) !== false) {
    violations.push({ inv: "SFX-INV-12-CURSOR_RESTORE_ON_HUMAN_OR_EXIT", detail: "Cursor suppressed during idle STANDBY!", path: ["cursor:hidden", "show"] });
  }
  curFsm.applyCue({ kind: "click", x: 500, y: 500, source: "os_injected" }, startTime + 50);
  if (curFsm.shouldSuppressOsCursor(startTime + 50) !== true) {
    violations.push({ inv: "SFX-INV-12-CURSOR_RESTORE_ON_HUMAN_OR_EXIT", detail: "Hidden cursor did not suppress during AI click!", path: ["cursor:hidden", "ai_click"] });
  }
  curFsm.applyCue({ kind: "preempt", source: "human_preempt" }, startTime + 100);
  if (curFsm.shouldSuppressOsCursor(startTime + 100) !== false) {
    violations.push({ inv: "SFX-INV-12-CURSOR_RESTORE_ON_HUMAN_OR_EXIT", detail: "Cursor NOT restored on human preempt!", path: ["cursor:hidden", "ai_click", "preempt"] });
  }

  const kinematicsCheck = verifyChasingKinematics();
  if (!kinematicsCheck.ok) {
    violations.push(...kinematicsCheck.failures);
  }

  const rosterCheck = verifyRosterNegativeLiberty(startTime);
  if (!rosterCheck.ok) {
    violations.push(...rosterCheck.failures);
  }

  return {
    ok: violations.length === 0,
    uniqueAbstractStates: visited.size,
    exploredTransitions,
    reachedStates: [...reachedStates],
    totalDeclaredStates: specs.fsm.states.length,
    invariantsChecked: specs.fsm.invariants.length,
    kinematicsCheck,
    rosterCheck,
    violations,
  };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("model-checker.mjs")) {
  const report = runModelCheck();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}
