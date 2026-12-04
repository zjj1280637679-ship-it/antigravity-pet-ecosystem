(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).DesktopPetRoster;
  if (!reg) return;
  const { clamp, lerp, dist, defaultPolitePerch } = reg.math;
  const { drawCurvedBeam, drawSparkStar } = reg.draw;

  // 6. 惊悚骷髅 · Spectral Skeleton Wraith (Phase-blink dash echoes + chattering jaw + detached floating bone claws!)
  reg.register({
    id: 'skeleton',
    category: 'creature',
    name: '幽灵骷髅 · Wraith',
    shortName: '骷髅',
    tagline: '幽浮瞬步 · 骨爪隔空刻蚀',
    accent: '#34d399',
    accentLight: '#059669',
    icon: '☠',

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 38, dy: -10, flipDy: -22, padX: 32, padY: 30 });
    },

    createState(spawnPos) {
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        vel: { x: 0, y: 0 },
        bank: 0,
        alpha: 1,
        blinkTimer: 0,
        echoes: [],
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'seek' && t && (payload.travelDist || 0) > 90) {
        // Leave ghostly afterimage echo before phase-blinking!
        st.echoes.push({ x: st.pos.x, y: st.pos.y, age: 0, maxAge: 0.36 });
        st.blinkTimer = 0.24;
        fx?.emitBurst?.(st.pos.x, st.pos.y, 5, ['#34d399', '#cbd5e1'], { gravity: -16, speed: 0.7 });
      } else if (type === 'char' && t && payload.ch && payload.ch !== ' ' && payload.index % 2 === 0) {
        const isDel = payload.mode === 'del';
        fx?.pushParticle?.({
          kind: 'ember',
          x: t.x + (Math.random() - 0.5) * 5,
          y: t.y + (Math.random() - 0.5) * 5,
          vx: (Math.random() - 0.5) * 28,
          vy: -20 - Math.random() * 24,
          gravity: -14, // rising ghostly soul flames
          drag: 0.94,
          size: 2.5 + Math.random() * 1.4,
          rot: Math.random() * Math.PI,
          vrot: 4,
          life: 0,
          maxLife: 0.42,
          color: isDel ? '#fb7185' : (payload.index % 4 === 0 ? '#34d399' : '#6ee7b7'),
        });
      } else if (type === 'insert' && t) {
        fx?.emitWave?.(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 240), '#34d399');
      } else if (type === 'lineComplete' && t) {
        fx?.emitRing?.(t.x, t.y, '#34d399', 12);
      }
    },

    step(st, env) {
      const { dt, anchor, casting } = env;
      for (let i = st.echoes.length - 1; i >= 0; i--) {
        st.echoes[i].age += dt;
        if (st.echoes[i].age >= st.echoes[i].maxAge) st.echoes.splice(i, 1);
      }

      if (st.blinkTimer > 0) {
        st.blinkTimer = Math.max(0, st.blinkTimer - dt);
        st.alpha = 0.35 + (1 - st.blinkTimer / 0.24) * 0.65;
      } else {
        st.alpha = lerp(st.alpha, 0.94, clamp(dt * 8, 0, 1));
      }

      const k = st.blinkTimer > 0 ? 480 : (casting ? 300 : 210);
      const d = st.blinkTimer > 0 ? 34 : 25;
      st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * dt;
      st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * dt;
      st.pos.x += st.vel.x * dt;
      st.pos.y += st.vel.y * dt;
      st.bank = lerp(st.bank, clamp(st.vel.x * 0.0007, -0.24, 0.24), clamp(dt * 10, 0, 1));

      if (st.blinkTimer > 0 && st.echoes.length < 4 && Math.hypot(st.vel.x, st.vel.y) > 90) {
        const last = st.echoes[st.echoes.length - 1];
        if (!last || dist(last, st.pos) > 22) {
          st.echoes.push({ x: st.pos.x, y: st.pos.y, age: 0, maxAge: 0.26 });
        }
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion } = env;
      const isDel = mode === 'del';
      const eyeGlow = isDel ? '#fb7185' : (isLight ? '#059669' : '#34d399');
      const bob = reducedMotion ? 0 : Math.sin(time * 3.8) * 3.2;
      const bx = st.pos.x;
      const by = st.pos.y + bob;

      // 1. Translucent spectral afterimage echoes during phase-blink dash
      for (const ec of st.echoes) {
        const f = 1 - ec.age / ec.maxAge;
        ctx.save();
        ctx.globalAlpha = f * 0.32;
        ctx.fillStyle = eyeGlow;
        ctx.beginPath();
        ctx.arc(ec.x, ec.y - 6, 7.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 2. Spectral bone-etching beam onto active caret
      if (casting) {
        drawCurvedBeam(ctx, bx - 10, by + 2, target.x, target.y, eyeGlow, isDel ? '#f43f5e' : '#a7f3d0', isLight ? 0.56 : 0.76, 8);
        ctx.save();
        ctx.fillStyle = eyeGlow;
        ctx.globalAlpha = 0.75;
        drawSparkStar(ctx, target.x, target.y, 4.2, -time * 4);
        ctx.restore();
      }

      // 3. Spectral Skeleton Wraith body (scaled 0.78x)
      ctx.save();
      ctx.globalAlpha *= st.alpha;
      ctx.translate(bx, by);
      ctx.rotate(st.bank);
      ctx.scale(0.78, 0.78);

      // Ectoplasm wisp beneath spine
      const wisp = ctx.createRadialGradient(0, 11, 2, 0, 13, 16);
      wisp.addColorStop(0, isDel ? 'rgba(251,113,133,0.28)' : 'rgba(52,211,153,0.26)');
      wisp.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = wisp;
      ctx.beginPath();
      ctx.arc(0, 13, 16, 0, Math.PI * 2);
      ctx.fill();

      const boneCol = isLight ? '#475569' : '#e2e8f0';
      const boneStroke = isLight ? '#1e293b' : '#334155';

      // Spine + curved ribcage
      ctx.strokeStyle = boneCol;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(0, -7); ctx.lineTo(0, 12);
      ctx.stroke();

      ctx.lineWidth = 1.7;
      for (let r = 0; r < 4; r++) {
        const ry = -2.5 + r * 3.1;
        const rw = 8 - r * 0.9;
        ctx.beginPath();
        ctx.moveTo(-rw, ry + 1.4); ctx.quadraticCurveTo(0, ry - 1.4, rw, ry + 1.4);
        ctx.stroke();
      }

      // 2 Detached floating bony claw hands!
      for (const side of [-1, 1]) {
        const hx = side * 15.5 + (casting ? Math.sin(time * 16 + side) * 4.2 : 0);
        const hy = 2 + Math.cos(time * 4.6 + side) * 3;
        ctx.strokeStyle = boneCol;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(side * 8.5, -3.5); ctx.lineTo(hx, hy);
        ctx.stroke();
        for (const sp of [-0.45, 0, 0.45]) {
          const a = Math.PI * 0.5 + sp - side * 0.35;
          ctx.beginPath();
          ctx.moveTo(hx, hy); ctx.lineTo(hx + Math.cos(a) * 4.8, hy + Math.sin(a) * 4.8);
          ctx.stroke();
        }
      }

      // Articulated chattering skull jaw!
      const chatter = casting ? Math.abs(Math.sin(time * 17)) * 2.8 : Math.abs(Math.sin(time * 3.2)) * 0.9;
      ctx.fillStyle = isLight ? '#e2e8f0' : '#cbd5e1';
      ctx.strokeStyle = boneStroke;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(-5, -10.5 + chatter, 10, 4.8, 2);
      ctx.fill(); ctx.stroke();

      // Cranium
      ctx.fillStyle = isLight ? '#f8fafc' : '#f1f5f9';
      ctx.beginPath();
      ctx.arc(0, -15.5, 8.2, Math.PI * 0.85, Math.PI * 2.15);
      ctx.lineTo(6, -10.5); ctx.lineTo(-6, -10.5);
      ctx.closePath();
      ctx.fill(); ctx.stroke();

      // Dark eye sockets + glowing emerald/crimson soul eyes
      ctx.fillStyle = '#090d16';
      ctx.beginPath();
      ctx.ellipse(-2.9, -15.2, 2.2, 2.5, -0.15, 0, Math.PI * 2);
      ctx.ellipse(2.9, -15.2, 2.2, 2.5, 0.15, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = eyeGlow;
      ctx.beginPath();
      ctx.arc(-2.9, -15.2, 1.05, 0, Math.PI * 2);
      ctx.arc(2.9, -15.2, 1.05, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    },
  });
})();
