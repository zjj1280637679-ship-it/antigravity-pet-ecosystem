(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).DesktopPetRoster;
  if (!reg) return;
  const { clamp, lerp, defaultPolitePerch } = reg.math;

  // 7. 立体机动斥候 · ODM Grapple Scout (Twin steel grapple cables + cyan pitons + pressurized gas puffs + dual-blade slash!)
  reg.register({
    id: 'odm',
    category: 'creature',
    name: '立体机动斥候 · ODM',
    shortName: '机动斥候',
    tagline: '双锚钢索喷射 · 双刃斩修',
    accent: '#38bdf8',
    accentLight: '#0284c7',
    icon: '⚔',

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 36, dy: -10, flipDy: -22, padX: 30, padY: 28 });
    },

    createState(spawnPos) {
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        vel: { x: 0, y: 0 },
        facing: -1,
        bank: 0,
        hooks: [{ x: spawnPos.x - 42, y: 4 }, { x: spawnPos.x + 36, y: 4 }],
        tension: 0.45,
        slashPhase: 0,
        puffs: [],
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && payload.ch && payload.ch !== ' ' && payload.index % 2 === 0) {
        const isDel = payload.mode === 'del';
        fx?.pushParticle?.({
          kind: payload.index % 4 === 0 ? 'slash' : 'mote',
          x: t.x + (Math.random() - 0.5) * 4,
          y: t.y + (Math.random() - 0.5) * 4,
          vx: (Math.random() - 0.5) * 58,
          vy: (Math.random() - 0.5) * 48,
          gravity: 40,
          drag: 0.9,
          size: payload.index % 4 === 0 ? 3.5 : 1.7,
          rot: Math.random() * Math.PI,
          vrot: 4,
          life: 0,
          maxLife: 0.25,
          color: isDel ? '#fb7185' : (payload.index % 4 === 0 ? '#e0f2fe' : '#38bdf8'),
        });
      } else if (type === 'insert' && t) {
        fx?.emitWave?.(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 260), '#38bdf8');
        fx?.emitBurst?.(t.rowLeft + 18, t.rowY, 6, ['#e0f2fe', '#38bdf8', '#fbbf24'], { speed: 0.95 });
      } else if (type === 'lineComplete' && t) {
        fx?.emitRing?.(t.x, t.y, '#38bdf8', 13);
      }
    },

    step(st, env) {
      const { dt, anchor, target, viewport, casting, reducedMotion } = env;
      const vpW = viewport?.width || 320;
      const dx = anchor.x - st.pos.x;
      const dy = anchor.y - st.pos.y;
      const d = Math.hypot(dx, dy);

      // Update twin ODM piton anchors on viewport ceiling/upper wall
      const midTopX = clamp((st.pos.x + anchor.x) * 0.5 + (dx >= 0 ? 54 : -54), 32, Math.max(64, vpW - 32));
      st.hooks[0] = d > 28
        ? { x: clamp(anchor.x + (dx >= 0 ? 38 : -38), 24, Math.max(48, vpW - 24)), y: Math.max(4, anchor.y - 48) }
        : { x: clamp(anchor.x - 32, 24, Math.max(48, vpW - 24)), y: 4 };
      st.hooks[1] = { x: midTopX, y: 4 };

      // High-tension pendulum zip physics
      const zipSpd = 380;
      const desiredVx = d > 3 ? (dx / d) * Math.min(zipSpd, d * 8.2) : 0;
      const desiredVy = d > 3 ? (dy / d) * Math.min(zipSpd, d * 8.2) : 0;
      const pendulum = d > 38 ? Math.sin(clamp(d / 160, 0, 1) * Math.PI) * 42 : 0;
      st.vel.x = lerp(st.vel.x, desiredVx, clamp(dt * 10, 0, 1));
      st.vel.y = lerp(st.vel.y, desiredVy + pendulum * 0.22, clamp(dt * 10, 0, 1));
      st.pos.x += st.vel.x * dt;
      st.pos.y += st.vel.y * dt;

      const spd = Math.hypot(st.vel.x, st.vel.y);
      st.facing = spd > 22 ? (st.vel.x >= 0 ? 1 : -1) : (target.x >= st.pos.x ? 1 : -1);
      st.tension = clamp(spd / 170 + (casting ? 0.5 : 0.25), 0.22, 1);
      if (casting) st.slashPhase += dt * 11.5;

      const rawBank = spd > 38
        ? clamp(Math.atan2(st.vel.y, Math.abs(st.vel.x) + 45) * st.facing * 0.42, -0.35, 0.35)
        : (casting ? Math.sin(st.slashPhase) * 0.14 : 0);
      st.bank = lerp(st.bank, rawBank, clamp(dt * 11, 0, 1));

      // Pressurized ODM gas canister steam puffs
      for (let i = st.puffs.length - 1; i >= 0; i--) {
        const pf = st.puffs[i];
        pf.age += dt;
        pf.x += pf.vx * dt;
        pf.y += pf.vy * dt;
        pf.r += 15 * dt;
        if (pf.age >= pf.maxAge) st.puffs.splice(i, 1);
      }
      const vent = !reducedMotion && (spd > 42 || (casting && Math.sin(st.slashPhase * 2) > 0.55));
      if (vent && st.puffs.length < 22) {
        const exA = spd > 20 ? Math.atan2(-st.vel.y, -st.vel.x) : (st.facing > 0 ? Math.PI : 0);
        st.puffs.push({
          x: st.pos.x - st.facing * 10,
          y: st.pos.y + 3,
          vx: Math.cos(exA) * (42 + spd * 0.2) + (Math.random() - 0.5) * 16,
          vy: Math.sin(exA) * (42 + spd * 0.2) - 8,
          r: 2.8,
          age: 0,
          maxAge: 0.34,
        });
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight } = env;
      const isDel = mode === 'del';
      const px = st.pos.x;
      const py = st.pos.y;

      // 1. Twin taut steel grappling cables + cyan piton claws
      ctx.save();
      st.hooks.forEach((hk, idx) => {
        const ox = px + (idx === 0 ? st.facing * 5 : -st.facing * 4);
        const oy = py + 3;
        const dx = hk.x - ox;
        const dy = hk.y - oy;
        const len = Math.hypot(dx, dy);
        if (len < 12) return;
        const slack = (1 - st.tension) * Math.min(16, len * 0.08);
        ctx.strokeStyle = idx === 0
          ? (isLight ? 'rgba(51,65,85,0.65)' : 'rgba(226,232,240,0.78)')
          : (isLight ? 'rgba(100,116,139,0.38)' : 'rgba(148,163,184,0.42)');
        ctx.lineWidth = idx === 0 ? 1.35 : 0.95;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.quadraticCurveTo((ox + hk.x) * 0.5, (oy + hk.y) * 0.5 + slack, hk.x, hk.y);
        ctx.stroke();

        // Embedded piton spike
        const ang = Math.atan2(dy, dx);
        ctx.fillStyle = isLight ? '#0284c7' : '#38bdf8';
        ctx.beginPath();
        ctx.moveTo(hk.x + Math.cos(ang) * 3.5, hk.y + Math.sin(ang) * 3.5);
        ctx.lineTo(hk.x + Math.cos(ang + 2.4) * 4, hk.y + Math.sin(ang + 2.4) * 4);
        ctx.lineTo(hk.x + Math.cos(ang - 2.4) * 4, hk.y + Math.sin(ang - 2.4) * 4);
        ctx.closePath();
        ctx.fill();
      });
      ctx.restore();

      // 2. Pressurized gas canister steam bursts
      ctx.save();
      for (const pf of st.puffs) {
        const a = (1 - pf.age / pf.maxAge) * (isLight ? 0.30 : 0.42);
        ctx.fillStyle = isLight ? `rgba(100,116,139,${a.toFixed(3)})` : `rgba(226,232,240,${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(pf.x, pf.y, pf.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 3. Crisp dual-blade crescent slash arc flashing directly at the caret during editing!
      if (casting) {
        const slashAlpha = 0.32 + 0.56 * Math.abs(Math.sin(st.slashPhase * 1.6));
        ctx.save();
        ctx.strokeStyle = isDel ? `rgba(251,113,133,${slashAlpha.toFixed(3)})` : (isLight ? `rgba(2,132,199,${slashAlpha.toFixed(3)})` : `rgba(224,242,254,${slashAlpha.toFixed(3)})`);
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(target.x + st.facing * 4, target.y, 13, st.facing > 0 ? 2.2 : -0.9, st.facing > 0 ? 4.1 : 1.0);
        ctx.stroke();
        ctx.restore();
      }

      // 4. Stylized Vector ODM Scout Chibi Silhouette (fluttering green scout cloak + twin steel blades + visor)
      ctx.save();
      ctx.translate(px, py + Math.sin(time * 3.6) * 1.8);
      ctx.rotate(st.bank);
      ctx.scale(st.facing, 1);

      // Fluttering survey cloak behind back
      const cloakWave = Math.sin(time * 10) * 2.5 - Math.min(6, Math.hypot(st.vel.x, st.vel.y) * 0.02);
      ctx.fillStyle = isLight ? '#15803d' : '#166534';
      ctx.strokeStyle = isLight ? '#14532d' : '#4ade80';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-2, -6);
      ctx.quadraticCurveTo(-13, -3 + cloakWave * 0.5, -16 + cloakWave, 5);
      ctx.lineTo(-4, 6);
      ctx.closePath();
      ctx.fill(); ctx.stroke();

      // Torso + ODM waist winch gear
      ctx.fillStyle = isLight ? '#334155' : '#1e293b';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(-5, -4, 10, 11, 3);
      ctx.fill(); ctx.stroke();

      // Twin hip gas canisters
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(-7.5, 2, 5, 2.4);

      // Dual ultrahard steel blades extending forward
      const bladeRot = casting ? Math.sin(st.slashPhase * 1.6) * 0.55 : -0.15;
      ctx.save();
      ctx.translate(5, 0);
      ctx.rotate(bladeRot);
      ctx.strokeStyle = isDel ? '#fb7185' : (isLight ? '#0284c7' : '#e0f2fe');
      ctx.lineWidth = 1.9;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, -1); ctx.lineTo(13, -5);
      ctx.moveTo(-1, 2); ctx.lineTo(11, 4);
      ctx.stroke();
      ctx.restore();

      // Head + determined visor/eyes
      ctx.fillStyle = '#fde6d0';
      ctx.strokeStyle = isLight ? '#334155' : '#64748b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, -9.5, 5.4, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();

      // Spiky dark hair & cyan headband glint
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(0, -10.5, 5.5, Math.PI * 0.95, Math.PI * 2.05);
      ctx.lineTo(5, -13); ctx.lineTo(1, -15.5); ctx.lineTo(-3, -15); ctx.lineTo(-6, -12);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = isDel ? '#fb7185' : '#38bdf8';
      ctx.fillRect(1.5, -10.2, 2.8, 1.4);

      ctx.restore();
    },
  });
})();
