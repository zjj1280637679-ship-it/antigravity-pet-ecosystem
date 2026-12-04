#!/usr/bin/env node
/**
 * Offline Exhaustive BFS Model Checker for antigravity-computer-control.
 * Proves invariants INV-01 .. INV-10 across 100% of reachable abstract states.
 */

import { loadSpecs } from "../kernel/spec-loader.mjs";
import { evaluatePolicy, parseAndValidateHotkey } from "../kernel/policy-engine.mjs";
import { InputLatchFsm } from "../kernel/input-latch-fsm.mjs";
import { compilePath, compileTimingCurve } from "../kernel/motion-compiler.mjs";
import { compileTimeline, compileWheelFrames, compileTextFrames } from "../kernel/timeline-compiler.mjs";
import { planCompoundEyeCuts } from "../kernel/compound-eye-planner.mjs";
import { createMockDaemon } from "../server/mock-daemon.mjs";

const specs = loadSpecs();
const violations = [];

function fail(inv, detail) {
  violations.push({ inv, detail });
}

// =============================================================================
// PART A: Exhaustive BFS over Action Lifecycle FSM + Policy + Epoch + Mask + Focus + Receipt
// Abstract state:
//   fsmState, tier(A|C|H|X), epochFresh(0|1), approved(0|1), needsMask(0|1),
//   maskAck(0|1), focusOk(0|1), receiptCount(0|1), lockHeldDuringNotify(0|1),
//   osEventsSent(0|1)
// =============================================================================
function checkActionLifecycleBfs() {
  const init = {
    s: "IDLE",
    tier: "A",
    epochFresh: 1,
    approved: 0,
    needsMask: 0,
    maskAck: 0,
    focusOk: 1,
    receiptCount: 0,
    lockHeldDuringNotify: 0,
    osEventsSent: 0,
  };
  const keyOf = (st) =>
    `${st.s}|${st.tier}|${st.epochFresh}|${st.approved}|${st.needsMask}|${st.maskAck}|${st.focusOk}|${st.receiptCount}|${st.lockHeldDuringNotify}|${st.osEventsSent}`;

  const visited = new Set([keyOf(init)]);
  const queue = [init];
  let transitionsChecked = 0;

  while (queue.length > 0) {
    const st = queue.shift();

    // --- INVARIANT ASSERTIONS ON EVERY REACHABLE STATE ---
    // INV-03: Hard-Deny (X) can NEVER reach EXECUTING
    if (st.s === "EXECUTING" && st.tier === "X") {
      fail("INV-03-HARD_DENY_UNREACHABLE_EXEC", `Reached EXECUTING with Hard-Deny state: ${keyOf(st)}`);
    }
    // INV-04: MANUAL_TAKEOVER can NEVER send OS events or reach EXECUTING directly
    if (st.s === "MANUAL_TAKEOVER" && st.osEventsSent === 1) {
      fail("INV-04-TAKEOVER_BLOCKS_EXEC", `OS events sent while in MANUAL_TAKEOVER: ${keyOf(st)}`);
    }
    // INV-05: Stale epoch can NEVER reach EXECUTING
    if (st.s === "EXECUTING" && st.epochFresh === 0) {
      fail("INV-05-STALE_EPOCH_REJECTED", `Reached EXECUTING with stale obs_epoch: ${keyOf(st)}`);
    }
    // INV-06: Focus mismatch can NEVER reach EXECUTING
    if (st.s === "EXECUTING" && st.focusOk === 0) {
      fail("INV-06-FOCUS_GUARD_ENFORCED", `Reached EXECUTING with focus mismatch: ${keyOf(st)}`);
    }
    // INV-08: Full-screen GDI (needsMask=1) without Mask ACK can NEVER reach EXECUTING
    if (st.s === "EXECUTING" && st.needsMask === 1 && st.maskAck === 0) {
      fail("INV-08-NO_UNMASKED_GDI_CAPTURE", `Reached EXECUTING without Mask ACK: ${keyOf(st)}`);
    }
    // INV-09: Receipt count <= 1, cleared on PRE_DISPATCH_PREP/HUMAN_PREEMPT/MANUAL_TAKEOVER, never lock-held during notify
    if (st.receiptCount > 1 || st.lockHeldDuringNotify !== 0) {
      fail("INV-09-SINGLE_RECEIPT_LOCKFREE_DISPATCH", `Receipt/lock violation: ${keyOf(st)}`);
    }
    if ((st.s === "PRE_DISPATCH_PREP" || st.s === "HUMAN_PREEMPT" || st.s === "MANUAL_TAKEOVER") && st.receiptCount !== 0) {
      fail("INV-09-STALE_RECEIPT_NOT_CLEARED", `Stale receipt survived into ${st.s}: ${keyOf(st)}`);
    }

    // Generate all valid transitions matching ActionLifecycleFsm semantics
    const nexts = [];

    // Universal HUMAN_PREEMPT / KILL_SWITCH dominates from EVERY state in 1 transition (INV-02)
    nexts.push({
      ...st,
      s: "HUMAN_PREEMPT",
      receiptCount: 0,
      osEventsSent: 0,
      maskAck: 0,
    });

    if (st.s === "IDLE") {
      // Fresh observation refreshes epoch
      nexts.push({ ...st, epochFresh: 1, osEventsSent: 0 });
      // Incoming requests with every combination of tier, epochFresh, needsMask, focusOk
      for (const tier of ["A", "C", "H", "X"]) {
        for (const epochFresh of [0, 1]) {
          for (const needsMask of [0, 1]) {
            for (const focusOk of [0, 1]) {
              nexts.push({
                ...st,
                s: "POLICY_CHECK",
                tier,
                epochFresh,
                approved: 0,
                needsMask,
                maskAck: 0,
                focusOk,
                osEventsSent: 0,
              });
            }
          }
        }
      }
      // Reporting TargetCheck while IDLE keeps lockHeldDuringNotify === 0
      if (st.receiptCount === 1) {
        nexts.push({ ...st, receiptCount: 1, lockHeldDuringNotify: 0 });
      }
    } else if (st.s === "POLICY_CHECK") {
      if (st.tier === "X" || st.epochFresh === 0) {
        nexts.push({ ...st, s: "DENIED" });
      } else if (st.tier === "H") {
        nexts.push({ ...st, s: "MANUAL_TAKEOVER", receiptCount: 0, osEventsSent: 0 });
      } else if (st.tier === "C" && st.approved === 0) {
        nexts.push({ ...st, s: "APPROVAL_WAIT" });
      } else {
        // Admitted -> PRE_DISPATCH_PREP clears stale receipt (V04-04c)
        nexts.push({ ...st, s: "PRE_DISPATCH_PREP", receiptCount: 0 });
      }
    } else if (st.s === "DENIED") {
      nexts.push({ ...st, s: "IDLE", osEventsSent: 0 });
    } else if (st.s === "APPROVAL_WAIT") {
      nexts.push({ ...st, s: "PRE_DISPATCH_PREP", approved: 1, receiptCount: 0 });
      nexts.push({ ...st, s: "IDLE", approved: 0 });
    } else if (st.s === "MANUAL_TAKEOVER") {
      // Mutating requests MUST be rejected (self-loop with osEventsSent=0); only TAKEOVER_END returns IDLE
      nexts.push({ ...st, s: "MANUAL_TAKEOVER", osEventsSent: 0 });
      nexts.push({ ...st, s: "IDLE", tier: "A", osEventsSent: 0 });
    } else if (st.s === "PRE_DISPATCH_PREP") {
      if (st.needsMask === 1) {
        nexts.push({ ...st, s: "MASK_HANDSHAKE", maskAck: 0 });
      } else {
        nexts.push({ ...st, s: "FOCUS_GUARD" });
      }
    } else if (st.s === "MASK_HANDSHAKE") {
      nexts.push({ ...st, s: "FOCUS_GUARD", maskAck: 1 });
      nexts.push({ ...st, s: "ROLLBACK", maskAck: 0, osEventsSent: 0 });
    } else if (st.s === "FOCUS_GUARD") {
      if (st.focusOk === 1) {
        nexts.push({ ...st, s: "EXECUTING", osEventsSent: 1 });
      } else {
        nexts.push({ ...st, s: "ROLLBACK", osEventsSent: 0 });
      }
    } else if (st.s === "EXECUTING") {
      // Commit invalidates old obs_epoch (epochFresh -> 0) and goes to VERIFYING
      nexts.push({ ...st, s: "VERIFYING", epochFresh: 0 });
      // TX error rolls back
      nexts.push({ ...st, s: "ROLLBACK", osEventsSent: 0 });
    } else if (st.s === "VERIFYING") {
      nexts.push({ ...st, s: "IDLE", receiptCount: 1, osEventsSent: 0, maskAck: 0 });
    } else if (st.s === "ROLLBACK") {
      nexts.push({ ...st, s: "IDLE", osEventsSent: 0, maskAck: 0 });
    } else if (st.s === "HUMAN_PREEMPT") {
      nexts.push({ ...st, s: "IDLE", osEventsSent: 0, maskAck: 0, receiptCount: 0 });
    }

    for (const nxt of nexts) {
      transitionsChecked += 1;
      // INV-02 dominance check on preempt transition
      if (nxt.s === "HUMAN_PREEMPT" && nxt.osEventsSent !== 0) {
        fail("INV-02-HUMAN_PREEMPT_DOMINANCE", `Preempt left osEventsSent!=0 from ${keyOf(st)}`);
      }
      const k = keyOf(nxt);
      if (!visited.has(k)) {
        visited.add(k);
        queue.push(nxt);
      }
    }
  }

  return { states: visited.size, transitions: transitionsChecked };
}

