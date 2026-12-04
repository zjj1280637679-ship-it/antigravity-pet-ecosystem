(() => {
  // Pure, zero-DOM, data-driven Idle Perch & Open-Sky Horizon Geometry Solver.
  // Driven 100% by specs/perch-geometry.json (via LiveCanvasPetSpecs).

  const FALLBACK_SPEC = {
    defaults: {
      padRight: 54,
      padBottom: 52,
      maxRightRatio: 0.28,
      minX: 48,
      minRightEdgeGap: 40,
      minY: 96,
      minBottomEdgeGap: 38,
      skyMinClearance: 156,
      skyExtraMargin: 102,
      skyHorizonGap: 18,
      skyTopFloor: 108,
      pointerFreshSec: 3.2,
      grounded: false,
      drift: { ampX: 5, freqX: 0.85, ampY: 3.5, freqY: 1.25 },
      restLookOffset: { dx: -90, dy: -16 },
    },
    profiles: [],
  };

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function matchProfile(spec, { petId, variantId, isCustomAtlas }) {
    const profiles = Array.isArray(spec.profiles) ? spec.profiles : [];
    for (let i = 0; i < profiles.length; i++) {
      const prof = profiles[i];
      const m = prof.match || {};
      if (m.isCustomAtlas === true && !isCustomAtlas) continue;
      if (m.petId && m.petId !== petId) continue;
      if (m.variantId && m.variantId !== variantId) continue;
      return prof;
    }
    return null;
  }

  function solveIdlePerch({
    petId = '',
    variantId = '',
    isCustomAtlas = false,
    viewport = { width: 420, height: 560 },
    openTopHorizon = 0,
    time = 0,
    reducedMotion = false,
    pointer = null,
    spec = null,
  } = {}) {
    const geoSpec = spec || (typeof globalThis !== 'undefined' && globalThis.LiveCanvasPetSpecs?.perchGeometry) || FALLBACK_SPEC;
    const def = geoSpec.defaults || FALLBACK_SPEC.defaults;
    const prof = matchProfile(geoSpec, { petId, variantId, isCustomAtlas });
    const cfg = {
      ...def,
      ...(prof || {}),
      drift: { ...(def.drift || {}), ...(prof?.drift || {}) },
      restLookOffset: { ...(def.restLookOffset || {}), ...(prof?.restLookOffset || {}) },
    };

    const vw = Math.max(120, Number(viewport?.width) || 420);
    const vh = Math.max(120, Number(viewport?.height) || 560);
    const padRight = Math.min(cfg.padRight, Math.round(vw * (cfg.maxRightRatio ?? 0.28)));
    const padBottom = Math.min(cfg.padBottom, Math.round(vh * 0.25));

    const minX = Math.min(cfg.minX ?? 48, vw * 0.45);
    const maxX = Math.max(minX, vw - Math.min(cfg.minRightEdgeGap ?? 40, vw * 0.2));
    const baseX = clamp(vw - padRight, minX, maxX);

    const horizon = Math.max(0, Number(openTopHorizon) || 0);
    const minSkyNeeded = Math.max(cfg.skyMinClearance ?? 156, padBottom + (cfg.skyExtraMargin ?? 102));
    const minYLower = Math.min(cfg.minY ?? 96, vh * 0.65);
    const maxYLower = Math.max(minYLower, vh - Math.min(cfg.minBottomEdgeGap ?? 38, vh * 0.2));
    const skyTopFloor = Math.min(cfg.skyTopFloor ?? 108, maxYLower);

    let strategy = 'lower_right';
    let baseY = clamp(vh - padBottom, minYLower, maxYLower);
    let reason = '待机画布或满屏代码视图，栖息在右下开阔角以避让主体内容';

    if (horizon >= minSkyNeeded) {
      strategy = 'sky_horizon';
      baseY = clamp(horizon - padBottom - (cfg.skyHorizonGap ?? 18), skyTopFloor, maxYLower);
      reason = `检测到代码地平线上方存在 ${Math.round(horizon)}px 开阔星域（>= ${minSkyNeeded}px），零遮挡栖息于边界上方`;
    }

    let x = baseX;
    let y = baseY;
    if (!reducedMotion && !cfg.grounded) {
      const ampX = cfg.drift.maxAmpXRatio
        ? Math.min(cfg.drift.ampX ?? 5, vw * cfg.drift.maxAmpXRatio)
        : (cfg.drift.ampX ?? 5);
      const ampY = cfg.drift.ampY ?? 3.5;
      x = clamp(baseX + Math.sin(time * (cfg.drift.freqX ?? 0.85)) * ampX, minX, maxX);
      y = clamp(baseY + Math.cos(time * (cfg.drift.freqY ?? 1.25)) * ampY, Math.min(skyTopFloor, minYLower), maxYLower);
    }

    const pointerFreshSec = cfg.pointerFreshSec ?? 3.2;
    const pointerGazeActive = Boolean(
      !reducedMotion &&
      pointer &&
      typeof pointer.seenAt === 'number' &&
      (time - pointer.seenAt) >= 0 &&
      (time - pointer.seenAt) < pointerFreshSec
    );

    const lookX = pointerGazeActive ? pointer.x : (x + (cfg.restLookOffset.dx ?? -90));
    const lookY = pointerGazeActive ? pointer.y : (y + (cfg.restLookOffset.dy ?? -16));

    return {
      x,
      y,
      lookX,
      lookY,
      meta: {
        profileId: prof?.id || 'default',
        strategy,
        reason,
        grounded: Boolean(cfg.grounded),
        openTopHorizon: Math.round(horizon),
        minSkyNeeded,
        pointerGazeActive,
        bounds: { minX: Math.round(minX), maxX: Math.round(maxX), minY: Math.round(Math.min(skyTopFloor, minYLower)), maxY: Math.round(maxYLower) },
      },
    };
  }

  const api = { solveIdlePerch, matchProfile };
  if (typeof window !== 'undefined') window.LiveCanvasPerchSolver = api;
  if (typeof globalThis !== 'undefined') globalThis.LiveCanvasPerchSolver = api;
})();
