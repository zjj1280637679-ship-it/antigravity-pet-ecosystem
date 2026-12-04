#!/usr/bin/env node
/**
 * Zero-Side-Effect Virtual Desktop Simulator & Fault-Injection Harness.
 * Exports createMockDaemon() for --dry-run MCP server and tests, and runs
 * 12 adversarial fault-injection scenarios when executed directly.
 */

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadSpecs } from "../kernel/spec-loader.mjs";
import { ActionLifecycleFsm } from "../kernel/action-fsm.mjs";
import { createMockDaemon } from "../server/mock-daemon.mjs";

export { createMockDaemon };

async function runFaultInjectionSuite() {
  const specs = loadSpecs();
  const mock = createMockDaemon();
  const fsm = new ActionLifecycleFsm(specs, { selfPids: [99999] });
  const results = [];

  const runCase = async (name, fn) => {
    await fn();
    results.push({ name, ok: true });
  };

  // 1. Hard-Deny blocks password manager
  await runCase("01_hard_deny_password_manager", async () => {
    const ep = fsm.issueObservationEpoch({ windowId: "hwnd:3003", hwnd: 3003 });
    const adm = fsm.admitRequest({ tool: "desktop_act", action: "click_visual", windowId: "hwnd:3003", obsEpoch: ep.epoch, targetProcess: "1Password.exe", isReadOnly: false });
    assert.equal(adm.admitted, false);
    assert.equal(adm.tier, "X_HARD_DENY");
    assert.equal(fsm.state, "IDLE");
  });

  // 2. Tier 2 Browser Delegation triggers for Chrome unless fallback flag set
  await runCase("02_tier2_browser_delegation", async () => {
    const ep = fsm.issueObservationEpoch({ windowId: "hwnd:2002", hwnd: 2002 });
    const adm = fsm.admitRequest({ tool: "desktop_act", action: "click_visual", windowId: "hwnd:2002", obsEpoch: ep.epoch, targetProcess: "chrome.exe", isReadOnly: false });
    assert.equal(adm.admitted, false);
    assert.equal(adm.tier, "B_BROWSER_DELEGATE");
    assert.ok(adm.delegateTo.includes("antigravity-chrome-bridge"));
  });

  // 3. Stale obs_epoch rejected (INV-05)
  await runCase("03_stale_obs_epoch_rejected", async () => {
    const ep1 = fsm.issueObservationEpoch({ windowId: "hwnd:1001", hwnd: 1001 });
    fsm.issueObservationEpoch({ windowId: "hwnd:1001", hwnd: 1001 }); // supersedes ep1
    const adm = fsm.admitRequest({ tool: "desktop_act", action: "invoke", windowId: "hwnd:1001", obsEpoch: ep1.epoch, targetProcess: "notepad.exe", isReadOnly: false });
    assert.equal(adm.admitted, false);
    assert.equal(adm.code, "STALE_OBS_EPOCH");
  });

  // 4. Tier C Always Confirm single-use approval token flow
  await runCase("04_tier_c_approval_single_use", async () => {
    const ep = fsm.issueObservationEpoch({ windowId: "hwnd:1001", hwnd: 1001 });
    const req = { tool: "desktop_act", action: "invoke", windowId: "hwnd:1001", obsEpoch: ep.epoch, targetProcess: "notepad.exe", targetElementName: "Delete Permanently", isReadOnly: false };
    const first = fsm.admitRequest(req);
    assert.equal(first.admitted, false);
    assert.equal(first.approvalRequired, true);
    assert.equal(fsm.state, "APPROVAL_WAIT");
    fsm.grantApproval(first.approvalToken);
    assert.equal(fsm.state, "IDLE");
    const second = fsm.admitRequest({ ...req, approvalToken: first.approvalToken });
    assert.equal(second.admitted, true);
    // Complete transition back to IDLE
    fsm.transition("SKIP_MASK");
    fsm.transition("FOCUS_OK");
    fsm.transition("TX_COMMITTED");
    fsm.invalidateCurrentEpoch();
    fsm.attachReceipt({ action: "invoke", windowId: "hwnd:1001" });
    fsm.transition("RECEIPT_ATTACHED");
    // Replaying same token must fail!
    const epNext = fsm.issueObservationEpoch({ windowId: "hwnd:1001", hwnd: 1001 });
    const replay = fsm.admitRequest({ ...req, obsEpoch: epNext.epoch, approvalToken: first.approvalToken });
    assert.equal(replay.admitted, false);
    assert.equal(replay.approvalRequired, true);
    fsm.transition("REJECT_OR_EXPIRE");
  });

  // 5. Tier H Manual Takeover blocks all mutating input until takeover_end
  await runCase("05_tier_h_manual_takeover", async () => {
    const ep = fsm.issueObservationEpoch({ windowId: "hwnd:4004", hwnd: 4004 });
    const adm = fsm.admitRequest({ tool: "desktop_act", action: "click_visual", windowId: "hwnd:4004", obsEpoch: ep.epoch, targetProcess: "msedge.exe", targetTitle: "Checkout Payment - Store", allowBrowserFallback: true, isReadOnly: false });
    assert.equal(adm.admitted, false);
    assert.equal(adm.manualTakeoverRequired, true);
    assert.equal(fsm.state, "MANUAL_TAKEOVER");
    const blocked = fsm.admitRequest({ tool: "desktop_input", action: "pointer_move", isReadOnly: false });
    assert.equal(blocked.admitted, false);
    assert.equal(blocked.code, "MANUAL_TAKEOVER_ACTIVE");
    fsm.endManualTakeover();
    assert.equal(fsm.state, "IDLE");
  });

  // 6. Focus-Drift Guard rolls back cleanly with 0 OS injection (INV-06)
  await runCase("06_focus_drift_guard_rollback", async () => {
    const ep = fsm.issueObservationEpoch({ windowId: "hwnd:1001", hwnd: 1001 });
    const adm = fsm.admitRequest({ tool: "desktop_act", action: "invoke", windowId: "hwnd:1001", obsEpoch: ep.epoch, targetProcess: "notepad.exe", isReadOnly: false });
    assert.equal(adm.admitted, true);
    fsm.transition("SKIP_MASK"); // -> FOCUS_GUARD
    mock.state.foregroundHwnd = 2002; // simulated alt-tab!
    const fg = await mock.request("get_foreground");
    assert.notEqual(fg.hwnd, 1001);
    fsm.transition("FOCUS_MISMATCH");
    fsm.transition("ROLLBACK_DONE");
    assert.equal(fsm.state, "IDLE");
    mock.state.foregroundHwnd = 1001;
  });

  // 7. Mask-ACK Timeout aborts cleanly without dirty capture (V04-03b / INV-08)
  await runCase("07_mask_ack_timeout_aborts", async () => {
    const ep = fsm.issueObservationEpoch({ windowId: "hwnd:1001", hwnd: 1001 });
    const adm = fsm.admitRequest({ tool: "desktop_act", action: "click_visual", windowId: "hwnd:1001", obsEpoch: ep.epoch, targetProcess: "notepad.exe", isReadOnly: false });
    assert.equal(adm.admitted, true);
    fsm.transition("NEEDS_MASK");
    fsm.transition("MASK_TIMEOUT");
    fsm.transition("ROLLBACK_DONE");
    assert.equal(fsm.state, "IDLE");
  });

  // 8. Ref-counted modifiers + MouseLatch orthogonality across motion (V04-02b)
  await runCase("08_refcounted_modifiers_and_mouselatch", async () => {
    const tx1 = fsm.latch.preparePressButton("left", "o1");
    await mock.request("send_input_ops", { ops: tx1.osOps });
    fsm.latch.commitTx(tx1);
    const txM1 = fsm.latch.prepareHoldModifier("ctrl", "o1");
    assert.equal(txM1.osOps.length, 1); // 0 -> 1 sends OS key_down
    await mock.request("send_input_ops", { ops: txM1.osOps });
    fsm.latch.commitTx(txM1);
    const txM2 = fsm.latch.prepareHoldModifier("ctrl", "o1");
    assert.equal(txM2.osOps.length, 0); // 1 -> 2 does NOT resend OS key_down
    fsm.latch.commitTx(txM2);
    // Motion does NOT release button or modifier
    fsm.latch.beginMotion();
    fsm.latch.endMotion();
    assert.ok(fsm.latch.heldButtons.has("left"));
    assert.equal(fsm.latch.modifierRefCounts.ctrl, 2);
    // First release decrements 2 -> 1 (no OS key_up yet!)
    const txR1 = fsm.latch.prepareReleaseModifier("ctrl", "o1");
    assert.equal(txR1.osOps.length, 0);
    fsm.latch.commitTx(txR1);
    assert.ok(mock.state.osModifiers.has("ctrl"));
    // Second release decrements 1 -> 0 (emits OS key_up!)
    const txR2 = fsm.latch.prepareReleaseModifier("ctrl", "o1");
    assert.equal(txR2.osOps.length, 1);
    await mock.request("send_input_ops", { ops: txR2.osOps });
    fsm.latch.commitTx(txR2);
    assert.ok(!mock.state.osModifiers.has("ctrl"));
  });

  // 9. Commit-After-SendInput rollback when Windows rejects input (V04-02c)
  await runCase("09_commit_after_sendinput_rollback", async () => {
    mock.state.failNextSendInput = true;
    const tx = fsm.latch.preparePressButton("right", "o1");
    let threw = false;
    try {
      await mock.request("send_input_ops", { ops: tx.osOps });
      fsm.latch.commitTx(tx);
    } catch {
      threw = true;
      fsm.latch.rollbackTx(tx, 0);
    }
    assert.equal(threw, true);
    assert.equal(fsm.latch.heldButtons.has("right"), false);
    assert.equal(mock.state.osButtons.has("right"), false);
  });

  // 10. Human Preempt emergency release clears ALL held OS inputs (INV-01 & INV-02)
  await runCase("10_human_preempt_emergency_release", async () => {
    assert.ok(fsm.latch.heldButtons.has("left"));
    const pre = fsm.triggerPreempt("HUMAN_PREEMPT");
    assert.equal(fsm.state, "HUMAN_PREEMPT");
    assert.ok(pre.emergencyReleaseOps.some((o) => o.op === "mouse_up" && o.button === "left"));
    await mock.request("emergency_release", { ops: pre.emergencyReleaseOps });
    fsm.latch.confirmEmergencyReleaseApplied(true, "HUMAN_PREEMPT");
    assert.equal(fsm.latch.hasAnyHeld(), false);
    assert.equal(mock.state.osButtons.size, 0);
    fsm.resumeFromPreempt();
    assert.equal(fsm.state, "IDLE");
  });

  // 11. Unified TargetCheck invalidation + Lock-Free verdict reporting (V04-04b/c)
  await runCase("11_target_check_invalidation_and_lockfree", async () => {
    const r1 = fsm.attachReceipt({ action: "click_element", windowId: "hwnd:1001" });
    const rep = fsm.reportTargetCheck({ checkId: r1.check_id, verdict: "matched", evidence: "accessibility" });
    assert.equal(rep.receipt.verdict, "matched");
    assert.equal(rep.notifyEvent.event, "cua.target_verified");
    // New admitted request atomically clears r1 on PRE_DISPATCH_PREP!
    const ep = fsm.issueObservationEpoch({ windowId: "hwnd:1001", hwnd: 1001 });
    fsm.admitRequest({ tool: "desktop_act", action: "invoke", windowId: "hwnd:1001", obsEpoch: ep.epoch, targetProcess: "notepad.exe", isReadOnly: false });
    assert.equal(fsm.activeReceipt, null);
    fsm.transition("SKIP_MASK");
    fsm.transition("FOCUS_MISMATCH");
    fsm.transition("ROLLBACK_DONE");
  });

  // 12. Compound-Eye 4K native 1:1 target-avoidance delivery
  await runCase("12_compound_eye_4k_native_1to1", async () => {
    const res = await mock.request("compound_eye_capture", {
      hwnd: 9999, // defaults to 3840x2160
      depth: 4,
      avoidTargets: [{ x: 1900, y: 1060, w: 80, h: 28, label: "save_btn" }],
    });
    assert.equal(res.tileCount, 16);
    assert.equal(res.report.allTargetsPreservedIntact, true);
    assert.equal(res.report.native1to1Count, 16);
  });

  console.log(JSON.stringify({ ok: true, scenariosPassed: results.length, results }, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runFaultInjectionSuite().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
