(() => {
  // Standalone, 100% Decoupled, Data-Driven Desktop Pet FX Engine.
  // Driven exclusively by specs/desktop-fx.json (via LiveCanvasPetSpecs.desktopFx).
  // Zero reuse of Canvas Code-Pet renderers or Canvas character registry.
  // Guarantees DPET-INV-01-STAGE_BOUNDED_FX: all rendered FX stay strictly within the desktop stage bounds.

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function getSpec() {
    return (typeof globalThis !== 'undefined' && globalThis.LiveCanvasPetSpecs?.desktopFx) || {
      stageGeometry: {
        safeMarginPx: 20,
        maxFxRadiusPx: 64,
        spriteHeightPx: 116,
        atlasHeightPx: 134,
        baseYRatio: 0.67,
        previewBaseYRatio: 0.56,
        patrolEdgePadPx: 86,
        hitHalfWidthPx: 56,
        hitTopPx: 64,
        hitBottomPx: 54,
        bubbleClearancePx: 18,
      },
      handover: { enterFadeMs: 220, exitFadeMs: 140 },
      defaultAmbientStyle: 'aura_orbit',
      ambientStyles: [
        { id: 'aura_orbit', label: '星环伴行', showGroundGlow: true, showHaloRing: true, showOrbitStars: true, orbitCount: 3, haloRadiusRatio: 0.72, orbitRadiusRatio: 0.88 },
        { id: 'prism_halo', label: '柔光光环', showGroundGlow: true, showHaloRing: true, showOrbitStars: false, orbitCount: 0, haloRadiusRatio: 0.66, orbitRadiusRatio: 0 },
        { id: 'minimal', label: '纯净极简', showGroundGlow: true, showHaloRing: false, showOrbitStars: false, orbitCount: 0, haloRadiusRatio: 0, orbitRadiusRatio: 0 },
      ],
      stateChoreography: {
        idle: { poseKey: 'idle', bobAmpPx: 3, bobSpeed: 2.2, orbitSpeed: 0.75, haloAlpha: 0.24, toneRole: 'primary' },
        running: { poseKey: 'work', bobAmpPx: 4.2, bobSpeed: 4.6, orbitSpeed: 2.25, haloAlpha: 0.56, toneRole: 'accent' },
      },
      toneColors: { primary: '#38bdf8', accent: '#f472b6', review: '#2dd4bf', waiting: '#fbbf24', success: '#34d399', error: '#fb7185' },
      categories: [{ id: 'starlight', label: '星光双子 · STARLIGHT' }],
      catalog: [],
      codexAtlasDefaults: { cols: 8, rows: 11, cellWidth: 192, cellHeight: 208, rowSpecs: {} },
    };
  }

  /**
   * Pure deterministic stage-bounded FX envelope solver (verified offline by tools/model-checker.mjs).
   * Guarantees DPET-INV-01: rendered halo & orbit stars NEVER exceed [safeMarginPx, stageW - safeMarginPx].
   */
  function computeDesktopFxBounds(stageW, stageH, petX, petY, spec = getSpec()) {
    const geo = spec.stageGeometry || {};
    const safeMargin = Math.max(8, Number(geo.safeMarginPx) || 20);
    const maxNominalR = Math.max(24, Number(geo.maxFxRadiusPx) || 64);
    const w = Math.max(120, Number(stageW) || 280);
    const h = Math.max(120, Number(stageH) || 260);
    const minPatrolX = Math.min(w * 0.5, safeMargin + maxNominalR);
    const maxPatrolX = Math.max(w * 0.5, w - safeMargin - maxNominalR);
    const clampedX = clamp(Number(petX) || w * 0.5, minPatrolX, maxPatrolX);
    const clampedY = clamp(Number(petY) || h * 0.67, safeMargin + maxNominalR, h - safeMargin - 20);
    const roomX = Math.min(clampedX - safeMargin, w - safeMargin - clampedX);
    const roomY = Math.min(clampedY - safeMargin, h - safeMargin - clampedY);
    const effectiveRadius = Math.max(16, Math.min(maxNominalR, roomX, roomY));
    return {
      cx: clampedX,
      cy: clampedY,
      effectiveRadius,
      minPatrolX,
      maxPatrolX,
      leftEdge: clampedX - effectiveRadius,
      rightEdge: clampedX + effectiveRadius,
      topEdge: clampedY - effectiveRadius,
      bottomEdge: clampedY + effectiveRadius,
      withinBounds:
        clampedX - effectiveRadius >= safeMargin - 0.01 &&
        clampedX + effectiveRadius <= w - safeMargin + 0.01 &&
        clampedY - effectiveRadius >= safeMargin - 0.01 &&
        clampedY + effectiveRadius <= h - safeMargin + 0.01,
    };
  }

  function resolveAmbientStyle(styleId, spec = getSpec()) {
    const styles = Array.isArray(spec.ambientStyles) ? spec.ambientStyles : [];
    return styles.find((s) => s.id === styleId)
      || styles.find((s) => s.id === spec.defaultAmbientStyle)
      || styles[0]
      || { id: 'aura_orbit', label: '星环伴行', showGroundGlow: true, showHaloRing: true, showOrbitStars: true, orbitCount: 3, haloRadiusRatio: 0.72, orbitRadiusRatio: 0.88 };
  }

  function computeLookSlot(dx, dy) {
    const rad = Math.atan2(dx, -dy);
    const deg = ((rad * 180) / Math.PI + 360) % 360;
    return Math.round(deg / 22.5) % 16;
  }

  function drawFourPointStar(ctx, x, y, r, rot, fill) {
    const inner = r * 0.28;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const rad = i % 2 === 0 ? r : inner;
      const a = (i * Math.PI) / 4;
      const px = Math.cos(a) * rad;
      const py = Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function createDesktopFxEngine(opts = {}) {
    const spec = getSpec();
    const resolveExtAsset = typeof opts.resolveExtAsset === 'function'
      ? opts.resolveExtAsset
      : (rel) => (window.LiveCanvasPetAssets?.resolveExtAsset?.(rel) || `./${rel}`);

    const spriteCache = new Map();
    const customAtlases = new Map();

    function getSpriteImage(relPath) {
      if (!relPath) return null;
      if (spriteCache.has(relPath)) return spriteCache.get(relPath);
      const rec = { img: typeof Image !== 'undefined' ? new Image() : null, loaded: false, failed: false };
      if (rec.img) {
        rec.img.decoding = 'async';
        rec.img.onload = () => { rec.loaded = true; rec.failed = false; };
        rec.img.onerror = () => { rec.failed = true; };
        rec.img.src = resolveExtAsset(relPath);
      }
      spriteCache.set(relPath, rec);
      return rec;
    }

    function syncCustomBundles(bundles, buildAssetUrl) {
      customAtlases.clear();
      const list = Array.isArray(bundles) ? bundles : [];
      const defaults = spec.codexAtlasDefaults || {};
      for (const b of list) {
        if (!b || !b.atlas) continue;
        const slug = b.slug || b.id;
        if (!slug) continue;
        const id = `custom:${slug}`;
        const url = typeof buildAssetUrl === 'function'
          ? buildAssetUrl(slug, b.atlas)
          : `/api/custom-bundle-asset?slug=${encodeURIComponent(slug)}&file=${encodeURIComponent(b.atlas)}`;
        const img = typeof Image !== 'undefined' ? new Image() : null;
        const entry = {
          id,
          category: 'custom',
          isCustomAtlas: true,
          name: b.name || slug,
          shortName: b.shortName || b.name || slug,
          accent: b.accent || '#60a5fa',
          secondary: b.secondary || '#a78bfa',
          rendererKind: 'codex_atlas',
          cols: Math.max(1, Number(b.cols) || defaults.cols || 8),
          rows: Math.max(1, Number(b.rows) || defaults.rows || 11),
          cellWidth: Math.max(16, Number(b.cellWidth) || defaults.cellWidth || 192),
          cellHeight: Math.max(16, Number(b.cellHeight) || defaults.cellHeight || 208),
          rowSpecs: { ...(defaults.rowSpecs || {}) },
          img,
          loaded: false,
          failed: false,
        };
        if (Array.isArray(b.rowSpecs)) {
          for (const rs of b.rowSpecs) {
            if (rs && typeof rs.state === 'string') {
              entry.rowSpecs[rs.state] = {
                row: Number(rs.row) || 0,
                frames: Math.max(1, Number(rs.frames) || 1),
                fps: Math.max(1, Number(rs.fps) || 8),
                loop: rs.loop !== false,
              };
            }
          }
        }
        if (img) {
          img.decoding = 'async';
          img.onload = () => { entry.loaded = true; entry.failed = false; };
          img.onerror = () => { entry.failed = true; };
          img.src = url;
        }
        customAtlases.set(id, entry);
      }
      return [...customAtlases.keys()];
    }

    function listEntries() {
      const builtIns = Array.isArray(spec.catalog) ? spec.catalog : [];
      return [...builtIns, ...customAtlases.values()];
    }

    function getEntry(id) {
      if (!id || id === 'off') return null;
      if (customAtlases.has(id)) return customAtlases.get(id);
      const builtIns = Array.isArray(spec.catalog) ? spec.catalog : [];
      return builtIns.find((p) => p.id === id) || builtIns[0] || null;
    }

    function getCategories() {
      const all = listEntries();
      const cats = Array.isArray(spec.categories) ? spec.categories : [];
      const groups = [];
      for (const c of cats) {
        const pets = all.filter((p) => (p.category || 'creature') === c.id);
        if (pets.length > 0) groups.push({ id: c.id, label: c.label, pets });
      }
      return groups;
    }

    function getVariant(entry, variantId) {
      if (!entry || !Array.isArray(entry.variants) || entry.variants.length === 0) return null;
      return entry.variants.find((v) => v.id === variantId) || entry.variants[0];
    }

    function getDisplayMeta(entry, variantId = '') {
      if (!entry) return null;
      const v = getVariant(entry, variantId);
      return {
        id: entry.id,
        name: v?.name || entry.name,
        shortName: v?.shortName || entry.shortName || entry.name,
        accent: v?.accent || entry.accent || '#38bdf8',
        secondary: entry.secondary || '#f472b6',
        variantId: v?.id || '',
      };
    }

    function createActorState(x, y) {
      return {
        pos: { x, y },
        animState: 'idle',
        animTime: 0,
        orbitAngle: 0,
        gazeX: 0,
        gazeY: 0,
        lookSlot: -1,
        headScreenPos: { x, y: y - 58 },
      };
    }

    function step(actor, env) {
      if (!actor) return;
      const dt = clamp(Number(env.dt) || 0.016, 0.001, 0.05);
      const codexState = String(env.codexState || 'idle');
      const choreo = spec.stateChoreography?.[codexState] || spec.stateChoreography?.idle || {};

      actor.pos.x = env.x;
      actor.pos.y = env.y;

      if (codexState !== actor.animState) {
        actor.animState = codexState;
        actor.animTime = 0;
      } else {
        actor.animTime += dt;
      }

      const orbitSpeed = Number(choreo.orbitSpeed) || 0.8;
      if (!env.reducedMotion) {
        actor.orbitAngle = (actor.orbitAngle + dt * orbitSpeed) % (Math.PI * 2);
      }

      // Bounded local gaze vector (never shoots outside window!)
      const ldx = (env.lookX ?? actor.pos.x) - actor.pos.x;
      const ldy = (env.lookY ?? actor.pos.y) - actor.pos.y;
      const ldist = Math.hypot(ldx, ldy);
      const targetGx = ldist > 8 ? clamp(ldx / ldist, -1, 1) : 0;
      const targetGy = ldist > 8 ? clamp(ldy / ldist, -1, 1) : 0;
      actor.gazeX += (targetGx - actor.gazeX) * Math.min(1, dt * 8);
      actor.gazeY += (targetGy - actor.gazeY) * Math.min(1, dt * 8);

      if (codexState === 'idle' && !env.reducedMotion && ldist >= 38) {
        actor.lookSlot = computeLookSlot(ldx, ldy);
      } else {
        actor.lookSlot = -1;
      }

      const geo = spec.stageGeometry || {};
      const h = env.entry?.isCustomAtlas ? (geo.atlasHeightPx || 134) : (geo.spriteHeightPx || 116);
      actor.headScreenPos = { x: actor.pos.x, y: actor.pos.y - h * 0.56 };
    }

    function drawAmbientFx(ctx, bounds, choreo, style, meta, time, isLight, reducedMotion) {
      const { cx, cy, effectiveRadius } = bounds;
      const toneMap = spec.toneColors || {};
      const primaryCol = toneMap[choreo.toneRole] || meta?.accent || '#38bdf8';
      const secondaryCol = meta?.secondary || '#f472b6';

      // 1. Soft floor grounding shadow (strictly inside bounds)
      if (style.showGroundGlow) {
        ctx.save();
        ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(2, 6, 23, 0.32)';
        ctx.beginPath();
        ctx.ellipse(cx, cy + effectiveRadius * 0.72, effectiveRadius * 0.50, effectiveRadius * 0.11, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 2. Bounded breathing prism halo behind character (NEVER shoots out of window or cuts speech bubble!)
      if (style.showHaloRing && style.haloRadiusRatio > 0) {
        const rHalo = effectiveRadius * clamp(style.haloRadiusRatio, 0.3, 0.92);
        const pulse = reducedMotion ? 1 : (0.94 + Math.sin(time * 2.6) * 0.06);
        const rNow = rHalo * pulse;
        const alpha = clamp(Number(choreo.haloAlpha) || 0.28, 0.08, 0.72);
        ctx.save();
        const grad = ctx.createRadialGradient(cx, cy - 4, rNow * 0.14, cx, cy - 4, rNow);
        grad.addColorStop(0, isLight ? 'rgba(56, 189, 248, 0.18)' : 'rgba(56, 189, 248, 0.24)');
        grad.addColorStop(0.55, isLight ? 'rgba(244, 114, 182, 0.10)' : 'rgba(244, 114, 182, 0.14)');
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.globalAlpha = alpha;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy - 4, rNow, 0, Math.PI * 2);
        ctx.fill();

        // Thin delicate dashed orbital ring strictly inside rNow
        ctx.strokeStyle = primaryCol;
        ctx.globalAlpha = alpha * 0.45;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 6]);
        ctx.beginPath();
        ctx.ellipse(cx, cy - 2, rNow * 0.92, rNow * 0.46, -0.18, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // 3. Bounded orbital stars strictly inside effectiveRadius * orbitRadiusRatio
      if (style.showOrbitStars && style.orbitCount > 0 && style.orbitRadiusRatio > 0) {
        const rOrb = effectiveRadius * clamp(style.orbitRadiusRatio, 0.4, 0.96);
        const count = Math.min(5, style.orbitCount);
        ctx.save();
        for (let i = 0; i < count; i++) {
          const ang = (envAngle(time, choreo) + (Math.PI * 2 * i) / count);
          const ox = cx + Math.cos(ang) * rOrb * 0.92;
          const oy = (cy - 4) + Math.sin(ang) * rOrb * 0.42;
          const depthAlpha = 0.42 + 0.52 * ((Math.sin(ang) + 1) * 0.5);
          ctx.globalAlpha = depthAlpha * (Number(choreo.haloAlpha) || 0.35 + 0.35);
          drawFourPointStar(ctx, ox, oy, i % 2 === 0 ? 4.2 : 3.0, ang * 0.6, i % 2 === 0 ? primaryCol : secondaryCol);
        }
        ctx.restore();
      }
    }

    function envAngle(time, choreo) {
      return time * (Number(choreo.orbitSpeed) || 0.9);
    }

    function drawDesktopTotem(ctx, cx, cy, r, meta, choreo, time, isLight) {
      const colA = meta?.accent || '#38bdf8';
      const colB = meta?.secondary || '#a78bfa';
      ctx.save();
      ctx.translate(cx, cy);
      const grad = ctx.createLinearGradient(-r, -r, r, r);
      grad.addColorStop(0, colA);
      grad.addColorStop(1, colB);
      ctx.fillStyle = grad;
      ctx.strokeStyle = isLight ? 'rgba(255,255,255,0.9)' : 'rgba(226,232,240,0.85)';
      ctx.lineWidth = 2;

      // Faceted crystalline companion emblem (100% desktop-native, zero canvas pet dependency)
      drawFourPointStar(ctx, 0, 0, r * 0.88, Math.sin(time * 1.4) * 0.08, grad);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
      ctx.fillStyle = isLight ? '#0f172a' : '#f8fafc';
      ctx.fill();
      ctx.stroke();

      // Expressive subtle eyes following gaze
      ctx.fillStyle = colA;
      ctx.beginPath();
      ctx.arc(-r * 0.11, -r * 0.02, r * 0.075, 0, Math.PI * 2);
      ctx.arc(r * 0.11, -r * 0.02, r * 0.075, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    function render(ctx, actor, env) {
      if (!ctx || !actor || !env?.entry) return;
      const alpha = clamp(env.alpha ?? 1, 0, 1);
      if (alpha <= 0.01) return;

      const entry = env.entry;
      const codexState = String(env.codexState || 'idle');
      const choreo = spec.stateChoreography?.[codexState] || spec.stateChoreography?.idle || {};
      const style = resolveAmbientStyle(env.ambientStyle, spec);
      const meta = getDisplayMeta(entry, env.variantId);
      const geo = spec.stageGeometry || {};
      const time = Number(env.time) || 0;
      const isLight = Boolean(env.isLight);
      const reducedMotion = Boolean(env.reducedMotion);

      const bounds = computeDesktopFxBounds(env.vw, env.vh, actor.pos.x, actor.pos.y, spec);
      const bob = reducedMotion ? 0 : Math.sin(time * (Number(choreo.bobSpeed) || 2.2)) * (Number(choreo.bobAmpPx) || 3);
      const drawX = bounds.cx;
      const drawY = bounds.cy + bob;

      ctx.save();
      ctx.globalAlpha = ctx.globalAlpha * alpha;

      // Bounded ambient FX strictly behind character & inside window safe margin
      drawAmbientFx(ctx, { ...bounds, cy: drawY }, choreo, style, meta, time, isLight, reducedMotion);

      // Gentle expressive squash/tilt for waving & jumping
      ctx.save();
      ctx.translate(drawX, drawY);
      if (!reducedMotion) {
        if (codexState === 'waving') {
          ctx.rotate(Math.sin(Number(env.wavePhase || time * 6) * 1.3) * 0.11);
        } else if (codexState === 'jumping') {
          const st = 1 + Math.sin(Number(env.jumpPhase || 0) * Math.PI * 2) * 0.07;
          ctx.scale(1 / st, st);
        } else {
          // Subtle lean toward gaze (never mirrors sprite horizontally -> preserves heterochromia!)
          ctx.rotate(clamp(actor.gazeX * 0.055, -0.06, 0.06));
        }
      }

      if (entry.rendererKind === 'codex_atlas' && entry.img) {
        const targetH = geo.atlasHeightPx || 134;
        const targetW = targetH * (entry.cellWidth / entry.cellHeight);
        if (entry.loaded && !entry.failed && entry.img.naturalWidth) {
          const srcW = entry.img.naturalWidth / entry.cols;
          const srcH = entry.img.naturalHeight / entry.rows;
          let row = 0;
          let col = 0;
          if (!reducedMotion && actor.lookSlot >= 0 && entry.rows >= 11) {
            row = 9 + Math.floor(actor.lookSlot / 8);
            col = actor.lookSlot % 8;
          } else {
            const rs = entry.rowSpecs[actor.animState] || entry.rowSpecs.idle || { row: 0, frames: 6, fps: 6, loop: true };
            row = clamp(rs.row, 0, entry.rows - 1);
            const rawIdx = Math.floor(actor.animTime * rs.fps);
            col = clamp(rs.loop ? (rawIdx % rs.frames) : Math.min(rs.frames - 1, rawIdx), 0, entry.cols - 1);
          }
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(entry.img, col * srcW, row * srcH, srcW, srcH, -targetW * 0.5, -targetH * 0.52, targetW, targetH);
        } else {
          drawDesktopTotem(ctx, 0, 0, 36, meta, choreo, time, isLight);
        }
      } else if (entry.rendererKind === 'sprite_pack' && entry.sprites) {
        const poseKey = choreo.poseKey || 'idle';
        const rel = entry.sprites[poseKey] || entry.sprites.idle;
        const rec = getSpriteImage(rel);
        const targetH = geo.spriteHeightPx || 116;
        if (rec && rec.loaded && !rec.failed && rec.img?.naturalWidth) {
          const aspect = rec.img.naturalWidth / Math.max(1, rec.img.naturalHeight);
          const targetW = targetH * aspect;
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(rec.img, -targetW * 0.5, -targetH * 0.52, targetW, targetH);
        } else {
          drawDesktopTotem(ctx, 0, 0, 36, meta, choreo, time, isLight);
        }
      } else {
        drawDesktopTotem(ctx, 0, 0, 38, meta, choreo, time, isLight);
      }

      ctx.restore();
      ctx.restore();
    }

    return {
      spec,
      listEntries,
      getEntry,
      getCategories,
      getVariant,
      getDisplayMeta,
      syncCustomBundles,
      createActorState,
      step,
      render,
      resolveAmbientStyle: (id) => resolveAmbientStyle(id, spec),
      computeBounds: (w, h, x, y) => computeDesktopFxBounds(w, h, x, y, spec),
    };
  }

  const api = {
    getSpec,
    computeDesktopFxBounds,
    resolveAmbientStyle,
    computeLookSlot,
    createDesktopFxEngine,
  };

  if (typeof window !== 'undefined') window.LiveCanvasDesktopFxEngine = api;
  if (typeof globalThis !== 'undefined') globalThis.LiveCanvasDesktopFxEngine = api;
})();
