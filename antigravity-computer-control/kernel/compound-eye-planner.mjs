/**
 * Pure dsh-compound-eye Native 1:1 Target-Avoidance Facet Cut Planner.
 *
 * Implements the empirically verified delivery rules from zjj1280637679-ship-it/dsh-compound-eye:
 * 1. Cut BEFORE any downscaling; deliver tiles at native 1:1 source pixels whenever <= deliveryCeiling.
 * 2. Place every cut at the midpoint of the widest free gap between declared avoid_targets.
 * 3. Never silently slice a target in half: if no free gap exists, take midpoint & report forcedCuts/straddling.
 * 4. Embed exact source rectangle & scale contract in each tile's metadata & caption.
 */

function normalizeTargets(targets, width, height) {
  if (!Array.isArray(targets)) return [];
  const out = [];
  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i];
    if (!t || typeof t !== "object") continue;
    const x = Math.max(0, Math.min(width, Math.floor(Number(t.x || 0))));
    const y = Math.max(0, Math.min(height, Math.floor(Number(t.y || 0))));
    const w = Math.max(1, Math.min(width - x, Math.ceil(Number(t.w || 1))));
    const h = Math.max(1, Math.min(height - y, Math.ceil(Number(t.h || 1))));
    out.push({ x, y, w, h, x2: x + w, y2: y + h, label: String(t.label || `target_${i}`) });
  }
  return out;
}

function targetsInsideRect(targets, rect) {
  const rx2 = rect.x + rect.w;
  const ry2 = rect.y + rect.h;
  return targets.filter((t) => t.x < rx2 && t.x2 > rect.x && t.y < ry2 && t.y2 > rect.y);
}

/**
 * Find the best cut position along axis ('x' or 'y') inside [lo, hi] that avoids all target intervals.
 * Prefers the midpoint of the widest free gap nearest the geometric midpoint.
 */
function findBestCut(lo, hi, intervals) {
  const minMargin = Math.max(16, Math.floor((hi - lo) * 0.15));
  const searchLo = lo + minMargin;
  const searchHi = hi - minMargin;
  const mid = Math.floor((lo + hi) / 2);

  if (searchHi <= searchLo) {
    return { pos: mid, forced: intervals.some((iv) => iv[0] < mid && mid < iv[1]) };
  }

  // Merge clipped forbidden intervals inside [searchLo, searchHi]
  const clipped = intervals
    .map(([a, b]) => [Math.max(searchLo, a), Math.min(searchHi, b)])
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0]);

  const merged = [];
  for (const iv of clipped) {
    if (merged.length === 0 || iv[0] > merged[merged.length - 1][1]) {
      merged.push([iv[0], iv[1]]);
    } else {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], iv[1]);
    }
  }

  // Collect free gaps inside [searchLo, searchHi]
  const gaps = [];
  let cursor = searchLo;
  for (const [a, b] of merged) {
    if (a > cursor) gaps.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (cursor < searchHi) gaps.push([cursor, searchHi]);

  if (gaps.length === 0) {
    return { pos: mid, forced: true };
  }

  // Pick widest free gap; break ties by closeness to midpoint
  let bestGap = gaps[0];
  let bestWidth = bestGap[1] - bestGap[0];
  let bestMid = Math.floor((bestGap[0] + bestGap[1]) / 2);
  let bestDist = Math.abs(bestMid - mid);

  for (let i = 1; i < gaps.length; i += 1) {
    const g = gaps[i];
    const w = g[1] - g[0];
    const gm = Math.floor((g[0] + g[1]) / 2);
    const dist = Math.abs(gm - mid);
    if (w > bestWidth || (w === bestWidth && dist < bestDist)) {
      bestGap = g;
      bestWidth = w;
      bestMid = gm;
      bestDist = dist;
    }
  }

  return { pos: bestMid, forced: false };
}