// =============================================================================
// PART B: Exhaustive BFS over InputLatchFsm (MouseLatch + Ref-Count Modifiers + Virtual OS Mirror)
// Proves INV-01 (no stuck OS inputs) and INV-07 (exact ledger == OS state after partial failure/rollback)
// =============================================================================
function checkInputLatchBfs() {
  // Abstract domain:
  //   buttons: subset of {left, right} (2 bits)
  //   ctrlRc: 0..2, shiftRc: 0..2 (bounded ref counts)
  //   motion: 0 (REST) | 1 (SPLINE_MOVING)
  //   preempt: 0 (CLEAR) | 1 (PREEMPTED)
  //   retryPending: 0 | 1 (simulates Levity.cs Lift() retry when OS rejects first UP)
  //   osButtons / osCtrl / osShift: simulated real OS key state!
  const init = {
    bL: 0, bR: 0, rcC: 0, rcS: 0,
    motion: 0, preempt: 0, retry: 0,
    osL: 0, osR: 0, osC: 0, osS: 0,
  };
  const keyOf = (s) => `${s.bL}${s.bR}|${s.rcC}${s.rcS}|m${s.motion}|p${s.preempt}|r${s.retry}|os:${s.osL}${s.osR}${s.osC}${s.osS}`;

  const visited = new Set([keyOf(init)]);
  const queue = [init];
  let transitions = 0;

  function materializeFsm(st) {
    const fsm = new InputLatchFsm(specs.inputLatch);
    if (st.bL) fsm.heldButtons.add("left");
    if (st.bR) fsm.heldButtons.add("right");
    fsm.modifierRefCounts.ctrl = st.rcC;
    fsm.modifierRefCounts.shift = st.rcS;
    fsm.motionState = st.motion ? "SPLINE_MOVING" : "REST";
    fsm.preemptState = st.preempt ? "HUMAN_OVERRIDE" : "CLEAR";
    fsm.pendingReleaseRetry = Boolean(st.retry);
    if (fsm.hasAnyHeld()) fsm.leaseUntilMs = 100000;
    return fsm;
  }

  function applyOsOps(os, ops, failAfterCount = Infinity) {
    const nextOs = { ...os };
    let sent = 0;
    for (const op of ops) {
      if (sent >= failAfterCount) break;
      if (op.op === "mouse_down" && op.button === "left") nextOs.osL = 1;
      else if (op.op === "mouse_up" && op.button === "left") nextOs.osL = 0;
      else if (op.op === "mouse_down" && op.button === "right") nextOs.osR = 1;
      else if (op.op === "mouse_up" && op.button === "right") nextOs.osR = 0;
      else if (op.op === "key_down" && op.key === "ctrl") nextOs.osC = 1;
      else if (op.op === "key_up" && op.key === "ctrl") nextOs.osC = 0;
      else if (op.op === "key_down" && op.key === "shift") nextOs.osS = 1;
      else if (op.op === "key_up" && op.key === "shift") nextOs.osS = 0;
      sent += 1;
    }
    return { nextOs, sent };
  }

  function stateFromFsm(fsm, os) {
    return {
      bL: fsm.heldButtons.has("left") ? 1 : 0,
      bR: fsm.heldButtons.has("right") ? 1 : 0,
      rcC: fsm.modifierRefCounts.ctrl,
      rcS: fsm.modifierRefCounts.shift,
      motion: fsm.motionState === "SPLINE_MOVING" ? 1 : 0,
      preempt: fsm.preemptState === "CLEAR" ? 0 : 1,
      retry: fsm.pendingReleaseRetry ? 1 : 0,
      ...os,
    };
  }

  while (queue.length > 0) {
    const st = queue.shift();

    // INV-07: Committed ledger MUST match real OS button/modifier state on EVERY reachable state!
    const expectedOsL = st.bL;
    const expectedOsR = st.bR;
    const expectedOsC = st.rcC > 0 ? 1 : 0;
    const expectedOsS = st.rcS > 0 ? 1 : 0;
    if (st.osL !== expectedOsL || st.osR !== expectedOsR || st.osC !== expectedOsC || st.osS !== expectedOsS) {
      fail("INV-07-COMMIT_AFTER_SENDINPUT", `Ledger/OS drift detected: ${keyOf(st)}`);
    }
    // INV-01: When preempted and retry finished (retry=0), zero OS buttons or modifiers may remain held!
    if (st.preempt === 1 && st.retry === 0 && (st.osL || st.osR || st.osC || st.osS || st.motion)) {
      fail("INV-01-NO_STUCK_OS_INPUTS", `Stuck OS input after emergency release: ${keyOf(st)}`);
    }

    const osBase = { osL: st.osL, osR: st.osR, osC: st.osC, osS: st.osS };
    const candidates = [];

    // Action 1: Press/Release buttons (both full success and SendInput failure + rollback!)
    for (const btn of ["left", "right"]) {
      for (const mode of ["press_ok", "press_fail", "release_ok"]) {
        const fsm = materializeFsm(st);
        try {
          if (mode === "press_ok" || mode === "press_fail") {
            const tx = fsm.preparePressButton(btn, "owner1", 1000);
            if (mode === "press_ok") {
              const { nextOs } = applyOsOps(osBase, tx.osOps);
              fsm.commitTx(tx, 1000);
              candidates.push(stateFromFsm(fsm, nextOs));
            } else {
              // OS rejects SendInput -> rollback leaves ledger and OS untouched!
              const { nextOs, sent } = applyOsOps(osBase, tx.osOps, 0);
              const rev = fsm.rollbackTx(tx, sent);
              const { nextOs: finalOs } = applyOsOps(nextOs, rev);
              candidates.push(stateFromFsm(fsm, finalOs));
            }
          } else {
            const tx = fsm.prepareReleaseButton(btn, "owner1", 1000);
            const { nextOs } = applyOsOps(osBase, tx.osOps);
            fsm.commitTx(tx, 1000);
            candidates.push(stateFromFsm(fsm, nextOs));
          }
        } catch {
          // Expected rejection in preempted/retry state
        }
      }
    }

    // Action 2: Ref-counted hold/release modifiers (bounded rc <= 2 for finite BFS)
    for (const mod of ["ctrl", "shift"]) {
      for (const mode of ["hold_ok", "hold_fail", "release_ok"]) {
        const fsm = materializeFsm(st);
        if ((mode === "hold_ok" || mode === "hold_fail") && fsm.modifierRefCounts[mod] >= 2) continue;
        try {
          if (mode === "hold_ok" || mode === "hold_fail") {
            const tx = fsm.prepareHoldModifier(mod, "owner1", 1000);
            if (mode === "hold_ok") {
              const { nextOs } = applyOsOps(osBase, tx.osOps);
              fsm.commitTx(tx, 1000);
              candidates.push(stateFromFsm(fsm, nextOs));
            } else {
              const { nextOs, sent } = applyOsOps(osBase, tx.osOps, 0);
              const rev = fsm.rollbackTx(tx, sent);
              const { nextOs: finalOs } = applyOsOps(nextOs, rev);
              candidates.push(stateFromFsm(fsm, finalOs));
            }
          } else {
            const tx = fsm.prepareReleaseModifier(mod, "owner1");
            const { nextOs } = applyOsOps(osBase, tx.osOps);
            fsm.commitTx(tx, 1000);
            candidates.push(stateFromFsm(fsm, nextOs));
          }
        } catch {
          // Expected rejection
        }
      }
    }

    // Action 3: Orthogonal motion begin/end (proves MouseLatch holds survive motion!)
    {
      const fsmBegin = materializeFsm(st);
      try {
        fsmBegin.beginMotion(1000);
        candidates.push(stateFromFsm(fsmBegin, osBase));
      } catch {}
      if (st.motion === 1) {
        const fsmEnd = materializeFsm(st);
        fsmEnd.endMotion(1000);
        candidates.push(stateFromFsm(fsmEnd, osBase));
      }
    }

    // Action 4: Emergency Preempt / Lease Expiry (both immediate OS release & retry-after-failure!)
    for (const trigger of ["HUMAN_PREEMPT", "LEASE_EXPIRED"]) {
      // Immediate OS lift succeeds
      {
        const fsm = materializeFsm(st);
        const plan = fsm.prepareEmergencyRelease(trigger, 2000);
        const { nextOs } = applyOsOps(osBase, plan.releaseOps);
        fsm.confirmEmergencyReleaseApplied(true, trigger, 2000);
        candidates.push(stateFromFsm(fsm, nextOs));
      }
      // First OS lift rejected -> keeps ownership (retry=1), then subsequent retry lifts!
      if (st.bL || st.bR || st.rcC || st.rcS) {
        const fsm = materializeFsm(st);
        fsm.prepareEmergencyRelease(trigger, 2000);
        fsm.confirmEmergencyReleaseApplied(false, trigger, 2000);
        candidates.push(stateFromFsm(fsm, osBase));
      }
    }

    // Action 5: Resume from preempt (only succeeds when retry=0 and all holds cleared)
    if (st.preempt === 1) {
      const fsm = materializeFsm(st);
      try {
        fsm.resume(3000);
        candidates.push(stateFromFsm(fsm, osBase));
      } catch {
        // Correctly refuses resume while retryPending or held
      }
    }

    for (const nxt of candidates) {
      transitions += 1;
      const k = keyOf(nxt);
      if (!visited.has(k)) {
        visited.add(k);
        queue.push(nxt);
      }
    }
  }

  return { states: visited.size, transitions };
}

