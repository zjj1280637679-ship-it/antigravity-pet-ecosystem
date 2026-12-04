(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).StageFxRoster;
  if (!reg) return;
  const { clamp, lerp, dist, evalQuad } = reg.math;
  const { drawSparkStar, drawPrismStar } = reg.draw;

  // 双子星芒 · 经典 (Gemini Classic Refined Sprites × Soft Blue-Violet Starlight Formula VFX)
  // Uses /assets/avatars/gemini-classic/{idle,work_cast,pensive,blackcat}.png
  const SPRITE_FILES = {
    sideA: 'assets/avatars/gemini-classic/idle.png',
    work: 'assets/avatars/gemini-classic/work_cast.png',
    sideB: 'assets/avatars/gemini-classic/pensive.png',
    blackcat: 'assets/avatars/gemini-classic/blackcat.png',
  };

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

  function drawStarlightRing(ctx, x, y, radius, time, colA, colB, alpha) {
    const count = 8;
    ctx.save();
    for (let i = 0; i < count; i++) {
      const ang = time * 2.1 + (i * Math.PI * 2) / count;
      const px = x + Math.cos(ang) * radius;
      const py = y + Math.sin(ang) * radius * 0.72;
      const pulse = 0.55 + 0.45 * Math.sin(time * 5 + i);
      ctx.globalAlpha = alpha * pulse;
      ctx.fillStyle = i % 2 === 0 ? colA : colB;
      if (i % 4 === 0) {
        drawSparkStar(ctx, px, py, 2.7 * pulse, ang);
      } else {
        ctx.beginPath();
        ctx.arc(px, py, 1.1 + pulse * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  reg.register({
    id: 'gemini-classic',
    category: 'sprite-hero',
    name: '双子星芒 · 经典',
    shortName: '经典双子',
    tagline: '蓝紫星光精灵 · 4 态纯透立绘与三体棱镜星环',
    accent: '#818cf8',
    accentLight: '#4f46e5',
    icon: '✦',

    computeAnchor(target, vp) {
      const padX = 40;
      const padY = 40;
      let px = target.x + 48;
      let py = target.y - 8;
      const inControls = px > vp.width - 210 && py < 74;
      if (px > vp.width - padX || inControls) {
        px = Math.max(padX + 18, target.x - 48);
        py = target.y - 36;
      }
      if (py < padY + 8) py = Math.min(vp.height - padY, target.y + 46);
      if (py > vp.height - padY) py = Math.max(padY + 12, target.y - 44);
      return {
        x: clamp(px, padX, Math.max(padX, vp.width - padX)),
        y: clamp(py, padY, Math.max(padY, vp.height - padY)),
        lookX: target.x,
        lookY: target.y,
      };
    },

    createState(spawnPos) {
      ensureSpritesLoaded();
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        vel: { x: 0, y: 0 },
        facing: 1,
        bank: 0,
        castPower: 0,
        trail: [],
        transit: { mode: 'float', p: 1, origin: { ...spawnPos }, dest: { ...spawnPos }, cooldown: 0 },
      };
    },

    onEvent(st, type, payload, fx) {
      ensureSpritesLoaded();
      const t = payload?.target;
      const starCols = ['#818cf8', '#60a5fa', '#c084fc', '#f472b6', '#ffffff'];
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
          fx?.emitBurst?.(st.pos.x, st.pos.y, 6, starCols, { speed: 0.8 });
          fx?.emitRing?.(st.pos.x, st.pos.y, '#818cf8', 16);
        }
      } else if (type === 'char' && t && payload.index % 2 === 0) {
        const isDel = payload.mode === 'del';
        const cols = isDel ? ['#f472b6', '#fb7185', '#c084fc'] : starCols;
        fx?.pushParticle?.({
          kind: payload.index % 4 === 0 ? 'star' : 'mote',
          x: t.x + (Math.random() - 0.5) * 5,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 32,
          vy: -16 - Math.random() * 22,
          gravity: 24,
          drag: 0.93,
          size: payload.index % 4 === 0 ? 3.2 : 1.6,
          rot: Math.random() * Math.PI,
          vrot: (Math.random() - 0.5) * 4.8,
          life: 0,
          maxLife: 0.36,
          color: cols[payload.index % cols.length],
        });
      } else if (type === 'done') {
        fx?.emitBurst?.(st.pos.x, st.pos.y, 7, starCols, { speed: 0.78 });
      }
    },

    step(st, env) {
      const { dt, anchor, target, casting, reducedMotion } = env;
      st.transit.cooldown = Math.max(0, st.transit.cooldown - dt);
      st.castPower = lerp(st.castPower, casting ? 1 : 0, clamp(dt * 10, 0, 1));

      if (st.transit.mode !== 'float' && st.transit.p < 1) {
        const dur = st.transit.mode === 'portal-warp' ? 0.40 : 0.38;
        st.transit.dest = { x: anchor.x, y: anchor.y };
        st.transit.p = clamp(st.transit.p + dt / dur, 0, 1);
        const p = st.transit.p;
        if (st.transit.mode === 'neko-leap') {
          const arcH = clamp(dist(st.transit.origin, st.transit.dest) * 0.34, 34, 74);
          const ep = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
          const nx = lerp(st.transit.origin.x, st.transit.dest.x, ep);
          const ny = lerp(st.transit.origin.y, st.transit.dest.y, ep) - Math.sin(ep * Math.PI) * arcH;
          st.vel.x = (nx - st.pos.x) / Math.max(0.005, dt);
          st.vel.y = (ny - st.pos.y) / Math.max(0.005, dt);
          st.pos.x = nx;
          st.pos.y = ny;
          st.facing = st.transit.dest.x >= st.transit.origin.x ? 1 : -1;
          st.bank = clamp(Math.cos(ep * Math.PI) * -0.24 * st.facing, -0.30, 0.30);
        } else {
          st.pos.x = p < 0.48 ? st.transit.origin.x : st.transit.dest.x;
          st.pos.y = p < 0.48 ? st.transit.origin.y : st.transit.dest.y;
          st.vel.x = 0;
          st.vel.y = 0;
          st.bank = 0;
        }
        if (p >= 1) {
          st.transit.mode = 'float';
          st.transit.cooldown = 0.40;
        }
      } else {
        const k = casting ? 310 : 225;
        const d = casting ? 30 : 24;
        const sub = dt > 0.025 ? 2 : 1;
        const sdt = dt / sub;
        for (let i = 0; i < sub; i++) {
          st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * sdt;
          st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * sdt;
          st.pos.x += st.vel.x * sdt;
          st.pos.y += st.vel.y * sdt;
        }
        st.facing = target.x >= st.pos.x ? 1 : -1;
        st.bank = lerp(st.bank, clamp(st.vel.x * 0.00045, -0.18, 0.18), clamp(dt * 11, 0, 1));
      }

      for (let i = st.trail.length - 1; i >= 0; i--) {
        st.trail[i].life += dt;
        if (st.trail[i].life >= st.trail[i].maxLife) st.trail.splice(i, 1);
      }
      if (!reducedMotion && st.transit.mode !== 'portal-warp' && Math.hypot(st.vel.x, st.vel.y) > 26) {
        st.trail.push({ x: st.pos.x, y: st.pos.y + 4, life: 0, maxLife: 0.30, isDel: env.mode === 'del' });
        if (st.trail.length > 18) st.trail.shift();
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
      const isDel = mode === 'del';
      const indigo = isLight ? '#4f46e5' : '#818cf8';
      const sky = isLight ? '#2563eb' : '#60a5fa';
      const rose = isLight ? '#db2777' : '#f472b6';

      const bob = reducedMotion ? 0 : Math.sin(time * 3.5) * 2.6;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;
      const S = 62;

      // 1. Soft blue-violet starlight comet trail
      if (st.trail.length >= 2) {
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 1; i < st.trail.length; i++) {
          const p0 = st.trail[i - 1];
          const p1 = st.trail[i];
          const f = 1 - p1.life / p1.maxLife;
          ctx.strokeStyle = p1.isDel ? rose : (i % 2 === 0 ? indigo : sky);
          ctx.globalAlpha = f * f * (isLight ? 0.40 : 0.58);
          ctx.lineWidth = 1.4 + f * 3.6;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2. Twin Starlight Portals on far warp
      if (st.transit.mode === 'portal-warp' && st.transit.p < 1) {
        const p = st.transit.p;
        for (const [pt, phase, cA, cB] of [
          [st.transit.origin, 1 - p, rose, indigo],
          [st.transit.dest, p, sky, indigo],
        ]) {
          const envA = Math.sin(clamp(phase * 1.45, 0, 1) * Math.PI);
          if (envA <= 0.02) continue;
          ctx.save();
          ctx.globalAlpha = envA * 0.9;
          drawPrismStar(ctx, pt.x, pt.y, 16 * (0.45 + envA * 0.55), time * 3.2, isLight);
          drawStarlightRing(ctx, pt.x, pt.y, 17 + envA * 8, time * 1.6, cA, cB, envA * 0.85);
          ctx.restore();
        }
      }

      // 3. Soft flanking blue-violet starlight casting beams
      const showCast = (casting || st.castPower > 0.08) && st.transit.mode === 'float';
      if (showCast && target) {
        const power = clamp(st.castPower, 0.15, 1);
        const offset = 0.54 * S + 4 * power;
        const leftF = { x: rx - offset, y: ry - 2 + Math.sin(time * 4.8) * 2.2 };
        const rightF = { x: rx + offset, y: ry - 2 + Math.cos(time * 4.8) * 2.2 };
        const leftCol = isDel ? rose : sky;
        const rightCol = isDel ? indigo : rose;

        drawStarlightRing(ctx, leftF.x, leftF.y, 9 + power * 2, time * 1.4, leftCol, '#ffffff', 0.82 * power);
        drawStarlightRing(ctx, rightF.x, rightF.y, 9 + power * 2, -time * 1.4, rightCol, '#ffffff', 0.82 * power);

        for (const em of [
          { src: leftF, sign: -1, col: leftCol },
          { src: rightF, sign: 1, col: rightCol },
        ]) {
          const ctrlX = (em.src.x + target.x) * 0.5 + em.sign * (24 + power * 9);
          const ctrlY = Math.min(em.src.y, target.y) - 16;
          ctx.save();
          ctx.lineCap = 'round';
          ctx.strokeStyle = em.col;
          ctx.globalAlpha = 0.25 * power;
          ctx.lineWidth = 4.4;
          ctx.beginPath();
          ctx.moveTo(em.src.x, em.src.y);
          ctx.quadraticCurveTo(ctrlX, ctrlY, target.x, target.y);
          ctx.stroke();

          ctx.globalAlpha = 0.88 * power;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(em.src.x, em.src.y);
          ctx.quadraticCurveTo(ctrlX, ctrlY, target.x, target.y);
          ctx.stroke();

          for (let b = 0; b < 2; b++) {
            const bt = (time * 2.8 + b * 0.5 + (em.sign > 0 ? 0.25 : 0)) % 1;
            const pt = evalQuad(em.src.x, em.src.y, ctrlX, ctrlY, target.x, target.y, bt);
            ctx.fillStyle = '#fde68a';
            ctx.globalAlpha = Math.sin(bt * Math.PI) * 0.92 * power;
            drawSparkStar(ctx, pt.x, pt.y, 2.9, time * 4.6 + b);
          }
          ctx.restore();
        }
        ctx.save();
        ctx.globalAlpha = 0.92 * power;
        drawPrismStar(ctx, target.x, target.y, 5.2 + Math.sin(time * 10) * 1.0, time * 3.8, isLight);
        ctx.restore();
      }

      // 4. Determine active sprite pose
      const isNekoLeap = st.transit.mode === 'neko-leap' && st.transit.p < 1;
      const isPensive =
        !casting &&
        !isNekoLeap &&
        (activityPhase === 'thinking' ||
          activityPhase === 'waiting' ||
          activityPhase === 'reading' ||
          activityPhase === 'searching' ||
          activityPhase === 'browsing' ||
          activityPhase === 'delegating' ||
          activityPhase === 'mcp');

      let spriteKey = 'sideA';
      if (isNekoLeap) spriteKey = 'blackcat';
      else if (casting || mode === 'gen' || mode === 'del' || mode === 'insert') spriteKey = 'work';
      else if (isPensive) spriteKey = 'sideB';

      let warpScale = 1;
      if (st.transit.mode === 'portal-warp' && st.transit.p < 1) {
        const p = st.transit.p;
        warpScale = p < 0.48 ? Math.max(0.05, 1 - p / 0.48) : clamp((p - 0.48) / 0.52, 0.05, 1);
      }

      // Soft blue-violet radial aura behind sprite
      ctx.save();
      const auraGrad = ctx.createRadialGradient(rx, ry, 4, rx, ry, S * 0.60);
      auraGrad.addColorStop(0, isDel ? 'rgba(244,114,182,0.26)' : 'rgba(129,140,248,0.28)');
      auraGrad.addColorStop(0.6, 'rgba(96,165,250,0.11)');
      auraGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(rx, ry, S * 0.60 * warpScale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      if (isPensive && !reducedMotion) {
        drawStarlightRing(ctx, rx, ry + 4, S * 0.46, time * 0.85, indigo, rose, 0.72);
      }

      // 5. Draw authentic classic PNG sprite (unflipped)
      const sprite = getReadySprite(spriteKey);
      const drawSize = isNekoLeap ? 48 : S;
      const breath = reducedMotion ? 1 : 1 + Math.sin(time * 3.1) * 0.02;
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(st.bank);
      ctx.scale(warpScale * breath, warpScale / breath);
      if (sprite) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.shadowColor = isLight ? 'rgba(30, 41, 59, 0.24)' : 'rgba(129, 140, 248, 0.45)';
        ctx.shadowBlur = isLight ? 7 : 11;
        ctx.drawImage(sprite, -drawSize * 0.5, -drawSize * 0.5, drawSize, drawSize);
      } else {
        drawPrismStar(ctx, 0, 0, 14, time * 2.1, isLight);
      }
      ctx.restore();

      // 6. Orbiting faceted prism stars
      if (!isNekoLeap && warpScale > 0.35) {
        for (let k = 0; k < 2; k++) {
          const ang = time * 2.0 + k * Math.PI;
          const ox = rx + Math.cos(ang) * (S * 0.50);
          const oy = ry + Math.sin(ang) * (S * 0.22) - 4;
          const depth = 0.65 + 0.35 * Math.sin(ang);
          ctx.save();
          ctx.globalAlpha = depth * 0.90;
          drawPrismStar(ctx, ox, oy, (k === 0 ? 5.0 : 3.8) * depth, time * 2.8 + k, isLight);
          ctx.restore();
        }
      }
    },
  });
})();
