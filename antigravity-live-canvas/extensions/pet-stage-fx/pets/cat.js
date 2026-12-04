(() => {
  const reg = window.LiveCanvasPetRegistry;
  if (!reg) return;
  const { clamp, lerp, dist, defaultPolitePerch } = reg.math;
  const { drawCurvedBeam } = reg.draw;

  // 5. 可爱橘猫 · Desktop-Pet Tabby Cat (Parabolic hopping + Squash-and-Stretch landing + Kneading paws!)
  (reg.registerEngine || reg.register)({
    id: 'cat',
    category: 'creature',
    name: '可爱橘猫 · Tabby',
    shortName: '橘猫',
    tagline: '抛物弹跳 · 肉垫踩奶拍字',
    accent: '#fdba74',
    accentLight: '#ea580c',
    icon: '🐾',

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 36, dy: -6, flipDy: -22, padX: 32, padY: 28 });
    },

    createState(spawnPos) {
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        vel: { x: 0, y: 0 },
        facing: -1,
        bank: 0,
        hopP: 1,
        hopStart: { ...spawnPos },
        hopTarget: { ...spawnPos },
        hopArcY: 0,
        squashX: 1,
        squashY: 1,
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && payload.ch && payload.ch !== ' ' && payload.index % 2 === 0) {
        const isDel = payload.mode === 'del';
        if (isDel) {
          fx.pushParticle({
            kind: 'slash',
            x: t.x + 2,
            y: t.y,
            vx: -14,
            vy: -10,
            gravity: 0,
            drag: 0.9,
            size: 3.4,
            rot: -0.4 + (payload.index % 2) * 0.7,
            vrot: 1.5,
            life: 0,
            maxLife: 0.24,
            color: '#fb7185',
          });
        } else {
          fx.pushParticle({
            kind: payload.index % 4 === 0 ? 'star' : 'mote',
            x: t.x + (Math.random() - 0.5) * 6,
            y: t.y + (Math.random() - 0.5) * 5,
            vx: (Math.random() - 0.5) * 32,
            vy: -22 - Math.random() * 20,
            gravity: 48,
            drag: 0.92,
            size: payload.index % 4 === 0 ? 2.8 : 1.6,
            rot: Math.random() * Math.PI,
            vrot: 3,
            life: 0,
            maxLife: 0.36,
            color: payload.index % 4 === 0 ? '#fdba74' : '#fda4af',
          });
        }
      } else if (type === 'insert' && t) {
        fx.emitWave(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 230), '#fb923c');
        fx.emitBurst(t.rowLeft + 18, t.rowY, 5, ['#fdba74', '#fb923c', '#fda4af'], { speed: 0.72 });
      } else if (type === 'lineComplete' && t) {
        fx.emitRing(t.x, t.y, '#fdba74', 12);
      }
    },

    step(st, env, fx) {
      const { dt, anchor, target } = env;
      st.squashX = lerp(st.squashX, 1, clamp(dt * 12, 0, 1));
      st.squashY = lerp(st.squashY, 1, clamp(dt * 12, 0, 1));

      if (st.hopP < 1) {
        st.hopP = Math.min(1, st.hopP + dt / 0.26);
        const t = st.hopP;
        const nx = lerp(st.hopStart.x, st.hopTarget.x, t);
        const ny = lerp(st.hopStart.y, st.hopTarget.y, t);
        st.vel.x = (nx - st.pos.x) / Math.max(0.005, dt);
        st.vel.y = (ny - st.pos.y) / Math.max(0.005, dt);
        st.pos.x = nx;
        st.pos.y = ny;
        const jumpH = clamp(dist(st.hopStart, st.hopTarget) * 0.34, 18, 44);
        st.hopArcY = Math.sin(t * Math.PI) * jumpH;
        st.bank = Math.cos(t * Math.PI) * -0.22 * st.facing;
        if (st.hopP >= 1) {
          // Cute squash-and-stretch landing bounce!
          st.hopArcY = 0;
          st.bank = 0;
          st.squashX = 1.24;
          st.squashY = 0.78;
          fx.emitRing(st.pos.x, st.pos.y + 8, '#fdba74', 10);
        }
      } else {
        const d = dist(st.pos, anchor);
        if (d > 44) {
          // Launch parabolic desktop-pet hop!
          st.hopP = 0;
          st.hopStart = { ...st.pos };
          st.hopTarget = { ...anchor };
          st.facing = anchor.x >= st.pos.x ? 1 : -1;
          st.squashX = 0.84;
          st.squashY = 1.22;
        } else {
          // Gentle patter settle while following caret along the same line
          const nx = lerp(st.pos.x, anchor.x, clamp(dt * 14, 0, 1));
          const ny = lerp(st.pos.y, anchor.y, clamp(dt * 14, 0, 1));
          st.vel.x = (nx - st.pos.x) / Math.max(0.005, dt);
          st.vel.y = (ny - st.pos.y) / Math.max(0.005, dt);
          st.pos.x = nx;
          st.pos.y = ny;
          st.hopArcY = Math.abs(Math.sin(env.time * 12)) * (env.casting ? 2.2 : 0);
          st.facing = target.x >= st.pos.x ? 1 : -1;
          st.bank = lerp(st.bank, 0, clamp(dt * 10, 0, 1));
        }
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight } = env;
      const isDel = mode === 'del';
      const gx = st.pos.x;
      const gy = st.pos.y;
      const bx = gx;
      const by = gy - st.hopArcY;

      // 1. Dynamic ground contact shadow shrinking with jump altitude
      const shadowScale = clamp(1 - st.hopArcY / 58, 0.35, 1);
      ctx.save();
      ctx.fillStyle = isLight ? `rgba(15,23,42,${(0.16 * shadowScale).toFixed(2)})` : `rgba(2,6,23,${(0.42 * shadowScale).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(gx, gy + 8, 12 * shadowScale, 4.2 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 2. Playful kneading paw-beam onto caret
      if (casting && st.hopP >= 1) {
        drawCurvedBeam(
          ctx,
          bx + st.facing * 8,
          by + 4,
          target.x,
          target.y,
          isDel ? '#fb7185' : (isLight ? '#ea580c' : '#fdba74'),
          isDel ? '#f472b6' : '#fda4af',
          isLight ? 0.56 : 0.72,
          5
        );
      }

      // 3. Cute Orange Tabby Cat (faithful to codespider-studio drawCatPet, scaled 0.76x)
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(st.bank);
      ctx.scale(st.facing * 0.76 * st.squashX, 0.76 * st.squashY);

      // Articulated swishing S-curve tail with cream tip
      const wag = Math.sin(time * (casting ? 8.5 : 4.6)) * 8;
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#fb923c';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-11, 0);
      ctx.bezierCurveTo(-20, -6 + wag * 0.4, -24, -14 + wag, -29, -8 + wag * 1.1);
      ctx.stroke();
      ctx.fillStyle = '#fff7ed';
      ctx.beginPath();
      ctx.arc(-29, -8 + wag * 1.1, 2.5, 0, Math.PI * 2);
      ctx.fill();

      // Paws (tucked mid-air vs rapid kneading while editing!)
      const inAir = st.hopArcY > 3;
      const knead = casting ? Math.sin(time * 16) * 3.2 : 0;
      const paws = inAir ? [[9, 7], [4, 9], [-9, 8], [-13, 6]] : [[8, 8.5 + knead], [3, 8.5 - knead], [-7, 8.5], [-11, 8.5]];
      for (const [px, py] of paws) {
        ctx.strokeStyle = '#fdba74';
        ctx.lineWidth = 3.4;
        ctx.beginPath();
        ctx.moveTo(px * 0.85, 2.5);
        ctx.lineTo(px, py);
        ctx.stroke();
        ctx.fillStyle = '#fff7ed';
        ctx.beginPath();
        ctx.arc(px, py, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }

      // Plump striped tabby body
      const breath = 1 + Math.sin(time * 3.4) * 0.03;
      ctx.fillStyle = '#fdba74';
      ctx.strokeStyle = '#9a3412';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.ellipse(-2, 0, 13.5 * breath, 9 * breath, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#ea580c';
      ctx.lineWidth = 1.7;
      for (const sx of [-7, -2, 3]) {
        ctx.beginPath();
        ctx.moveTo(sx, -6); ctx.quadraticCurveTo(sx - 1.5, 0, sx, 6);
        ctx.stroke();
      }

      // Round head + twitching ears + pink nose + whiskers
      const earTwitch = Math.sin(time * 7) > 0.9 ? 0.16 : 0;
      ctx.save();
      ctx.translate(10, -3.2);
      for (const [ex, rot] of [[-4.2, -0.25 - earTwitch], [4, 0.22]]) {
        ctx.save();
        ctx.translate(ex, -5.8);
        ctx.rotate(rot);
        ctx.fillStyle = '#fb923c';
        ctx.strokeStyle = '#9a3412';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(-3.6, 2); ctx.lineTo(0, -6); ctx.lineTo(3.6, 2);
        ctx.closePath();
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fda4af';
        ctx.beginPath();
        ctx.moveTo(-1.8, 1); ctx.lineTo(0, -3.4); ctx.lineTo(1.8, 1);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      ctx.fillStyle = '#fed7aa';
      ctx.strokeStyle = '#9a3412';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.ellipse(0, 0, 8.2, 7.2, 0, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();

      ctx.fillStyle = '#fff7ed';
      ctx.beginPath();
      ctx.ellipse(1.4, 2.2, 4.3, 3, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(-2.3, -1, 1.55, 0, Math.PI * 2);
      ctx.arc(3.4, -1, 1.55, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(-1.8, -1.5, 0.6, 0, Math.PI * 2);
      ctx.arc(3.9, -1.5, 0.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#fb7185';
      ctx.beginPath();
      ctx.moveTo(0.8, 1.1); ctx.lineTo(2.3, 1.1); ctx.lineTo(1.55, 2.1);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = isLight ? 'rgba(154,52,18,0.5)' : 'rgba(255,247,237,0.8)';
      ctx.lineWidth = 0.85;
      for (const wy of [0.5, 2.3]) {
        ctx.beginPath();
        ctx.moveTo(6, wy); ctx.lineTo(11.5, wy - 0.7);
        ctx.moveTo(-5.5, wy); ctx.lineTo(-10.5, wy - 0.5);
        ctx.stroke();
      }
      ctx.restore();
      ctx.restore();
    },
  });
})();
