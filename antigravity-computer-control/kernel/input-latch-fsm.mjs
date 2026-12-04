/**
 * Pure Orthogonal MouseLatch & Ref-Counted Modifier Ledger FSM.
 *
 * State S_latch = <B_held, M_rc, P_motion, L_lease, H_preempt, pendingReleaseRetry>
 *
 * Guarantees by construction:
 * - MouseLatch orthogonality: button holds survive move / observe / multiple turns.
 * - Eliminates V04-02b: modifiers use ref-count map (0->1 keyDown, 1->0 keyUp), never list overwrite.
 * - Eliminates V04-02c: 2-phase prepare -> OS SendInput -> commit / rollback transaction.
 * - Levity.cs Lift() guarantee: never drop hold ownership until OS confirms release succeeded.
 */

export class InputLatchFsm {
  constructor(latchSpec) {
    this.spec = latchSpec;
    this.validButtons = new Set(latchSpec.mouseButtons);
    this.holdableModifiers = [...latchSpec.holdableModifiers];
    this.maxRefCount = latchSpec.maxModifierRefCount || 8;
    this.holdLeaseMs = latchSpec.holdLeaseMs || 90000;

    this.heldButtons = new Set();
    this.modifierRefCounts = Object.fromEntries(this.holdableModifiers.map((m) => [m, 0]));
    this.motionState = "REST"; // "REST" | "SPLINE_MOVING"
    this.leaseOwner = null;
    this.leaseUntilMs = 0;
    this.ownerAlive = true;
    this.preemptState = "CLEAR"; // "CLEAR" | "HUMAN_OVERRIDE" | "KILL_SWITCHED" | "SESSION_CONTENDED"
    this.pendingReleaseRetry = false;
    this.txCounter = 0;
    this.leaseAutoReleases = 0;
    this.emergencyReleases = 0;
  }

  hasAnyHeld() {
    if (this.heldButtons.size > 0) return true;
    for (const m of this.holdableModifiers) {
      if (this.modifierRefCounts[m] > 0) return true;
    }
    return false;
  }

  isLeaseExpired(nowMs) {
    return this.hasAnyHeld() && this.leaseUntilMs > 0 && nowMs >= this.leaseUntilMs;
  }

  snapshot(nowMs = Date.now()) {
    const remMs = this.hasAnyHeld() && this.leaseUntilMs > nowMs ? this.leaseUntilMs - nowMs : 0;
    return {
      heldButtons: [...this.heldButtons].sort(),
      modifierRefCounts: { ...this.modifierRefCounts },
      motionState: this.motionState,
      leaseOwner: this.leaseOwner,
      leaseRemainingSec: Number((remMs / 1000).toFixed(2)),
      ownerAlive: this.ownerAlive,
      preemptState: this.preemptState,
      pendingReleaseRetry: this.pendingReleaseRetry,
      leaseAutoReleases: this.leaseAutoReleases,
      emergencyReleases: this.emergencyReleases,
    };
  }

  _assertInputAllowed(nowMs) {
    if (this.preemptState !== "CLEAR") {
      throw new Error(`输入已处于急停/抢占态（${this.preemptState}），请先显式 resume 后再继续`);
    }
    if (this.pendingReleaseRetry) {
      throw new Error("存在待重试的 OS 释放操作，禁止注入新输入");
    }
    if (!this.ownerAlive) {
      throw new Error("属主进程已断开，禁止注入新输入");
    }
    if (this.isLeaseExpired(nowMs)) {
      throw new Error("持握租约已过期，必须先执行紧急释放");
    }
  }

  /**
   * Phase 1: Prepare mouse button press without mutating committed state.
   */
  preparePressButton(button, ownerId, nowMs = Date.now()) {
    this._assertInputAllowed(nowMs);
    if (!this.validButtons.has(button)) {
      throw new Error(`不支持的鼠标按键：${button}`);
    }
    if (this.heldButtons.has(button)) {
      return {
        txId: ++this.txCounter,
        kind: "press_button",
        button,
        ownerId,
        noop: true,
        osOps: [],
        leaseRenewalOnly: true,
      };
    }
    return {
      txId: ++this.txCounter,
      kind: "press_button",
      button,
      ownerId,
      noop: false,
      osOps: [{ op: "mouse_down", button }],
    };
  }

