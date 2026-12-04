import crypto from "node:crypto";
import { evaluatePolicy } from "./policy-engine.mjs";
import { InputLatchFsm } from "./input-latch-fsm.mjs";

/**
 * Pure Data-Driven Action Lifecycle FSM, Observation Epoch Ledger,
 * Single-Slot TargetCheck Receipt Manager, and Explainable Decision Trace Buffer.
 *
 * Eliminates:
 * - V04-03b (Mask-ACK gate before full-screen GDI capture)
 * - V04-04b (Lock-free pure verdict transitions returning notifications to dispatch outside state mutation)
 * - V04-04c (Unified pre-dispatch invalidation of stale TargetCheck receipts & obs_epoch)
 */
export class ActionLifecycleFsm {
  constructor(specs, options = {}) {
    this.specs = specs;
    this.fsmSpec = specs.actionFsm;
    this.policySpec = specs.policy;
    this.latch = new InputLatchFsm(specs.inputLatch);

    this.state = this.fsmSpec.initialState; // "IDLE"
    this.mode = options.mode || this.policySpec.defaultMode;
    this.selfPids = new Set(options.selfPids || [process.pid]);

    // Transition lookup table built strictly from specs/action-lifecycle-fsm.json
    this.transitionMap = new Map();
    for (const t of this.fsmSpec.transitions) {
      this.transitionMap.set(`${t.from}::${t.event}`, t);
    }

    // Bound window registry (populated only by real list_windows / bind_window calls)
    this.boundWindows = new Map(); // window_id -> { id, hwnd, app, pid, title, className, boundAtMs }

    // Monotonic Observation Epoch Ledger (with semantic freshness binding: hwnd + titleHash + rect + TTL)
    this.currentEpoch = 0;
    this.activeEpochValid = false;
    this.epochTtlMs =
      options.epochTtlMs !== undefined
        ? Number(options.epochTtlMs)
        : Number(this.fsmSpec.epochPolicy?.ttlMs ?? 15000);
    this.snapshots = new Map(); // epoch -> { epoch, windowId, hwnd, titleHash, rect, screenshotId, elementMap, capturedAtMs, valid }

    // Single-slot TargetCheck Receipt (max 1 active at any time — INV-09)
    this.activeReceipt = null; // { id, verdict, evidence, createdAtMs, expiresAtMs, action, windowId }

    // Single-use Action-Time Approval Tokens (for Tier C)
    this.pendingApprovals = new Map(); // token -> { token, fingerprint, ruleId, reason, createdAtMs, expiresAtMs }

    // Explainable Decision Trace Ring Buffer
    this.traceCounter = 0;
    this.traces = [];
    this.maxTraces = options.maxTraces || 100;
  }

  _genId(prefix) {
    return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
  }

  transition(event, meta = {}) {
    const specific = this.transitionMap.get(`${this.state}::${event}`);
    const wildcard = this.transitionMap.get(`*::${event}`);
    const edge = specific || wildcard;
    if (!edge) {
      throw new Error(`非法状态转移：无法在状态 ${this.state} 接收事件 ${event}`);
    }
    const prev = this.state;
    this.state = edge.to;

    // Unified pre-dispatch & preempt receipt invalidation (V04-04c elimination by construction)
    if ((this.fsmSpec.receiptPolicy.invalidateOnStates || []).includes(this.state)) {
      this.activeReceipt = null;
    }

    return {
      transitionId: edge.id,
      from: prev,
      event,
      to: this.state,
      ...meta,
    };
  }

  setMode(mode) {
    if (!this.policySpec.modes.includes(mode)) {
      throw new Error(`无效策略模式 ${mode}，允许值：${this.policySpec.modes.join(", ")}`);
    }
    this.mode = mode;
    return this.mode;
  }

  registerWindow(win, nowMs = Date.now()) {
    if (!win || !win.id || typeof win.hwnd !== "number" || win.hwnd <= 0) {
      throw new Error("无效窗口对象，必须包含真实 window.id 与正整数 hwnd");
    }
    const record = {
      id: String(win.id),
      hwnd: win.hwnd,
      app: String(win.app || ""),
      pid: Number(win.pid || 0),
      title: String(win.title || ""),
      className: String(win.className || ""),
      boundAtMs: nowMs,
    };
    this.boundWindows.set(record.id, record);
    return record;
  }

  getBoundWindow(windowId) {
    return this.boundWindows.get(String(windowId)) || null;
  }

  _hashTitle(title) {
    if (typeof title !== "string" || title.length === 0) return "";
    return crypto.createHash("sha256").update(title, "utf8").digest("hex").slice(0, 16);
  }