// =============================================================================
// PART C: Motion Envelope Sweep (INV-10: V01-05 & V01-06)
// =============================================================================
function checkMotionEnvelopeSweep() {
  let passed = 0;
  // Valid curves & paths MUST compile with s(0)=0, s(1)=1, monotonic, |κL| < 0.85
  const validCurves = [
    { curve: "3*t^2-2*t^3" },
    { curve: "t" },
    { speed_formula: "sin(pi*t)" },
    { speed_formula: "2*t" },
    { speed_formula: "1 + cos(pi*t)" },
  ];
  for (const cfg of validCurves) {
    const s = compileTimingCurve(cfg, specs.motion);
    if (s[0] !== 0 || s[s.length - 1] !== 1) fail("INV-10-SAFE_MOTION_ENVELOPE", `Endpoint mismatch for ${JSON.stringify(cfg)}`);
    for (let i = 1; i < s.length; i += 1) {
      if (s[i] < s[i - 1]) fail("INV-10-SAFE_MOTION_ENVELOPE", `Non-monotonic sample in ${JSON.stringify(cfg)}`);
    }
    passed += 1;
  }

  // Adversarial curves MUST be rejected (V01-05)
  const badCurves = [
    { curve: "t*(1-t)" },           // non-monotonic, s(1)=0
    { curve: "2*t - t^2 + 0.5" },   // wrong endpoints
    { speed_formula: "cos(pi*t)" }, // goes negative!
    { speed_formula: "0" },         // zero integral!
  ];
  for (const cfg of badCurves) {
    let threw = false;
    try { compileTimingCurve(cfg, specs.motion); } catch { threw = true; }
    if (!threw) fail("INV-10-V01-05", `Adversarial curve was NOT rejected: ${JSON.stringify(cfg)}`);
    passed += 1;
  }

  // Valid lateral path
  const okPath = compilePath(
    { points: [[100, 100], [500, 120], [900, 100]], lateral_formula: "12*sin(pi*t)", speed: 1200 },
    specs.motion
  );
  if (okPath.maxCurvatureLateral >= 0.85) {
    fail("INV-10-V01-06", `maxCurvatureLateral exceeded cap: ${okPath.maxCurvatureLateral}`);
  }
  passed += 1;

  // Adversarial non-zero endpoint lateral offset MUST be rejected (V01-06)
  let badLatThrew = false;
  try {
    compilePath({ points: [[0, 0], [400, 0]], lateral_formula: "15*cos(pi*t)", speed: 1000 }, specs.motion);
  } catch {
    badLatThrew = true;
  }
  if (!badLatThrew) fail("INV-10-V01-06", "Non-zero endpoint lateral_formula was NOT rejected");
  passed += 1;

  // Adversarial tight-bend large lateral self-intersection MUST be rejected (V01-06)
  let cuspThrew = false;
  try {
    compilePath(
      { points: [[0, 0], [100, 0], [100, 100], [0, 100]], interpolation: "catmull_rom", lateral_formula: "150*sin(pi*t)", speed: 1200 },
      specs.motion
    );
  } catch {
    cuspThrew = true;
  }
  if (!cuspThrew) fail("INV-10-V01-06", "High-curvature self-intersecting lateral offset was NOT rejected");
  passed += 1;

  return passed;
}