export function planCompoundEyeCuts({
  width,
  height,
  originX = 0,
  originY = 0,
  depth = 2,
  deliveryCeiling = 1568,
  avoidTargets = [],
}) {
  const W = Math.floor(Number(width));
  const H = Math.floor(Number(height));
  if (!Number.isInteger(W) || !Number.isInteger(H) || W <= 0 || H <= 0) {
    throw new Error("Compound-Eye 规划需要正整数源尺寸 width/height");
  }
  const d = Math.max(0, Math.min(5, Math.floor(Number(depth))));
  const ceiling = Math.max(128, Math.min(3840, Math.floor(Number(deliveryCeiling))));
  const targets = normalizeTargets(avoidTargets, W, H);

  const forcedCuts = [];
  const straddling = [];

  function splitRect(rect, remainingDepth, pathTag) {
    if (remainingDepth <= 0 || (rect.w < 64 && rect.h < 64)) {
      return [{ ...rect, pathTag }];
    }
    const localTargets = targetsInsideRect(targets, rect);
    // Split along the longer axis (prefer x when w >= h)
    const splitAxis = rect.w >= rect.h ? "x" : "y";
    const lo = splitAxis === "x" ? rect.x : rect.y;
    const hi = splitAxis === "x" ? rect.x + rect.w : rect.y + rect.h;
    const intervals = localTargets.map((t) => (splitAxis === "x" ? [t.x, t.x2] : [t.y, t.y2]));

    let cut = findBestCut(lo, hi, intervals);
    let chosenAxis = splitAxis;

    // If primary axis forces a cut across a target, try the orthogonal axis first!
    if (cut.forced) {
      const altAxis = splitAxis === "x" ? "y" : "x";
      const altLo = altAxis === "x" ? rect.x : rect.y;
      const altHi = altAxis === "x" ? rect.x + rect.w : rect.y + rect.h;
      const altSpan = altHi - altLo;
      if (altSpan >= 64) {
        const altIntervals = localTargets.map((t) => (altAxis === "x" ? [t.x, t.x2] : [t.y, t.y2]));
        const altCut = findBestCut(altLo, altHi, altIntervals);
        if (!altCut.forced) {
          cut = altCut;
          chosenAxis = altAxis;
        }
      }
    }

    if (cut.forced) {
      const hitLabels = localTargets
        .filter((t) => (chosenAxis === "x" ? t.x < cut.pos && cut.pos < t.x2 : t.y < cut.pos && cut.pos < t.y2))
        .map((t) => t.label);
      forcedCuts.push({ axis: chosenAxis, pos: cut.pos, rect: { ...rect }, hitLabels });
      for (const lbl of hitLabels) {
        if (!straddling.includes(lbl)) straddling.push(lbl);
      }
    }

    let leftRect;
    let rightRect;
    if (chosenAxis === "x") {
      leftRect = { x: rect.x, y: rect.y, w: cut.pos - rect.x, h: rect.h };
      rightRect = { x: cut.pos, y: rect.y, w: rect.x + rect.w - cut.pos, h: rect.h };
    } else {
      leftRect = { x: rect.x, y: rect.y, w: rect.w, h: cut.pos - rect.y };
      rightRect = { x: rect.x, y: cut.pos, w: rect.w, h: rect.y + rect.h - cut.pos };
    }

    return [
      ...splitRect(leftRect, remainingDepth - 1, `${pathTag}0`),
      ...splitRect(rightRect, remainingDepth - 1, `${pathTag}1`),
    ];
  }

  const rawTiles = splitRect({ x: 0, y: 0, w: W, h: H }, d, "f");

  const tiles = rawTiles.map((t, idx) => {
    const maxDim = Math.max(t.w, t.h);
    const scale = maxDim > ceiling ? ceiling / maxDim : 1.0;
    const outW = Math.max(1, Math.round(t.w * scale));
    const outH = Math.max(1, Math.round(t.h * scale));
    const deliveryScale = scale === 1.0 ? "source_px_1to1" : `downscaled_${scale.toFixed(3)}`;
    const screenX = originX + t.x;
    const screenY = originY + t.y;
    return {
      index: idx,
      id: `tile_${idx}_x${t.x}_y${t.y}_w${t.w}_h${t.h}`,
      crop: { x: t.x, y: t.y, w: t.w, h: t.h },
      screenRect: { x: screenX, y: screenY, w: t.w, h: t.h },
      outputSize: { w: outW, h: outH },
      scaleX: Number((t.w / outW).toFixed(6)),
      scaleY: Number((t.h / outH).toFixed(6)),
      deliveryScale,
      caption: `[tile ${idx}] src=(${t.x},${t.y},${t.w}x${t.h}) screen=(${screenX},${screenY}) ${deliveryScale}`,
    };
  });

  return {
    sourceSize: { w: W, h: H },
    origin: { x: originX, y: originY },
    depth: d,
    deliveryCeiling: ceiling,
    tileCount: tiles.length,
    tiles,
    report: {
      forcedCuts,
      straddling,
      allTargetsPreservedIntact: straddling.length === 0,
      native1to1Count: tiles.filter((t) => t.deliveryScale === "source_px_1to1").length,
    },
  };
}
