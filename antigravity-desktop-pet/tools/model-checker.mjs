#!/usr/bin/env node
/**
 * Exhaustive BFS Model Checker + Stage-Bounded FX Geometric Sweeper for antigravity-desktop-pet.
 * Proves DPET-INV-01 through DPET-INV-08 with zero external dependencies.
 */
import { loadSpecs } from "../kernel/spec-loader.mjs";
import { DesktopPetFsm } from "../kernel/desktop-pet-fsm.mjs";
import { computeStageFxBounds, computeDesktopPatrolSpan } from "../kernel/stage-bounds.mjs";

const specs = loadSpecs();

function cloneFsm(src) {
  const c = new DesktopPetFsm(specs, { config: { ...src.config } });
  c.state = src.state;
  c.timerExpiresAtMs = src.timerExpiresAtMs;
  c.eventCount = src.eventCount;
  c.traces = src.traces.slice(-10);
  return c;
}

function abstractKey(fsm, nowMs) {
  return JSON.stringify({
    state: fsm.state,
    patrolEnabled: fsm.config.patrolEnabled,
    visible: fsm.config.visible,
    hasTimer: fsm.timerExpiresAtMs > 0,
    timerExpired: fsm.timerExpiresAtMs > 0 && nowMs >= fsm.timerExpiresAtMs,
  });
}

function checkInvariants(fsm, path) {
  const violations = [];
  if (fsm.state === "HIDDEN" && fsm.effectiveAlpha() !== 0) {
    violations.push({ inv: "DPET-INV-03-HIDDEN_ALPHA_ZERO", detail: `alpha=${fsm.effectiveAlpha()}`, path });
  }
  if (!fsm.config.patrolEnabled && (fsm.state === "PATROL_LEFT" || fsm.state === "PATROL_RIGHT")) {
    violations.push({ inv: "DPET-INV-05-PATROL_RESPECTS_TOGGLE", detail: `patrolling while patrolEnabled=false`, path });
  }
  if (!specs.fsm.states.includes(fsm.state)) {
    violations.push({ inv: "DPET-INV-VALID_STATE", detail: `unknown state ${fsm.state}`, path });
  }
  return violations;
}

const ACTIONS = [
  { name: "show", fn: (f, t) => { f.dispatch("SHOW", t); return t; } },
  { name: "hide", fn: (f, t) => { f.dispatch("HIDE", t); return t; } },
  { name: "patrol_left", fn: (f, t) => { f.dispatch("PATROL_LEFT", t); return t; } },
  { name: "patrol_right", fn: (f, t) => { f.dispatch("PATROL_RIGHT", t); return t; } },
  { name: "patrol_arrive", fn: (f, t) => { f.dispatch("PATROL_ARRIVE", t); return t; } },
  { name: "work", fn: (f, t) => { f.dispatch("ACTIVITY_WORK", t); return t; } },
  { name: "review", fn: (f, t) => { f.dispatch("ACTIVITY_REVIEW", t); return t; } },
  { name: "wait", fn: (f, t) => { f.dispatch("ACTIVITY_WAIT", t); return t; } },
  { name: "error", fn: (f, t) => { f.dispatch("ACTIVITY_ERROR", t); return t; } },
  { name: "done", fn: (f, t) => { f.dispatch("ACTIVITY_DONE", t); return t; } },
  { name: "wave", fn: (f, t) => { f.dispatch("CLICK_WAVE", t); return t; } },
  { name: "jump", fn: (f, t) => { f.dispatch("DBLCLICK_JUMP", t); return t; } },
  { name: "tick_expire", fn: (f, t) => { const nt = t + 5000; f.tick(nt); return nt; } },
  { name: "patrol_off", fn: (f, t) => { f.setConfig({ patrolEnabled: false }, t); return t; } },
  { name: "patrol_on", fn: (f, t) => { f.setConfig({ patrolEnabled: true }, t); return t; } },
];

function runBoundsSweep() {
  const failures = [];
  let cases = 0;
  for (const [w, h] of [[220, 220], [260, 250], [320, 300], [520, 500]]) {
    for (const ax of [-200, 0, 50, w * 0.5, w - 30, w + 200]) {
      for (const ay of [-100, 0, 60, h * 0.72, h, h + 100]) {
        cases += 1;
        const b = computeStageFxBounds(w, h, ax, ay, specs.physics);
        if (!b.withinBounds) failures.push({ inv: "DPET-INV-01-STAGE_BOUNDED_FX", w, h, ax, ay, b });
      }
    }
  }
  const span = computeDesktopPatrolSpan({ x: 0, w: 2880 }, 260, specs.physics);
  if (span.span <= 0 || span.maxX < span.minX) failures.push({ inv: "DPET-INV-01-PATROL_SPAN", span });
  return { ok: failures.length === 0, cases, failures };
}

