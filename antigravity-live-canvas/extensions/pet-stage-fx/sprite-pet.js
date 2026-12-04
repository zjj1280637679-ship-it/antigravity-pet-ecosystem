(() => {
  const registry = window.LiveCanvasPetRegistry;
  if (!registry) return;

  const { clamp, defaultPolitePerch } = registry.math;

  // Codex work-pets v1 (8x9 = 1536x1872) & v2 extended (8x11 = 1536x2288) standard contract
  const DEFAULT_ROW_SPECS = {
    idle:            { row: 0, frames: 6, fps: 6,  loop: true },
    'running-right': { row: 1, frames: 8, fps: 12, loop: true },
    'running-left':  { row: 2, frames: 8, fps: 12, loop: true },
    waving:          { row: 3, frames: 4, fps: 8,  loop: false },
    jumping:         { row: 4, frames: 5, fps: 10, loop: false },
    failed:          { row: 5, frames: 8, fps: 10, loop: true },
    waiting:         { row: 6, frames: 6, fps: 6,  loop: true },
    running:         { row: 7, frames: 6, fps: 9,  loop: true },
    review:          { row: 8, frames: 6, fps: 7,  loop: true },
  };

  function buildRowMap(customSpecs) {
    const map = {};
    for (const [k, v] of Object.entries(DEFAULT_ROW_SPECS)) {
      map[k] = { ...v };
    }
    if (Array.isArray(customSpecs)) {
      for (const spec of customSpecs) {
        if (!spec || typeof spec.state !== 'string') continue;
        map[spec.state] = {
          row: Number(spec.row) || 0,
          frames: Math.max(1, Number(spec.frames) || 1),
          fps: Math.max(1, Number(spec.fps) || 8),
          loop: spec.loop !== false,
        };
      }
    }
    return map;
  }

  /**
   * Computes clockwise 16-direction look slot (0..15) matching Codex work-pets v2 contract:
   * 0 = 000° (up), 4 = 090° (right), 8 = 180° (down), 12 = 270° (left).
   */
  function computeLookSlot(dx, dy) {
    const rad = Math.atan2(dx, -dy);
    const deg = ((rad * 180) / Math.PI + 360) % 360;
    return Math.round(deg / 22.5) % 16;
  }

  function createSpritePetDefinition(bundle, imageUrl) {
    const cols = Math.max(1, Number(bundle.cols) || 8);
    const rows = Math.max(1, Number(bundle.rows) || 11);
    const cellW = Math.max(16, Number(bundle.cellWidth) || 192);
    const cellH = Math.max(16, Number(bundle.cellHeight) || 208);
    const rowMap = buildRowMap(bundle.rowSpecs);
    const hasLookRows = rows >= 11;
    const petId = `custom:${bundle.slug || bundle.id}`;
    const accent = bundle.accent || '#60a5fa';

    const img = new Image();
    img.decoding = 'async';
    let loaded = false;
    let failed = false;
    img.onload = () => { loaded = true; failed = false; };
    img.onerror = () => { failed = true; };
    img.src = imageUrl;

    return {
      id: petId,
      isCustomAtlas: true,
      bundleSlug: bundle.slug || bundle.id,
      category: 'custom',
      name: bundle.name || bundle.id,
      shortName: bundle.shortName || bundle.name || bundle.id,
      tagline: bundle.description || (hasLookRows ? 'Codex 9态 + 16向凝视精灵图集' : 'Codex 9态精灵图集'),
      accent,
      accentLight: accent,
      icon: '◈',

      createState(pos) {
        const px = pos?.x ?? 140;
        const py = pos?.y ?? 180;
        return {
          pos: { x: px, y: py },
          vx: 0,
          vy: 0,
          facing: 1,
          animState: 'idle',
          animTime: 0,
          lookSlot: -1,
          headScreenPos: { x: px, y: py - 40 },
        };
      },

      computeAnchor(target, vp) {
        return defaultPolitePerch(target, vp, { dx: 42, dy: -6, flipDy: -20, padX: 34, padY: 36 });
      },

      step(st, env) {
        const dt = Math.min(env.dt || 0.016, 0.05);
        const ax = env.anchor?.x ?? st.pos.x;
        const ay = env.anchor?.y ?? st.pos.y;
        const dx = ax - st.pos.x;
        const dy = ay - st.pos.y;

        if (env.desktopMode) {
          st.pos.x = ax;
          st.pos.y = ay;
          st.vx = env.desktopVx || 0;
          st.vy = env.desktopVy || 0;
        } else {
          const follow = 1 - Math.exp(-8.5 * dt);
          st.vx = (dx * follow) / Math.max(0.008, dt);
          st.vy = (dy * follow) / Math.max(0.008, dt);
          st.pos.x += dx * follow;
          st.pos.y += dy * follow;
        }

        const speed = Math.hypot(st.vx, st.vy);
        if (Math.abs(st.vx) > 12) st.facing = st.vx >= 0 ? 1 : -1;

        let nextState = 'idle';
        if (env.desktopState && rowMap[env.desktopState]) {
          nextState = env.desktopState;
        } else if (env.activityPhase === 'error') {
          nextState = 'failed';
        } else if (env.activityPhase === 'waiting') {
          nextState = 'waiting';
        } else if (env.mode === 'done') {
          nextState = 'jumping';
        } else if (env.mode === 'gen' || env.mode === 'del' || env.mode === 'insert' || env.casting) {
          nextState = 'running';
        } else if (env.activityPhase === 'reading' || env.activityPhase === 'searching') {
          nextState = 'review';
        } else if (speed > 42 && Math.abs(st.vx) > Math.abs(st.vy) * 0.7) {
          nextState = st.vx >= 0 ? 'running-right' : 'running-left';
        } else {
          nextState = 'idle';
        }

        if (nextState !== st.animState) {
          st.animState = nextState;
          st.animTime = 0;
        } else {
          st.animTime += dt;
        }

        const lookX = env.anchor?.lookX ?? env.target?.x ?? st.pos.x;
        const lookY = env.anchor?.lookY ?? env.target?.y ?? st.pos.y;
        const ldx = lookX - st.pos.x;
        const ldy = lookY - st.pos.y;
        const lookDist = Math.hypot(ldx, ldy);
        if (hasLookRows && nextState === 'idle' && !env.reducedMotion && lookDist >= 38) {
          st.lookSlot = computeLookSlot(ldx, ldy);
        } else {
          st.lookSlot = -1;
        }

        const drawH = env.desktopMode ? (env.desktopScale ? 132 * env.desktopScale : 132) : 64;
        st.headScreenPos = { x: st.pos.x, y: st.pos.y - drawH * 0.54 };
      },

      render(g, st, env) {
        const alpha = clamp(env.alpha ?? 1, 0, 1);
        if (alpha <= 0.01) return;

        const px = st.pos.x;
        const py = st.pos.y;
        const targetH = env.desktopMode ? (env.desktopScale ? 136 * env.desktopScale : 136) : 66;
        const aspect = cellW / cellH;
        const targetW = targetH * aspect;

        g.save();
        g.globalAlpha = g.globalAlpha * alpha;

        // Ground shadow ellipse
        g.fillStyle = env.isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(0, 0, 0, 0.28)';
        g.beginPath();
        g.ellipse(px, py + targetH * 0.44, targetW * 0.28, targetH * 0.06, 0, 0, Math.PI * 2);
        g.fill();

        if (!loaded || failed || !img.naturalWidth) {
          g.fillStyle = accent;
          g.beginPath();
          g.arc(px, py, targetH * 0.22, 0, Math.PI * 2);
          g.fill();
          g.restore();
          return;
        }

        const srcCellW = img.naturalWidth / cols;
        const srcCellH = img.naturalHeight / rows;
        let row = 0;
        let col = 0;

        if (env.reducedMotion) {
          row = 0;
          col = 0;
        } else if (st.lookSlot >= 0 && hasLookRows) {
          row = 9 + Math.floor(st.lookSlot / 8);
          col = st.lookSlot % 8;
        } else {
          const spec = rowMap[st.animState] || DEFAULT_ROW_SPECS.idle;
          row = clamp(spec.row, 0, rows - 1);
          const rawIdx = Math.floor(st.animTime * spec.fps);
          col = spec.loop ? (rawIdx % spec.frames) : Math.min(spec.frames - 1, rawIdx);
          col = clamp(col, 0, cols - 1);
        }

        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        g.drawImage(
          img,
          col * srcCellW,
          row * srcCellH,
          srcCellW,
          srcCellH,
          px - targetW * 0.5,
          py - targetH * 0.52,
          targetW,
          targetH
        );
        g.restore();
      },
    };
  }

  const registeredCustomIds = new Set();

  function registerFromBundles(bundles, resolveAssetUrl) {
    const nextIds = new Set();
    const list = Array.isArray(bundles) ? bundles : [];
    for (const b of list) {
      if (!b || !b.atlas) continue;
      const slug = b.slug || b.id;
      if (!slug) continue;
      const url = typeof resolveAssetUrl === 'function'
        ? resolveAssetUrl(slug, b.atlas)
        : `/api/custom-bundle-asset?slug=${encodeURIComponent(slug)}&file=${encodeURIComponent(b.atlas)}`;
      const def = createSpritePetDefinition(b, url);
      nextIds.add(def.id);
      registeredCustomIds.add(def.id);
      registry.register(def);
    }
    for (const oldId of [...registeredCustomIds]) {
      if (!nextIds.has(oldId)) {
        registeredCustomIds.delete(oldId);
        if (typeof registry.unregister === 'function') registry.unregister(oldId);
      }
    }
    return [...nextIds];
  }

  window.LiveCanvasSpritePet = {
    DEFAULT_ROW_SPECS,
    computeLookSlot,
    createSpritePetDefinition,
    registerFromBundles,
  };
})();