  prepareReleaseButton(button, ownerId, nowMs = Date.now()) {
    if (!this.validButtons.has(button)) {
      throw new Error(`不支持的鼠标按键：${button}`);
    }
    if (!this.heldButtons.has(button)) {
      return {
        txId: ++this.txCounter,
        kind: "release_button",
        button,
        ownerId,
        noop: true,
        osOps: [],
      };
    }
    return {
      txId: ++this.txCounter,
      kind: "release_button",
      button,
      ownerId,
      noop: false,
      osOps: [{ op: "mouse_up", button }],
    };
  }

  /**
   * Phase 1: Ref-counted modifier hold (V04-02b fix).
   * Emits OS key_down ONLY on 0 -> 1 transition.
   */
  prepareHoldModifier(modifier, ownerId, nowMs = Date.now()) {
    this._assertInputAllowed(nowMs);
    if (!Object.prototype.hasOwnProperty.call(this.modifierRefCounts, modifier)) {
      throw new Error(`不支持持握的修饰键：${modifier}`);
    }
    const cur = this.modifierRefCounts[modifier];
    if (cur >= this.maxRefCount) {
      throw new Error(`修饰键 ${modifier} 引用计数已达上限 (${this.maxRefCount})`);
    }
    return {
      txId: ++this.txCounter,
      kind: "hold_modifier",
      modifier,
      ownerId,
      noop: false,
      osOps: cur === 0 ? [{ op: "key_down", key: modifier }] : [],
    };
  }

  /**
   * Phase 1: Ref-counted modifier release (V04-02b fix).
   * Emits OS key_up ONLY on 1 -> 0 transition.
   */
  prepareReleaseModifier(modifier, ownerId) {
    if (!Object.prototype.hasOwnProperty.call(this.modifierRefCounts, modifier)) {
      throw new Error(`不支持的修饰键：${modifier}`);
    }
    const cur = this.modifierRefCounts[modifier];
    if (cur <= 0) {
      return {
        txId: ++this.txCounter,
        kind: "release_modifier",
        modifier,
        ownerId,
        noop: true,
        osOps: [],
      };
    }
    return {
      txId: ++this.txCounter,
      kind: "release_modifier",
      modifier,
      ownerId,
      noop: false,
      osOps: cur === 1 ? [{ op: "key_up", key: modifier }] : [],
    };
  }

  /**
   * Phase 2A: Commit transaction ONLY after OS SendInput confirmed full delivery (V04-02c fix).
   */
  commitTx(tx, nowMs = Date.now()) {
    if (!tx) return this.snapshot(nowMs);
    if (tx.kind === "press_button") {
      this.heldButtons.add(tx.button);
      this.leaseOwner = tx.ownerId || this.leaseOwner;
      this.leaseUntilMs = nowMs + this.holdLeaseMs;
    } else if (tx.kind === "release_button") {
      this.heldButtons.delete(tx.button);
      if (!this.hasAnyHeld()) {
        this.leaseOwner = null;
        this.leaseUntilMs = 0;
      } else {
        this.leaseUntilMs = nowMs + this.holdLeaseMs;
      }
    } else if (tx.kind === "hold_modifier") {
      this.modifierRefCounts[tx.modifier] += 1;
      this.leaseOwner = tx.ownerId || this.leaseOwner;
      this.leaseUntilMs = nowMs + this.holdLeaseMs;
    } else if (tx.kind === "release_modifier") {
      this.modifierRefCounts[tx.modifier] = Math.max(0, this.modifierRefCounts[tx.modifier] - 1);
      if (!this.hasAnyHeld()) {
        this.leaseOwner = null;
        this.leaseUntilMs = 0;
      } else {
        this.leaseUntilMs = nowMs + this.holdLeaseMs;
      }
    }
    return this.snapshot(nowMs);
  }

