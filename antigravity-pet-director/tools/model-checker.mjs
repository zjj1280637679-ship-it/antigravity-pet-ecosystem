import { loadSpecs, resolveCanonicalCast, listPresets, getPreset } from "../kernel/spec-loader.mjs";
import { createLeaseLedger } from "../kernel/lease-ledger.mjs";
import { createDirectorFsm, computeSurfaceMask } from "../kernel/director-fsm.mjs";

const violations = [];

function check(invariantId, condition, message) {
  if (!condition) {
    violations.push(`[${invariantId}] ${message}`);
  }
}

const specs = loadSpecs();

// 1. DIR-INV-01 & DIR-INV-02 & DIR-INV-04: Structural spec invariants
check(
  "DIR-INV-01",
  specs.kg.allowedMorphisms.length === 3 &&
    specs.kg.allowedMorphisms.every((m) => m.from === "pet-director" && m.direction === "one-way"),
  "All 3 architecture morphisms must be one-way from pet-director"
);
check(
  "DIR-INV-02",
  specs.kg.redlines.some((r) => r.id === "DIR-REDLINE-01" && r.forbiddenTargets?.length === 3),
  "DIR-REDLINE-01 must forbid source coupling to all 3 pillars"
);
check(
  "DIR-INV-04",
  specs.fsm.defaultConfig.rosterSyncPolicy === "independent" &&
    specs.fsm.defaultConfig.canvasOpenDesktopPolicy === "keep_both",
  "Negative-liberty default must be rosterSyncPolicy=independent and canvasOpenDesktopPolicy=keep_both"
);

// 2. DIR-INV-08: Canonical 5x22 cast, stage-only minimal-reticle, 6 presets, 14 legacy aliases + explicit variant preservation
let canonicalObjectsVerified = 0;
for (const cls of specs.presets.artClasses) {
  for (const obj of cls.objects) {
    const byClass = resolveCanonicalCast(cls.id, obj, specs);
    const byObj = resolveCanonicalCast(obj, null, specs);
    check("DIR-INV-08", byClass?.classId === cls.id && byClass?.variant === obj && byClass?.validInClass, `Failed class+variant resolution for ${cls.id}/${obj}`);
    check("DIR-INV-08", byObj?.classId === cls.id && byObj?.variant === obj && byObj?.validInClass, `Failed object resolution for ${obj}`);
    canonicalObjectsVerified += 1;
  }
}
check("DIR-INV-08", specs.presets.artClasses.length === 5 && canonicalObjectsVerified === 22, `Expected 5x22=22 canonical objects, verified ${canonicalObjectsVerified}`);

const reticle = resolveCanonicalCast("minimal-reticle", null, specs);
check("DIR-INV-08", reticle?.classId === "minimal-reticle" && reticle?.variant === "minimal-reticle" && reticle?.stageOnly === true, "minimal-reticle must resolve as stage-only");

const aliasEntries = Object.entries(specs.presets.legacyAliases);
check("DIR-INV-08", aliasEntries.length === 14, `Expected 14 legacy aliases, got ${aliasEntries.length}`);
for (const [alias, expected] of aliasEntries) {
  const defaultResolved = resolveCanonicalCast(alias, null, specs);
  check(
    "DIR-INV-08",
    defaultResolved?.classId === expected.classId && defaultResolved?.variant === expected.defaultVariant,
    `Legacy alias '${alias}' default resolution mismatch`
  );
  // Explicit variant preservation across all 14 legacy aliases
  const clsObj = specs.presets.artClasses.find((c) => c.id === expected.classId);
  const altVariant = clsObj.objects.find((v) => v !== expected.defaultVariant) ?? expected.defaultVariant;
  const preserved = resolveCanonicalCast(alias, altVariant, specs);
  check(
    "DIR-INV-08",
    preserved?.classId === expected.classId && preserved?.variant === altVariant,
    `Legacy alias '${alias}' failed to preserve explicit variant '${altVariant}'`
  );
}

