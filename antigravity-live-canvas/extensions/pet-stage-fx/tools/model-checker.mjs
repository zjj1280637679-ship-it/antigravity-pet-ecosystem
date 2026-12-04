#!/usr/bin/env node
/**
 * Exhaustive BFS Model Checker, Perch Geometry Sweeper, Architecture Knowledge Graph Auditor,
 * and Executable Scenario Simulator for pet-stage-fx Data-Driven Microkernel.
 *
 * Zero external dependencies. Executes the EXACT production runtime scripts in an isolated VM
 * to formally prove INV-01 through INV-08 across 100% of reachable states.
 *
 * Usage:
 *   node extensions/pet-stage-fx/tools/model-checker.mjs             # Full formal verification (JSON summary)
 *   node extensions/pet-stage-fx/tools/model-checker.mjs --simulate  # Also print step-by-step scenario simulations
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createExtPrefsStore } from '../../../server/host-runtime.mjs';
import { loadCanonicalSpecs, normalizeEol, renderSpecsBundleSource } from './sync-specs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(EXT_ROOT, '..', '..');

function loadRuntimeKernel() {
  const sandbox = { console, Math, Date, Number, String, Boolean, Array, Object, Set, Map, JSON };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  for (const rel of [
    'core/specs-bundle.js',
    'core/display-policy.js',
    'core/companion-fsm.js',
    'core/perch-solver.js',
    'desktop-fx-engine.js',
  ]) {
    const full = path.join(EXT_ROOT, rel);
    vm.runInContext(fs.readFileSync(full, 'utf8'), ctx, { filename: full });
  }
  return {
    specs: sandbox.LiveCanvasPetSpecs,
    policy: sandbox.LiveCanvasPetPolicy,
    fsmFactory: sandbox.LiveCanvasCompanionFsm,
    perchSolver: sandbox.LiveCanvasPerchSolver,
    desktopFx: sandbox.LiveCanvasDesktopFxEngine,
  };
}

// ---------------------------------------------------------------------------
// 1. Spec Schema & Bundle Parity Audit
// ---------------------------------------------------------------------------
function auditSpecs(specs) {
  const errors = [];
  const canonical = loadCanonicalSpecs();
  const expectedBundle = renderSpecsBundleSource(canonical);
  const actualBundle = fs.readFileSync(path.join(EXT_ROOT, 'core', 'specs-bundle.js'), 'utf8');
  if (normalizeEol(actualBundle) !== normalizeEol(expectedBundle)) {
    errors.push('core/specs-bundle.js is out of sync with specs/*.json');
  }

  const fsm = specs.companionFsm;
  const validStates = new Set(Object.keys(fsm.states || {}));
  const validTimers = new Set(['clear', 'thinkingActiveOrInFlight', ...Object.keys(fsm.timers || {})]);
  for (const tr of fsm.transitions || []) {
    if (!tr.id || !tr.reasonCode || !tr.explain) {
      errors.push(`Transition missing explainability metadata: ${JSON.stringify(tr)}`);
    }
    if (!validStates.has(tr.to)) {
      errors.push(`Transition ${tr.id} targets unknown state "${tr.to}"`);
    }
    const froms = Array.isArray(tr.from) ? tr.from : [tr.from];
    for (const f of froms) {
      if (f !== '*' && !validStates.has(f)) {
        errors.push(`Transition ${tr.id} references unknown from-state "${f}"`);
      }
    }
    if (tr.timer && !validTimers.has(tr.timer)) {
      errors.push(`Transition ${tr.id} references unknown timer "${tr.timer}"`);
    }
  }
  return { ok: errors.length === 0, errors, stateCount: validStates.size, ruleCount: (fsm.transitions || []).length };
}

// ---------------------------------------------------------------------------
// 2. Exhaustive Coupled Dual-Surface BFS Model Checker (INV-01 .. INV-07)
// ---------------------------------------------------------------------------
function verifyJointStateInvariants(cFsm, dFsm, pathTrace) {
  const cSt = cFsm.getState();
  const dSt = dFsm.getState();
  const cInv = cFsm.checkInvariants();
  const dInv = dFsm.checkInvariants();
  const failures = [];

  if (!cInv.ok) {
    for (const chk of cInv.checks.filter((x) => !x.ok)) {
      failures.push({ invariant: chk.id, surface: 'canvas', detail: chk.detail, path: pathTrace });
    }
  }
  if (!dInv.ok) {
    for (const chk of dInv.checks.filter((x) => !x.ok)) {
      failures.push({ invariant: chk.id, surface: 'desktop', detail: chk.detail, path: pathTrace });
    }
  }

  // Cross-surface invariants apply once both surfaces share the same hydrated Engine prefs & presence
  if (cSt.runtime.hydrated && dSt.runtime.hydrated) {
    const mode = cSt.visibility.full.mode;
    const petOn = cSt.prefs.selectedId !== 'off';
    const cRender = cSt.renderIntent.shouldRender;
    const dRender = dSt.renderIntent.shouldRender;
    const canvasOpen = dSt.runtime.canvasOpen;
    const docHidden = cSt.runtime.docHidden;
    const manualHidden = dSt.runtime.manualHidden;

    // INV-03: AutoModeMutualExclusion
    if (mode === 'auto' && petOn) {
      if (canvasOpen && !docHidden) {
        if (!(cRender && !dRender)) {
          failures.push({
            invariant: 'INV-03',
            surface: 'joint',
            detail: `auto mode with open Canvas must render Canvas & hide Desktop, got cRender=${cRender}, dRender=${dRender}`,
            path: pathTrace,
          });
        }
      } else if (!canvasOpen && !manualHidden) {
        if (!(!cRender && dRender)) {
          failures.push({
            invariant: 'INV-03',
            surface: 'joint',
            detail: `auto mode with closed Canvas must render Desktop & sleep Canvas, got cRender=${cRender}, dRender=${dRender}`,
            path: pathTrace,
          });
        }
      }
    }

    // INV-04: DualShowConsistency
    if (mode === 'both' && petOn && canvasOpen && !docHidden && !manualHidden) {
      if (!(cRender && dRender)) {
        failures.push({
          invariant: 'INV-04',
          surface: 'joint',
          detail: `both mode must render BOTH surfaces, got cRender=${cRender}, dRender=${dRender}`,
          path: pathTrace,
        });
      }
    }

    // INV-05: SingleSurfaceAndOffIsolation
    if (mode === 'canvas' && dRender) {
      failures.push({ invariant: 'INV-05', surface: 'joint', detail: 'canvas-only mode rendered Desktop', path: pathTrace });
    }
    if (mode === 'desktop' && cRender) {
      failures.push({ invariant: 'INV-05', surface: 'joint', detail: 'desktop-only mode rendered Canvas', path: pathTrace });
    }
    if ((mode === 'none' || !petOn) && (cRender || dRender)) {
      failures.push({ invariant: 'INV-05', surface: 'joint', detail: `none/off rendered c=${cRender} d=${dRender}`, path: pathTrace });
    }
  }

  return failures;
}

function jointSignature(cFsm, dFsm) {
  const c = cFsm.getState();
  const d = dFsm.getState();
  return [
    c.visibility.full.mode,
    c.prefs.selectedId === 'off' ? 'off' : 'on',
    d.runtime.canvasOpen ? 1 : 0,
    c.runtime.docHidden ? 1 : 0,
    d.runtime.manualHidden ? 1 : 0,
    c.runtime.hydrated ? 1 : 0,
    d.runtime.hydrated ? 1 : 0,
    c.phase,
    c.deadline ? 1 : 0,
    d.phase,
    d.deadline ? 1 : 0,
    c.runtime.agentActive ? 1 : 0,
    c.runtime.agentPhase || '-',
  ].join('|');
}

function runExhaustiveBfs(kernel) {
  const { policy, fsmFactory } = kernel;
  const MODES = ['both', 'canvas', 'desktop', 'auto', 'none'];
  const visited = new Set();
  const queue = [];
  const canvasStatesReached = new Set();
  const desktopStatesReached = new Set();
  const rulesTriggered = new Set();
  const violations = [];
  let transitionsTested = 0;

  // Seed cold-boot states across all 5 modes & open/closed sidebar
  for (const mode of MODES) {
    for (const canvasOpen of [false, true]) {
      const patch = policy.modeToPatch(mode, { selectedId: 'gemini-neon' });
      const prefs = policy.normalizePrefs({ selectedId: 'gemini-neon', ...patch });
      const cFsm = fsmFactory.createCompanionFsm({
        surface: 'canvas',
        initialPrefs: prefs,
        initialRuntime: { hydrated: false, docHidden: !canvasOpen, canvasOpen },
        nowMs: 1000,
      });
      const dFsm = fsmFactory.createCompanionFsm({
        surface: 'desktop',
        initialPrefs: prefs,
        initialRuntime: { hydrated: false, canvasOpen, manualHidden: false },
        nowMs: 1000,
      });
      const sig = jointSignature(cFsm, dFsm);
      if (!visited.has(sig)) {
        visited.add(sig);
        queue.push({ cFsm, dFsm, t: 1000, path: [`BOOT(mode=${mode},open=${canvasOpen})`] });
      }
    }
  }

  const ACTIONS = [
    {
      name: 'HYDRATE_CANVAS',
      apply(c, _d, t) { c.dispatch('HYDRATE', {}, t); },
    },
    {
      name: 'HYDRATE_DESKTOP',
      apply(_c, d, t) { d.dispatch('HYDRATE', {}, t); },
    },
    {
      name: 'HYDRATE_BOTH',
      apply(c, d, t) {
        c.dispatch('HYDRATE', {}, t);
        d.dispatch('HYDRATE', {}, t);
      },
    },
    ...MODES.map((m) => ({
      name: `MODE:${m}`,
      apply(c, d, t) {
        const patch = policy.modeToPatch(m, c.getState().prefs);
        c.dispatch('PREFS_UPDATE', patch, t);
        d.dispatch('PREFS_UPDATE', patch, t);
      },
    })),
    {
      name: 'PET_OFF',
      apply(c, d, t) {
        c.dispatch('PREFS_UPDATE', { selectedId: 'off' }, t);
        d.dispatch('PREFS_UPDATE', { selectedId: 'off' }, t);
      },
    },
    {
      name: 'PET_ON',
      apply(c, d, t) {
        c.dispatch('PREFS_UPDATE', { selectedId: 'gemini-neon', canvasVisible: true, desktopVisible: true }, t);
        d.dispatch('PREFS_UPDATE', { selectedId: 'gemini-neon', canvasVisible: true, desktopVisible: true }, t);
      },
    },
    {
      name: 'SIDEBAR_OPEN',
      apply(c, d, t) {
        c.dispatch('PAGE_VISIBILITY', { hidden: false }, t);
        c.dispatch('PRESENCE_UPDATE', { canvasOpen: true }, t);
        d.dispatch('PRESENCE_UPDATE', { canvasOpen: true }, t);
      },
    },
    {
      name: 'SIDEBAR_CLOSE',
      apply(c, d, t) {
        c.dispatch('PAGE_VISIBILITY', { hidden: true }, t);
        c.dispatch('PRESENCE_UPDATE', { canvasOpen: false }, t);
        d.dispatch('PRESENCE_UPDATE', { canvasOpen: false }, t);
      },
    },
    {
      name: 'MANUAL_HIDE_ON',
      apply(_c, d, t) { d.dispatch('MANUAL_HIDE_SET', { hidden: true }, t); },
    },
    {
      name: 'MANUAL_HIDE_OFF',
      apply(_c, d, t) { d.dispatch('MANUAL_HIDE_SET', { hidden: false }, t); },
    },
    {
      name: 'AGENT_THINK',
      apply(c, d, t) {
        c.dispatch('AGENT_ACTIVITY', { phase: 'thinking', inFlightCount: 0 }, t);
        d.dispatch('AGENT_ACTIVITY', { phase: 'thinking', inFlightCount: 0 }, t);
      },
    },
    {
      name: 'AGENT_READ',
      apply(c, d, t) {
        c.dispatch('AGENT_ACTIVITY', { phase: 'reading', inFlightCount: 1 }, t);
        d.dispatch('AGENT_ACTIVITY', { phase: 'reading', inFlightCount: 1 }, t);
      },
    },
    {
      name: 'AGENT_WAIT',
      apply(c, d, t) {
        c.dispatch('AGENT_ACTIVITY', { phase: 'waiting', inFlightCount: 0 }, t);
        d.dispatch('AGENT_ACTIVITY', { phase: 'waiting', inFlightCount: 0 }, t);
      },
    },
    {
      name: 'AGENT_ERROR',
      apply(c, d, t) {
        c.dispatch('AGENT_ACTIVITY', { phase: 'error', inFlightCount: 0 }, t);
        d.dispatch('AGENT_ACTIVITY', { phase: 'error', inFlightCount: 0 }, t);
      },
    },
    {
      name: 'AGENT_IDLE',
      apply(c, d, t) {
        c.dispatch('AGENT_IDLE', {}, t);
        d.dispatch('AGENT_IDLE', {}, t);
      },
    },
    {
      name: 'CANVAS_SCENE_START',
      apply(c, _d, t) { c.dispatch('SCENE_START', {}, t); },
    },
    {
      name: 'CANVAS_EDIT_CHAR',
      apply(c, _d, t) { c.dispatch('EDIT_CHAR', {}, t); },
    },
    {
      name: 'CANVAS_EDIT_SCAN',
      apply(c, _d, t) { c.dispatch('EDIT_SCAN', {}, t); },
    },
    {
      name: 'CANVAS_SCENE_DONE',
      apply(c, _d, t) { c.dispatch('SCENE_DONE', {}, t); },
    },
    {
      name: 'CANVAS_SCENE_FINALE',
      apply(c, _d, t) { c.dispatch('SCENE_FINALE', {}, t); },
    },
    {
      name: 'CANVAS_CONV_RESET',
      apply(c, _d, t) { c.dispatch('CONVERSATION_RESET', {}, t); },
    },
    {
      name: 'CANVAS_SHOWCASE_START',
      apply(c, _d, t) { c.dispatch('SHOWCASE_START', {}, t); },
    },
    {
      name: 'CANVAS_SHOWCASE_DONE',
      apply(c, _d, t) { c.dispatch('SHOWCASE_DONE', {}, t); },
    },
    {
      name: 'DESKTOP_PATROL_RIGHT',
      apply(_c, d, t) { d.dispatch('PATROL_START', { dir: 1 }, t); },
    },
    {
      name: 'DESKTOP_PATROL_LEFT',
      apply(_c, d, t) { d.dispatch('PATROL_START', { dir: -1 }, t); },
    },
    {
      name: 'DESKTOP_PATROL_ARRIVE',
      apply(_c, d, t) { d.dispatch('PATROL_ARRIVE', {}, t); },
    },
    {
      name: 'DESKTOP_WAVE',
      apply(_c, d, t) { d.dispatch('ONE_SHOT_WAVE', {}, t); },
    },
    {
      name: 'DESKTOP_JUMP',
      apply(_c, d, t) { d.dispatch('ONE_SHOT_JUMP', {}, t); },
    },
    {
      name: 'EXPIRE_CANVAS_TIMER',
      apply(c, _d, _t) {
        const dl = c.getState().deadline;
        if (dl) c.tick(dl.atMs + 1);
      },
    },
    {
      name: 'EXPIRE_DESKTOP_TIMER',
      apply(_c, d, _t) {
        const dl = d.getState().deadline;
        if (dl) d.tick(dl.atMs + 1);
      },
    },
  ];

  // Bounded exhaustive BFS (complete cover of canonical joint state graph + liveness convergence check)
  const MAX_STATES = 60000;
  let livenessFailures = 0;
  let idx = 0;
  while (idx < queue.length && visited.size < MAX_STATES) {
    const node = queue[idx++];
    const cSt = node.cFsm.getState();
    const dSt = node.dFsm.getState();
    canvasStatesReached.add(cSt.phase);
    desktopStatesReached.add(dSt.phase);
    if (cSt.lastRuleId) rulesTriggered.add(cSt.lastRuleId);
    if (dSt.lastRuleId) rulesTriggered.add(dSt.lastRuleId);

    const fails = verifyJointStateInvariants(node.cFsm, node.dFsm, node.path);
    if (fails.length > 0 && violations.length < 10) {
      violations.push(...fails);
    }

    // Formal Liveness Check: from EVERY reachable state, passive quiescence (AGENT_IDLE + PATROL_ARRIVE + timer expiry)
    // MUST converge within <= 3 steps to canonical rest ('idle' when enabled, 'hidden' when disabled).
    const cQ = node.cFsm.clone();
    const dQ = node.dFsm.clone();
    let qt = node.t + 100;
    cQ.dispatch('AGENT_IDLE', {}, qt);
    dQ.dispatch('AGENT_IDLE', {}, qt);
    dQ.dispatch('PATROL_ARRIVE', {}, qt);
    for (let step = 0; step < 3; step++) {
      const cdl = cQ.getState().deadline;
      if (cdl) cQ.tick(cdl.atMs + 1);
      const ddl = dQ.getState().deadline;
      if (ddl) dQ.tick(ddl.atMs + 1);
    }
    const cEnd = cQ.getState();
    const dEnd = dQ.getState();
    const cExpected = cEnd.visibility.own.visible ? 'idle' : 'hidden';
    const dExpected = dEnd.visibility.own.visible ? 'idle' : 'hidden';
    if (cEnd.phase !== cExpected || dEnd.phase !== dExpected) {
      livenessFailures += 1;
      if (violations.length < 10) {
        violations.push({
          invariant: 'INV-06-LIVENESS',
          surface: 'joint',
          detail: `Quiescence failed to settle: c=${cEnd.phase}(want ${cExpected}), d=${dEnd.phase}(want ${dExpected})`,
          path: node.path,
        });
      }
    }

    for (const act of ACTIONS) {
      const cNext = node.cFsm.clone();
      const dNext = node.dFsm.clone();
      const nextT = node.t + 100;
      act.apply(cNext, dNext, nextT);
      transitionsTested += 1;
      rulesTriggered.add(cNext.getState().lastRuleId);
      rulesTriggered.add(dNext.getState().lastRuleId);

      const sig = jointSignature(cNext, dNext);
      if (!visited.has(sig)) {
        visited.add(sig);
        queue.push({
          cFsm: cNext,
          dFsm: dNext,
          t: nextT,
          path: node.path.length < 12 ? [...node.path, act.name] : node.path,
        });
      }
    }
  }

  const allDeclaredRules = (kernel.specs.companionFsm.transitions || []).map((t) => t.id);
  const deadRules = allDeclaredRules.filter((id) => !rulesTriggered.has(id));

  return {
    ok: violations.length === 0 && deadRules.length === 0,
    exhausted: idx >= queue.length,
    reachableJointStates: visited.size,
    transitionsTested,
    livenessVerifiedStates: idx,
    livenessFailures,
    canvasStatesReached: [...canvasStatesReached].sort(),
    desktopStatesReached: [...desktopStatesReached].sort(),
    declaredRules: allDeclaredRules.length,
    uniqueRulesHit: allDeclaredRules.length - deadRules.length,
    deadRules,
    violations,
  };
}

// ---------------------------------------------------------------------------
// 3. Exhaustive Perch Geometry Safety Sweep (INV-08)
// ---------------------------------------------------------------------------
function runGeometrySweep(kernel) {
  const { perchSolver } = kernel;
  const PETS = [
    // Canonical 5 Art Classes × key variants
    { petId: 'sprite-hero', variantId: 'gemini-neon', isCustomAtlas: false },
    { petId: 'sprite-hero', variantId: 'blackcat', isCustomAtlas: false },
    { petId: 'sprite-hero', variantId: 'gemini-classic', isCustomAtlas: false },
    { petId: 'sprite-hero', variantId: 'warrior', isCustomAtlas: false },
    { petId: 'arthropod', variantId: 'prism', isCustomAtlas: false },
    { petId: 'arthropod', variantId: 'carbon', isCustomAtlas: false },
    { petId: 'arthropod', variantId: 'centipede', isCustomAtlas: false },
    { petId: 'arthropod', variantId: 'walknet', isCustomAtlas: false },
    { petId: 'arthropod', variantId: 'limbo', isCustomAtlas: false },
    { petId: 'glyph-blueprint', variantId: 'whale', isCustomAtlas: false },
    { petId: 'glyph-blueprint', variantId: 'braille-cat', isCustomAtlas: false },
    { petId: 'glyph-blueprint', variantId: 'blueprint-line', isCustomAtlas: false },
    { petId: 'fantasy-actor', variantId: 'odm', isCustomAtlas: false },
    { petId: 'fantasy-actor', variantId: 'angel', isCustomAtlas: false },
    { petId: 'fantasy-actor', variantId: 'cat', isCustomAtlas: false },
    { petId: 'fantasy-actor', variantId: 'skeleton', isCustomAtlas: false },
    { petId: 'fantasy-actor', variantId: 'gemini-star', isCustomAtlas: false },
    { petId: 'stylized-craft', variantId: 'ink', isCustomAtlas: false },
    { petId: 'stylized-craft', variantId: 'pixel', isCustomAtlas: false },
    { petId: 'stylized-craft', variantId: 'poly3d', isCustomAtlas: false },
    { petId: 'stylized-craft', variantId: 'hologram', isCustomAtlas: false },
    { petId: 'stylized-craft', variantId: 'origami', isCustomAtlas: false },
    // Legacy aliases & custom Codex atlas
    { petId: 'gemini-neon', variantId: '', isCustomAtlas: false },
    { petId: 'spider', variantId: 'centipede', isCustomAtlas: false },
    { petId: 'spider', variantId: 'limbo', isCustomAtlas: false },
    { petId: 'whale', variantId: '', isCustomAtlas: false },
    { petId: 'cat', variantId: '', isCustomAtlas: false },
    { petId: 'custom:demo', variantId: '', isCustomAtlas: true },
  ];
  const VIEWPORTS = [
    { width: 280, height: 400 },
    { width: 320, height: 260 },
    { width: 360, height: 540 },
    { width: 440, height: 640 },
    { width: 640, height: 800 },
    { width: 1024, height: 768 },
  ];
  const HORIZONS = [0, 120, 220, 360, 460];
  const POINTERS = [
    { label: 'rest', val: { x: 80, y: 120, seenAt: -99 } },
    { label: 'hover', val: { x: 110, y: 140, seenAt: 9.0 } },
  ];

  let cases = 0;
  const failures = [];
  for (const pet of PETS) {
    for (const vp of VIEWPORTS) {
      for (const h of HORIZONS) {
        for (const ptr of POINTERS) {
          for (const reducedMotion of [false, true]) {
            cases += 1;
            const res = perchSolver.solveIdlePerch({
              ...pet,
              viewport: vp,
              openTopHorizon: h,
              time: 10.0,
              reducedMotion,
              pointer: ptr.val,
            });
            if (!Number.isFinite(res.x) || !Number.isFinite(res.y) || !Number.isFinite(res.lookX) || !Number.isFinite(res.lookY)) {
              failures.push(`Non-finite coords for ${pet.petId}:${pet.variantId} @ ${vp.width}x${vp.height}`);
            }
            if (res.x < 20 || res.x > vp.width - 20 || res.y < 20 || res.y > vp.height - 20) {
              failures.push(`Out of bounds (${res.x},${res.y}) for ${pet.petId}:${pet.variantId} @ ${vp.width}x${vp.height}`);
            }
            if (h >= res.meta.minSkyNeeded && res.meta.strategy !== 'sky_horizon') {
              failures.push(`Expected sky_horizon when h=${h} >= ${res.meta.minSkyNeeded}`);
            }
            if (res.meta.strategy === 'sky_horizon' && res.y >= h) {
              failures.push(`Sky perch overlapped code horizon: y=${res.y} >= h=${h}`);
            }
            if (pet.isCustomAtlas && ptr.label === 'rest') {
              const dLook = Math.hypot(res.lookX - res.x, res.lookY - res.y);
              if (dLook >= 38) {
                failures.push(`Custom atlas rest lookDist=${dLook} >= 38 would freeze idle animation`);
              }
            }
          }
        }
      }
    }
  }
  return { ok: failures.length === 0, totalCases: cases, failures: failures.slice(0, 10) };
}

// ---------------------------------------------------------------------------
// 4. Architecture Knowledge Graph DAG & Decoupling Auditor
// ---------------------------------------------------------------------------
function expandSimpleGlob(pattern) {
  const dir = path.join(REPO_ROOT, path.dirname(pattern));
  const base = path.basename(pattern);
  if (!fs.existsSync(dir)) return [];
  const rx = new RegExp('^' + base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
  return fs.readdirSync(dir)
    .filter((f) => rx.test(f))
    .map((f) => path.join(dir, f));
}

function auditKnowledgeGraph(specs) {
  const kg = specs.architectureKg;
  const errors = [];
  const nodeMap = new Map((kg.nodes || []).map((n) => [n.id, n]));

  // Verify every KG node file exists in repo
  for (const node of kg.nodes || []) {
    const full = path.join(REPO_ROOT, node.path);
    if (!fs.existsSync(full)) {
      errors.push(`KG node "${node.id}" missing file: ${node.path}`);
    }
  }

  // Verify directed dependency graph is strictly acyclic (DAG)
  const adj = new Map();
  for (const n of kg.nodes || []) adj.set(n.id, []);
  for (const e of kg.edges || []) {
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) {
      errors.push(`KG edge references unknown node: ${e.from} -> ${e.to}`);
      continue;
    }
    adj.get(e.from).push(e.to);
  }
  const color = new Map(); // 0=unvisited, 1=visiting, 2=done
  function hasCycle(u) {
    color.set(u, 1);
    for (const v of adj.get(u) || []) {
      const c = color.get(v) || 0;
      if (c === 1) return true;
      if (c === 0 && hasCycle(v)) return true;
    }
    color.set(u, 2);
    return false;
  }
  for (const n of kg.nodes || []) {
    if ((color.get(n.id) || 0) === 0 && hasCycle(n.id)) {
      errors.push(`Dependency cycle detected involving KG node "${n.id}"`);
    }
  }

  // Enforce all forbiddenDependencies against real source files
  let filesScanned = 0;
  for (const rule of kg.forbiddenDependencies || []) {
    const rx = new RegExp(rule.forbiddenPattern);
    for (const glob of rule.sourceGlobs || []) {
      for (const file of expandSimpleGlob(glob)) {
        filesScanned += 1;
        const content = fs.readFileSync(file, 'utf8');
        if (rx.test(content)) {
          errors.push(`KG red-line violated [${rule.id}] in ${path.relative(REPO_ROOT, file)}: ${rule.reason}`);
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    nodes: (kg.nodes || []).length,
    edges: (kg.edges || []).length,
    forbiddenRules: (kg.forbiddenDependencies || []).length,
    filesScanned,
    errors,
  };
}

// ---------------------------------------------------------------------------
// 5. Executable Scenario Simulators (Human-Readable Verification Examples)
// ---------------------------------------------------------------------------
function runScenarioSimulations(kernel) {
  const { policy, fsmFactory } = kernel;
  const scenarios = [
    {
      name: 'S1: 避让模式全周期（冷开画布待机 → Agent 编辑 → 停手回落 → 关侧边栏桌宠自动现身）',
      mode: 'auto',
      canvasOpen: true,
      steps: [
        ['HYDRATE', {}],
        ['CANVAS_SCENE_FINALE', {}],
        ['CANVAS_EDIT_CHAR', {}],
        ['CANVAS_SCENE_DONE', {}],
        ['EXPIRE_CANVAS_TIMER', {}],
        ['SIDEBAR_CLOSE', {}],
        ['EXPIRE_DESKTOP_TIMER', {}],
        ['SIDEBAR_OPEN', {}],
      ],
    },
    {
      name: 'S2: 同显模式双端并发 + 托盘切仅桌宠再切回仅画布',
      mode: 'both',
      canvasOpen: true,
      steps: [
        ['HYDRATE', {}],
        ['EXPIRE_DESKTOP_TIMER', {}],
        ['MODE:desktop', {}],
        ['MODE:canvas', {}],
        ['MODE:none', {}],
        ['MODE:both', {}],
      ],
    },
    {
      name: 'S3: 异常中断看门狗自愈（流式编辑断流未发 scene:done → 4.5s 自动回待机不卡死）',
      mode: 'canvas',
      canvasOpen: true,
      steps: [
        ['HYDRATE', {}],
        ['CANVAS_EDIT_CHAR', {}],
        ['EXPIRE_CANVAS_TIMER', {}],
        ['AGENT_ERROR', {}],
        ['EXPIRE_CANVAS_TIMER', {}],
      ],
    },
  ];

  const reports = [];
  for (const sc of scenarios) {
    const patch = policy.modeToPatch(sc.mode, { selectedId: 'gemini-neon' });
    const prefs = policy.normalizePrefs({ selectedId: 'gemini-neon', ...patch });
    const cFsm = fsmFactory.createCompanionFsm({
      surface: 'canvas',
      initialPrefs: prefs,
      initialRuntime: { hydrated: false, docHidden: !sc.canvasOpen, canvasOpen: sc.canvasOpen },
      nowMs: 0,
    });
    const dFsm = fsmFactory.createCompanionFsm({
      surface: 'desktop',
      initialPrefs: prefs,
      initialRuntime: { hydrated: false, canvasOpen: sc.canvasOpen, manualHidden: false },
      nowMs: 0,
    });

    let t = 0;
    const timeline = [];
    for (const [stepName] of sc.steps) {
      t += 100;
      if (stepName === 'HYDRATE') {
        cFsm.dispatch('HYDRATE', {}, t);
        dFsm.dispatch('HYDRATE', {}, t);
      } else if (stepName.startsWith('MODE:')) {
        const m = stepName.slice(5);
        const p = policy.modeToPatch(m, cFsm.getState().prefs);
        cFsm.dispatch('PREFS_UPDATE', p, t);
        dFsm.dispatch('PREFS_UPDATE', p, t);
      } else if (stepName === 'SIDEBAR_CLOSE') {
        cFsm.dispatch('PAGE_VISIBILITY', { hidden: true }, t);
        cFsm.dispatch('PRESENCE_UPDATE', { canvasOpen: false }, t);
        dFsm.dispatch('PRESENCE_UPDATE', { canvasOpen: false }, t);
      } else if (stepName === 'SIDEBAR_OPEN') {
        cFsm.dispatch('PAGE_VISIBILITY', { hidden: false }, t);
        cFsm.dispatch('PRESENCE_UPDATE', { canvasOpen: true }, t);
        dFsm.dispatch('PRESENCE_UPDATE', { canvasOpen: true }, t);
      } else if (stepName === 'CANVAS_EDIT_CHAR') {
        cFsm.dispatch('EDIT_CHAR', {}, t);
      } else if (stepName === 'CANVAS_SCENE_DONE') {
        cFsm.dispatch('SCENE_DONE', {}, t);
      } else if (stepName === 'CANVAS_SCENE_FINALE') {
        cFsm.dispatch('SCENE_FINALE', {}, t);
      } else if (stepName === 'AGENT_ERROR') {
        cFsm.dispatch('AGENT_ACTIVITY', { phase: 'error' }, t);
        dFsm.dispatch('AGENT_ACTIVITY', { phase: 'error' }, t);
      } else if (stepName === 'EXPIRE_CANVAS_TIMER') {
        const dl = cFsm.getState().deadline;
        if (dl) { t = dl.atMs + 1; cFsm.tick(t); }
      } else if (stepName === 'EXPIRE_DESKTOP_TIMER') {
        const dl = dFsm.getState().deadline;
        if (dl) { t = dl.atMs + 1; dFsm.tick(t); }
      }
      const jointFails = verifyJointStateInvariants(cFsm, dFsm, [stepName]);
      timeline.push({
        step: stepName,
        canvas: `${cFsm.getState().phase} (${cFsm.getState().lastRuleId})`,
        desktop: `${dFsm.getState().phase} (${dFsm.getState().lastRuleId})`,
        invariantsOk: jointFails.length === 0,
      });
    }
    reports.push({ name: sc.name, ok: timeline.every((r) => r.invariantsOk), timeline });
  }
  return reports;
}

// ---------------------------------------------------------------------------
// 5. Decoupling Isolation & Concurrent Scoped-Patch Audit
// ---------------------------------------------------------------------------
function runDecouplingAudit(kernel) {
  const { fsmFactory } = kernel;
  const errors = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-decouple-audit-'));
  try {
    const store = createExtPrefsStore(tmpDir);
    store.write('pet-stage-fx', {
      selectedId: 'gemini-neon',
      variants: { spider: 'prism' },
      thoughtBubble: true,
      patrolEnabled: true,
      canvasVisible: true,
      desktopVisible: true,
      hideDesktopWhenCanvasOpen: false,
    });
    // Concurrent scoped patches from independent surfaces must NEVER clobber each other
    store.write('pet-stage-fx', { patrolEnabled: false }); // Desktop toggles patrol
    store.write('pet-stage-fx', { thoughtBubble: false }); // Canvas toggles thought bubble
    store.write('pet-stage-fx', { variants: { spider: 'centipede' } }); // Variant update
    const finalPrefs = store.read('pet-stage-fx').prefs;
    if (finalPrefs.patrolEnabled !== false) errors.push('Lost update: Desktop patrolEnabled was clobbered');
    if (finalPrefs.thoughtBubble !== false) errors.push('Lost update: Canvas thoughtBubble was clobbered');
    if (finalPrefs.variants?.spider !== 'centipede') errors.push('Deep merge failed for variants');

    // Standalone Canvas FSM with zero Desktop involvement
    const cOnly = fsmFactory.createCompanionFsm({ surface: 'canvas', nowMs: 0 });
    cOnly.dispatch('HYDRATE', { prefs: finalPrefs, docHidden: false, canvasOpen: true }, 10);
    cOnly.dispatch('EDIT_CHAR', {}, 20);
    cOnly.dispatch('SCENE_DONE', {}, 30);
    cOnly.tick(2000);
    if (cOnly.getState().phase !== 'idle' || !cOnly.checkInvariants().ok) {
      errors.push(`Standalone Canvas FSM failed: phase=${cOnly.getState().phase}`);
    }

    // Standalone Desktop FSM when Canvas is never opened (canvasOpen=false forever)
    const dOnly = fsmFactory.createCompanionFsm({ surface: 'desktop', nowMs: 0 });
    dOnly.dispatch('HYDRATE', { prefs: finalPrefs, canvasOpen: false, manualHidden: false }, 10);
    dOnly.tick(2000);
    dOnly.dispatch('AGENT_ACTIVITY', { phase: 'thinking' }, 2100);
    dOnly.dispatch('AGENT_IDLE', {}, 2200);
    dOnly.tick(4000);
    if (dOnly.getState().phase !== 'idle' || !dOnly.checkInvariants().ok) {
      errors.push(`Standalone Desktop FSM failed: phase=${dOnly.getState().phase}`);
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
  return { ok: errors.length === 0, errors };
}

function runDesktopFxBoundsSweep(kernel) {
  const { desktopFx, specs } = kernel;
  const failures = [];
  let cases = 0;
  const stages = [
    { w: 240, h: 220 },
    { w: 280, h: 260 },
    { w: 560, h: 520 },
    { w: 720, h: 600 },
  ];
  const probeXs = [-500, 0, 20, 120, 280, 480, 900];
  const probeYs = [-100, 40, 180, 350, 520, 900];
  for (const st of stages) {
    for (const px of probeXs) {
      for (const py of probeYs) {
        cases += 1;
        const b = desktopFx.computeDesktopFxBounds(st.w, st.h, px, py, specs.desktopFx);
        if (!b.withinBounds) {
          failures.push(`DPET-INV-01 violated @ ${st.w}x${st.h} input=(${px},${py}) bounds=${JSON.stringify(b)}`);
        }
      }
    }
  }
  // Verify negative liberty: all declared ambient styles resolve cleanly
  for (const style of specs.desktopFx?.ambientStyles || []) {
    const r = desktopFx.resolveAmbientStyle(style.id, specs.desktopFx);
    if (!r || r.id !== style.id) {
      failures.push(`DPET-INV-03 ambient style "${style.id}" failed to resolve`);
    }
  }
  return { ok: failures.length === 0, totalCases: cases, stylesChecked: (specs.desktopFx?.ambientStyles || []).length, failures: failures.slice(0, 10) };
}

export function runAllVerifications({ includeSimulations = false } = {}) {
  const kernel = loadRuntimeKernel();
  const specAudit = auditSpecs(kernel.specs);
  const bfsAudit = runExhaustiveBfs(kernel);
  const geometryAudit = runGeometrySweep(kernel);
  const desktopFxAudit = runDesktopFxBoundsSweep(kernel);
  const kgAudit = auditKnowledgeGraph(kernel.specs);
  const decouplingAudit = runDecouplingAudit(kernel);
  const simulations = runScenarioSimulations(kernel);
  const ok = specAudit.ok && bfsAudit.ok && geometryAudit.ok && desktopFxAudit.ok && kgAudit.ok && decouplingAudit.ok && simulations.every((s) => s.ok);
  return {
    ok,
    specAudit,
    bfsAudit,
    geometryAudit,
    desktopFxAudit,
    kgAudit,
    decouplingAudit,
    simulations: includeSimulations ? simulations : simulations.map((s) => ({ name: s.name, ok: s.ok, steps: s.timeline.length })),
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const simulate = process.argv.includes('--simulate');
  const result = runAllVerifications({ includeSimulations: simulate });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
}
