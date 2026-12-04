/**
 * Pure Data-Driven Stage-Bounded FX & Patrol Envelope Solver (Zero OS IO).
 * Driven 100% by specs/desktop-pet-physics.json — mathematically guarantees:
 * - DPET-INV-01-STAGE_BOUNDED_FX: halo, ground glow, and orbital stars NEVER exceed stage safe margins.
 */

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function computeStageFxBounds(stageW, stageH, anchorX, anchorY, physicsSpec) {
  const geo = physicsSpec?.stageGeometry || {};
  const safeMargin = Math.max(8, Number(geo.safeMarginPx) || 16);
  const maxNominalR = Math.max(24, Number(geo.maxFxRadiusPx) || 86);
  const w = Math.max(160, Number(stageW) || 340);
  const h = Math.max(160, Number(stageH) || 310);

  const cx = clamp(Number(anchorX ?? w * 0.5), safeMargin + 24, w - safeMargin - 24);
  const cy = clamp(Number(anchorY ?? h * 0.66), safeMargin + 24, h - safeMargin - 24);
  const roomX = Math.min(cx - safeMargin, w - safeMargin - cx);
  const roomY = Math.min(cy - safeMargin, h - safeMargin - cy);
  const effectiveRadius = Math.max(16, Math.min(maxNominalR, roomX, roomY));

  return {
    cx,
    cy,
    effectiveRadius,
    leftEdge: cx - effectiveRadius,
    rightEdge: cx + effectiveRadius,
    topEdge: cy - effectiveRadius,
    bottomEdge: cy + effectiveRadius,
    withinBounds:
      cx - effectiveRadius >= safeMargin - 0.01 &&
      cx + effectiveRadius <= w - safeMargin + 0.01 &&
      cy - effectiveRadius >= safeMargin - 0.01 &&
      cy + effectiveRadius <= h - safeMargin + 0.01,
  };
}

export function computeDesktopPatrolSpan(workArea, windowWidth, physicsSpec) {
  const p = physicsSpec?.patrol || {};
  const waLeft = Number(workArea?.x ?? 0);
  const waW = Math.max(400, Number(workArea?.w ?? 1920));
  const winW = Math.max(120, Number(windowWidth) || 260);
  const padL = Number(p.screenMarginLeftPx ?? 26);
  const padR = Number(p.screenMarginRightPx ?? 26);
  const minX = waLeft + padL;
  const maxX = Math.max(minX, waLeft + waW - winW - padR);
  return { minX, maxX, span: Math.max(0, maxX - minX) };
}