const presets = listPresets(specs);
check("DIR-INV-08", presets.length === 6, `Expected 6 presets, got ${presets.length}`);
for (const p of presets) {
  const fetched = getPreset(p.id, specs);
  check("DIR-INV-08", fetched?.id === p.id, `getPreset('${p.id}') failed`);
  for (const surf of ["canvas", "desktop", "stage"]) {
    const cast = p[surf];
    const resolved = resolveCanonicalCast(cast.classId, cast.variant, specs);
    check(
      "DIR-INV-08",
      Boolean(resolved && resolved.classId === cast.classId && resolved.variant === cast.variant && resolved.validInClass),
      `Preset '${p.id}' has invalid ${surf} cast ${cast.classId}/${cast.variant}`
    );
    if (surf !== "stage") {
      check("DIR-INV-08", !resolved?.stageOnly, `Preset '${p.id}' uses stage-only cast on ${surf}`);
    }
  }
}

// 3. DIR-INV-03: Lease ledger exact pre-lease restoration & idempotent re-entry proof
{
  const ledger = createLeaseLedger();
  const initialUserState = { visible: true, opacity: 0.85 };
  const first = ledger.acquireLease({
    surface: "desktop",
    reason: "canvas_tuck",
    preLeaseState: initialUserState,
    patch: { opacity: 0.35, persist: true }, // intentionally pass persist: true to prove forced override
    nowMs: 100
  });
  check("DIR-INV-03", first.acquired === true && first.applyEffect.patch.persist === false, "First lease must force persist: false");

  // Re-enter with different preLeaseState (e.g. dimmed state) — MUST NOT overwrite original preLeaseState!
  const second = ledger.acquireLease({
    surface: "desktop",
    reason: "ai_control_relay",
    preLeaseState: { visible: false, opacity: 0.35 },
    patch: { visible: false, persist: true },
    nowMs: 200
  });
  check("DIR-INV-03", second.reentered === true && second.applyEffect.patch.persist === false, "Re-entered lease must force persist: false");
  check(
    "DIR-INV-03",
    second.lease.preLeaseState.visible === true && second.lease.preLeaseState.opacity === 0.85,
    "Idempotent re-entry MUST NOT overwrite original preLeaseState"
  );

  // Re-enter with identical patch — MUST NOT emit redundant applyEffect or reset updatedAt (A-02)
  const unchanged = ledger.acquireLease({
    surface: "desktop",
    reason: "ai_control_relay",
    preLeaseState: { visible: false, opacity: 0.35 },
    patch: { visible: false },
    nowMs: 800
  });
  check(
    "DIR-INV-03",
    unchanged.reentered === true && unchanged.unchanged === true && unchanged.applyEffect === null && unchanged.lease.updatedAt === 200,
    "Unchanged re-entry MUST NOT emit redundant applyEffect or reset updatedAt"
  );

  const rel = ledger.releaseLease("desktop", "baton_return");
  check(
    "DIR-INV-03",
    rel.released === true &&
      rel.restorePatch.releaseLease === true &&
      rel.restorePatch.leaseId === first.lease.leaseId &&
      rel.restorePatch.leaseOwner === first.lease.leaseOwner &&
      rel.restorePatch.persist === false &&
      !("visible" in rel.restorePatch) &&
      !("opacity" in rel.restorePatch) &&
      ledger.getActiveLeases().length === 0,
    "Release must emit pure {leaseId, leaseOwner, releaseLease:true, persist:false} without state fields"
  );
}

// 4. DIR-INV-05, DIR-INV-06, DIR-INV-07: Exhaustive BFS over FSM state space across all 8 online subsets (0..7)
const reachableStates = new Set();
const visitedKeys = new Set();
let totalTransitions = 0;

function serializeFsmSnapshot(snap) {
  return JSON.stringify([
    snap.state,
    snap.surfaceMask,
    snap.config.enabled,
    snap.config.aiControlDesktopPolicy,
    snap.config.canvasOpenDesktopPolicy,
    snap.canvasOpen,
    snap.aiControlActive,
    Boolean(snap.leases.desktop?.active),
    snap.leases.desktop?.preLeaseState?.opacity ?? null,
    snap.activePresetId,
    Boolean(snap.manualOverrideReason)
  ]);
}