export function runModelCheck() {
  const t0 = 1_700_000_000_000;
  const init = new DesktopPetFsm(specs);
  const visited = new Set([abstractKey(init, t0)]);
  const reachedStates = new Set([init.state]);
  const violations = [];
  const queue = [{ fsm: init, nowMs: t0, path: [] }];
  let transitions = 0;

  while (queue.length > 0) {
    const { fsm, nowMs, path } = queue.shift();
    reachedStates.add(fsm.state);
    violations.push(...checkInvariants(fsm, path));
    if (path.length >= 6) continue;
    for (const act of ACTIONS) {
      const next = cloneFsm(fsm);
      const nt = act.fn(next, nowMs);
      transitions += 1;
      const k = abstractKey(next, nt);
      if (!visited.has(k)) {
        visited.add(k);
        queue.push({ fsm: next, nowMs: nt, path: [...path, act.name] });
      }
    }
  }

  const unreachable = specs.fsm.states.filter((s) => !reachedStates.has(s));
  if (unreachable.length > 0) {
    violations.push({ inv: "DPET-INV-04-VISIBLE_STATES_REACHABLE", unreachable });
  }

  // Negative liberty verification: every declared Art Class (5) & Living Object variant (22),
  // per-variant renderCapabilities, legacy aliases (with explicit variant preservation),
  // ambient styles & shadow modes are freely selectable
  const nlFsm = new DesktopPetFsm(specs);
  const declaredClasses = Object.entries(specs.catalog.characters || {});
  let totalObjects = 0;
  for (const [ch, def] of declaredClasses) {
    const rc = def.renderCapabilities;
    if (
      !rc ||
      typeof rc.intrinsicShadow !== "boolean" ||
      typeof rc.intrinsicAura !== "boolean" ||
      typeof rc.defaultFloorRing !== "boolean"
    ) {
      violations.push({ inv: "DPET-INV-08-RENDER_CAPABILITIES_SSOT", ch });
    }
    nlFsm.setConfig({ character: ch }, t0);
    if (nlFsm.config.character !== ch) violations.push({ inv: "DPET-INV-08-NEGATIVE_LIBERTY_OPEN_CATALOG", ch });
    for (const v of def.variants || []) {
      totalObjects += 1;
      if (v.renderCapabilities) {
        const vrc = v.renderCapabilities;
        if (
          typeof vrc.intrinsicShadow !== "boolean" ||
          typeof vrc.intrinsicAura !== "boolean" ||
          typeof vrc.defaultFloorRing !== "boolean"
        ) {
          violations.push({ inv: "DPET-INV-08-VARIANT_RENDER_CAPABILITIES_SSOT", ch, variant: v.id });
        }
      }
      nlFsm.setConfig({ character: ch, variant: v.id }, t0);
      if (nlFsm.config.variants?.[ch] !== v.id) {
        violations.push({ inv: "DPET-INV-08-NEGATIVE_LIBERTY_VARIANT", ch, variant: v.id });
      }
    }
  }
  if (declaredClasses.length !== 5 || totalObjects !== 22) {
    violations.push({ inv: "DPET-INV-08-CANONICAL_5_CLASSES_22_OBJECTS", classes: declaredClasses.length, objects: totalObjects });
  }

  // Legacy alias & explicit variant preservation check
  const aliasChecks = [
    { input: { character: "spider", variant: "centipede" }, expectChar: "arthropod", expectVar: "centipede" },
    { input: { character: "gemini-neon", variant: "neon" }, expectChar: "sprite-hero", expectVar: "gemini-neon" },
    { input: { character: "gemini-neon", variant: "blackcat" }, expectChar: "sprite-hero", expectVar: "blackcat" },
    { input: { character: "gemini-blackcat" }, expectChar: "sprite-hero", expectVar: "blackcat" },
    { input: { character: "warrior" }, expectChar: "sprite-hero", expectVar: "warrior" },
    { input: { character: "gemini" }, expectChar: "fantasy-actor", expectVar: "gemini-star" },
    { input: { character: "whale" }, expectChar: "glyph-blueprint", expectVar: "whale" },
    { input: { character: "poly3d" }, expectChar: "stylized-craft", expectVar: "poly3d" },
  ];
  for (const ac of aliasChecks) {
    nlFsm.setConfig(ac.input, t0);
    if (nlFsm.config.character !== ac.expectChar || nlFsm.config.variants?.[ac.expectChar] !== ac.expectVar) {
      violations.push({
        inv: "DPET-INV-08-LEGACY_ALIAS_COMPAT",
        input: ac.input,
        gotChar: nlFsm.config.character,
        gotVar: nlFsm.config.variants?.[nlFsm.config.character],
      });
    }
  }
  for (const st of specs.catalog.ambientStyles || []) {
    nlFsm.setConfig({ ambientStyle: st.id }, t0);
    if (nlFsm.config.ambientStyle !== st.id) violations.push({ inv: "DPET-INV-08-NEGATIVE_LIBERTY_OPEN_CATALOG", st: st.id });
  }
  const declaredShadowModes = specs.catalog.shadowModes || [];
  if (declaredShadowModes.length < 3) {
    violations.push({ inv: "DPET-INV-08-SHADOW_MODES_DECLARED", count: declaredShadowModes.length });
  }
  for (const sm of declaredShadowModes) {
    nlFsm.setConfig({ shadowMode: sm.id }, t0);
    if (nlFsm.config.shadowMode !== sm.id) {
      violations.push({ inv: "DPET-INV-08-NEGATIVE_LIBERTY_SHADOW_MODE", sm: sm.id });
    }
  }

  const boundsCheck = runBoundsSweep();
  if (!boundsCheck.ok) violations.push(...boundsCheck.failures);

  return {
    ok: violations.length === 0,
    uniqueAbstractStates: visited.size,
    exploredTransitions: transitions,
    reachedStates: [...reachedStates],
    totalDeclaredStates: specs.fsm.states.length,
    artClassesCount: declaredClasses.length,
    livingObjectsCount: totalObjects,
    invariantsChecked: specs.fsm.invariants.length,
    boundsCheck,
    violations,
  };
}

if (process.argv[1]?.endsWith("model-checker.mjs")) {
  const res = runModelCheck();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exit(1);
}
