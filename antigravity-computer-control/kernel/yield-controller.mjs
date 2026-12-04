/**
 * Pure Data-Driven Yield-Pause & Bounded Auto-Retry Convergence Kernel (Zero OS IO).
 * Driven 100% by specs/yield-convergence.json.
 *
 * Guarantees finite convergence across all intermittent human-AI interaction sequences:
 * - Human preempt releases MouseLatch immediately & enters YIELD_COUNTDOWN (never fights human).
 * - Continued human activity resets quiet countdown (debounced) without exceeding maxTotalYieldWaitMs.
 * - Clicking "继续" resumes immediately; clicking "取消" or kill-switch terminates immediately.
 * - Silence for quietWaitMs(attempt) triggers bounded auto-retry up to maxAutoRetries, else CONVERGED_EXHAUSTED.
 */

export class YieldConvergenceController {
  constructor(spec, overrides = {}) {
    this.spec = spec;
    this.policy = {
      ...(spec.policy || {}),
      ...overrides,
    };
    this.reset(0);
  }

  reset(nowMs = Date.now()) {
    this.state = "ACTIVE";
    this.retryAttempt = 0;
    this.yieldStartedAtMs = 0;
    this.lastHumanActivityMs = 0;
    this.countdownDeadlineMs = 0;
    this.totalYieldWaitMs = 0;
    this.outcome = null;
    this.history = [];
    this.startedAtMs = nowMs;
  }

  effectiveQuietWaitMs(attempt = this.retryAttempt) {
    const base = Math.max(500, Number(this.policy.quietWaitMs) || 3500);
    const factor = Math.max(0, Number(this.policy.backoffFactor) || 0);
    return Math.round(base * (1 + factor * Math.max(0, attempt - 1)));
  }

  _record(event, detail, nowMs) {
    this.history.push({ ts: nowMs, event, state: this.state, attempt: this.retryAttempt, ...detail });
    if (this.history.length > 40) this.history.shift();
  }

  isAbsorbing() {
    return (
      this.state === "CONVERGED_COMPLETED" ||
      this.state === "CONVERGED_USER_CANCELLED" ||
      this.state === "CONVERGED_EXHAUSTED"
    );
  }

  /**
   * Called when physical human preempt interrupts an in-flight AI action.
   * Kill-switch (Esc x2) ALWAYS bypasses yield retry and terminates immediately (YIELD-INV-05).
   */
  onPreempt({ reason = "PHYSICAL_PREEMPT", isKillSwitch = false } = {}, nowMs = Date.now()) {
    if (this.isAbsorbing()) return this.snapshot(nowMs);

    if (isKillSwitch || this.policy.yieldMode === "immediate_cancel") {
      this.state = "CONVERGED_USER_CANCELLED";
      this.outcome = isKillSwitch ? "KILL_SWITCH_CANCELLED" : "IMMEDIATE_CANCEL";
      this._record("PREEMPT_HARD_CANCEL", { reason, isKillSwitch }, nowMs);
      return this.snapshot(nowMs);
    }

    this.retryAttempt += 1;
    if (this.retryAttempt > this.policy.maxAutoRetries) {
      this.state = "CONVERGED_EXHAUSTED";
      this.outcome = "MAX_RETRIES_EXHAUSTED";
      this._record("RETRY_BUDGET_EXHAUSTED", { reason }, nowMs);
      return this.snapshot(nowMs);
    }

    if (this.yieldStartedAtMs === 0) this.yieldStartedAtMs = nowMs;
    this.lastHumanActivityMs = nowMs;
    const waitMs = this.effectiveQuietWaitMs(this.retryAttempt);
    this.countdownDeadlineMs = nowMs + waitMs;
    this.state = "YIELD_COUNTDOWN";
    this._record("YIELD_ENTER", { reason, waitMs }, nowMs);
    return this.snapshot(nowMs);
  }