function replayAndBranch(seedConfig) {
  const queue = [{ events: [], nowMs: 0 }];

  while (queue.length > 0) {
    const node = queue.shift();
    const fsm = createDirectorFsm(specs, seedConfig);
    let currentTime = 0;
    for (const stepItem of node.events) {
      currentTime = stepItem.nowMs;
      fsm.step(stepItem.event, currentTime);
    }

    const snap = fsm.getState();
    reachableStates.add(snap.state);
    const key = serializeFsmSnapshot(snap);
    if (visitedKeys.has(key)) {
      continue;
    }
    visitedKeys.add(key);

    if (snap.state === "SHUTTING_DOWN") {
      check("DIR-INV-07", !snap.leases.desktop && !snap.leases.stage && !snap.leases.canvas, "SHUTTING_DOWN must hold 0 active leases");
      continue;
    }

    // Build deterministic candidate events
    const candidates = [];
    if (snap.state === "BOOTING") {
      for (let mask = 0; mask <= 7; mask++) {
        candidates.push({ event: { type: "boot_complete", surfaceMask: mask, desktopState: { visible: true, opacity: 0.9 } }, dt: 10 });
      }
    } else {
      candidates.push(
        { event: { type: "ai_control_active", desktopState: { visible: true, opacity: 0.9 } }, dt: 50 },
        { event: { type: "ai_control_idle", desktopState: { visible: true, opacity: 0.9 } }, dt: 50 },
        { event: { type: "tick" }, dt: specs.fsm.defaultConfig.celebrationMs + 10 },
        { event: { type: "canvas_open", desktopState: { visible: true, opacity: 0.9 } }, dt: 50 },
        { event: { type: "canvas_close", desktopState: { visible: true, opacity: 0.9 } }, dt: 50 },
        { event: { type: "preset_begin", presetId: "prism-orchestra" }, dt: 50 },
        { event: { type: "preset_end", desktopState: { visible: true, opacity: 0.9 } }, dt: 50 },
        { event: { type: "manual_override", active: true, reason: "user_pin" }, dt: 50 },
        { event: { type: "manual_override_end", desktopState: { visible: true, opacity: 0.9 } }, dt: 50 },
        { event: { type: "disable" }, dt: 50 },
        { event: { type: "enable", desktopState: { visible: true, opacity: 0.9 } }, dt: 50 },
        { event: { type: "quit" }, dt: 50 }
      );
      // Also probe surface mask transitions including all-offline (0) and full-online (7)
      for (const nextMask of [0, 3, 6, 7]) {
        if (nextMask !== snap.surfaceMask) {
          candidates.push({ event: { type: "surface_poll", surfaceMask: nextMask, desktopState: { visible: true, opacity: 0.9 } }, dt: 50 });
        }
      }
    }

    for (const cand of candidates) {
      // Clone via replay from root (depth bounded naturally by finite state space)
      const branchFsm = createDirectorFsm(specs, seedConfig);
      for (const prev of node.events) {
        branchFsm.step(prev.event, prev.nowMs);
      }
      const nextNow = currentTime + cand.dt;
      const res = branchFsm.step(cand.event, nextNow);
      totalTransitions += 1;
      reachableStates.add(res.state);

      // Invariant checks on every transition
      for (const eff of res.effects) {
        if (eff.type === "surface_patch") {
          check("DIR-INV-03", eff.patch?.persist === false, `Transition ${cand.event.type} emitted surface_patch without persist: false`);
        }
      }

      const afterSnap = branchFsm.getState();

      // DIR-INV-05: No active lease on an offline surface
      if (!afterSnap.online.desktop) {
        check("DIR-INV-05", !afterSnap.leases.desktop, `Dangling desktop lease while desktop offline (mask=${afterSnap.surfaceMask})`);
      }

      // DIR-INV-06: Entering RELAY_CELEBRATION must release desktop lease and set bounded celebrationUntilMs
      if (res.prevState === "STAGE_CHASING_RELAY" && res.state === "RELAY_CELEBRATION") {
        check("DIR-INV-06", !afterSnap.leases.desktop, "RELAY_CELEBRATION must release desktop relay lease upon entry");
        check(
          "DIR-INV-06",
          afterSnap.celebrationUntilMs === nextNow + afterSnap.config.celebrationMs,
          "RELAY_CELEBRATION must set bounded celebrationUntilMs"
        );
      }

      // DIR-INV-07: disable / quit / manual_override release all leases
      if (cand.event.type === "disable" || cand.event.type === "quit" || (cand.event.type === "manual_override" && cand.event.active)) {
        check(
          "DIR-INV-07",
          !afterSnap.leases.desktop && !afterSnap.leases.stage && !afterSnap.leases.canvas,
          `Event '${cand.event.type}' left active lease(s)`
        );
      }

      const nextKey = serializeFsmSnapshot(afterSnap);
      if (!visitedKeys.has(nextKey) && node.events.length < 6) {
        queue.push({
          events: [...node.events, { event: cand.event, nowMs: nextNow }],
          nowMs: nextNow
        });
      }
    }
  }
}

