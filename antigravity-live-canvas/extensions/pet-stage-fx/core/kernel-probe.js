(() => {
  // Auxiliary Runtime Diagnostic Probe & Optional ?probe=1 Live Inspector HUD.
  // Zero overhead in normal mode; provides snapshot(), explain(), trace(),
  // checkInvariants(), counterfactual simulate(event, payload), and toggleHud().

  function createProbeController() {
    let binding = null;
    let hudEl = null;
    let hudTimer = null;

    function snapshot() {
      if (!binding?.fsm) return null;
      const now = Date.now();
      const st = binding.fsm.getState();
      const exp = binding.fsm.explain(now);
      const perch = typeof binding.getLastPerch === 'function' ? binding.getLastPerch() : null;
      const petMeta = typeof binding.getPetMeta === 'function' ? binding.getPetMeta() : null;
      return {
        surface: binding.surface,
        timestamp: now,
        pet: petMeta,
        fsm: st,
        explain: exp,
        perch,
        invariants: binding.fsm.checkInvariants(),
        trace: binding.fsm.getTrace(16),
      };
    }

    function explain() {
      if (!binding?.fsm) return null;
      return binding.fsm.explain(Date.now());
    }

    function trace(limit = 20) {
      if (!binding?.fsm) return [];
      return binding.fsm.getTrace(limit);
    }

    function checkInvariants() {
      if (!binding?.fsm) return { ok: false, passed: 0, failed: 1, checks: [{ id: 'PROBE', ok: false, detail: 'Not attached' }] };
      return binding.fsm.checkInvariants();
    }

    /**
     * Counterfactual dry-run simulator: tests what WOULD happen if `event` fired right now
     * WITHOUT mutating live UI or timers!
     */
    function simulate(event, payload = {}) {
      if (!binding?.fsm) return null;
      const now = Date.now();
      const cloned = binding.fsm.clone();
      const before = cloned.explain(now);
      const res = cloned.dispatch(event, payload, now);
      const after = cloned.explain(now);
      return {
        dryRun: true,
        event,
        payload,
        changed: res.changed,
        before: { phase: before.phase, shouldRender: before.shouldRender, ruleId: before.lastTransition.ruleId },
        after: { phase: after.phase, shouldRender: after.shouldRender, ruleId: after.lastTransition.ruleId, reasonCode: after.lastTransition.reasonCode, explain: after.lastTransition.explain },
        invariantsOk: res.invariants.ok,
        invariants: res.invariants,
      };
    }

    function renderHud() {
      if (!hudEl || !binding?.fsm) return;
      const snap = snapshot();
      if (!snap) return;
      const inv = snap.invariants;
      const exp = snap.explain;
      const rows = (snap.trace || []).slice(-5).reverse();
      const perchLine = snap.perch?.meta
        ? `${snap.perch.meta.strategy} (${snap.perch.meta.profileId}) @ (${Math.round(snap.perch.x)},${Math.round(snap.perch.y)})`
        : 'n/a';

      hudEl.innerHTML =
        `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;font-weight:700">` +
          `<span>🔬 Kernel Probe · ${snap.surface}</span>` +
          `<span style="color:${inv.ok ? '#34d399' : '#fb7185'}">${inv.ok ? `INV ${inv.passed}/${inv.checks.length} OK` : `INV FAIL ${inv.failed}`}</span>` +
        `</div>` +
        `<div style="opacity:.92;margin-bottom:4px"><b>State:</b> ${exp.phase} (${exp.phaseLabel}) · <b>Mode:</b> ${exp.displayMode} (${exp.displayModeLabel})</div>` +
        `<div style="opacity:.86;margin-bottom:4px"><b>Why:</b> [${exp.lastTransition.ruleId}] ${exp.lastTransition.explain}</div>` +
        `<div style="opacity:.82;margin-bottom:4px"><b>Vis:</b> ${exp.shouldRender ? 'SHOW' : 'HIDE'} (${exp.visibilityReasonCode})</div>` +
        `<div style="opacity:.82;margin-bottom:6px"><b>Perch:</b> ${perchLine}</div>` +
        `<div style="border-top:1px solid rgba(148,163,184,.25);padding-top:4px;font-size:10px;opacity:.85">` +
          (rows.length
            ? rows.map((r) => `<div>#${r.seq} ${r.event}: ${r.from}→${r.to} <span style="opacity:.7">(${r.ruleId})</span></div>`).join('')
            : '<div>(no transitions yet)</div>') +
        `</div>`;
    }

    function toggleHud(force = null) {
      if (typeof document === 'undefined') return false;
      const wantOpen = force === null ? !hudEl : Boolean(force);
      if (!wantOpen) {
        if (hudTimer) { clearInterval(hudTimer); hudTimer = null; }
        if (hudEl && hudEl.parentNode) hudEl.remove();
        hudEl = null;
        return false;
      }
      if (!hudEl) {
        hudEl = document.createElement('aside');
        hudEl.id = 'lcKernelProbeHud';
        hudEl.style.cssText =
          'position:fixed;left:10px;bottom:10px;z-index:99999;max-width:300px;padding:8px 10px;' +
          'border-radius:10px;border:1px solid rgba(148,163,184,0.32);background:rgba(15,23,42,0.88);' +
          'color:#e2e8f0;font:11px/1.45 Consolas,monospace;backdrop-filter:blur(8px);pointer-events:auto;' +
          'box-shadow:0 8px 24px rgba(0,0,0,0.38);';
        document.body.appendChild(hudEl);
        renderHud();
        hudTimer = setInterval(renderHud, 350);
      }
      return true;
    }

    function attach(nextBinding) {
      binding = nextBinding;
      try {
        const qs = new URLSearchParams(window.location.search || '');
        if (qs.get('probe') === '1') toggleHud(true);
      } catch {}
      return () => {
        if (binding === nextBinding) {
          toggleHud(false);
          binding = null;
        }
      };
    }

    return {
      attach,
      snapshot,
      explain,
      trace,
      checkInvariants,
      simulate,
      toggleHud,
    };
  }

  const probe = createProbeController();
  if (typeof window !== 'undefined') window.LiveCanvasPetProbe = probe;
  if (typeof globalThis !== 'undefined') globalThis.LiveCanvasPetProbe = probe;
})();
