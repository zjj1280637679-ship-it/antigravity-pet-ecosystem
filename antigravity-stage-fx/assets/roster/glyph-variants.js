(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).StageFxRoster;
  if (!reg) return;
  const { clamp, lerp, defaultPolitePerch, evalQuad } = reg.math;
  const { drawSparkStar } = reg.draw;

  const CODE_GLYPHS = ['{', '}', '=>', '✦', '⣿', '01', '::', 'λ', '/*', '[]'];
  const BRAILLE_RING = ['⣿', '⣷', '⣯', '⣟', '⡿', '⢿', '⣻', '⣽'];

  // =========================================================================
  // 1. 盲文点阵星猫 · Braille Cat (M6 Typographic Monospace & Braille Matrix)
  // =========================================================================
  reg.register({
    id: 'braille-cat',
    category: 'glyph-blueprint',
    name: '盲文点阵星猫 · Braille',
    shortName: '盲文星猫',
    tagline: '盲文点阵与代码原生字符流 · 奇点环跃迁',
    accent: '#a78bfa',
    accentLight: '#7c3aed',
    icon: '⣿',

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 36, dy: -8, flipDy: -22, padX: 30, padY: 28 });
    },

    createState(spawnPos) {
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        vel: { x: 0, y: 0 },
        facing: 1,
        bank: 0,
        castPower: 0,
        glyphTrail: [],
        warp: { active: false, p: 1, origin: { ...spawnPos }, dest: { ...spawnPos }, cooldown: 0 },
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'seek' && t && (payload.travelDist || 0) >= 120 && st.warp.cooldown <= 0) {
        st.warp = {
          active: true,
          p: 0.01,
          origin: { x: st.pos.x, y: st.pos.y },
          dest: { x: t.x + 36, y: t.y - 8 },
          cooldown: 0,
        };
        fx?.emitRing?.(st.pos.x, st.pos.y, '#a78bfa', 16);
      } else if (type === 'char' && t && (payload.index || 0) % 2 === 0) {
        fx?.pushParticle?.({
          kind: 'glyph',
          glyph: CODE_GLYPHS[(payload.index || 0) % CODE_GLYPHS.length],
          x: t.x + (Math.random() - 0.5) * 6,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 32,
          vy: -18 - Math.random() * 20,
          gravity: 16,
          drag: 0.92,
          size: 2.6,
          rot: 0,
          vrot: 0,
          life: 0,
          maxLife: 0.42,
          color: payload.mode === 'del' ? '#fb7185' : '#a78bfa',
        });
      }
    },

    step(st, env) {
      const { dt, anchor, target, casting, reducedMotion } = env;
      st.warp.cooldown = Math.max(0, st.warp.cooldown - dt);
      st.castPower = lerp(st.castPower, casting ? 1 : 0, clamp(dt * 11, 0, 1));

      if (st.warp.active && st.warp.p < 1) {
        st.warp.dest = { x: anchor.x, y: anchor.y };
        st.warp.p = clamp(st.warp.p + dt / 0.42, 0, 1);
        const p = st.warp.p;
        st.pos.x = p < 0.48 ? st.warp.origin.x : st.warp.dest.x;
        st.pos.y = p < 0.48 ? st.warp.origin.y : st.warp.dest.y;
        st.vel.x = 0;
        st.vel.y = 0;
        if (p >= 1) {
          st.warp.active = false;
          st.warp.cooldown = 0.45;
        }
      } else {
        const k = casting ? 300 : 220;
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
        st.bank = lerp(st.bank, clamp(st.vel.x * 0.0005, -0.22, 0.22), clamp(dt * 12, 0, 1));
      }

      for (let i = st.glyphTrail.length - 1; i >= 0; i--) {
        st.glyphTrail[i].life += dt;
        if (st.glyphTrail[i].life >= st.glyphTrail[i].maxLife) st.glyphTrail.splice(i, 1);
      }
      if (!reducedMotion && Math.hypot(st.vel.x, st.vel.y) > 32 && Math.random() < 0.45) {
        st.glyphTrail.push({
          x: st.pos.x + (Math.random() - 0.5) * 10,
          y: st.pos.y + (Math.random() - 0.5) * 8,
          ch: CODE_GLYPHS[Math.floor(Math.random() * CODE_GLYPHS.length)],
          life: 0,
          maxLife: 0.36,
        });
        if (st.glyphTrail.length > 16) st.glyphTrail.shift();
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
      const isDel = mode === 'del';
      const accent = isDel ? (isLight ? '#dc2626' : '#fb7185') : (isLight ? '#7c3aed' : '#a78bfa');
      const bob = reducedMotion ? 0 : Math.sin(time * 3.8) * 2.2;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      // 1. Typographic code-glyph motion trail
      if (st.glyphTrail.length > 0) {
        ctx.save();
        ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const gt of st.glyphTrail) {
          const f = 1 - gt.life / gt.maxLife;
          ctx.globalAlpha = f * 0.72;
          ctx.fillStyle = accent;
          ctx.fillText(gt.ch, gt.x, gt.y);
        }
        ctx.restore();
      }

      // 2. Swirling Braille singularity rings during warp
      let scaleEnv = 1;
      if (st.warp.active && st.warp.p < 1) {
        const p = st.warp.p;
        scaleEnv = p < 0.48 ? Math.max(0.08, 1 - p / 0.48) : clamp((p - 0.48) / 0.52, 0.08, 1);
        ctx.save();
        ctx.font = '600 10px ui-monospace, Consolas, monospace';
        ctx.fillStyle = accent;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const [pt, ph] of [[st.warp.origin, 1 - p], [st.warp.dest, p]]) {
          const envA = Math.sin(clamp(ph * 1.4, 0, 1) * Math.PI);
          if (envA <= 0.03) continue;
          ctx.globalAlpha = envA * 0.9;
          const r = 18 * envA + 4;
          for (let i = 0; i < BRAILLE_RING.length; i++) {
            const ang = (i / BRAILLE_RING.length) * Math.PI * 2 + time * 6;
            ctx.fillText(BRAILLE_RING[i], pt.x + Math.cos(ang) * r, pt.y + Math.sin(ang) * r * 0.72);
          }
        }
        ctx.restore();
      }

      // 3. Code-native glyph stream onto target while casting
      if ((casting || st.castPower > 0.1) && target) {
        const power = clamp(st.castPower, 0.2, 1);
        const mx = (rx + target.x) * 0.5;
        const my = Math.min(ry, target.y) - 16;
        ctx.save();
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.38 * power;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.quadraticCurveTo(mx, my, target.x, target.y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.font = '700 9.5px ui-monospace, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let k = 0; k < 5; k++) {
          const u = (time * 1.9 + k * 0.2) % 1;
          const pt = evalQuad(rx, ry, mx, my, target.x, target.y, u);
          ctx.globalAlpha = Math.sin(u * Math.PI) * 0.95 * power;
          ctx.fillStyle = k % 2 === 0 ? accent : '#38bdf8';
          ctx.fillText(CODE_GLYPHS[(k + Math.floor(time * 4)) % CODE_GLYPHS.length], pt.x, pt.y);
        }
        ctx.restore();
      }

      // 4. Living Braille Dot-Matrix Cat Companion
      const isThinking = activityPhase === 'thinking' || activityPhase === 'waiting' || activityPhase === 'reading';
      const blink = (time % 3.5) > 3.35;
      const face = isDel
        ? 'ฅ`皿´ฅ'
        : isThinking
          ? 'ฅ•?•ฅ'
          : mode === 'done'
            ? 'ฅ^‿^ฅ'
            : blink
              ? 'ฅ-ﻌ-ฅ'
              : 'ฅ•ﻌ•ฅ';
      const ears = '⢀⣾⣦⡀⢀⣾⣦⡀';
      const body = '⢸⣿⣿⣿⣿⣿⣿⡇';
      const paws = Math.floor(time * 5.2) % 2 === 0 ? '⠈⠿⠋ ⠈⠿⠋' : ' ⠈⠿⠋⠈⠿⠋';

      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(st.bank * 0.55);
      ctx.scale(scaleEnv, scaleEnv);

      // Soft typographic readability halo
      const g = ctx.createRadialGradient(0, 0, 2, 0, 0, 28);
      g.addColorStop(0, isLight ? 'rgba(124,58,237,0.16)' : 'rgba(15,23,42,0.72)');
      g.addColorStop(0.65, isLight ? 'rgba(124,58,237,0.06)' : 'rgba(167,139,250,0.18)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, 28, 0, Math.PI * 2);
      ctx.fill();

      const fs = 10;
      ctx.font = `700 ${fs}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      // Dark backing stroke for dual-backdrop readability
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = isLight ? 'rgba(255,255,255,0.75)' : 'rgba(7,11,24,0.82)';
      ctx.strokeText(ears, 0, -fs * 1.15);
      ctx.strokeText(face, 0, -fs * 0.15);
      ctx.strokeText(body, 0, fs * 0.85);
      ctx.strokeText(paws, 0, fs * 1.72);

      ctx.fillStyle = accent;
      ctx.fillText(ears, 0, -fs * 1.15);
      ctx.fillStyle = isLight ? '#0f172a' : '#f8fafc';
      ctx.fillText(face, 0, -fs * 0.15);
      ctx.fillStyle = isLight ? '#475569' : '#cbd5e1';
      ctx.fillText(body, 0, fs * 0.85);
      ctx.fillStyle = accent;
      ctx.fillText(paws, 0, fs * 1.72);

      // Orbiting syntax star
      const ox = Math.cos(time * 3.0) * 23;
      const oy = Math.sin(time * 3.0) * 10 - 6;
      ctx.fillStyle = isDel ? '#fb7185' : '#fbbf24';
      ctx.fillText('✦', ox, oy);
      ctx.restore();
    },
  });

  // =========================================================================
  // 2. 建筑蓝图线灵 · Blueprint Line (M1 Vector Line Art + Drafting Compass)
  // =========================================================================
  reg.register({
    id: 'blueprint-line',
    category: 'glyph-blueprint',
    name: '建筑蓝图线灵 · Blueprint',
    shortName: '蓝图线灵',
    tagline: '工程蓝图单线向量 · 制图罗盘刻度与精确定位线',
    accent: '#38bdf8',
    accentLight: '#0284c7',
    icon: '⌖',

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 36, dy: -8, flipDy: -22, padX: 30, padY: 28 });
    },

    createState(spawnPos) {
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        vel: { x: 0, y: 0 },
        facing: 1,
        bank: 0,
        castPower: 0,
        lineTrail: [],
        aperture: { active: false, p: 1, origin: { ...spawnPos }, dest: { ...spawnPos }, cooldown: 0 },
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'seek' && t && (payload.travelDist || 0) >= 120 && st.aperture.cooldown <= 0) {
        st.aperture = {
          active: true,
          p: 0.01,
          origin: { x: st.pos.x, y: st.pos.y },
          dest: { x: t.x + 36, y: t.y - 8 },
          cooldown: 0,
        };
        fx?.emitRing?.(st.pos.x, st.pos.y, '#38bdf8', 18);
      } else if (type === 'char' && t && (payload.index || 0) % 2 === 0) {
        fx?.pushParticle?.({
          kind: 'mote',
          x: t.x + (Math.random() - 0.5) * 6,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 28,
          vy: -14 - Math.random() * 18,
          gravity: 10,
          drag: 0.92,
          size: 1.9,
          rot: 0,
          vrot: 0,
          life: 0,
          maxLife: 0.34,
          color: payload.mode === 'del' ? '#fb7185' : '#38bdf8',
        });
      }
    },

    step(st, env) {
      const { dt, anchor, target, casting, reducedMotion } = env;
      st.aperture.cooldown = Math.max(0, st.aperture.cooldown - dt);
      st.castPower = lerp(st.castPower, casting ? 1 : 0, clamp(dt * 11, 0, 1));

      if (st.aperture.active && st.aperture.p < 1) {
        st.aperture.dest = { x: anchor.x, y: anchor.y };
        st.aperture.p = clamp(st.aperture.p + dt / 0.38, 0, 1);
        const p = st.aperture.p;
        st.pos.x = p < 0.48 ? st.aperture.origin.x : st.aperture.dest.x;
        st.pos.y = p < 0.48 ? st.aperture.origin.y : st.aperture.dest.y;
        st.vel.x = 0;
        st.vel.y = 0;
        if (p >= 1) {
          st.aperture.active = false;
          st.aperture.cooldown = 0.42;
        }
      } else {
        const k = casting ? 320 : 230;
        const d = casting ? 31 : 25;
        const sub = dt > 0.025 ? 2 : 1;
        const sdt = dt / sub;
        for (let i = 0; i < sub; i++) {
          st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * sdt;
          st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * sdt;
          st.pos.x += st.vel.x * sdt;
          st.pos.y += st.vel.y * sdt;
        }
        st.facing = target.x >= st.pos.x ? 1 : -1;
        st.bank = lerp(st.bank, clamp(st.vel.x * 0.0005, -0.22, 0.22), clamp(dt * 12, 0, 1));
      }

      for (let i = st.lineTrail.length - 1; i >= 0; i--) {
        st.lineTrail[i].life += dt;
        if (st.lineTrail[i].life >= st.lineTrail[i].maxLife) st.lineTrail.splice(i, 1);
      }
      if (!reducedMotion && Math.hypot(st.vel.x, st.vel.y) > 26) {
        st.lineTrail.push({ x: st.pos.x, y: st.pos.y, life: 0, maxLife: 0.28 });
        if (st.lineTrail.length > 16) st.lineTrail.shift();
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion } = env;
      const isDel = mode === 'del';
      const accent = isDel ? (isLight ? '#dc2626' : '#fb7185') : (isLight ? '#0284c7' : '#38bdf8');
      const stroke = isLight ? '#0f172a' : '#f1f5f9';
      const bob = reducedMotion ? 0 : Math.sin(time * 3.4) * 2.0;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      // 1. Blueprint dashed vector trail
      if (st.lineTrail.length >= 2) {
        ctx.save();
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 4]);
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.moveTo(st.lineTrail[0].x, st.lineTrail[0].y);
        for (let i = 1; i < st.lineTrail.length; i++) {
          ctx.lineTo(st.lineTrail[i].x, st.lineTrail[i].y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // 2. Wireframe geometric aperture on warp
      let scaleEnv = 1;
      if (st.aperture.active && st.aperture.p < 1) {
        const p = st.aperture.p;
        scaleEnv = p < 0.48 ? Math.max(0.08, 1 - p / 0.48) : clamp((p - 0.48) / 0.52, 0.08, 1);
        for (const [pt, ph] of [[st.aperture.origin, 1 - p], [st.aperture.dest, p]]) {
          const envA = Math.sin(clamp(ph * 1.4, 0, 1) * Math.PI);
          if (envA <= 0.03) continue;
          const r = 18 * envA + 4;
          ctx.save();
          ctx.translate(pt.x, pt.y);
          ctx.strokeStyle = accent;
          ctx.globalAlpha = envA * 0.85;
          ctx.lineWidth = 1.25;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.arc(0, 0, r * 1.15, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.rotate(time * 3.5);
          ctx.strokeRect(-r * 0.65, -r * 0.65, r * 1.3, r * 1.3);
          ctx.restore();
        }
      }

      // 3. CAD Blueprint leader line & precision reticle on target when casting
      if ((casting || st.castPower > 0.1) && target) {
        const power = clamp(st.castPower, 0.2, 1);
        const elbowX = rx + (target.x - rx) * 0.55;
        const elbowY = ry;
        ctx.save();
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.82 * power;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(elbowX, elbowY);
        ctx.lineTo(target.x, target.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Precision target drafting ring + center diamond
        ctx.translate(target.x, target.y);
        ctx.rotate(time * 1.8);
        ctx.beginPath();
        ctx.arc(0, 0, 8.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-12, 0); ctx.lineTo(-5, 0);
        ctx.moveTo(5, 0); ctx.lineTo(12, 0);
        ctx.moveTo(0, -12); ctx.lineTo(0, -5);
        ctx.moveTo(0, 5); ctx.lineTo(0, 12);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        drawSparkStar(ctx, 0, 0, 3.2, 0);
        ctx.restore();
      }

      // 4. Drafting Compass Calibration Circle + 12 Ticks + Single-Line Geometric Vector Cat
      ctx.save();
      ctx.translate(rx, ry);
      ctx.scale(scaleEnv, scaleEnv);

      // Subtle translucent drafting plate for dual-backdrop crispness
      ctx.fillStyle = isLight ? 'rgba(240, 249, 255, 0.45)' : 'rgba(7, 16, 34, 0.58)';
      ctx.beginPath();
      ctx.arc(0, -1, 21, 0, Math.PI * 2);
      ctx.fill();

      // Rotating compass dial & 12 drafting ticks
      ctx.save();
      ctx.rotate(time * 0.55);
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1.0;
      ctx.setLineDash([3.5, 3.5]);
      ctx.beginPath();
      ctx.arc(0, -1, 21, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const rIn = i % 3 === 0 ? 18.2 : 19.6;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * rIn, -1 + Math.sin(a) * rIn);
        ctx.lineTo(Math.cos(a) * 23, -1 + Math.sin(a) * 23);
        ctx.stroke();
      }
      ctx.restore();

      // Crisp single-line geometric cat silhouette (pure vector stroke)
      ctx.rotate(st.bank);
      ctx.scale(st.facing * 1.15, 1.15);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.8;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-11, 8);
      ctx.quadraticCurveTo(-13, -3, -6, -6);
      ctx.lineTo(-8, -15);
      ctx.lineTo(-1, -10);
      ctx.lineTo(5, -10);
      ctx.lineTo(10, -15);
      ctx.lineTo(9, -5);
      ctx.quadraticCurveTo(13, 2, 8, 8);
      ctx.closePath();
      ctx.stroke();

      // Accent geometric eye slits & single-stroke calligraphic tail
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(2, -3); ctx.lineTo(6, -3);
      ctx.moveTo(-4, -3); ctx.lineTo(-1, -3);
      ctx.moveTo(-10, 5);
      ctx.bezierCurveTo(-18, 2, -19, -8 + Math.sin(time * 5) * 4, -13, -11);
      ctx.stroke();
      ctx.restore();
    },
  });
})();