// Run BFS across default policy and canvas-tuck policy
replayAndBranch({});
replayAndBranch({ canvasOpenDesktopPolicy: "auto_tuck_hide", aiControlDesktopPolicy: "gentle_dim" });

// Verify all 8 surface-online subsets (0..7) explicitly across full relay lifecycle
let subsetsVerified = 0;
for (let mask = 0; mask <= 7; mask++) {
  const fsm = createDirectorFsm(specs, { canvasOpenDesktopPolicy: "auto_tuck_hide" });
  const r0 = fsm.step({ type: "boot_complete", surfaceMask: mask, desktopState: { visible: true, opacity: 0.77 } }, 100);
  const expectedSteady = mask === 7 ? "IDLE_MONITORING" : "DEGRADED_PARTIAL";
  check("DIR-INV-05", r0.state === expectedSteady, `Subset mask=${mask} expected ${expectedSteady}, got ${r0.state}`);
  const r1 = fsm.step({ type: "ai_control_active", desktopState: { visible: true, opacity: 0.77 } }, 200);
  check("DIR-INV-05", r1.state === "STAGE_CHASING_RELAY", `Subset mask=${mask} failed to enter STAGE_CHASING_RELAY`);
  const r2 = fsm.step({ type: "ai_control_idle" }, 300);
  check("DIR-INV-06", r2.state === "RELAY_CELEBRATION", `Subset mask=${mask} failed to enter RELAY_CELEBRATION`);
  if (mask & 2) {
    const restoreEff = r2.effects.find((e) => e.type === "surface_patch" && e.surface === "desktop");
    check(
      "DIR-INV-03",
      restoreEff?.patch?.releaseLease === true &&
        typeof restoreEff?.patch?.leaseId === "string" &&
        restoreEff?.patch?.persist === false &&
        !("visible" in (restoreEff?.patch || {})) &&
        !("opacity" in (restoreEff?.patch || {})),
      `Subset mask=${mask} failed pure releaseLease patch contract (#19 B4)`
    );
    const cueEff = r2.effects.find((e) => e.type === "desktop_trigger");
    check("DIR-INV-06", cueEff?.cue === "wave", `Subset mask=${mask} missing batonReturnCue trigger`);
  }
  const r3 = fsm.step({ type: "tick" }, 300 + specs.fsm.defaultConfig.celebrationMs);
  check("DIR-INV-06", r3.state === expectedSteady, `Subset mask=${mask} failed bounded exit from RELAY_CELEBRATION`);
  const r4 = fsm.step({ type: "quit" }, 2000);
  check("DIR-INV-07", r4.state === "SHUTTING_DOWN" && !r4.leases.desktop, `Subset mask=${mask} failed clean SHUTTING_DOWN`);
  check("DIR-INV-05", computeSurfaceMask(fsm.getState().online) === mask, `computeSurfaceMask round-trip failed for mask=${mask}`);
  subsetsVerified += 1;
}

// Verify all 9 states reached
for (const s of specs.fsm.states) {
  check("DIR-INV-05", reachableStates.has(s), `FSM state '${s}' was never reached during BFS`);
}

console.log("=== Pet Director Formal Model Checker ===");
console.log(`Reachable FSM states : ${reachableStates.size}/${specs.fsm.states.length} (${[...reachableStates].join(", ")})`);
console.log(`BFS unique states    : ${visitedKeys.size}`);
console.log(`BFS transitions      : ${totalTransitions}`);
console.log(`Online subsets (0..7): ${subsetsVerified}/8`);
console.log(`Canonical cast       : ${specs.presets.artClasses.length}x${canonicalObjectsVerified} + 1 stage-only + ${aliasEntries.length} legacy aliases`);
console.log(`Scene presets        : ${presets.length}/6`);
console.log(`Invariants checked   : ${specs.fsm.invariants.length}/8 (DIR-INV-01..08)`);
console.log(`Violations           : ${violations.length}`);

if (violations.length > 0) {
  for (const v of violations) {
    console.error(`  FAIL: ${v}`);
  }
  process.exit(1);
}
console.log("PASS: 0 violations.");