  /**
   * Called when continued human physical mouse/keyboard activity occurs while the island is open.
   * Resets the quiet countdown window (YIELD-INV-02) while remaining strictly bounded by maxTotalYieldWaitMs (YIELD-INV-04).
   */
  onHumanActivity(nowMs = Date.now()) {
    if (this.state !== "YIELD_COUNTDOWN" && this.state !== "YIELD_WAITING_HUMAN_QUIET") {
      return this.snapshot(nowMs);
    }
    const elapsedTotal = nowMs - this.yieldStartedAtMs;
    if (elapsedTotal >= this.policy.maxTotalYieldWaitMs) {
      this.state = "CONVERGED_EXHAUSTED";
      this.outcome = "MAX_YIELD_WALL_CLOCK_EXHAUSTED";
      this._record("YIELD_WALL_CLOCK_EXHAUSTED", { elapsedTotal }, nowMs);
      return this.snapshot(nowMs);
    }
    this.lastHumanActivityMs = nowMs;
    const waitMs = this.effectiveQuietWaitMs(this.retryAttempt);
    const maxAllowedDeadline = this.yieldStartedAtMs + this.policy.maxTotalYieldWaitMs;
    this.countdownDeadlineMs = Math.min(nowMs + waitMs, maxAllowedDeadline);
    this.state = "YIELD_WAITING_HUMAN_QUIET";
    this._record("HUMAN_ACTIVITY_DEBOUNCE", { remainingWallMs: maxAllowedDeadline - nowMs }, nowMs);
    return this.snapshot(nowMs);
  }

  onUserContinue(nowMs = Date.now()) {
    if (this.state !== "YIELD_COUNTDOWN" && this.state !== "YIELD_WAITING_HUMAN_QUIET") {
      return this.snapshot(nowMs);
    }
    this.totalYieldWaitMs += Math.max(0, nowMs - this.yieldStartedAtMs);
    this.yieldStartedAtMs = 0;
    this.state = "RESUMING_RETRY";
    this._record("USER_CONTINUE", {}, nowMs);
    return this.snapshot(nowMs);
  }

  onUserCancel(nowMs = Date.now()) {
    if (this.isAbsorbing()) return this.snapshot(nowMs);
    this.state = "CONVERGED_USER_CANCELLED";
    this.outcome = "USER_CANCELLED_VIA_ISLAND";
    this._record("USER_CANCEL", {}, nowMs);
    return this.snapshot(nowMs);
  }

  onTick(nowMs = Date.now()) {
    if (this.state !== "YIELD_COUNTDOWN" && this.state !== "YIELD_WAITING_HUMAN_QUIET") {
      return this.snapshot(nowMs);
    }
    const elapsedTotal = nowMs - this.yieldStartedAtMs;
    if (elapsedTotal >= this.policy.maxTotalYieldWaitMs) {
      this.state = "CONVERGED_EXHAUSTED";
      this.outcome = "MAX_YIELD_WALL_CLOCK_EXHAUSTED";
      this._record("YIELD_WALL_CLOCK_EXHAUSTED", { elapsedTotal }, nowMs);
      return this.snapshot(nowMs);
    }
    if (this.state === "YIELD_WAITING_HUMAN_QUIET" && nowMs - this.lastHumanActivityMs >= 250) {
      this.state = "YIELD_COUNTDOWN";
    }
    if (nowMs >= this.countdownDeadlineMs) {
      this.totalYieldWaitMs += Math.max(0, nowMs - this.yieldStartedAtMs);
      this.yieldStartedAtMs = 0;
      this.state = "RESUMING_RETRY";
      this._record("AUTO_RETRY_AFTER_QUIET", {}, nowMs);
    }
    return this.snapshot(nowMs);
  }

  onActionDispatched(nowMs = Date.now()) {
    if (this.state === "RESUMING_RETRY") {
      this.state = "ACTIVE";
      this._record("RETRY_DISPATCHED", {}, nowMs);
    }
    return this.snapshot(nowMs);
  }

  onActionSucceeded(nowMs = Date.now()) {
    if (!this.isAbsorbing()) {
      this.state = "CONVERGED_COMPLETED";
      this.outcome = this.retryAttempt > 0 ? "COMPLETED_AFTER_YIELD_RETRY" : "COMPLETED_FIRST_TRY";
      this._record("ACTION_SUCCEEDED", {}, nowMs);
    }
    return this.snapshot(nowMs);
  }

  snapshot(nowMs = Date.now()) {
    const remainingQuietMs =
      this.state === "YIELD_COUNTDOWN" || this.state === "YIELD_WAITING_HUMAN_QUIET"
        ? Math.max(0, this.countdownDeadlineMs - nowMs)
        : 0;
    const remainingWallMs =
      this.yieldStartedAtMs > 0
        ? Math.max(0, this.policy.maxTotalYieldWaitMs - (nowMs - this.yieldStartedAtMs))
        : this.policy.maxTotalYieldWaitMs;
    return {
      state: this.state,
      absorbing: this.isAbsorbing(),
      outcome: this.outcome,
      retryAttempt: this.retryAttempt,
      maxAutoRetries: this.policy.maxAutoRetries,
      remainingQuietMs,
      remainingWallMs,
      totalYieldWaitMs: this.totalYieldWaitMs,
      recentHistory: this.history.slice(-10),
    };
  }
}
