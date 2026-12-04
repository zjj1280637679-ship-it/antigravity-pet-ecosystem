(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;
  const registry = root.DesktopPetRoster;
  const clamp = registry?.math?.clamp || ((v, lo, hi) => Math.max(lo, Math.min(hi, v)));
  const defaultPolitePerch = registry?.math?.defaultPolitePerch || ((target) => ({ x: target.x, y: target.y, lookX: target.x, lookY: target.y }));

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
    } else if (customSpecs && typeof customSpecs === 'object') {
      for (const [state, spec] of Object.entries(customSpecs)) {
        if (!spec || typeof spec !== 'object') continue;
        map[state] = {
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

  /**
   * Resolves grid dimensions for Codex v1 (8x9 = 1536x1872) vs v2 (8x11 = 1536x2288) atlases.
   */
  function detectGridLayout(naturalWidth, naturalHeight, opts = {}) {
    const explicitCols = Number(opts.cols);
    const explicitRows = Number(opts.rows);
    const cols = explicitCols > 0 ? Math.max(1, Math.round(explicitCols)) : 8;
    let rows = explicitRows > 0 ? Math.max(1, Math.round(explicitRows)) : 11;

    if (!(explicitRows > 0) && naturalWidth > 0 && naturalHeight > 0) {
      const ratio = naturalHeight / naturalWidth;
      // 1872/1536 = 1.21875 (9 rows), 2288/1536 = 1.48958 (11 rows)
      rows = ratio < 1.35 ? 9 : 11;
    }

    const cellWidth = Number(opts.cellWidth) > 0
      ? Number(opts.cellWidth)
      : (naturalWidth > 0 ? naturalWidth / cols : 192);
    const cellHeight = Number(opts.cellHeight) > 0
      ? Number(opts.cellHeight)
      : (naturalHeight > 0 ? naturalHeight / rows : 208);

    return {
      cols,
      rows,
      cellWidth,
      cellHeight,
      hasLookRows: rows >= 11,
    };
  }

  function resolveFrameCell(rowMap, rows, cols, animState, animTime, lookSlot, reducedMotion) {
    const hasLookRows = rows >= 11;
    if (reducedMotion) {
      return { row: 0, col: 0 };
    }
    if (lookSlot >= 0 && hasLookRows) {
      return {
        row: clamp(9 + Math.floor(lookSlot / 8), 0, rows - 1),
        col: clamp(lookSlot % 8, 0, cols - 1),
      };
    }
    const spec = rowMap[animState] || DEFAULT_ROW_SPECS.idle;
    const row = clamp(spec.row, 0, rows - 1);
    const rawIdx = Math.max(0, Math.floor((animTime || 0) * spec.fps));
    const col = clamp(spec.loop ? (rawIdx % spec.frames) : Math.min(spec.frames - 1, rawIdx), 0, cols - 1);
    return { row, col };
  }

  /**
   * Pure drawing helper for a loaded Codex atlas HTMLImageElement.
   */
  function drawAtlasFrame(ctx, img, x, y, opts = {}) {
    if (!ctx || !img || !img.complete || !img.naturalWidth || !img.naturalHeight) return false;
    const alpha = clamp(opts.alpha ?? 1, 0, 1);
    if (alpha <= 0.01) return false;

    const layout = detectGridLayout(img.naturalWidth, img.naturalHeight, opts);
    const rowMap = opts.rowMap || buildRowMap(opts.rowSpecs);
    const animState = String(opts.codexState || opts.animState || 'idle');
    const animTime = Number(opts.animTime ?? opts.time ?? 0);
    const reducedMotion = Boolean(opts.reducedMotion);

    let lookSlot = typeof opts.lookSlot === 'number' ? opts.lookSlot : -1;
    if (lookSlot < 0 && layout.hasLookRows && animState === 'idle' && !reducedMotion) {
      const ldx = Number(opts.lookDx);
      const ldy = Number(opts.lookDy);
      if (Number.isFinite(ldx) && Number.isFinite(ldy) && Math.hypot(ldx, ldy) >= 38) {
        lookSlot = computeLookSlot(ldx, ldy);
      }
    }

    const { row, col } = resolveFrameCell(rowMap, layout.rows, layout.cols, animState, animTime, lookSlot, reducedMotion);
    const srcCellW = img.naturalWidth / layout.cols;
    const srcCellH = img.naturalHeight / layout.rows;
    const scale = Number(opts.scale ?? opts.desktopScale ?? 1) || 1;
    const targetH = Number(opts.targetH) > 0 ? Number(opts.targetH) : 136 * scale;
    const targetW = targetH * (layout.cellWidth / layout.cellHeight);

    ctx.save();
    ctx.globalAlpha = ctx.globalAlpha * alpha;

    if (opts.drawShadow !== false) {
      ctx.fillStyle = opts.isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(0, 0, 0, 0.28)';
      ctx.beginPath();
      ctx.ellipse(x, y + targetH * 0.44, targetW * 0.28, targetH * 0.06, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      img,
      col * srcCellW,
      row * srcCellH,
      srcCellW,
      srcCellH,
      x - targetW * 0.5,
      y - targetH * 0.52,
      targetW,
      targetH
    );
    ctx.restore();
    return true;
  }

  /**
   * Stateful loader & player for loading custom Codex atlases directly from `/api/custom-atlas` (or any URL).
   */
  function createAtlasPlayer(initialOpts = {}) {
    const rowMap = buildRowMap(initialOpts.rowSpecs);
    const meta = {
      url: '',
      cols: Number(initialOpts.cols) || 0,
      rows: Number(initialOpts.rows) || 0,
      cellWidth: Number(initialOpts.cellWidth) || 0,
      cellHeight: Number(initialOpts.cellHeight) || 0,
      accent: initialOpts.accent || '#60a5fa',
    };
    let img = null;
    let loaded = false;
    let failed = false;
    let layout = detectGridLayout(0, 0, meta);

    function load(url = '/api/custom-atlas', overrides = {}) {
      if (typeof overrides.cols === 'number') meta.cols = overrides.cols;
      if (typeof overrides.rows === 'number') meta.rows = overrides.rows;
      if (typeof overrides.cellWidth === 'number') meta.cellWidth = overrides.cellWidth;
      if (typeof overrides.cellHeight === 'number') meta.cellHeight = overrides.cellHeight;
      if (typeof overrides.accent === 'string') meta.accent = overrides.accent;

      const resolvedUrl = String(url || '/api/custom-atlas');
      meta.url = resolvedUrl;
      loaded = false;
      failed = false;

      if (typeof Image === 'undefined') return null;
      const nextImg = new Image();
      nextImg.decoding = 'async';
      nextImg.onload = () => {
        if (img !== nextImg) return;
        loaded = true;
        failed = false;
        layout = detectGridLayout(nextImg.naturalWidth, nextImg.naturalHeight, meta);
      };
      nextImg.onerror = () => {
        if (img !== nextImg) return;
        loaded = false;
        failed = true;
      };
      img = nextImg;
      nextImg.src = resolvedUrl;
      return nextImg;
    }

    function clear() {
      img = null;
      loaded = false;
      failed = false;
      meta.url = '';
    }

    function isReady() {
      return Boolean(loaded && !failed && img && img.naturalWidth > 0 && img.naturalHeight > 0);
    }

    function getInfo() {
      return {
        url: meta.url,
        loaded,
        failed,
        naturalWidth: img?.naturalWidth || 0,
        naturalHeight: img?.naturalHeight || 0,
        cols: layout.cols,
        rows: layout.rows,
        cellWidth: layout.cellWidth,
        cellHeight: layout.cellHeight,
        hasLookRows: layout.hasLookRows,
      };
    }

    function createState(pos) {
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
        headScreenPos: { x: px, y: py - 58 },
      };
    }

    function step(st, env = {}) {
      const dt = Math.min(env.dt || 0.016, 0.05);
      const ax = env.anchor?.x ?? env.x ?? st.pos.x;
      const ay = env.anchor?.y ?? env.y ?? st.pos.y;
      const dx = ax - st.pos.x;
      const dy = ay - st.pos.y;

      if (env.desktopMode !== false) {
        st.pos.x = ax;
        st.pos.y = ay;
        st.vx = env.desktopVx ?? env.vx ?? 0;
        st.vy = env.desktopVy ?? env.vy ?? 0;
      } else {
        const follow = 1 - Math.exp(-8.5 * dt);
        st.vx = (dx * follow) / Math.max(0.008, dt);
        st.vy = (dy * follow) / Math.max(0.008, dt);
        st.pos.x += dx * follow;
        st.pos.y += dy * follow;
      }

      const speed = Math.hypot(st.vx, st.vy);
      if (Math.abs(st.vx) > 12) st.facing = st.vx >= 0 ? 1 : -1;

      const requestedState = env.codexState || env.desktopState;
      let nextState = 'idle';
      if (requestedState && rowMap[requestedState]) {
        nextState = requestedState;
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
      }

      if (nextState !== st.animState) {
        st.animState = nextState;
        st.animTime = 0;
      } else {
        st.animTime += dt;
      }

      const lookX = env.anchor?.lookX ?? env.lookX ?? env.target?.x ?? st.pos.x;
      const lookY = env.anchor?.lookY ?? env.lookY ?? env.target?.y ?? st.pos.y;
      const ldx = lookX - st.pos.x;
      const ldy = lookY - st.pos.y;
      if (layout.hasLookRows && nextState === 'idle' && !env.reducedMotion && Math.hypot(ldx, ldy) >= 38) {
        st.lookSlot = computeLookSlot(ldx, ldy);
      } else {
        st.lookSlot = -1;
      }

      const scale = Number(env.desktopScale ?? env.scale ?? 1) || 1;
      const drawH = env.desktopMode === false ? 64 : 132 * scale;
      st.headScreenPos = { x: st.pos.x, y: st.pos.y - drawH * 0.54 };
    }

    function draw(ctx, x, y, opts = {}) {
      if (!isReady()) return false;
      return drawAtlasFrame(ctx, img, x, y, {
        ...opts,
        cols: opts.cols ?? layout.cols,
        rows: opts.rows ?? layout.rows,
        cellWidth: opts.cellWidth ?? layout.cellWidth,
        cellHeight: opts.cellHeight ?? layout.cellHeight,
        rowMap,
      });
    }

    function render(ctx, st, env = {}) {
      const alpha = clamp(env.alpha ?? 1, 0, 1);
      if (alpha <= 0.01) return false;
      const scale = Number(env.desktopScale ?? env.scale ?? 1) || 1;
      const targetH = env.targetH || (env.desktopMode === false ? 66 : 136 * scale);
      if (!isReady()) {
        ctx.save();
        ctx.globalAlpha = ctx.globalAlpha * alpha;
        ctx.fillStyle = meta.accent;
        ctx.beginPath();
        ctx.arc(st.pos.x, st.pos.y, targetH * 0.22, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        return false;
      }
      return draw(ctx, st.pos.x, st.pos.y, {
        alpha,
        targetH,
        isLight: env.isLight,
        reducedMotion: env.reducedMotion,
        codexState: env.codexState || st.animState,
        animTime: st.animTime,
        lookSlot: st.lookSlot,
        drawShadow: env.drawShadow,
      });
    }

    if (initialOpts.url) load(initialOpts.url);

    return { load, clear, isReady, getInfo, createState, step, draw, render };
  }

  function createSpritePetDefinition(bundle, imageUrl) {
    const explicitCols = Number(bundle.cols) || 0;
    const explicitRows = Number(bundle.rows) || 0;
    let layout = detectGridLayout(0, 0, {
      cols: explicitCols || 8,
      rows: explicitRows || 11,
      cellWidth: bundle.cellWidth,
      cellHeight: bundle.cellHeight,
    });
    const rowMap = buildRowMap(bundle.rowSpecs);
    const petId = bundle.id && String(bundle.id).startsWith('custom:')
      ? bundle.id
      : `custom:${bundle.slug || bundle.id || 'atlas'}`;
    const accent = bundle.accent || '#60a5fa';

    const img = typeof Image !== 'undefined' ? new Image() : null;
    let loaded = false;
    let failed = false;
    if (img) {
      img.decoding = 'async';
      img.onload = () => {
        loaded = true;
        failed = false;
        layout = detectGridLayout(img.naturalWidth, img.naturalHeight, {
          cols: explicitCols,
          rows: explicitRows,
          cellWidth: bundle.cellWidth,
          cellHeight: bundle.cellHeight,
        });
      };
      img.onerror = () => { failed = true; };
      img.src = imageUrl || '/api/custom-atlas';
    }

    return {
      id: petId,
      isCustomAtlas: true,
      bundleSlug: bundle.slug || bundle.id || 'atlas',
      category: 'custom',
      name: bundle.name || bundle.id || '自定义图集',
      shortName: bundle.shortName || bundle.name || bundle.id || '自制',
      tagline: bundle.description || (layout.hasLookRows ? 'Codex 9态 + 16向凝视精灵图集' : 'Codex 9态精灵图集'),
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

        const explicitState = env.codexState || env.desktopState;
        let nextState = 'idle';
        if (explicitState && rowMap[explicitState]) {
          nextState = explicitState;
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
        if (layout.hasLookRows && nextState === 'idle' && !env.reducedMotion && lookDist >= 38) {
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
        const aspect = layout.cellWidth / layout.cellHeight;
        const targetW = targetH * aspect;

        if (!loaded || failed || !img || !img.naturalWidth) {
          g.save();
          g.globalAlpha = g.globalAlpha * alpha;
          g.fillStyle = env.isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(0, 0, 0, 0.28)';
          g.beginPath();
          g.ellipse(px, py + targetH * 0.44, targetW * 0.28, targetH * 0.06, 0, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = accent;
          g.beginPath();
          g.arc(px, py, targetH * 0.22, 0, Math.PI * 2);
          g.fill();
          g.restore();
          return;
        }

        drawAtlasFrame(g, img, px, py, {
          alpha,
          targetH,
          cols: layout.cols,
          rows: layout.rows,
          cellWidth: layout.cellWidth,
          cellHeight: layout.cellHeight,
          rowMap,
          codexState: env.codexState || st.animState,
          animTime: st.animTime,
          lookSlot: st.lookSlot,
          reducedMotion: env.reducedMotion,
          isLight: env.isLight,
          drawShadow: env.drawShadow,
        });
      },
    };
  }

  const registeredCustomIds = new Set();

  function registerFromBundles(bundles, resolveAssetUrl) {
    if (!registry) return [];
    const nextIds = new Set();
    const list = Array.isArray(bundles) ? bundles : [];
    for (const b of list) {
      if (!b || !b.atlas) continue;
      const slug = b.slug || b.id;
      if (!slug) continue;
      const url = typeof resolveAssetUrl === 'function'
        ? resolveAssetUrl(slug, b.atlas)
        : `/api/custom-atlas?slug=${encodeURIComponent(slug)}&file=${encodeURIComponent(b.atlas)}`;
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

  function registerCustomAtlas(opts = {}) {
    const url = opts.url || '/api/custom-atlas';
    const def = createSpritePetDefinition({
      id: opts.id || 'atlas',
      slug: opts.slug || opts.id || 'atlas',
      name: opts.name || '自定义图集 · Custom Atlas',
      shortName: opts.shortName || '自制',
      description: opts.description || '',
      accent: opts.accent || '#60a5fa',
      cols: opts.cols || 0,
      rows: opts.rows || 0,
      cellWidth: opts.cellWidth || 0,
      cellHeight: opts.cellHeight || 0,
      rowSpecs: opts.rowSpecs,
    }, url);
    if (registry) {
      registeredCustomIds.add(def.id);
      registry.register(def);
    }
    return def;
  }

  root.DesktopPetCodexAtlas = {
    DEFAULT_ROW_SPECS,
    buildRowMap,
    computeLookSlot,
    detectGridLayout,
    drawAtlasFrame,
    createAtlasPlayer,
    createSpritePetDefinition,
    registerFromBundles,
    registerCustomAtlas,
  };
})();
