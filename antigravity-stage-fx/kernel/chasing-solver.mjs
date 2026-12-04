/**
 * Pure Data-Driven Full-Body Point-Chasing Kinematics Solver (Zero OS IO).
 * Driven 100% by specs/chasing-kinematics.json — mathematically identical to native/StageFxRenderer.cs.
 *
 * Guarantees:
 * - SFX-INV-09: Mobile actor tracks active target anywhere on screen (no static corner disk).
 * - SFX-INV-10: Polite non-occluding standoff anchor keeps target click/caret visible while staying in bounds.
 */

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function dist2D(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay);
}

/**
 * Compute polite non-occluding perch beside a target click or text-caret point.
 * Data-driven placement policy (Negative Liberty):
 * - "auto_window_fit": stays inside active foreground window when target approaches right edge
 * - "prefer_right" / "auto_screen_fit": right-biased with screen edge flip
 * - "prefer_left": left-biased with left screen edge flip
 */
export function solvePoliteAnchor(target, screen, kinematicsSpec, dpiScale = 1, opts = null) {
  const s = kinematicsSpec.standoff;
  const pl = kinematicsSpec.placement || {};
  const scale = Math.max(1, Number(dpiScale) || 1);
  const sw = Math.max(400, Number(screen?.width) || 1920);
  const sh = Math.max(300, Number(screen?.height) || 1080);

  const tx = clamp(Number(target?.x ?? sw * 0.5), 0, sw);
  const ty = clamp(Number(target?.y ?? sh * 0.5), 0, sh);

  const dxMag = (Number(opts?.standoffDxLogicalPx) || s.dxLogicalPx) * scale;
  const dyMag = s.dyLogicalPx * scale;
  const rightMargin = s.flipRightMarginLogicalPx * scale;
  const leftMargin = s.flipRightMarginLogicalPx * scale;
  const topMargin = s.flipTopMarginLogicalPx * scale;
  const bottomMargin = s.flipBottomMarginLogicalPx * scale;
  const padEdgeX = 56 * scale;
  const padEdgeY = 64 * scale;

  const sidePolicy = String(opts?.sidePolicy || pl.defaultSidePolicy || "auto_window_fit");
  const prevSide = opts?.prevSide === "left" || opts?.prevSide === "right" ? opts.prevSide : null;
  const win = opts?.windowRect || null;

  let side = "right";
  if (sidePolicy === "prefer_left") {
    side = tx < leftMargin ? "right" : "left";
  } else if (sidePolicy === "prefer_right" || sidePolicy === "auto_screen_fit") {
    side = tx > sw - rightMargin ? "left" : "right";
  } else {
    // auto_window_fit: consult read-only foreground window rect when target sits inside it
    const minWinW = (pl.minWindowWidthLogicalPx ?? 220) * scale;
    const edgeMargin = (pl.windowEdgeMarginLogicalPx ?? 24) * scale;
    const actorHalfW = (pl.actorHalfWidthLogicalPx ?? 46) * scale;
    const hyst = (pl.hysteresisLogicalPx ?? 20) * scale;
    const tol = (pl.targetInsideToleranceLogicalPx ?? 24) * scale;

    let decidedByWindow = false;
    if (win && Number(win.w) >= minWinW && Number(win.h) >= 120) {
      const wx0 = Number(win.x);
      const wy0 = Number(win.y);
      const wx1 = wx0 + Number(win.w);
      const wy1 = wy0 + Number(win.h);
      if (tx >= wx0 - tol && tx <= wx1 + tol && ty >= wy0 - tol && ty <= wy1 + tol) {
        const rightRoom = wx1 - edgeMargin - (tx + dxMag + actorHalfW);
        const leftRoom = (tx - dxMag - actorHalfW) - (wx0 + edgeMargin);
        const rightOverflows = rightRoom < (prevSide === "left" ? hyst : 0);
        const leftFits = leftRoom >= (prevSide === "right" ? 0 : -hyst);
        if (rightOverflows && (leftFits || leftRoom > rightRoom)) {
          side = "left";
        } else {
          side = "right";
        }
        decidedByWindow = true;
      }
    }
    if (!decidedByWindow) {
      side = tx > sw - rightMargin ? "left" : "right";
    }
    // Screen safety override
    if (side === "right" && tx + dxMag > sw - padEdgeX) side = "left";
    else if (side === "left" && tx - dxMag < padEdgeX) side = "right";
  }

  let ax = side === "left" ? tx - dxMag : tx + dxMag;

  // Prefer slightly above baseline; flip below if near top edge
  let ay = ty + dyMag;
  if (ty < topMargin) {
    ay = ty + Math.abs(dyMag) + 28 * scale;
  } else if (ty > sh - bottomMargin) {
    ay = ty - Math.abs(dyMag) - 24 * scale;
  }

  ax = clamp(ax, padEdgeX, sw - padEdgeX);
  ay = clamp(ay, padEdgeY, sh - padEdgeY);

  // Final non-occlusion guarantee: ensure clearance >= minClearanceLogicalPx * scale
  const minClear = s.minClearanceLogicalPx * scale;
  let clearance = dist2D(ax, ay, tx, ty);
  if (clearance < minClear) {
    const pushX = tx > sw * 0.5 ? -minClear : minClear;
    ax = clamp(tx + pushX, padEdgeX, sw - padEdgeX);
    clearance = dist2D(ax, ay, tx, ty);
    if (clearance < minClear) {
      const pushY = ty > sh * 0.5 ? -minClear : minClear;
      ay = clamp(ty + pushY, padEdgeY, sh - padEdgeY);
      clearance = dist2D(ax, ay, tx, ty);
    }
  }

  return {
    x: ax,
    y: ay,
    side,
    facing: tx >= ax ? 1 : -1,
    clearancePx: clearance,
    clearanceLogicalPx: clearance / scale,
  };
}