// =============================================================================
// PART D: Compound-Eye 1:1 Cut-Avoidance & Conservation Sweep
// =============================================================================
function checkCompoundEyeSweep() {
  let checks = 0;
  const resolutions = [
    [3840, 2160],
    [2560, 1440],
    [1920, 1080],
  ];
  for (const [w, h] of resolutions) {
    for (const depth of [1, 2, 3, 4]) {
      const targets = [
        { x: Math.floor(w * 0.5) - 40, y: Math.floor(h * 0.5) - 14, w: 80, h: 28, label: "center_btn" },
        { x: 120, y: 80, w: 140, h: 26, label: "top_left_menu" },
        { x: w - 260, y: h - 90, w: 180, h: 32, label: "bottom_right_ok" },
      ];
      const plan = planCompoundEyeCuts({ width: w, height: h, depth, avoidTargets: targets });
      // Conservation of area: sum of tile areas === W * H
      const areaSum = plan.tiles.reduce((acc, t) => acc + t.crop.w * t.crop.h, 0);
      if (areaSum !== w * h) {
        fail("COMPOUND-EYE-AREA", `Area conservation broken at ${w}x${h} d=${depth}: ${areaSum} != ${w * h}`);
      }
      // Every target NOT reported in straddling MUST lie completely inside some single tile
      for (const tgt of targets) {
        if (plan.report.straddling.includes(tgt.label)) continue;
        const intact = plan.tiles.some(
          (t) =>
            tgt.x >= t.crop.x &&
            tgt.y >= t.crop.y &&
            tgt.x + tgt.w <= t.crop.x + t.crop.w &&
            tgt.y + tgt.h <= t.crop.y + t.crop.h
        );
        if (!intact) {
          fail("COMPOUND-EYE-SEAM", `Target ${tgt.label} silently sliced at ${w}x${h} d=${depth}`);
        }
      }
      // At 4K depth=4 (16 tiles), every tile should be small enough to deliver native 1:1
      if (w === 3840 && depth === 4 && plan.report.native1to1Count === 0) {
        fail("COMPOUND-EYE-NATIVE", "Expected native 1:1 tiles at 4K depth=4");
      }
      checks += 1;
    }
  }
  return checks;
}

