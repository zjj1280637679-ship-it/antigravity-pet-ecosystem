(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).DesktopPetRoster;
  if (!reg) return;
  const { clamp, lerp, dist, evalQuad } = reg.math;
  const { drawSparkStar, drawPrismStar } = reg.draw;

  // 双子星芒 · Gemini Classic (Refined 4-state transparent sprites × Soft Blue-Violet Starlight Formula VFX)
  // Preserves orientation (never horizontally flips sprite) so star hairpin & expression stay crisp.
  const SPRITE_FILES = {
    sideA: 'assets/avatars/gemini-classic/idle.png',
    work: 'assets/avatars/gemini-classic/work.png',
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

  function drawConstellationRing(ctx, x, y, radius, time, colA, colB, alpha) {
    const count = 8;
    ctx.save();
    for (let i = 0; i < count; i++) {
      const ang = time * 1.9 + (i * Math.PI * 2) / count;
      const px = x + Math.cos(ang) * radius;
      const py = y + Math.sin(ang) * radius * 0.68;
      const pulse = 0.58 + 0.42 * Math.sin(time * 5.2 + i * 1.3);
      ctx.globalAlpha = alpha * pulse;
      ctx.fillStyle = i % 2 === 0 ? colA : colB;
      if (i % 4 === 0) {
        drawSparkStar(ctx, px, py, 3.0 * pulse, ang);
      } else {
        ctx.beginPath();
        ctx.arc(px, py, 1.15 + pulse * 0.75, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  reg.register({
    id: 'gemini-classic',
    category: 'starlight',
    name: '双子星芒 · 经典',
    shortName: '经典双子',
    tagline: '蓝紫星辉双子立绘 · 柔和星芒与星轨法阵',
    accent: '#818cf8',
    accentLight: '#4f46e5',
    icon: '✦',

    computeAnchor(target, vp) {
      const padX = 40;
      const padY = 40;
      let px = target.x + 48;
      let py = target.y - 8;
      if (px > vp.width - padX || (px > vp.width - 210 && py < 74)) {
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
        headScreenPos: { x: spawnPos.x, y: spawnPos.y - 34 },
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
      const cols = ['#60a5fa', '#a78bfa', '#38bdf8', '#e0e7ff'];
      const delCols = ['#f472b6', '#a78bfa', '#fb7185'];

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
          fx?.emitBurst?.(st.pos.x, st.pos.y, 6, cols, { speed: 0.78 });
          fx?.emitRing?.(st.pos.x, st.pos.y, '#818cf8', 16);
        }
      } else if (type === 'char' && t && payload.ch && payload.ch !== ' ' && payload.index % 2 === 0) {
        const isDel = payload.mode === 'del';
        const palette = isDel ? delCols : cols;
        fx?.pushParticle?.({
          kind: payload.index % 4 === 0 ? 'star' : 'mote',
          x: t.x + (Math.random() - 0.5) * 6,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 32,
          vy: -16 - Math.random() * 20,
          gravity: 22,
          drag: 0.93,
          size: payload.index % 4 === 0 ? 3.2 : 1.6,
          rot: Math.random() * Math.PI,
          vrot: (Math.random() - 0.5) * 4.5,
          life: 0,
          maxLife: 0.36 + Math.random() * 0.2,
          color: palette[payload.index % palette.length],
        });
      } else if (type === 'done') {
        fx?.emitBurst?.(st.pos.x, st.pos.y, 7, cols, { speed: 0.75 });
      }
    },

    step(st, env) {
      const { dt, anchor, target, casting, reducedMotion } = env;
      st.transit.cooldown = Math.max(0, st.transit.cooldown - dt);
      st.castPower = lerp(st.castPower, casting ? 1 : 0, clamp(dt * 10, 0, 1));

      if (st.transit.mode !== 'float' && st.transit.p < 1) {
        const dur = st.transit.mode === 'portal-warp' ? 0.42 : 0.40;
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
          st.bank = clamp(Math.cos(ep * Math.PI) * -0.24 * st.facing, -0.3, 0.3);
        } else {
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
        const k = casting ? 300 : 210;
        const d = casting ? 29 : 23;
        const sub = dt > 0.025 ? 2 : 1;
        const sdt = dt / sub;
        for (let s = 0; s < sub; s++) {
          st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * sdt;
          st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * sdt;
          st.pos.x += st.vel.x * sdt;
          st.pos.y += st.vel.y * sdt;
        }
        st.facing = target.x >= st.pos.x ? 1 : -1;
        st.bank = lerp(st.bank, clamp(st.vel.x * 0.00042, -0.16, 0.16), clamp(dt * 10, 0, 1));
      }

      st.headScreenPos = { x: st.pos.x, y: st.pos.y - 34 };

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
      const starBlue = isLight ? '#2563eb' : '#60a5fa';
      const starViolet = isLight ? '#7c3aed' : '#a78bfa';
      const starSky = isLight ? '#0284c7' : '#38bdf8';

      const bob = reducedMotion ? 0 : Math.sin(time * 3.4) * 2.6;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;
      const S = 62;

      // 1. Soft blue-violet stardust ribbon trail
      if (st.trail.length >= 2) {
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 1; i < st.trail.length; i++) {
          const p0 = st.trail[i - 1];
          const p1 = st.trail[i];
          const f = 1 - p1.life / p1.maxLife;
          ctx.strokeStyle = p1.isDel ? '#f472b6' : (i % 2 === 0 ? starBlue : starViolet);
          ctx.globalAlpha = f * f * (isLight ? 0.38 : 0.56);
          ctx.lineWidth = 1.2 + f * 3.2;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2. Twin Starlight Portals during far warp
      if (st.transit.mode === 'portal-warp' && st.transit.p < 1) {
        const p = st.transit.p;
        for (const [pt, phase, cA, cB] of [
          [st.transit.origin, 1 - p, starViolet, starBlue],
          [st.transit.dest, p, starSky, starViolet],
        ]) {
          const envA = Math.sin(clamp(phase * 1.45, 0, 1) * Math.PI);
          if (envA <= 0.02) continue;
          ctx.save();
          ctx.globalAlpha = envA * 0.88;
          drawPrismStar(ctx, pt.x, pt.y, 16 * (0.45 + envA * 0.55), time * 3.1, isLight);
          drawConstellationRing(ctx, pt.x, pt.y, 17 + envA * 8, time * 1.5, cA, cB, envA * 0.86);
          ctx.restore();
        }
      }

      // 3. Soft dual side-array quadratic starlight casting streams
      const showCast = (casting || st.castPower > 0.08) && st.transit.mode === 'float';
      if (showCast) {
        const power = clamp(st.castPower, 0.15, 1);
        const offset = 0.54 * S + 4 * power;
        const leftSrc = { x: rx - offset, y: ry - 2 + Math.sin(time * 4.4) * 2.0 };
        const rightSrc = { x: rx + offset, y: ry - 2 + Math.cos(time * 4.4) * 2.0 };
        const tx = target.x;
        const ty = target.y;

        drawConstellationRing(ctx, leftSrc.x, leftSrc.y, 8.5 + power * 2, time * 1.4, starBlue, '#ffffff', 0.78 * power);
        drawConstellationRing(ctx, rightSrc.x, rightSrc.y, 8.5 + power * 2, -time * 1.4, starViolet, '#ffffff', 0.78 * power);

        for (const em of [
          { src: leftSrc, sign: -1, col: isDel ? '#f472b6' : starBlue },
          { src: rightSrc, sign: 1, col: isDel ? '#fb7185' : starViolet },
        ]) {
          const ctrlX = (em.src.x + tx) * 0.5 + em.sign * (24 + power * 8);
          const ctrlY = Math.min(em.src.y, ty) - 16;
          ctx.save();
          ctx.lineCap = 'round';
          ctx.strokeStyle = em.col;
          ctx.globalAlpha = (isLight ? 0.18 : 0.26) * power;
          ctx.lineWidth = 4.2;
          ctx.beginPath();
          ctx.moveTo(em.src.x, em.src.y);
          ctx.quadraticCurveTo(ctrlX, ctrlY, tx, ty);
          ctx.stroke();

          ctx.globalAlpha = (isLight ? 0.74 : 0.88) * power;
          ctx.lineWidth = 1.35;
          ctx.beginPath();
          ctx.moveTo(em.src.x, em.src.y);
          ctx.quadraticCurveTo(ctrlX, ctrlY, tx, ty);
          ctx.stroke();

          for (let b = 0; b < 2; b++) {
            const bt = (time * 2.6 + b * 0.5 + (em.sign > 0 ? 0.25 : 0)) % 1;
            const pt = evalQuad(em.src.x, em.src.y, ctrlX, ctrlY, tx, ty, bt);
            ctx.fillStyle = '#ffffff';
            ctx.globalAlpha = Math.sin(bt * Math.PI) * 0.92 * power;
            drawSparkStar(ctx, pt.x, pt.y, 2.8, time * 4.5 + b);
          }
          ctx.restore();
        }
        ctx.save();
        ctx.globalAlpha = (isLight ? 0.8 : 0.92) * power;
        drawPrismStar(ctx, tx, ty, 4.8 + Math.sin(time * 10) * 0.9, time * 3.4, isLight);
        ctx.restore();
      }

      // 4. Resolve active classic sprite key
      const isNekoLeap = st.transit.mode === 'neko-leap' && st.transit.p < 1;
      const isPensive =
        !casting &&
        !isNekoLeap &&
        (activityPhase === 'thinking' ||
          activityPhase === 'reading' ||
          activityPhase === 'searching' ||
          activityPhase === 'waiting' ||
          activityPhase === 'review');

      let spriteKey = 'sideA';
      if (isNekoLeap) spriteKey = 'blackcat';
      else if (casting || mode === 'gen' || mode === 'del' || mode === 'insert') spriteKey = 'work';
      else if (isPensive) spriteKey = 'sideB';

      let warpScale = 1;
      if (st.transit.mode === 'portal-warp' && st.transit.p < 1) {
        const p = st.transit.p;
        warpScale = p < 0.48 ? Math.max(0.05, 1 - p / 0.48) : clamp((p - 0.48) / 0.52, 0.05, 1);
      }

      // Soft blue-violet starlight aura behind character
      ctx.save();
      const aura = ctx.createRadialGradient(rx, ry, 4, rx, ry, S * 0.62);
      aura.addColorStop(0, isDel ? 'rgba(244,114,182,0.24)' : 'rgba(96,165,250,0.24)');
      aura.addColorStop(0.58, 'rgba(167,139,250,0.12)');
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(rx, ry, S * 0.62 * warpScale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      if (isPensive && !reducedMotion) {
        drawConstellationRing(ctx, rx, ry + 4, S * 0.46, time * 0.85, starBlue, starViolet, 0.72);
      }

      // 5. Draw despilled transparent Classic Gemini sprite (unflipped!)
      const sprite = getReadySprite(spriteKey);
      const drawSize = isNekoLeap ? 48 : S;
      const breath = reducedMotion ? 1 : 1 + Math.sin(time * 3.1) * 0.022;
      let sx = warpScale * breath;
      let sy = warpScale / breath;
      if (isNekoLeap) {
        const lc = Math.sin(st.transit.p * Math.PI);
        sx = warpScale * (1 + lc * 0.13);
        sy = warpScale * (1 - lc * 0.09);
      }

      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(st.bank);
      ctx.scale(sx, sy);
      if (sprite) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.shadowColor = isLight ? 'rgba(30, 41, 59, 0.22)' : 'rgba(129, 140, 248, 0.44)';
        ctx.shadowBlur = isLight ? 7 : 10;
        ctx.drawImage(sprite, -drawSize * 0.5, -drawSize * 0.5, drawSize, drawSize);
      } else {
        drawPrismStar(ctx, 0, 0, 14, time * 2.0, isLight);
      }
      ctx.restore();

      // 6. Soft orbiting starlight prisms
      if (!isNekoLeap && warpScale > 0.35) {
        for (let k = 0; k < 2; k++) {
          const ang = time * 1.9 + k * Math.PI;
          const ox = rx + Math.cos(ang) * (S * 0.50);
          const oy = ry + Math.sin(ang) * (S * 0.21) - 4;
          const depth = 0.65 + 0.35 * Math.sin(ang);
          ctx.save();
          ctx.globalAlpha = depth * 0.90;
          drawPrismStar(ctx, ox, oy, (k === 0 ? 5.0 : 3.8) * depth, time * 2.6 + k, isLight);
          ctx.restore();
        }
      }
    },
  });
})();
