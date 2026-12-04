(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).DesktopPetRoster;
  if (!reg) return;
  const { clamp, lerp, defaultPolitePerch } = reg.math;
  const { drawSparkStar, drawCurvedBeam } = reg.draw;

  // 4. 神圣天使 · Divine Angel (Aerodynamic feathered wing glide + floating halo + holy light inscription + drifting feathers)
  reg.register({
    id: 'angel',
    category: 'creature',
    name: '神圣天使 · Seraph',
    shortName: '天使',
    tagline: '双翼滑翔 · 圣光铭刻赐写',
    accent: '#fde68a',
    accentLight: '#d97706',
    icon: '✧',

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 38, dy: -14, flipDy: -24, padX: 36, padY: 32 });
    },

    createState(spawnPos) {
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        vel: { x: 0, y: 0 },
        bank: 0,
        wingPhase: 0,
        featherAcc: 0,
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && payload.ch && payload.ch !== ' ' && payload.index % 2 === 0) {
        const isDel = payload.mode === 'del';
        fx?.pushParticle?.({
          kind: payload.index % 6 === 0 ? 'feather' : 'star',
          x: t.x + (Math.random() - 0.5) * 6,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 26,
          vy: -14 - Math.random() * 18,
          gravity: payload.index % 6 === 0 ? 12 : 20,
          drag: 0.94,
          size: payload.index % 6 === 0 ? 4.5 : 2.8,
          rot: Math.random() * Math.PI,
          vrot: (Math.random() - 0.5) * 3,
          life: 0,
          maxLife: 0.52,
          color: isDel ? '#fda4af' : (payload.index % 4 === 0 ? '#fde68a' : '#fef3c7'),
        });
      } else if (type === 'insert' && t) {
        fx?.emitWave?.(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 250), '#fbbf24');
        fx?.emitBurst?.(t.rowLeft + 18, t.rowY, 5, ['#fde68a', '#fbbf24', '#ffffff'], { kind: 'feather', gravity: 12, speed: 0.65 });
      } else if (type === 'lineComplete' && t) {
        fx?.emitRing?.(t.x, t.y, '#fde68a', 13);
      }
    },

    step(st, env, fx) {
      const { dt, anchor, casting, reducedMotion } = env;
      const k = casting ? 260 : 190;
      const d = casting ? 27 : 22;
      st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * dt;
      st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * dt;
      st.pos.x += st.vel.x * dt;
      st.pos.y += st.vel.y * dt;
      st.bank = lerp(st.bank, clamp(st.vel.x * 0.00075, -0.26, 0.26), clamp(dt * 8, 0, 1));
      st.wingPhase += dt * (casting ? 7.8 : 4.8);

      // Softly shed an occasional feather during flight
      st.featherAcc += dt;
      if (!reducedMotion && st.featherAcc > 0.34 && Math.hypot(st.vel.x, st.vel.y) > 40) {
        st.featherAcc = 0;
        fx?.pushParticle?.({
          kind: 'feather',
          x: st.pos.x + (Math.random() - 0.5) * 14,
          y: st.pos.y + 4,
          vx: -st.vel.x * 0.08 + (Math.random() - 0.5) * 16,
          vy: 14 + Math.random() * 12,
          gravity: 8,
          drag: 0.96,
          size: 4.2,
          rot: Math.random() * Math.PI,
          vrot: (Math.random() - 0.5) * 2.2,
          life: 0,
          maxLife: 0.72,
          color: env.isLight ? '#f59e0b' : '#fef3c7',
        });
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion } = env;
      const isDel = mode === 'del';
      const flap = Math.sin(st.wingPhase);
      const bob = reducedMotion ? 0 : Math.cos(st.wingPhase) * 3.0;
      const bx = st.pos.x;
      const by = st.pos.y + bob;

      // 1. Soft divine golden aura
      const aura = ctx.createRadialGradient(bx, by - 2, 3, bx, by - 2, 26);
      aura.addColorStop(0, isDel ? 'rgba(251,113,133,0.24)' : (isLight ? 'rgba(245,158,11,0.18)' : 'rgba(253,230,138,0.24)'));
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(bx, by - 2, 26, 0, Math.PI * 2);
      ctx.fill();

      // 2. Twin golden holy-inscription beams onto active caret
      if (casting) {
        const cA = isDel ? '#fb7185' : (isLight ? '#d97706' : '#fde68a');
        const cB = isDel ? '#f472b6' : (isLight ? '#f59e0b' : '#ffffff');
        drawCurvedBeam(ctx, bx - 9, by + 1, target.x, target.y, cA, cB, isLight ? 0.55 : 0.72, 6);
        drawCurvedBeam(ctx, bx + 9, by + 1, target.x, target.y, cA, cB, isLight ? 0.45 : 0.62, 10);
        ctx.save();
        ctx.fillStyle = cA;
        ctx.globalAlpha = 0.72;
        drawSparkStar(ctx, target.x, target.y, 4.4, time * 2.5);
        ctx.restore();
      }

      // 3. Seraph body (scaled sleekly 0.76x)
      ctx.save();
      ctx.translate(bx, by - 2);
      ctx.rotate(st.bank);
      ctx.scale(0.76, 0.76);

      // Feathered soaring wings
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.rotate(side * (0.25 + flap * 0.42));
        for (const [len, sy, w, fill] of [[28, -7, 6.8, isLight ? '#fffbeb' : '#f8fafc'], [23, -1, 5.8, '#f1f5f9'], [17, 5, 4.8, '#e2e8f0']]) {
          ctx.fillStyle = fill;
          ctx.strokeStyle = isLight ? 'rgba(217,119,6,0.55)' : 'rgba(251,191,36,0.6)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(side * 3.5, 0);
          ctx.quadraticCurveTo(side * len * 0.55, sy - w, side * len, sy);
          ctx.quadraticCurveTo(side * len * 0.52, sy + w * 0.65, side * 3.5, 2.5);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }

      // Flowing wind-trailed robe
      const sway = Math.sin(time * 3.4) * 2.2 - st.vel.x * 0.025;
      ctx.fillStyle = isLight ? '#ffffff' : '#f8fafc';
      ctx.strokeStyle = isLight ? '#d97706' : 'rgba(253,230,138,0.75)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-5, -6);
      ctx.lineTo(5, -6);
      ctx.quadraticCurveTo(8.5, 7, 9 + sway, 18);
      ctx.quadraticCurveTo(sway * 0.5, 16, -9 + sway, 18);
      ctx.quadraticCurveTo(-8.5, 7, -5, -6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Golden sash
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-5.5, 1); ctx.lineTo(5.5, 1);
      ctx.stroke();

      // Head + serene eyes + floating golden halo
      ctx.fillStyle = '#fde8d0';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, -12, 5.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(-2, -12, 1.2, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(2, -12, 1.2, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();

      ctx.strokeStyle = isDel ? '#fb7185' : '#fbbf24';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(0, -21 - flap * 0.8, 7, 2.1, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.restore();
    },
  });
})();