  /**
   * Issue a fresh monotonic observation epoch after a clean desktop_observe call.
   * Binds semantic identity (hwnd, titleHash, rect, capturedAtMs) for pre-act freshness verification.
   */
  issueObservationEpoch({
    windowId,
    hwnd,
    title = "",
    rect = null,
    screenshotId = null,
    elements = [],
    nowMs = Date.now(),
  }) {
    // Invalidate prior cached epochs for freshness discipline
    for (const snap of this.snapshots.values()) {
      snap.valid = false;
    }
    this.currentEpoch += 1;
    this.activeEpochValid = true;
    const elementMap = new Map();
    for (const el of elements) {
      if (el && el.ref) elementMap.set(el.ref, el);
    }
    const normRect =
      rect && Number.isFinite(rect.x) && Number.isFinite(rect.y) && Number.isFinite(rect.w) && Number.isFinite(rect.h)
        ? { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) }
        : null;
    const entry = {
      epoch: this.currentEpoch,
      windowId: windowId || null,
      hwnd: hwnd || 0,
      titleHash: this._hashTitle(title),
      rect: normRect,
      screenshotId,
      elementMap,
      capturedAtMs: nowMs,
      valid: true,
    };
    this.snapshots.set(this.currentEpoch, entry);
    const maxCached = this.fsmSpec.epochPolicy.maxCachedSnapshots || 16;
    if (this.snapshots.size > maxCached) {
      const oldest = this.snapshots.keys().next().value;
      this.snapshots.delete(oldest);
    }
    return entry;
  }

  invalidateCurrentEpoch() {
    this.activeEpochValid = false;
    const cur = this.snapshots.get(this.currentEpoch);
    if (cur) cur.valid = false;
  }

  validateEpoch(obsEpoch, expectedWindowId = null, { nowMs = Date.now(), liveWindow = null } = {}) {
    if (typeof obsEpoch !== "number" || !Number.isInteger(obsEpoch) || obsEpoch <= 0) {
      return { ok: false, code: "STALE_OBS_EPOCH", reason: "缺少有效的正整数 obs_epoch；请先调用 desktop_observe 观测" };
    }
    if (!this.activeEpochValid || obsEpoch !== this.currentEpoch) {
      return {
        ok: false,
        code: "STALE_OBS_EPOCH",
        reason: `观测纪元已过期（请求 obs_epoch=${obsEpoch}，当前有效纪元=${this.activeEpochValid ? this.currentEpoch : "无/已作废"}）；请重新调用 desktop_observe`,
      };
    }
    const snap = this.snapshots.get(obsEpoch);
    if (!snap || !snap.valid) {
      return { ok: false, code: "STALE_OBS_EPOCH", reason: `观测纪元 ${obsEpoch} 已失效，请重新观测` };
    }
    if (expectedWindowId && snap.windowId && snap.windowId !== expectedWindowId) {
      return {
        ok: false,
        code: "STALE_OBS_EPOCH_WINDOW_MISMATCH",
        reason: `观测纪元 ${obsEpoch} 属于窗口 ${snap.windowId}，与目标窗口 ${expectedWindowId} 不匹配`,
      };
    }
    // TTL expiration check (default 15000ms)
    if (this.epochTtlMs > 0 && nowMs - snap.capturedAtMs > this.epochTtlMs) {
      this.invalidateCurrentEpoch();
      return {
        ok: false,
        code: "STALE_OBS_EPOCH_EXPIRED",
        reason: `观测纪元 ${obsEpoch} 已超时失效（已过 ${Math.round(nowMs - snap.capturedAtMs)}ms > TTL ${this.epochTtlMs}ms）；请重新调用 desktop_observe`,
      };
    }
    // Live semantic drift check (hwnd, titleHash, rect)
    if (liveWindow && typeof liveWindow === "object") {
      if (snap.hwnd > 0 && typeof liveWindow.hwnd === "number" && liveWindow.hwnd > 0 && liveWindow.hwnd !== snap.hwnd) {
        return {
          ok: false,
          code: "STALE_OBS_EPOCH_HWND_DRIFT",
          reason: `观测纪元 ${obsEpoch} 绑定 HWND ${snap.hwnd}，与实时目标 HWND ${liveWindow.hwnd} 不一致；请重新观测`,
        };
      }
      if (snap.titleHash && typeof liveWindow.title === "string" && liveWindow.title.length > 0) {
        const curHash = this._hashTitle(liveWindow.title);
        if (curHash !== snap.titleHash) {
          this.invalidateCurrentEpoch();
          return {
            ok: false,
            code: "STALE_OBS_EPOCH_TITLE_DRIFT",
            reason: `观测纪元 ${obsEpoch} 目标窗口标题已变化（titleHash 漂移），页面或弹窗可能已切换；请重新调用 desktop_observe`,
          };
        }
      }
      if (
        snap.rect &&
        liveWindow.rect &&
        Number.isFinite(liveWindow.rect.x) &&
        Number.isFinite(liveWindow.rect.y) &&
        Number.isFinite(liveWindow.rect.w) &&
        Number.isFinite(liveWindow.rect.h)
      ) {
        const tol = 2;
        if (
          Math.abs(Math.round(liveWindow.rect.x) - snap.rect.x) > tol ||
          Math.abs(Math.round(liveWindow.rect.y) - snap.rect.y) > tol ||
          Math.abs(Math.round(liveWindow.rect.w) - snap.rect.w) > tol ||
          Math.abs(Math.round(liveWindow.rect.h) - snap.rect.h) > tol
        ) {
          this.invalidateCurrentEpoch();
          return {
            ok: false,
            code: "STALE_OBS_EPOCH_RECT_DRIFT",
            reason: `观测纪元 ${obsEpoch} 目标窗口位置或尺寸已漂移（原 ${snap.rect.x},${snap.rect.y},${snap.rect.w}x${snap.rect.h} → 现 ${Math.round(liveWindow.rect.x)},${Math.round(liveWindow.rect.y)},${Math.round(liveWindow.rect.w)}x${Math.round(liveWindow.rect.h)}）；请重新观测`,
          };
        }
      }
    }
    return { ok: true, snapshot: snap };
  }

  /**
   * Create a single-use approval token bound to a specific action fingerprint.
   */
  createApprovalRequest(fingerprint, ruleId, reason, nowMs = Date.now()) {
    this._pruneApprovals(nowMs);
    const ttlMs = (this.policySpec.tiers.C_ALWAYS_CONFIRM.approvalTtlSec || 120) * 1000;
    const token = this._genId("apr");
    const rec = {
      token,
      fingerprint,
      ruleId,
      reason,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
      approved: false,
    };
    this.pendingApprovals.set(token, rec);
    return rec;
  }

  grantApproval(token, nowMs = Date.now()) {
    this._pruneApprovals(nowMs);
    const rec = this.pendingApprovals.get(token);
    if (!rec) {
      throw new Error("审批凭据不存在或已过期");
    }
    rec.approved = true;
    if (this.state === "APPROVAL_WAIT") {
      this.transition("APPROVE", { token });
      // Return to IDLE so caller can immediately re-submit with the approved token
      this.state = "IDLE";
    }
    return { token: rec.token, ruleId: rec.ruleId, approved: true, expiresInSec: Math.max(0, Math.round((rec.expiresAtMs - nowMs) / 1000)) };
  }

  rejectApproval(token = null, nowMs = Date.now()) {
    this._pruneApprovals(nowMs);
    if (token) this.pendingApprovals.delete(token);
    if (this.state === "APPROVAL_WAIT") {
      this.transition("REJECT_OR_EXPIRE", { token });
    }
    return { rejected: true, state: this.state };
  }

  consumeApprovedToken(token, fingerprint, nowMs = Date.now()) {
    if (!token) return false;
    this._pruneApprovals(nowMs);
    const rec = this.pendingApprovals.get(token);
    if (!rec || !rec.approved || rec.fingerprint !== fingerprint) {
      return false;
    }
    this.pendingApprovals.delete(token); // Single-use only
    return true;
  }

  _pruneApprovals(nowMs) {
    for (const [k, v] of this.pendingApprovals.entries()) {
      if (v.expiresAtMs <= nowMs) this.pendingApprovals.delete(k);
    }
  }

  /**
   * Attach a single active TargetCheck receipt (called during VERIFYING).
   */
  attachReceipt({ action, windowId = null, nowMs = Date.now() }) {
    const ttlMs = (this.fsmSpec.receiptPolicy.targetCheckTtlSec || 120) * 1000;
    this.activeReceipt = {
      check_id: this._genId("chk"),
      verdict: "unknown",
      evidence: null,
      action,
      windowId,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
    };
    return {
      check_id: this.activeReceipt.check_id,
      verdict: this.activeReceipt.verdict,
      expires_in_sec: Math.round(ttlMs / 1000),
    };
  }

  /**
   * Pure TargetCheck verdict transition (eliminates V04-04b: never invokes external callbacks inside lock).
   */
  reportTargetCheck({ checkId, verdict, evidence, nowMs = Date.now() }) {
    const rp = this.fsmSpec.receiptPolicy;
    if (!rp.validVerdicts.includes(verdict)) {
      throw new Error(`verdict 须为 ${rp.validVerdicts.join(" / ")}`);
    }
    const cur = this.activeReceipt;
    if (!cur || cur.check_id !== checkId || nowMs >= cur.expiresAtMs) {
      throw new Error("目标核验凭据无效、已过期或已有下一次桌面操作");
    }
    if (verdict !== "unknown" && (!evidence || !rp.validEvidences.includes(evidence))) {
      throw new Error(`非 unknown 核验必须提供合法 evidence（${rp.validEvidences.join(" / ")}）`);
    }
    if (cur.verdict !== "unknown") {
      if (cur.verdict !== verdict || cur.evidence !== evidence) {
        throw new Error("此操作已完成终局核验，新的结果需要新的操作凭据");
      }
      return { receipt: { ...cur }, notifyEvent: null };
    }
    if (verdict !== "unknown") {
      cur.verdict = verdict;
      cur.evidence = evidence;
      return {
        receipt: { ...cur },
        notifyEvent: { event: "cua.target_verified", check_id: cur.check_id, verdict, evidence },
      };
    }
    return { receipt: { ...cur }, notifyEvent: null };
  }

  /**
   * Evaluate and run the pre-execution FSM admission pipeline (IDLE -> POLICY_CHECK -> PRE_DISPATCH_PREP).
   * Returns a structured admission verdict & trace path without performing OS IO.
   */
  admitRequest(req, nowMs = Date.now()) {
    const fsmPath = [this.state];

    // Check blocked states (INV-02, INV-04)
    if (this.state === "HUMAN_PREEMPT") {
      return {
        admitted: false,
        code: "HUMAN_PREEMPT_ACTIVE",
        tier: "PREEMPTED",
        ruleId: "INV-02-HUMAN_PREEMPT",
        reason: "系统处于人类抢占/急停态（HUMAN_PREEMPT），请先调用 desktop_session(resume) 恢复",
        fsmPath,
      };
    }
    if (this.state === "MANUAL_TAKEOVER" && !req.isReadOnly) {
      return {
        admitted: false,
        code: "MANUAL_TAKEOVER_ACTIVE",
        tier: "H_MANUAL_TAKEOVER",
        ruleId: "INV-04-TAKEOVER_BLOCKS_EXEC",
        reason: "当前正处于人工接管态（MANUAL_TAKEOVER），禁止注入任何键鼠/控件动作；等待真人完成并调用 takeover_end",
        fsmPath,
      };
    }
    if (this.state !== "IDLE") {
      return {
        admitted: false,
        code: "FSM_BUSY",
        tier: "BUSY",
        ruleId: "FSM-SINGLE-FLIGHT",
        reason: `状态机当前忙碌（${this.state}），禁止并发重入`,
        fsmPath,
      };
    }

    // Epoch freshness check for desktop_act (INV-05 + Phase 5 semantic freshness TTL/title/rect check)
    if ((this.fsmSpec.epochPolicy.requireFreshEpochFor || []).includes(req.tool)) {
      const ep = this.validateEpoch(req.obsEpoch, req.windowId, {
        nowMs,
        liveWindow: req.liveWindow || null,
      });
      if (!ep.ok) {
        this.transition("SUBMIT_REQUEST");
        fsmPath.push(this.state);
        this.transition("DENY");
        fsmPath.push(this.state);
        this.transition("RESET_IDLE");
        fsmPath.push(this.state);
        return {
          admitted: false,
          code: ep.code || "STALE_OBS_EPOCH",
          tier: "STALE_OBSERVATION",
          ruleId: "INV-05-STALE_EPOCH_REJECTED",
          reason: ep.reason,
          fsmPath,
        };
      }
    }

    this.transition("SUBMIT_REQUEST");
    fsmPath.push(this.state);

    const fingerprint = `${req.tool}:${req.action}:${req.windowId || ""}:${req.intent || ""}:${req.targetElementName || ""}`;
    const hasValidApproval = this.consumeApprovedToken(req.approvalToken, fingerprint, nowMs);

    const verdict = evaluatePolicy(
      { ...req, hasValidApproval },
      { mode: this.mode, selfPids: this.selfPids },
      this.specs
    );

    if (verdict.tier === "X_HARD_DENY" || verdict.tier === "INVALID_INPUT" || verdict.tier === "B_BROWSER_DELEGATE") {
      this.transition("DENY");
      fsmPath.push(this.state);
      this.transition("RESET_IDLE");
      fsmPath.push(this.state);
      return {
        admitted: false,
        code: verdict.ruleId,
        tier: verdict.tier,
        ruleId: verdict.ruleId,
        reason: verdict.reason,
        delegateTo: verdict.delegateTo || null,
        fsmPath,
      };
    }

    if (verdict.requireTakeover) {
      const emergency = this.latch.prepareEmergencyRelease("MANUAL_TAKEOVER", nowMs);
      this.transition("REQUIRE_TAKEOVER");
      fsmPath.push(this.state);
      return {
        admitted: false,
        code: verdict.ruleId,
        tier: verdict.tier,
        ruleId: verdict.ruleId,
        reason: verdict.reason,
        manualTakeoverRequired: true,
        emergencyReleaseOps: emergency.releaseOps,
        fsmPath,
      };
    }

    if (verdict.requireApproval) {
      const approval = this.createApprovalRequest(fingerprint, verdict.ruleId, verdict.reason, nowMs);
      this.transition("REQUIRE_APPROVAL");
      fsmPath.push(this.state);
      // Allow inspection & approval via desktop_session(approve)
      return {
        admitted: false,
        code: verdict.ruleId,
        tier: verdict.tier,
        ruleId: verdict.ruleId,
        reason: verdict.reason,
        approvalRequired: true,
        approvalToken: approval.token,
        expiresInSec: this.policySpec.tiers.C_ALWAYS_CONFIRM.approvalTtlSec || 120,
        fsmPath,
      };
    }

    // Admitted -> PRE_DISPATCH_PREP (atomically invalidates previous TargetCheck receipt!)
    this.transition("ALLOW");
    fsmPath.push(this.state);
    return {
      admitted: true,
      tier: verdict.tier,
      ruleId: verdict.ruleId,
      reason: verdict.reason,
      fsmPath,
    };
  }

  enterManualTakeover(reason = "user_requested", nowMs = Date.now()) {
    const emergency = this.latch.prepareEmergencyRelease("MANUAL_TAKEOVER", nowMs);
    this.state = "MANUAL_TAKEOVER";
    this.activeReceipt = null;
    return { state: this.state, reason, emergencyReleaseOps: emergency.releaseOps };
  }

  endManualTakeover(nowMs = Date.now()) {
    if (this.state !== "MANUAL_TAKEOVER") {
      return { state: this.state, changed: false };
    }
    this.transition("TAKEOVER_END");
    return { state: this.state, changed: true, atMs: nowMs };
  }

  triggerPreempt(trigger = "HUMAN_PREEMPT", nowMs = Date.now()) {
    const emergency = this.latch.prepareEmergencyRelease(trigger, nowMs);
    this.transition(trigger === "KILL_SWITCH" ? "KILL_SWITCH" : "HUMAN_PREEMPT");
    return { state: this.state, trigger, emergencyReleaseOps: emergency.releaseOps };
  }

  resumeFromPreempt(nowMs = Date.now()) {
    if (this.state !== "HUMAN_PREEMPT") {
      return { state: this.state, resumed: false, latch: this.latch.snapshot(nowMs) };
    }
    const latchSnap = this.latch.resume(nowMs);
    this.transition("RESUME");
    return { state: this.state, resumed: true, latch: latchSnap };
  }

  recordTrace(entry, nowMs = Date.now()) {
    const item = {
      trace_id: `tr_${String(++this.traceCounter).padStart(5, "0")}`,
      timestamp_ms: nowMs,
      ...entry,
    };
    this.traces.push(item);
    if (this.traces.length > this.maxTraces) {
      this.traces.shift();
    }
    return item;
  }

  probeSnapshot(nowMs = Date.now()) {
    this._pruneApprovals(nowMs);
    return {
      fsmState: this.state,
      mode: this.mode,
      currentObsEpoch: this.currentEpoch,
      activeEpochValid: this.activeEpochValid,
      boundWindowCount: this.boundWindows.size,
      activeReceipt: this.activeReceipt && nowMs < this.activeReceipt.expiresAtMs
        ? {
            check_id: this.activeReceipt.check_id,
            verdict: this.activeReceipt.verdict,
            expires_in_sec: Math.max(0, Math.round((this.activeReceipt.expiresAtMs - nowMs) / 1000)),
          }
        : null,
      pendingApprovalCount: this.pendingApprovals.size,
      latch: this.latch.snapshot(nowMs),
      recentTraces: this.traces.slice(-20),
    };
  }
}
