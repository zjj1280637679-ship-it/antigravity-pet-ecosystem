(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).StageFxRoster;
  if (!reg) return;
  const { clamp, lerp, dist, evalQuad } = reg.math;
  const { drawSparkStar } = reg.draw;

  // 8. 双子星 · Gemini Neon (Pure transparent 4-state sprites × Pure math Neon VFX)
  // Visual-lock axioms:
  //   - Never horizontally flip humanoid/cat sprites (preserves cyan-left / magenta-right heterochromia & star hairpin)
  //   - H06 zero-occlusion polite perch (hovers in open air ahead of target) + twin side-array Bézier beams
  //   - H08 3-stage distance transit: <115px neon float / 115-240px cyber black-cat leap / >=240px twin star-portal warp
  //   - Supports 2 selectable variants: 'neon' (neon cat-girl) and 'blackcat' (neon heterochromia blackcat)
  const SPRITE_FILES = {
    sideA: 'assets/avatars/gemini-neon/idle.png',
    work: 'assets/avatars/gemini-neon/work_cast.png',
    sideB: 'assets/avatars/gemini-neon/pensive.png',
    blackcat: 'assets/avatars/gemini-neon/blackcat.png',
  };

  const VARIANTS = [
    {
      id: 'neon',
      name: '霓虹猫耳娘',
      shortName: 'Neon',
      tagline: '霓光精灵 · 黑猫跃迁/双侧符阵',
      accent: '#00f0ff',
      accentLight: '#0284c7',
      icon: '❖',
    },
    {
      id: 'blackcat',
      name: '霓虹异瞳黑猫',
      shortName: '黑猫',
      tagline: '霓虹异瞳黑猫 · 暗影轻跃/星符环绕',
      accent: '#22d3ee',
      accentLight: '#0891b2',
      icon: '🐾',
    },
  ];

  const spriteCache = {};
  let preloadStarted = false;

  function resolveSpriteUrl(rel) {
    if (reg && typeof reg.resolveAssetUrl === 'function') {
      return reg.resolveAssetUrl(rel);
    }
    const clean = String(rel || '').replace(/^\/+/, '');
    return clean.startsWith('assets/') ? `/${clean}` : `/assets/${clean}`;
  }

  function ensureSpritesLoaded() {
    if (preloadStarted || typeof Image === 'undefined') return;
    preloadStarted = true;
    for (const [key, rel] of Object.entries(SPRITE_FILES)) {
      const img = new Image();
      img.decoding = 'async';
      img.src = resolveSpriteUrl(rel);
      spriteCache[key] = img;
    }
  }

  function getReadySprite(key) {
    ensureSpritesLoaded();
    const img = spriteCache[key] || spriteCache.sideA;
    if (img && img.complete && img.naturalWidth > 0) return img;
    return null;
  }

  // Faceted 4-point concave Gemini Neon prism star (platinum-cyan-magenta)
  function drawNeonPrismStar(ctx, x, y, outerR, rot, isLight) {
    const rx = outerR * 0.94;
    const ry = outerR * 1.15;
    const wx = rx * 0.14;
    const wy = ry * 0.14;
    const quads = isLight
      ? [
          [[0, -ry], [wx, -wy], [rx, 0], '#0284c7'],
          [[rx, 0], [wx, wy], [0, ry], '#7c3aed'],
          [[0, ry], [-wx, wy], [-rx, 0], '#db2777'],
          [[-rx, 0], [-wx, -wy], [0, -ry], '#0ea5e9'],
        ]
      : [
          [[0, -ry], [wx, -wy], [rx, 0], '#7df9ff'],
          [[rx, 0], [wx, wy], [0, ry], '#a855f7'],
          [[0, ry], [-wx, wy], [-rx, 0], '#ff2a85'],
          [[-rx, 0], [-wx, -wy], [0, -ry], '#00f0ff'],
        ];

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    for (const [a, c, b, fill] of quads) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(a[0], a[1]);
      ctx.quadraticCurveTo(c[0], c[1], b[0], b[1]);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = isLight ? 'rgba(255,255,255,0.92)' : '#e0f2fe';
    ctx.lineWidth = Math.max(0.75, outerR * 0.085);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -ry);
    ctx.quadraticCurveTo(wx, -wy, rx, 0);
    ctx.quadraticCurveTo(wx, wy, 0, ry);
    ctx.quadraticCurveTo(-wx, wy, -rx, 0);
    ctx.quadraticCurveTo(-wx, -wy, 0, -ry);
    ctx.closePath();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 0.94;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(1, outerR * 0.14), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Miniature 2.5D isometric neon voxel cube (Gemini Neon signature formula VFX)
  function drawIsoVoxel(ctx, x, y, r, rot, palette) {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const dx = r * 0.86;
    const dy = r * 0.48;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(s * 0.22);

    // Top face
    ctx.fillStyle = palette.top;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(dx, -dy);
    ctx.lineTo(0, 0);
    ctx.lineTo(-dx, -dy);
    ctx.closePath();
    ctx.fill();

    // Left face
    ctx.fillStyle = palette.left;
    ctx.beginPath();
    ctx.moveTo(-dx, -dy);
    ctx.lineTo(0, 0);
    ctx.lineTo(0, r * 0.96);
    ctx.lineTo(-dx, dy);
    ctx.closePath();
    ctx.fill();

    // Right face
    ctx.fillStyle = palette.right;
    ctx.beginPath();
    ctx.moveTo(dx, -dy);
    ctx.lineTo(dx, dy);
    ctx.lineTo(0, r * 0.96);
    ctx.lineTo(0, 0);
    ctx.closePath();
    ctx.fill();

    // Crisp rim
    ctx.strokeStyle = palette.edge;
    ctx.globalAlpha *= 0.72 + c * 0.18;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(dx, -dy);
    ctx.lineTo(dx, dy);
    ctx.lineTo(0, r * 0.96);
    ctx.lineTo(-dx, dy);
    ctx.lineTo(-dx, -dy);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  const VOXEL_PALETTES = [
    { top: '#cffafe', left: '#00f0ff', right: '#0284c7', edge: '#ecfeff' },
    { top: '#e9d5ff', left: '#a855f7', right: '#6d28d9', edge: '#f5f3ff' },
    { top: '#fce7f3', left: '#ff2a85', right: '#be185d', edge: '#fff1f2' },
  ];

  // Pure-particle neon rune ring (no harsh solid borders)
  function drawParticleRuneRing(ctx, x, y, radius, time, colorA, colorB, alpha) {
    const count = 10;
    ctx.save();
    for (let i = 0; i < count; i++) {
      const ang = time * 2.6 + (i * Math.PI * 2) / count;
      const px = x + Math.cos(ang) * radius;
      const py = y + Math.sin(ang) * radius * 0.72;
      const pulse = 0.55 + 0.45 * Math.sin(time * 6 + i * 1.1);
      ctx.globalAlpha = alpha * pulse;
      ctx.fillStyle = i % 2 === 0 ? colorA : colorB;
      if (i % 5 === 0) {
        drawSparkStar(ctx, px, py, 2.8 * pulse, ang);
      } else {
        ctx.beginPath();
        ctx.arc(px, py, 1.1 + pulse * 0.85, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  reg.register({
    id: 'gemini-neon',
    category: 'starlight',
    name: '双子星 · Gemini Neon',
    shortName: 'Neon',
    tagline: '霓光精灵 · 黑猫跃迁/双侧符阵',
    accent: '#00f0ff',
    accentLight: '#0284c7',
    icon: '❖',
    variants: VARIANTS,

    // H06 zero-occlusion polite perch: floats in open air ahead of the caret without covering active text
    computeAnchor(target, vp) {
      const padX = 40;
      const padY = 40;
      let px = target.x + 48;
      let py = target.y - 8;

      const inControls = px > vp.width - 210 && py < 74;
      // If caret is near right edge or controls, politely tuck slightly below/above in open space
      if (px > vp.width - padX || inControls) {
        px = Math.max(padX + 18, target.x - 48);
        py = target.y - 36;
      }
      if (py < padY + 8) {
        py = Math.min(vp.height - padY, target.y + 46);
      }
      if (py > vp.height - padY) {
        py = Math.max(padY + 12, target.y - 44);
      }

      return {
        x: clamp(px, padX, Math.max(padX, vp.width - padX)),
        y: clamp(py, padY, Math.max(padY, vp.height - padY)),
        lookX: target.x,
        lookY: target.y,
      };
    },

    createState(spawnPos, _vp, variantId = 'neon') {
      ensureSpritesLoaded();
      return {
        variant: variantId || 'neon',
        pos: { x: spawnPos.x, y: spawnPos.y },
        headScreenPos: { x: spawnPos.x, y: spawnPos.y - 34 },
        vel: { x: 0, y: 0 },
        facing: 1,
        bank: 0,
        castPower: 0,
        trail: [],
        voxels: [],
        transit: { mode: 'float', p: 1, origin: { ...spawnPos }, dest: { ...spawnPos }, cooldown: 0 },
      };
    },

    onEvent(st, type, payload, fx) {
      ensureSpritesLoaded();
      const t = payload?.target;
      const neonCols = ['#00f0ff', '#7df9ff', '#ff2a85', '#a855f7', '#ffffff'];
      const delCols = ['#ff2a85', '#f472b6', '#a855f7', '#00f0ff'];

      if (type === 'seek' && t) {
        const d = payload.travelDist || 0;
        if (st.transit.cooldown <= 0 && d >= 115) {
          const mode = d >= 240 ? 'portal-warp' : 'neko-leap';
          st.castPower = 0;
          st.transit = {
            mode,
            p: 0.01,
            origin: { x: st.pos.x, y: st.pos.y },
            dest: { x: t.x + 48, y: t.y - 8 },
            cooldown: 0,
          };
          fx?.emitBurst?.(st.pos.x, st.pos.y, 7, neonCols, { speed: 0.85 });
          fx?.emitRing?.(st.pos.x, st.pos.y, mode === 'portal-warp' ? '#ff2a85' : '#00f0ff', 18);
        }
      } else if (type === 'char' && t && payload.ch && payload.ch !== ' ') {
        const isDel = payload.mode === 'del';
        if (payload.index % 2 === 0) {
          const cols = isDel ? delCols : neonCols;
          fx?.pushParticle?.({
            kind: isDel ? 'ember' : (payload.index % 4 === 0 ? 'star' : 'mote'),
            x: t.x + (Math.random() - 0.5) * 5,
            y: t.y + (Math.random() - 0.5) * 6,
            vx: (isDel ? 12 : 0) + (Math.random() - 0.5) * 36,
            vy: -16 - Math.random() * 24,
            gravity: isDel ? -8 : 26,
            drag: 0.93,
            size: isDel ? (2.2 + Math.random() * 1.4) : (payload.index % 4 === 0 ? 3.2 : 1.5),
            rot: Math.random() * Math.PI,
            vrot: (Math.random() - 0.5) * 5.2,
            life: 0,
            maxLife: 0.34 + Math.random() * 0.22,
            color: cols[payload.index % cols.length],
          });
        }
        // Periodic 2.5D isometric neon voxel spark at caret
        if (!fx?.reducedMotion && payload.index % 4 === 0) {
          st.voxels.push({
            x: t.x + (Math.random() - 0.5) * 10,
            y: t.y + (Math.random() - 0.5) * 8,
            vx: (Math.random() - 0.5) * 34,
            vy: -14 - Math.random() * 22,
            r: 2.8 + Math.random() * 2.1,
            rot: Math.random() * Math.PI * 2,
            vrot: (Math.random() - 0.5) * 4.5,
            life: 0,
            maxLife: 0.48 + Math.random() * 0.22,
            palette: VOXEL_PALETTES[isDel ? 2 : (payload.index % VOXEL_PALETTES.length)],
          });
          if (st.voxels.length > 18) st.voxels.shift();
        }
      } else if (type === 'insert' && t) {
        fx?.emitWave?.(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 260), '#00f0ff');
        fx?.emitBurst?.(t.rowLeft + 16, t.rowY, 6, neonCols, { speed: 0.8 });
        fx?.emitRing?.(t.rowLeft + 14, t.rowY, '#00f0ff', 16);
      } else if (type === 'collapse' && t) {
        fx?.emitWave?.(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 190), '#ff2a85');
        fx?.emitBurst?.(t.rowLeft + 18, t.rowY, 5, delCols, { speed: 0.65 });
      } else if (type === 'lineComplete' && t) {
        fx?.emitBurst?.(t.x, t.y, 5, neonCols, { speed: 0.7 });
        fx?.emitRing?.(t.x, t.y, '#00f0ff', 14);
      } else if (type === 'done') {
        fx?.emitBurst?.(st.pos.x, st.pos.y, 7, neonCols, { speed: 0.78 });
      }
    },

    step(st, env) {
      const { dt, anchor, target, casting, reducedMotion } = env;
      const v = env?.variant || st.variant || 'neon';
      if (v !== st.variant) st.variant = v;

      st.transit.cooldown = Math.max(0, st.transit.cooldown - dt);
      st.castPower = lerp(st.castPower, casting ? 1 : 0, clamp(dt * 11, 0, 1));

      if (st.transit.mode !== 'float' && st.transit.p < 1) {
        const dur = st.transit.mode === 'portal-warp' ? 0.42 : 0.40;
        st.transit.dest = { x: anchor.x, y: anchor.y };
        st.transit.p = clamp(st.transit.p + dt / dur, 0, 1);
        const p = st.transit.p;

        if (st.transit.mode === 'neko-leap') {
          // H08 mid-range black-cat parabolic leap
          const arcH = clamp(dist(st.transit.origin, st.transit.dest) * 0.34, 34, 78);
          const ep = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
          const nx = lerp(st.transit.origin.x, st.transit.dest.x, ep);
          const ny = lerp(st.transit.origin.y, st.transit.dest.y, ep) - Math.sin(ep * Math.PI) * arcH;
          st.vel.x = (nx - st.pos.x) / Math.max(0.005, dt);
          st.vel.y = (ny - st.pos.y) / Math.max(0.005, dt);
          st.pos.x = nx;
          st.pos.y = ny;
          st.facing = st.transit.dest.x >= st.transit.origin.x ? 1 : -1;
          st.bank = clamp(Math.cos(ep * Math.PI) * -0.26 * st.facing, -0.32, 0.32);
        } else {
          // H08 far-range twin star-portal warp (shrink 0..0.48, bloom 0.48..1.0)
          st.pos.x = p < 0.48 ? st.transit.origin.x : st.transit.dest.x;
          st.pos.y = p < 0.48 ? st.transit.origin.y : st.transit.dest.y;
          st.vel.x = 0;
          st.vel.y = 0;
          st.bank = 0;
          st.facing = target.x >= st.pos.x ? 1 : -1;
        }

        if (p >= 1) {
          st.transit.mode = 'float';
          st.transit.cooldown = 0.40;
        }
      } else {
        // Critically-damped anti-gravity neon float
        const k = casting ? 320 : 230;
        const d = casting ? 30 : 24;
        const sub = dt > 0.025 ? 2 : 1;
        const sdt = dt / sub;
        for (let s = 0; s < sub; s++) {
          st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * sdt;
          st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * sdt;
          st.pos.x += st.vel.x * sdt;
          st.pos.y += st.vel.y * sdt;
        }
        st.facing = target.x >= st.pos.x ? 1 : -1;
        st.bank = lerp(st.bank, clamp(st.vel.x * 0.00045, -0.18, 0.18), clamp(dt * 11, 0, 1));
      }

      st.headScreenPos = { x: st.pos.x, y: st.pos.y - 34 };

      // Neon comet ribbon trail
      for (let i = st.trail.length - 1; i >= 0; i--) {
        st.trail[i].life += dt;
        if (st.trail[i].life >= st.trail[i].maxLife) st.trail.splice(i, 1);
      }
      if (!reducedMotion && st.transit.mode !== 'portal-warp' && Math.hypot(st.vel.x, st.vel.y) > 26) {
        st.trail.push({ x: st.pos.x, y: st.pos.y + 4, life: 0, maxLife: 0.30, isDel: env.mode === 'del' });
        if (st.trail.length > 20) st.trail.shift();
      }

      // Update local 2.5D voxel sparks
      for (let i = st.voxels.length - 1; i >= 0; i--) {
        const vx = st.voxels[i];
        vx.life += dt;
        if (vx.life >= vx.maxLife) {
          st.voxels.splice(i, 1);
          continue;
        }
        vx.vx *= Math.pow(0.92, dt * 60);
        vx.vy = vx.vy * Math.pow(0.92, dt * 60) + 18 * dt;
        vx.x += vx.vx * dt;
        vx.y += vx.vy * dt;
        vx.rot += vx.vrot * dt;
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
      const variant = env?.variant || st.variant || 'neon';
      const isBlackcatVariant = variant === 'blackcat';

      const isDel = mode === 'del';
      const cyan = isLight ? '#0284c7' : '#00f0ff';
      const magenta = isLight ? '#db2777' : '#ff2a85';
      const violet = isLight ? '#7c3aed' : '#a855f7';

      const bob = reducedMotion ? 0 : Math.sin(time * 3.8) * 2.8;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;
      const S = 62; // Crisp sprite footprint (62×62 CSS px => 124×124 HiDPI px)

      // 1. Neon dual-tone comet trail during transit/gliding
      if (st.trail.length >= 2) {
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 1; i < st.trail.length; i++) {
          const p0 = st.trail[i - 1];
          const p1 = st.trail[i];
          const f = 1 - p1.life / p1.maxLife;
          ctx.strokeStyle = p1.isDel ? magenta : (i % 2 === 0 ? cyan : violet);
          ctx.globalAlpha = f * f * (isLight ? 0.42 : 0.62);
          ctx.lineWidth = 1.4 + f * 3.8;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2. Twin Neon Star-Portals during far-range portal-warp (magenta entry -> cyan exit)
      if (st.transit.mode === 'portal-warp' && st.transit.p < 1) {
        const p = st.transit.p;
        const portals = [
          [st.transit.origin, 1 - p, magenta, violet],
          [st.transit.dest, p, cyan, violet],
        ];
        for (const [pt, phase, colA, colB] of portals) {
          const envA = Math.sin(clamp(phase * 1.45, 0, 1) * Math.PI);
          if (envA <= 0.02) continue;
          ctx.save();
          ctx.globalAlpha = envA * 0.9;
          drawNeonPrismStar(ctx, pt.x, pt.y, 17 * (0.45 + envA * 0.55), time * 3.6, isLight);
          drawParticleRuneRing(ctx, pt.x, pt.y, 18 + envA * 9, time * 1.8, colA, colB, envA * 0.9);
          ctx.restore();
        }
      }

      // 3. H06 Twin Side-Array Floating Rune Emitters & Forehead-Avoiding Quadratic Bézier Streams
      const showCast = (casting || st.castPower > 0.08) && st.transit.mode === 'float';
      if (showCast) {
        const power = clamp(st.castPower, 0.15, 1);
        const offset = 0.54 * S + 5 * power;
        const leftFunnel = { x: rx - offset, y: ry - 2 + Math.sin(time * 5.2) * 2.2 };
        const rightFunnel = { x: rx + offset, y: ry - 2 + Math.cos(time * 5.2) * 2.2 };
        const tx = target.x;
        const ty = target.y;

        const leftCol = isDel ? magenta : cyan;
        const rightCol = isDel ? violet : magenta;

        // Draw floating pure-particle rune rings on both sides
        drawParticleRuneRing(ctx, leftFunnel.x, leftFunnel.y, 9.5 + power * 2, time * 1.6, leftCol, '#ffffff', 0.85 * power);
        drawParticleRuneRing(ctx, rightFunnel.x, rightFunnel.y, 9.5 + power * 2, -time * 1.6, rightCol, '#ffffff', 0.85 * power);

        // Twin outward-curving Quadratic Bézier beams (guaranteed forehead/cat-ear clearance!)
        const emitters = [
          { src: leftFunnel, sign: -1, col: leftCol },
          { src: rightFunnel, sign: 1, col: rightCol },
        ];
        for (const em of emitters) {
          const ctrlX = (em.src.x + tx) * 0.5 + em.sign * (26 + power * 10);
          const ctrlY = Math.min(em.src.y, ty) - 18;

          ctx.save();
          ctx.lineCap = 'round';
          // Outer soft neon aura
          ctx.strokeStyle = em.col;
          ctx.globalAlpha = (isLight ? 0.20 : 0.28) * power;
          ctx.lineWidth = 4.6;
          ctx.beginPath();
          ctx.moveTo(em.src.x, em.src.y);
          ctx.quadraticCurveTo(ctrlX, ctrlY, tx, ty);
          ctx.stroke();

          // Crisp core stream
          ctx.globalAlpha = (isLight ? 0.78 : 0.92) * power;
          ctx.lineWidth = 1.45;
          ctx.beginPath();
          ctx.moveTo(em.src.x, em.src.y);
          ctx.quadraticCurveTo(ctrlX, ctrlY, tx, ty);
          ctx.stroke();

          // Travelling energy beads along the curve
          for (let b = 0; b < 2; b++) {
            const bt = (time * 3.1 + b * 0.5 + (em.sign > 0 ? 0.25 : 0)) % 1;
            const pt = evalQuad(em.src.x, em.src.y, ctrlX, ctrlY, tx, ty, bt);
            ctx.fillStyle = '#ffffff';
            ctx.globalAlpha = Math.sin(bt * Math.PI) * 0.95 * power;
            drawSparkStar(ctx, pt.x, pt.y, 3.0, time * 5 + b);
          }
          ctx.restore();
        }

        // Caret convergence micro-star
        ctx.save();
        ctx.globalAlpha = (isLight ? 0.85 : 0.96) * power;
        drawNeonPrismStar(ctx, tx, ty, 5.2 + Math.sin(time * 12) * 1.1, time * 4.2, isLight);
        ctx.restore();
      }

      // 4. Determine active sprite state & scale envelope
      const isNekoLeap = st.transit.mode === 'neko-leap' && st.transit.p < 1;
      const isPensive =
        !casting &&
        !isNekoLeap &&
        (activityPhase === 'thinking' ||
          activityPhase === 'reading' ||
          activityPhase === 'searching' ||
          activityPhase === 'running' ||
          activityPhase === 'browsing' ||
          activityPhase === 'delegating' ||
          activityPhase === 'mcp');

      let spriteKey = 'sideA';
      if (isBlackcatVariant || isNekoLeap) spriteKey = 'blackcat';
      else if (casting || mode === 'gen' || mode === 'del' || mode === 'insert') spriteKey = 'work';
      else if (isPensive) spriteKey = 'sideB';

      let warpScale = 1;
      if (st.transit.mode === 'portal-warp' && st.transit.p < 1) {
        const p = st.transit.p;
        warpScale = p < 0.48 ? Math.max(0.05, 1 - p / 0.48) : clamp((p - 0.48) / 0.52, 0.05, 1);
      }

      // Soft ambient particle aura behind body
      ctx.save();
      const auraGrad = ctx.createRadialGradient(rx, ry, 4, rx, ry, S * 0.62);
      auraGrad.addColorStop(0, isDel ? (isLight ? 'rgba(219,39,119,0.22)' : 'rgba(255,42,133,0.28)') : (isLight ? 'rgba(2,132,199,0.18)' : 'rgba(0,240,255,0.26)'));
      auraGrad.addColorStop(0.6, isLight ? 'rgba(124,58,237,0.08)' : 'rgba(168,85,247,0.12)');
      auraGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(rx, ry, S * 0.62 * warpScale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Pensive radar halo while AI is thinking/scanning
      if (isPensive && !reducedMotion) {
        drawParticleRuneRing(ctx, rx, ry + 4, S * 0.46, time * 0.9, magenta, cyan, 0.72);
      }

      // 5. Render the real transparent Gemini Neon sprite (unflipped to preserve heterochromia!)
      const sprite = getReadySprite(spriteKey);
      const drawSize = isNekoLeap ? 48 : S;
      const breath = reducedMotion ? 1 : 1 + Math.sin(time * 3.4) * 0.022;
      let sx = warpScale * breath;
      let sy = warpScale / breath;
      if (isNekoLeap) {
        const leapCurve = Math.sin(st.transit.p * Math.PI);
        sx = warpScale * (1 + leapCurve * 0.14);
        sy = warpScale * (1 - leapCurve * 0.10);
      }

      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(st.bank);
      ctx.scale(sx, sy);

      if (sprite) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        // Subtle theme-aware rim drop-shadow so platinum hair & neon edges stay razor crisp
        ctx.shadowColor = isLight ? 'rgba(15, 23, 42, 0.24)' : (isDel ? 'rgba(255, 42, 133, 0.45)' : 'rgba(0, 240, 255, 0.42)');
        ctx.shadowBlur = isLight ? 7 : 11;
        ctx.drawImage(sprite, -drawSize * 0.5, -drawSize * 0.5, drawSize, drawSize);
      } else {
        // Instant procedural fallback during the first few ms before PNG decode finishes
        drawNeonPrismStar(ctx, 0, 0, 14, time * 2.2, isLight);
      }
      ctx.restore();

      // 6. Twin orbiting concave 4-point Gemini Neon prism stars (pure math formula)
      if (!isNekoLeap && warpScale > 0.35) {
        for (let k = 0; k < 2; k++) {
          const ang = time * 2.2 + k * Math.PI;
          const ox = rx + Math.cos(ang) * (S * 0.50);
          const oy = ry + Math.sin(ang) * (S * 0.22) - 4;
          const depth = 0.65 + 0.35 * Math.sin(ang);
          ctx.save();
          ctx.globalAlpha = depth * 0.92;
          drawNeonPrismStar(ctx, ox, oy, (k === 0 ? 5.2 : 4.0) * depth, time * 3.2 + k, isLight);
          ctx.restore();
        }
      }

      // 7. Render local 2.5D isometric neon voxel sparks
      for (const v of st.voxels) {
        const f = 1 - v.life / v.maxLife;
        ctx.save();
        ctx.globalAlpha = f * (isLight ? 0.85 : 0.95);
        drawIsoVoxel(ctx, v.x, v.y, v.r * (0.55 + f * 0.45), v.rot, v.palette);
        ctx.restore();
      }
    },
  });
})();