  /**
   * Phase 2B: Rollback transaction on partial/failed SendInput (V04-02c fix).
   * Committed ledger stays untouched; returns exact reverse UP ops for any partially sent DOWN ops.
   */
  rollbackTx(tx, partialSentCount = 0) {
    if (!tx || !Array.isArray(tx.osOps) || partialSentCount <= 0) {
      return [];
    }
    const sent = tx.osOps.slice(0, partialSentCount);
    const reverseOps = [];
    for (let i = sent.length - 1; i >= 0; i -= 1) {
      const ev = sent[i];
      if (ev.op === "mouse_down") reverseOps.push({ op: "mouse_up", button: ev.button });
      else if (ev.op === "key_down") reverseOps.push({ op: "key_up", key: ev.key });
    }
    return reverseOps;
  }

  /**
   * Motion is strictly orthogonal to heldButtons / modifierRefCounts (MouseLatch core invariant).
   */
  beginMotion(nowMs = Date.now()) {
    this._assertInputAllowed(nowMs);
    if (this.motionState === "SPLINE_MOVING") {
      throw new Error("已有活跃的光标轨迹正在执行");
    }
    this.motionState = "SPLINE_MOVING";
    if (this.hasAnyHeld()) {
      this.leaseUntilMs = nowMs + this.holdLeaseMs;
    }
    return this.snapshot(nowMs);
  }

  endMotion(nowMs = Date.now()) {
    this.motionState = "REST";
    if (this.hasAnyHeld()) {
      this.leaseUntilMs = nowMs + this.holdLeaseMs;
    }
    return this.snapshot(nowMs);
  }

  /**
   * Emergency release plan for HUMAN_PREEMPT / KILL_SWITCH / LEASE_EXPIRED / OWNER_DEAD / SHUTDOWN / MANUAL_TAKEOVER.
   * Returns reverse-ordered OS release ops. Does NOT clear ownership until confirmEmergencyReleaseApplied(true)!
   */
  prepareEmergencyRelease(trigger, nowMs = Date.now()) {
    this.motionState = "REST";
    if (trigger === "HUMAN_PREEMPT") this.preemptState = "HUMAN_OVERRIDE";
    else if (trigger === "KILL_SWITCH") this.preemptState = "KILL_SWITCHED";
    else if (trigger === "SESSION_CONTENDED") this.preemptState = "SESSION_CONTENDED";
    else if (trigger === "OWNER_DEAD") this.ownerAlive = false;

    const releaseOps = [];
    // Release mouse buttons first, then modifiers in reverse canonical order
    for (const btn of [...this.heldButtons].reverse()) {
      releaseOps.push({ op: "mouse_up", button: btn });
    }
    for (let i = this.holdableModifiers.length - 1; i >= 0; i -= 1) {
      const mod = this.holdableModifiers[i];
      if (this.modifierRefCounts[mod] > 0) {
        releaseOps.push({ op: "key_up", key: mod });
      }
    }

    if (releaseOps.length > 0) {
      this.pendingReleaseRetry = true;
    }
    return {
      trigger,
      releaseOps,
      atMs: nowMs,
    };
  }

  /**
   * Commit emergency release ONLY once OS confirms SendInput(UP) succeeded (Levity.cs Lift() guarantee).
   */
  confirmEmergencyReleaseApplied(succeeded, trigger = "", nowMs = Date.now()) {
    if (!succeeded) {
      this.pendingReleaseRetry = this.hasAnyHeld();
      return { cleared: false, pendingReleaseRetry: this.pendingReleaseRetry, snapshot: this.snapshot(nowMs) };
    }
    const hadHeld = this.hasAnyHeld();
    this.heldButtons.clear();
    for (const m of this.holdableModifiers) {
      this.modifierRefCounts[m] = 0;
    }
    this.leaseOwner = null;
    this.leaseUntilMs = 0;
    this.pendingReleaseRetry = false;
    if (hadHeld) {
      this.emergencyReleases += 1;
      if (trigger === "LEASE_EXPIRED") {
        this.leaseAutoReleases += 1;
      }
    }
    return { cleared: true, pendingReleaseRetry: false, snapshot: this.snapshot(nowMs) };
  }

  resume(nowMs = Date.now()) {
    if (this.pendingReleaseRetry || this.hasAnyHeld()) {
      throw new Error("尚有未完成释放的 OS 按键，禁止恢复执行");
    }
    this.preemptState = "CLEAR";
    this.ownerAlive = true;
    this.motionState = "REST";
    return this.snapshot(nowMs);
  }
}