export function createActorKinematicsState(startX, startY) {
  return {
    x: startX,
    y: startY,
    vx: 0,
    vy: 0,
    facing: -1,
    hopP: 1,
    hopStartX: startX,
    hopStartY: startY,
    hopTargetX: startX,
    hopTargetY: startY,
    hopArcY: 0,
    squashX: 1,
    squashY: 1,
    chasing: false,
    landedEvents: 0,
  };
}

/**
 * Step full-body chasing actor by dtSec toward polite standoff anchor beside target.
 */
export function stepChasingActor(st, target, screen, dtSec, kinematicsSpec, dpiScale = 1, isHolding = false) {
  const dt = clamp(dtSec, 0.004, 0.05);
  const scale = Math.max(1, Number(dpiScale) || 1);
  const loc = kinematicsSpec.locomotion;
  const anchor = solvePoliteAnchor(target, screen, kinematicsSpec, scale);

  st.squashX = lerp(st.squashX, 1, clamp(dt * 12, 0, 1));
  st.squashY = lerp(st.squashY, 1, clamp(dt * 12, 0, 1));

  const hopTriggerDist = loc.hopTriggerDistLogicalPx * scale;
  const hopMinArc = loc.hopMinArcLogicalPx * scale;
  const hopMaxArc = loc.hopMaxArcLogicalPx * scale;

  let landed = false;

  if (st.hopP < 1) {
    // Allow mid-air target retargeting gently if target shifted dramatically
    st.hopTargetX = lerp(st.hopTargetX, anchor.x, clamp(dt * 8, 0, 1));
    st.hopTargetY = lerp(st.hopTargetY, anchor.y, clamp(dt * 8, 0, 1));

    st.hopP = Math.min(1, st.hopP + dt / loc.hopDurationSec);
    // Smooth cubic-out horizontal progression for snappy juicy leap
    const easeT = 1 - Math.pow(1 - st.hopP, 2.2);
    const nx = lerp(st.hopStartX, st.hopTargetX, easeT);
    const ny = lerp(st.hopStartY, st.hopTargetY, easeT);
    st.vx = (nx - st.x) / dt;
    st.vy = (ny - st.y) / dt;
    st.x = nx;
    st.y = ny;

    const jumpDist = dist2D(st.hopStartX, st.hopStartY, st.hopTargetX, st.hopTargetY);
    const jumpH = clamp(jumpDist * loc.hopArcRatio, hopMinArc, hopMaxArc);
    st.hopArcY = Math.sin(st.hopP * Math.PI) * jumpH;
    st.facing = target.x >= st.x ? 1 : -1;
    st.chasing = st.hopP < 1;

    if (st.hopP >= 1) {
      st.hopArcY = 0;
      st.squashX = loc.squashLand.sx;
      st.squashY = loc.squashLand.sy;
      st.chasing = false;
      st.landedEvents += 1;
      landed = true;
    }
  } else {
    const d = dist2D(st.x, st.y, anchor.x, anchor.y);
    if (d > hopTriggerDist && !isHolding) {
      // Launch parabolic full-screen leap to chase click/caret point!
      st.hopP = 0;
      st.hopStartX = st.x;
      st.hopStartY = st.y;
      st.hopTargetX = anchor.x;
      st.hopTargetY = anchor.y;
      st.facing = anchor.x >= st.x ? 1 : -1;
      st.squashX = loc.squashTakeoff.sx;
      st.squashY = loc.squashTakeoff.sy;
      st.chasing = true;
    } else {
      // Close-range patter / smooth drag-following alongside caret or cursor
      const rate = isHolding ? loc.dragFollowRate : loc.closeFollowRate;
      const alpha = clamp(1 - Math.exp(-rate * dt), 0, 1);
      const nx = lerp(st.x, anchor.x, alpha);
      const ny = lerp(st.y, anchor.y, alpha);
      st.vx = (nx - st.x) / dt;
      st.vy = (ny - st.y) / dt;
      st.x = nx;
      st.y = ny;
      st.hopArcY = 0;
      st.facing = target.x >= st.x ? 1 : -1;
      st.chasing = d > 12 * scale;
    }
  }

  return {
    anchor,
    landed,
    distToAnchorPx: dist2D(st.x, st.y, anchor.x, anchor.y),
    distToTargetPx: dist2D(st.x, st.y, target.x, target.y),
  };
}