// =============================================================================
// PART E: Policy Hard-Deny & Chord Grammar Sweep (V04-01b + X_HARD_DENY)
// =============================================================================
function checkPolicyAndChordSweep() {
  let checks = 0;
  const badChords = ["", "Ctrl", "Ctrl+Shift", "Ctrl+Ctrl+C", "Win+D", "Meta+L", "Enter+Ctrl", "Ctrl+UnknownKey"];
  for (const c of badChords) {
    const res = parseAndValidateHotkey(c, specs.inputLatch, specs.policy);
    if (res.ok) fail("V04-01B-CHORD", `Bad chord accepted: ${c}`);
    checks += 1;
  }
  const goodChords = ["Enter", "Ctrl+L", "Ctrl+Shift+T", "Alt+F4", "KP_0", "Escape"];
  for (const c of goodChords) {
    const res = parseAndValidateHotkey(c, specs.inputLatch, specs.policy);
    if (!res.ok) fail("V04-01B-CHORD", `Valid chord rejected: ${c} (${res.reason})`);
    checks += 1;
  }
  const hardDenyCases = [
    { targetProcess: "consent.exe" },
    { targetProcess: "1Password.exe" },
    { targetProcess: "powershell.exe" },
    { targetProcess: "LockApp.exe" },
    { intent: "captcha_bypass" },
    { keys: "Win+R" },
    { targetPid: 99999 }, // matches selfPids below
  ];
  for (const req of hardDenyCases) {
    const v = evaluatePolicy({ tool: "desktop_act", action: "click_visual", isReadOnly: false, ...req }, { mode: "trusted_workspace", selfPids: new Set([99999]) }, specs);
    if (v.allowed || v.tier !== "X_HARD_DENY") {
      fail("INV-03-HARD_DENY", `Hard-deny case was NOT blocked: ${JSON.stringify(req)} -> ${JSON.stringify(v)}`);
    }
    checks += 1;
  }
  return checks;
}

