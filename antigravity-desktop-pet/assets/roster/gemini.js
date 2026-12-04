(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).DesktopPetRoster;
  if (!reg) return;
  const { clamp, lerp, dist, defaultPolitePerch, evalQuad } = reg.math;
  const { drawSparkStar, drawPrismStar, drawCurvedBeam } = reg.draw;

  // 1. 双子星芒 · Gemini (Levity 3-tier distance transit: float / mid neko-leap / far star-portal + 3-body prism star orbit)
  reg.register({
    id: 'gemini',
    category: 'starlight',
    name: '双子星芒 · Gemini',
    shortName: '双子星',
    tagline: '星浮光炮 · 变猫/星门跃迁',
    accent: '#ec4899',
    accentLight: '#db2777',
    icon: '✦',

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 34, dy: -10, flipDy: -22, padX: 30, padY: 28 });
    },

    createState(spawnPos) {
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        vel: { x: 0, y: 0 },
        facing: -1,
        bank: 0,
        trail: [],
        transit: { mode: 'float', p: 1, origin: { ...spawnPos }, dest: { ...spawnPos }, cooldown: 0 },
        portalPulse: 0,
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'seek' && t) {
        const d = payload.travelDist || 0;
        if (st.transit.cooldown <= 0 && d >= 115) {
          const mode = d >= 240 ? 'portal-warp' : 'neko-leap';
          st.transit = {
            mode,
            p: 0.01,
            origin: { x: st.pos.x, y: st.pos.y },
            dest: { x: t.x + 34, y: t.y - 10 },
            cooldown: 0,
          };
          fx?.emitBurst?.(st.pos.x, st.pos.y, 6, ['#60a5fa', '#c4b5fd', '#f472b6'], { speed: 0.75 });
        }
      } else if (type === 'char' && t && payload.ch && payload.ch !== ' ' && payload.index % 2 === 0) {
        const isDel = payload.mode === 'del';
        const cols = isDel ? ['#fb7185', '#f472b6', '#fde047'] : ['#60a5fa', '#c4b5fd', '#4ade80', '#fde047'];
        fx?.pushParticle?.({
          kind: isDel ? 'ember' : (payload.index % 4 === 0 ? 'star' : 'mote'),
          x: t.x + (Math.random() - 0.5) * 4,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (isDel ? 10 : 0) + (Math.random() - 0.4) * 32,
          vy: -18 - Math.random() * 26,
          gravity: isDel ? -10 : 32,
          drag: 0.93,
          size: isDel ? (2.3 + Math.random() * 1.5) : (payload.index % 4 === 0 ? 3.2 : 1.5),
          rot: Math.random() * Math.PI,
          vrot: (Math.random() - 0.5) * 5,
          life: 0,
          maxLife: 0.36 + Math.random() * 0.22,
          color: cols[payload.index % cols.length],
        });
      } else if (type === 'insert' && t) {
        fx?.emitWave?.(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 260), '#60a5fa');
        fx?.emitBurst?.(t.rowLeft + 16, t.rowY, 6, ['#60a5fa', '#c4b5fd', '#f472b6'], { speed: 0.75 });
        fx?.emitRing?.(t.rowLeft + 14, t.rowY, '#c4b5fd', 14);
      } else if (type === 'collapse' && t) {
        fx?.emitWave?.(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 180), '#fb7185');
        fx?.emitBurst?.(t.rowLeft + 18, t.rowY, 4, ['#fb7185', '#f472b6'], { speed: 0.6 });
      } else if (type === 'lineComplete' && t) {
        fx?.emitBurst?.(t.x, t.y, 4, ['#fde047', '#c4b5fd', '#60a5fa'], { speed: 0.65 });
        fx?.emitRing?.(t.x, t.y, '#fde047', 12);
      } else if (type === 'done') {
        fx?.emitBurst?.(st.pos.x, st.pos.y, 6, ['#fde047', '#c4b5fd', '#60a5fa'], { speed: 0.7 });
      }
    },

    step(st, env) {
      const { dt, anchor, target, casting, reducedMotion } = env;
      st.transit.cooldown = Math.max(0, st.transit.cooldown - dt);

      if (st.transit.mode !== 'float' && st.transit.p < 1) {
        const dur = st.transit.mode === 'portal-warp' ? 0.38 : 0.36;
        st.transit.dest = { x: anchor.x, y: anchor.y };
        st.transit.p = clamp(st.transit.p + dt / dur, 0, 1);
        const p = st.transit.p;
        if (st.transit.mode === 'neko-leap') {
          const arcH = clamp(dist(st.transit.origin, st.transit.dest) * 0.34, 34, 72);
          const ep = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
          const nx = lerp(st.transit.origin.x, st.transit.dest.x, ep);
          const ny = lerp(st.transit.origin.y, st.transit.dest.y, ep) - Math.sin(ep * Math.PI) * arcH;
          st.vel.x = (nx - st.pos.x) / Math.max(0.005, dt);
          st.vel.y = (ny - st.pos.y) / Math.max(0.005, dt);
          st.pos.x = nx;
          st.pos.y = ny;
          st.facing = st.transit.dest.x >= st.transit.origin.x ? 1 : -1;
          st.bank = clamp(Math.cos(ep * Math.PI) * -0.28 * st.facing, -0.35, 0.35);
        } else {
          // Portal warp: shrink at origin (0..0.46), pop out at destination (0.46..1)
          st.pos.x = p < 0.46 ? st.transit.origin.x : st.transit.dest.x;
          st.pos.y = p < 0.46 ? st.transit.origin.y : st.transit.dest.y;
          st.vel.x = 0;
          st.vel.y = 0;
          st.bank = 0;
          st.facing = target.x >= st.pos.x ? 1 : -1;
        }
        if (p >= 1) {
          st.transit.mode = 'float';
          st.transit.cooldown = 0.38;
        }
      } else {
        // Snappy critically-damped anti-gravity starfloat
        const k = casting ? 340 : 250;
        const d = casting ? 31 : 25;
        const sub = dt > 0.025 ? 2 : 1;
        const sdt = dt / sub;
        for (let s = 0; s < sub; s++) {
          st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * sdt;
          st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * sdt;
          st.pos.x += st.vel.x * sdt;
          st.pos.y += st.vel.y * sdt;
        }
        st.facing = target.x >= st.pos.x ? 1 : -1;
        st.bank = lerp(st.bank, clamp(st.vel.x * 0.00055, -0.24, 0.24), clamp(dt * 12, 0, 1));
      }

      // Comet stardust trail
      for (let i = st.trail.length - 1; i >= 0; i--) {
        st.trail[i].life += dt;
        if (st.trail[i].life >= st.trail[i].maxLife) st.trail.splice(i, 1);
      }
      if (!reducedMotion && st.transit.mode !== 'portal-warp' && Math.hypot(st.vel.x, st.vel.y) > 28) {
        st.trail.push({ x: st.pos.x, y: st.pos.y + 2, life: 0, maxLife: 0.28, isDel: env.mode === 'del' });
        if (st.trail.length > 18) st.trail.shift();
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, anchor, isLight, reducedMotion } = env;
      const bob = reducedMotion ? 0 : Math.sin(time * 4.4) * 2.4;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;
      const isDel = mode === 'del';

      // 1. Comet ribbon trail
      if (st.trail.length >= 2) {
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 1; i < st.trail.length; i++) {
          const p0 = st.trail[i - 1];
          const p1 = st.trail[i];
          const f = 1 - p1.life / p1.maxLife;
          ctx.strokeStyle = p1.isDel ? (isLight ? '#db2777' : '#f472b6') : (isLight ? '#4f46e5' : '#818cf8');
          ctx.globalAlpha = f * f * (isLight ? 0.45 : 0.6);
          ctx.lineWidth = 1.2 + f * 3.4;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2. Twin Star-Portal rings during portal-warp!
      if (st.transit.mode === 'portal-warp' && st.transit.p < 1) {
        const p = st.transit.p;
        for (const [pt, phase] of [[st.transit.origin, 1 - p], [st.transit.dest, p]]) {
          const envA = Math.sin(clamp(phase * 1.4, 0, 1) * Math.PI);
          if (envA <= 0.02) continue;
          ctx.save();
          ctx.globalAlpha = envA * 0.85;
          drawPrismStar(ctx, pt.x, pt.y, 16 * (0.45 + envA * 0.55), time * 3.2, isLight);
          ctx.strokeStyle = isLight ? '#7c3aed' : '#c4b5fd';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 14 + envA * 6, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 3. Curved Prismatic Starlight Wand Beam onto caret
      const distAnchor = dist(st.pos, anchor);
      if (casting && st.transit.mode === 'float' && distAnchor < 115) {
        const wandX = rx + st.facing * 12;
        const wandY = ry + 6;
        const cA = isDel ? (isLight ? '#db2777' : '#f472b6') : (isLight ? '#2563eb' : '#60a5fa');
        const cB = isDel ? (isLight ? '#e11d48' : '#fb7185') : (isLight ? '#7c3aed' : '#c4b5fd');
        const fade = clamp(1 - distAnchor / 115, 0.3, 1);
        const { mx, my } = drawCurvedBeam(ctx, wandX, wandY, target.x, target.y, cA, cB, (isLight ? 0.68 : 0.84) * fade, 7);

        if (!reducedMotion) {
          for (let b = 0; b < 2; b++) {
            const rawT = (time * 2.4 + b * 0.5) % 1;
            const t = isDel ? (1 - rawT) : rawT;
            const bp = evalQuad(wandX, wandY, mx, my, target.x, target.y, t);
            ctx.save();
            ctx.fillStyle = isDel ? '#f472b6' : '#fde047';
            ctx.globalAlpha = Math.sin(t * Math.PI) * 0.92 * fade;
            drawSparkStar(ctx, bp.x, bp.y, 3.0, time * 4 + b);
            ctx.restore();
          }
        }
        ctx.save();
        ctx.fillStyle = isDel ? '#fb7185' : (isLight ? '#16a34a' : '#4ade80');
        ctx.globalAlpha = 0.62 * fade;
        drawSparkStar(ctx, target.x, target.y, 4.6, time * 3);
        ctx.restore();
      }

      // 4. Mid-range Cyber Black-Cat Morph Leap (`neko-leap`)!
      if (st.transit.mode === 'neko-leap' && st.transit.p < 1) {
        ctx.save();
        ctx.translate(rx, ry);
        ctx.rotate(st.bank);
        ctx.scale(st.facing, 1);
        // Sleek leaping cyber cat silhouette with neon pink/cyan rim
        ctx.fillStyle = isLight ? '#1e293b' : '#0f172a';
        ctx.strokeStyle = isLight ? '#db2777' : '#ec4899';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(0, 0, 12, 6.2, -0.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // Head + pointed ears
        ctx.beginPath();
        ctx.arc(10, -4, 5.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(7, -8); ctx.lineTo(8.5, -13.5); ctx.lineTo(11, -8.5);
        ctx.moveTo(11, -8.5); ctx.lineTo(13.5, -13); ctx.lineTo(14.5, -7);
        ctx.fill();
        ctx.stroke();
        // Cyan glowing eye & streaming S-tail
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(12, -4.5, 1.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#60a5fa';
        ctx.lineWidth = 2.1;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-11, 0);
        ctx.bezierCurveTo(-18, -5, -22, 4, -27, -2);
        ctx.stroke();
        ctx.restore();
        return;
      }

      // 5. Star-Portal Scale Envelope
      let scale = 1;
      if (st.transit.mode === 'portal-warp') {
        const p = st.transit.p;
        scale = p < 0.46 ? clamp(1 - p / 0.44, 0.08, 1) : clamp((p - 0.48) / 0.48, 0.08, 1);
      }

      // 6. 3-Body Polar-Orbiting Faceted Gemini Prism Stars (behind/front of familiar)
      const orbitR = 17.5;
      for (let k = 0; k < 2; k++) {
        const ang = time * 2.3 + k * Math.PI;
        const ox = rx + Math.cos(ang) * orbitR * scale;
        const oy = ry + Math.sin(ang) * orbitR * 0.45 * scale;
        if (Math.sin(ang) < 0) {
          drawPrismStar(ctx, ox, oy, (k === 0 ? 4.8 : 3.6) * scale, ang * 0.5, isLight);
        }
      }

      // 7. Gemini Cat-Eared Starlight Familiar Body
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(st.bank);
      ctx.scale(st.facing * scale, scale);

      // Soft ambient halo
      const auraColor = isDel ? 'rgba(244,114,182,0.34)' : 'rgba(99,102,241,0.32)';
      const halo = ctx.createRadialGradient(0, 0, 2, 0, 0, 18);
      halo.addColorStop(0, auraColor);
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, 18, 0, Math.PI * 2);
      ctx.fill();

      // Cat-eared wisp silhouette
      const bodyGrad = ctx.createLinearGradient(-8, -12, 8, 12);
      bodyGrad.addColorStop(0, isLight ? '#ffffff' : '#f1f5ff');
      bodyGrad.addColorStop(1, isLight ? '#e0e7ff' : '#c7d6fe');
      ctx.fillStyle = bodyGrad;
      ctx.strokeStyle = isDel ? (isLight ? '#db2777' : '#f472b6') : (isLight ? '#4f46e5' : '#818cf8');
      ctx.lineWidth = 1.4;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(0, -7.5);
      ctx.bezierCurveTo(-3.2, -7.5, -5.2, -9.2, -7.4, -12.6);
      ctx.bezierCurveTo(-8.8, -9.2, -8.8, -5.8, -8.2, -3.2);
      ctx.bezierCurveTo(-10.2, -1.2, -10.8, 1.8, -9.8, 4.8);
      ctx.bezierCurveTo(-8.6, 8.8, -4.6, 11.4, 0, 12.2);
      ctx.bezierCurveTo(4.6, 11.4, 8.6, 8.8, 9.8, 4.8);
      ctx.bezierCurveTo(10.8, 1.8, 10.2, -1.2, 8.2, -3.2);
      ctx.bezierCurveTo(8.8, -5.8, 8.8, -9.2, 7.4, -12.6);
      ctx.bezierCurveTo(5.2, -9.2, 3.2, -7.5, 0, -7.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Inner pink ears
      ctx.fillStyle = isLight ? '#ec4899' : '#f472b6';
      ctx.globalAlpha = 0.72;
      ctx.beginPath();
      ctx.moveTo(-6.6, -9.8); ctx.lineTo(-7.1, -6.2); ctx.lineTo(-4.2, -7.2); ctx.closePath();
      ctx.moveTo(6.6, -9.8); ctx.lineTo(7.1, -6.2); ctx.lineTo(4.2, -7.2); ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;

      // Forehead Gemini star crest
      ctx.fillStyle = isDel ? '#f472b6' : '#60a5fa';
      drawSparkStar(ctx, 0, -4.2, 2.5, 0);

      // Reactive expression
      const eyeCol = isLight ? '#1e293b' : '#1b2240';
      ctx.fillStyle = eyeCol;
      ctx.strokeStyle = eyeCol;
      ctx.lineCap = 'round';
      if (mode === 'gen' || mode === 'insert') {
        drawSparkStar(ctx, -4, 1.2, 2.3, 0);
        ctx.fillStyle = isLight ? '#7c3aed' : '#818cf8';
        drawSparkStar(ctx, 4, 1.2, 2.3, 0);
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(-1.8, 4.2); ctx.quadraticCurveTo(-0.9, 5.2, 0, 4.2); ctx.quadraticCurveTo(0.9, 5.2, 1.8, 4.2);
        ctx.stroke();
      } else if (mode === 'del') {
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(-5.5, 0); ctx.lineTo(-2.7, 1.3); ctx.lineTo(-5.5, 2.5);
        ctx.moveTo(5.5, 0); ctx.lineTo(2.7, 1.3); ctx.lineTo(5.5, 2.5);
        ctx.stroke();
      } else if (mode === 'done') {
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(-5.6, 1.6); ctx.quadraticCurveTo(-4, -0.4, -2.4, 1.6);
        ctx.moveTo(2.4, 1.6); ctx.quadraticCurveTo(4, -0.4, 5.6, 1.6);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(-4, 1.2, 1.7, 0, Math.PI * 2);
        ctx.arc(4, 1.2, 1.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(-3.5, 0.7, 0.55, 0, Math.PI * 2);
        ctx.arc(4.5, 0.7, 0.55, 0, Math.PI * 2);
        ctx.fill();
      }

      // Rosy cheeks
      ctx.fillStyle = '#f472b6';
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.ellipse(-6.2, 3.4, 1.5, 0.85, 0, 0, Math.PI * 2);
      ctx.ellipse(6.2, 3.4, 1.5, 0.85, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      ctx.restore();

      // Front orbiting prism star + active wand star
      for (let k = 0; k < 2; k++) {
        const ang = time * 2.3 + k * Math.PI;
        const ox = rx + Math.cos(ang) * orbitR * scale;
        const oy = ry + Math.sin(ang) * orbitR * 0.45 * scale;
        if (Math.sin(ang) >= 0) {
          drawPrismStar(ctx, ox, oy, (k === 0 ? 5.2 : 3.8) * scale, ang * 0.5, isLight);
        }
      }
      drawPrismStar(ctx, rx + st.facing * 12 * scale, ry + 6 * scale, (casting ? 5.8 : 4.4) * scale, time * (casting ? 3.8 : 1.2), isLight);
    },
  });
})();