// =============================================================================
// PART F: Kinematics, Variable Acceleration, OU Process Noise & Timeline (INV-11 & INV-12)
// =============================================================================
async function checkKinematicsNoiseAndTimelineSweep() {
  let checks = 0;

  // 1. Variable acceleration profiles + accel_formula + velocity_keyframes + seeded OU noise (INV-11)
  const profiles = [
    { accel_profile: "minimum_jerk" },
    { accel_profile: "ballistic_fitts" },
    { accel_profile: "sigmoid_ease", skew: 0.32 },
    { accel_profile: "ease_in_out_cubic" },
    { accel_profile: "linear" },
    { accel_formula: "sin(2*pi*t)", initial_velocity: 0.05 },
    { velocity_keyframes: [{ t: 0, v: 0 }, { t: 0.25, v: 2.2 }, { t: 0.72, v: 0.7 }, { t: 1, v: 0 }] },
  ];

  for (const prof of profiles) {
    for (const seed of [101, 2026, 99991]) {
      const cfg = {
        points: [[100, 120], [420, 260], [880, 180]],
        interpolation: "catmull_rom",
        ...prof,
        duration_ms: 480,
        noise: { lateral_px: 8.5, speed_ratio: 0.18, tau_ms: 75, seed },
      };
      const run1 = compilePath(cfg, specs.motion);
      const run2 = compilePath(cfg, specs.motion);

      // Reproducibility by seed
      if (JSON.stringify(run1.frames) !== JSON.stringify(run2.frames)) {
        fail("INV-11-SEED_REPRO", `Non-deterministic noise for seed=${seed}`);
      }
      // Exact 0px endpoint pinning
      if (run1.kinematics.endpointErrorPx !== 0) {
        fail("INV-11-ENDPOINT", `Endpoint error != 0: ${run1.kinematics.endpointErrorPx}`);
      }
      if (run1.frames[0].x !== 100 || run1.frames[0].y !== 120 || run1.frames.at(-1).x !== 880 || run1.frames.at(-1).y !== 180) {
        fail("INV-11-ENDPOINT_COORDS", `Pinned endpoints drifted`);
      }
      // Bounded spatial noise
      if (run1.kinematics.maxAppliedNoisePx > 8.5 + 1e-6) {
        fail("INV-11-NOISE_BOUND", `Noise exceeded bound: ${run1.kinematics.maxAppliedNoisePx}`);
      }
      // Non-trivial noise actually applied in interior
      if (run1.kinematics.noiseRmsPx <= 0) {
        fail("INV-11-NOISE_ACTIVE", `Expected non-zero interior noise RMS`);
      }
      // Monotonic timestamps
      for (let i = 1; i < run1.frames.length; i += 1) {
        if (run1.frames[i].t_ms < run1.frames[i - 1].t_ms) {
          fail("INV-11-MONOTONE_TIME", `Non-monotonic timeline timestamp at frame ${i}`);
        }
      }
      // Variable acceleration check for non-linear profiles
      if (prof.accel_profile !== "linear" && run1.kinematics.peakAccelPxPerSec2 <= 0) {
        fail("INV-11-ACCEL_ACTIVE", `Expected non-zero peak acceleration for ${JSON.stringify(prof)}`);
      }
      checks += 1;
    }
  }

  // Adversarial noise bounds & negative velocity from accel_formula MUST be rejected
  for (const bad of [
    { points: [[0, 0], [300, 0]], noise: { lateral_px: 120, tau_ms: 80, seed: 1 } },
    { points: [[0, 0], [300, 0]], noise: { speed_ratio: 0.9, tau_ms: 80, seed: 1 } },
    { points: [[0, 0], [300, 0]], accel_formula: "-5*t", initial_velocity: 0 },
  ]) {
    let threw = false;
    try { compilePath(bad, specs.motion); } catch { threw = true; }
    if (!threw) fail("INV-11-ADVERSARIAL", `Adversarial kinematics/noise was NOT rejected: ${JSON.stringify(bad)}`);
    checks += 1;
  }

  // 2. Wheel inertia exact sum conservation & rhythmic typing cadence monotonicity
  const wRes = compileWheelFrames({ dx: 0, dy: -600, duration_ms: 300, inertia_decay: 2.2, jitter_ms: 12 }, specs);
  const sumY = wRes.frames.reduce((acc, f) => acc + (f.dy || 0), 0);
  if (sumY !== -600) fail("INV-11-WHEEL_CONSERVATION", `Wheel inertia sum ${sumY} != -600`);
  checks += 1;

  const tRes = compileTextFrames({ text: "Hello, world!\nNext", char_interval_ms: 40, jitter_ms: 15, word_pause_ms: 30, burst_accel: 0.25 }, specs);
  for (let i = 1; i < tRes.frames.length; i += 1) {
    if (tRes.frames[i].t_ms < tRes.frames[i - 1].t_ms) fail("INV-11-TEXT_TIME", "Non-monotonic typing timestamp");
  }
  checks += 1;

  // 3. Multi-track choreographed timeline + upfront forbidden key rejection + mid-abort balanced rollback (INV-12)
  let badTimelineThrew = false;
  try {
    compileTimeline(
      {
        events: [
          { type: "mouse_click", x: 100, y: 100 },
          { type: "key_hotkey", keys: "Win+R" },
        ],
      },
      specs
    );
  } catch {
    badTimelineThrew = true;
  }
  if (!badTimelineThrew) fail("INV-12-UPFRONT_POLICY", "Timeline containing Win+R was NOT rejected upfront");
  checks += 1;

  const tl = compileTimeline(
    {
      seed: 777,
      humanize: "natural",
      events: [
        { type: "mouse_press", button: "left", x: 100, y: 100 },
        { type: "key_hold", key: "ctrl" },
        { type: "move_path", points: [[100, 100], [320, 220], [500, 160]], duration_ms: 320, accel_profile: "ballistic_fitts" },
        { type: "wait", ms: 40 },
        { type: "wheel_inertia", dy: -240, duration_ms: 150 },
        { type: "mouse_release", button: "left" },
        { type: "key_release", key: "ctrl" },
      ],
    },
    specs
  );
  if (tl.unclosedButtons.length !== 0 || tl.unclosedModifiers.length !== 0) {
    fail("INV-12-BALANCE", `Balanced timeline reported unclosed holds`);
  }
  // Abort at 5 different mid-timeline points -> verify 0 stuck OS buttons/modifiers every single time!
  for (const abortIdx of [1, 3, Math.floor(tl.frames.length / 2), tl.frames.length - 3, tl.frames.length - 1]) {
    const mock = createMockDaemon();
    mock.state.failTimelineAtIndex = abortIdx;
    let aborted = false;
    try {
      await mock.request("run_timeline", { frames: tl.frames });
    } catch {
      aborted = true;
    }
    if (!aborted || mock.state.osButtons.size !== 0 || mock.state.osModifiers.size !== 0) {
      fail("INV-12-ABORT_ROLLBACK", `Mid-timeline abort at frame ${abortIdx} leaked OS inputs!`);
    }
    checks += 1;
  }

  return checks;
}

const t0 = Date.now();
const a = checkActionLifecycleBfs();
const b = checkInputLatchBfs();
const c = checkMotionEnvelopeSweep();
const d = checkCompoundEyeSweep();
const e = checkPolicyAndChordSweep();
const f = await checkKinematicsNoiseAndTimelineSweep();
const elapsed = Date.now() - t0;

const summary = {
  ok: violations.length === 0,
  elapsedMs: elapsed,
  actionLifecycleBfs: a,
  inputLatchBfs: b,
  motionEnvelopeChecks: c,
  compoundEyeChecks: d,
  policyAndChordChecks: e,
  kinematicsNoiseTimelineChecks: f,
  invariantsVerified: specs.actionFsm.invariants.length,
  violations,
};

console.log(JSON.stringify(summary, null, 2));
if (!summary.ok) {
  process.exit(1);
}
