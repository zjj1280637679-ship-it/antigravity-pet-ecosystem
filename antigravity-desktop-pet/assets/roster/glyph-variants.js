(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).DesktopPetRoster;
  if (!reg) return;
  const { clamp, lerp, defaultPolitePerch } = reg.math;
  const { drawSparkStar } = reg.draw;

  const CODE_GLYPHS = ['{', '}', '=>', '✦', '⣿', '01', '::', 'λ', '/*', '[]'];

  // ---------------------------------------------------------------------------
  // 1. M6: 盲文点阵星猫 · Braille Cat (Typographic Monospace & Braille Companion)
  // ---------------------------------------------------------------------------
  reg.register({
    id: 'braille-cat',
    category: 'creature',
    name: '盲文点阵星猫 · Braille',
    shortName: '盲文猫',
    tagline: '纯 Unicode 盲文点阵与代码字符流伴生猫',
    accent: '#a78bfa',
    accentLight: '#7c3aed',
    icon: '⣿',

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 36, dy: -8, flipDy: -22, padX: 30, padY: 28 });
    },

    createState(spawnPos) {
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        headScreenPos: { x: spawnPos.x, y: spawnPos.y - 26 },
        vel: { x: 0, y: 0 },
        facing: 1,
        bank: 0,
        stream: [],
        streamAcc: 0,
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && payload.index % 2 === 0) {
        fx?.pushParticle?.({
          kind: 'glyph',
          glyph: CODE_GLYPHS[payload.index % CODE_GLYPHS.length],
          x: t.x + (Math.random() - 0.5) * 6,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 32,
          vy: -18 - Math.random() * 18,
          gravity: 14,
          drag: 0.93,
          size: 3,
          life: 0,
          maxLife: 0.42,
          color: payload.mode === 'del' ? '#fb7185' : '#a78bfa',
        });
      }
    },

    step(st, env) {
      const { dt, anchor, target, casting, reducedMotion } = env;
      const k = casting ? 260 : 190;
      const d = casting ? 26 : 21;
      st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * dt;
      st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * dt;
      st.pos.x += st.vel.x * dt;
      st.pos.y += st.vel.y * dt;
      st.facing = target.x >= st.pos.x ? 1 : -1;
      st.bank = lerp(st.bank, clamp(st.vel.x * 0.0005, -0.18, 0.18), clamp(dt * 10, 0, 1));
      st.headScreenPos = { x: st.pos.x, y: st.pos.y - 26 };

      // Local code-native glyph stream particles
      for (let i = st.stream.length - 1; i >= 0; i--) {
        const g = st.stream[i];
        g.life += dt;
        if (g.life >= g.maxLife) {
          st.stream.splice(i, 1);
          continue;
        }
        g.x += g.vx * dt;
        g.y += g.vy * dt;
      }
      if (!reducedMotion && (casting || env.mode === 'gen' || env.mode === 'del')) {
        st.streamAcc += dt;
        if (st.streamAcc >= 0.18) {
          st.streamAcc = 0;
          const ang = Math.atan2(target.y - st.pos.y, target.x - st.pos.x) + (Math.random() - 0.5) * 0.7;
          st.stream.push({
            x: st.pos.x + Math.cos(ang) * 14,
            y: st.pos.y + Math.sin(ang) * 10,
            vx: Math.cos(ang) * 34,
            vy: Math.sin(ang) * 24 - 12,
            ch: CODE_GLYPHS[Math.floor(Math.random() * CODE_GLYPHS.length)],
            life: 0,
            maxLife: 0.65,
            isDel: env.mode === 'del',
          });
          if (st.stream.length > 14) st.stream.shift();
        }
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, isLight, reducedMotion, activityPhase } = env;
      const isDel = mode === 'del' || activityPhase === 'error';
      const isThink = activityPhase === 'thinking' || activityPhase === 'waiting' || activityPhase === 'reading';
      const isDone = mode === 'done';
      const accent = isDel ? '#fb7185' : (isLight ? '#7c3aed' : '#a78bfa');
      const bob = reducedMotion ? 0 : Math.sin(time * 3.4) * 2.2;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      // 1. Code-native glyph stream motes
      for (const g of st.stream) {
        const f = 1 - g.life / g.maxLife;
        ctx.save();
        ctx.globalAlpha = f * 0.88;
        ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(15,23,42,0.65)';
        ctx.fillText(g.ch, g.x + 0.8, g.y + 0.8);
        ctx.fillStyle = g.isDel ? '#fb7185' : '#38bdf8';
        ctx.fillText(g.ch, g.x, g.y);
        ctx.restore();
      }

      // 2. Braille-dot cat body with readable soft aura + crisp dark backing
      const face = isDel
        ? 'ฅ`皿´ฅ'
        : isThink
          ? 'ฅ•?•ฅ'
          : isDone
            ? 'ฅ^‿^ฅ'
            : (time % 3.6) > 3.44
              ? 'ฅ-ﻌ-ฅ'
              : 'ฅ•ﻌ•ฅ';
      const ears = '⢀⣾⣦⡀⢀⣾⣦⡀';
      const body = '⢸⣿⣿⣿⣿⣿⣿⡇';
      const stepFreq = casting ? 9 : 4.2;
      const paws = Math.floor(time * stepFreq) % 2 === 0 ? '⠈⠿⠋ ⠈⠿⠋' : ' ⠈⠿⠋⠈⠿⠋';

      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(st.bank * 0.7);

      // Soft translucent indigo halo ensuring readability over any desktop wallpaper
      const aura = ctx.createRadialGradient(0, 0, 4, 0, 0, 29);
      aura.addColorStop(0, isDel ? 'rgba(251,113,133,0.26)' : 'rgba(139,92,246,0.28)');
      aura.addColorStop(0.65, 'rgba(15,23,42,0.28)');
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(0, 0, 29, 0, Math.PI * 2);
      ctx.fill();

      const fs = 10;
      ctx.font = `700 ${fs}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const drawGlyphLine = (txt, yOff, fill) => {
        ctx.fillStyle = 'rgba(2, 6, 23, 0.72)';
        ctx.fillText(txt, 0.9, yOff + 0.9);
        ctx.fillStyle = fill;
        ctx.fillText(txt, 0, yOff);
      };

      drawGlyphLine(ears, -fs * 1.15, accent);
      drawGlyphLine(face, -fs * 0.12, isLight ? '#0f172a' : '#f8fafc');
      drawGlyphLine(body, fs * 0.88, isLight ? '#334155' : '#cbd5e1');
      drawGlyphLine(paws, fs * 1.78, accent);

      // Orbiting syntax star + trailing syntax bracket
      const ox = Math.cos(time * 3.0) * 24;
      const oy = Math.sin(time * 3.0) * 9 - 6;
      ctx.fillStyle = isDel ? '#fb7185' : '#fbbf24';
      ctx.fillText('✦', ox, oy);
      if (casting) {
        const ox2 = Math.cos(time * 3.0 + Math.PI) * 25;
        const oy2 = Math.sin(time * 3.0 + Math.PI) * 9 + 4;
        ctx.fillStyle = '#38bdf8';
        ctx.fillText('λ', ox2, oy2);
      }
      ctx.restore();
    },
  });

  // ---------------------------------------------------------------------------
  // 2. M1: 建筑蓝图线灵 · Blueprint Line (Engineering Vector Companion & Compass)
  // ---------------------------------------------------------------------------
  reg.register({
    id: 'blueprint-line',
    category: 'creature',
    name: '建筑蓝图线灵 · Blueprint',
    shortName: '蓝图线灵',
    tagline: '精密工程制图线稿 · 罗盘刻度与蓝图测量标线',
    accent: '#0ea5e9',
    accentLight: '#0284c7',
    icon: '📐',

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 36, dy: -8, flipDy: -22, padX: 30, padY: 28 });
    },

    createState(spawnPos) {
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        headScreenPos: { x: spawnPos.x, y: spawnPos.y - 24 },
        vel: { x: 0, y: 0 },
        facing: 1,
        bank: 0,
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && payload.index % 3 === 0) {
        fx?.pushParticle?.({
          kind: 'mote',
          x: t.x + (Math.random() - 0.5) * 6,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 28,
          vy: -14 - Math.random() * 14,
          gravity: 10,
          drag: 0.92,
          size: 1.8,
          life: 0,
          maxLife: 0.34,
          color: payload.mode === 'del' ? '#fb7185' : '#38bdf8',
        });
      }
    },

    step(st, env) {
      const { dt, anchor, target, casting } = env;
      const k = casting ? 270 : 195;
      const d = casting ? 27 : 22;
      st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * dt;
      st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * dt;
      st.pos.x += st.vel.x * dt;
      st.pos.y += st.vel.y * dt;
      st.facing = target.x >= st.pos.x ? 1 : -1;
      st.bank = lerp(st.bank, clamp(st.vel.x * 0.0005, -0.20, 0.20), clamp(dt * 10, 0, 1));
      st.headScreenPos = { x: st.pos.x, y: st.pos.y - 24 };
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
      const isDel = mode === 'del' || activityPhase === 'error';
      const accent = isDel ? '#fb7185' : (isLight ? '#0284c7' : '#38bdf8');
      const stroke = isLight ? '#0f172a' : '#e2e8f0';
      const bob = reducedMotion ? 0 : Math.sin(time * 3.1) * 2.0;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      // 1. Blueprint laser drafting leader to target when casting
      if (casting && target) {
        ctx.save();
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.65;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(rx + st.facing * 14, ry - 2);
        ctx.lineTo(target.x, target.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Precision drafting reticle at target
        ctx.beginPath();
        ctx.arc(target.x, target.y, 6, 0, Math.PI * 2);
        ctx.moveTo(target.x - 9, target.y); ctx.lineTo(target.x + 9, target.y);
        ctx.moveTo(target.x, target.y - 9); ctx.lineTo(target.x, target.y + 9);
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(st.bank);

      // Soft translucent blueprint drafting disk so thin vector lines stay legible over any wallpaper
      const bg = ctx.createRadialGradient(0, -1, 2, 0, -1, 25);
      bg.addColorStop(0, isDel ? 'rgba(225,29,72,0.16)' : 'rgba(14,165,233,0.18)');
      bg.addColorStop(0.7, 'rgba(15,23,42,0.20)');
      bg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(0, -1, 25, 0, Math.PI * 2);
      ctx.fill();

      // 2. Rotating Engineering Compass Calibration Circle + 12 Degree Ticks
      ctx.save();
      ctx.rotate(reducedMotion ? 0 : time * 0.45);
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.62;
      ctx.lineWidth = 1.05;
      ctx.setLineDash([3.5, 3]);
      ctx.beginPath();
      ctx.arc(0, -1, 21, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const inner = i % 3 === 0 ? 18 : 19.5;
        const outer = 22.8;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * inner, -1 + Math.sin(a) * inner);
        ctx.lineTo(Math.cos(a) * outer, -1 + Math.sin(a) * outer);
        ctx.stroke();
      }
      ctx.restore();

      // 3. Crisp Single-Line Geometric Cat Silhouette (dark contrast backing + razor white/cyan vector line)
      ctx.save();
      ctx.scale(st.facing * 1.15, 1.15);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const traceBody = () => {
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
      };

      // Contrast backing stroke
      ctx.strokeStyle = 'rgba(2, 6, 23, 0.62)';
      ctx.lineWidth = 3.4;
      traceBody();
      ctx.stroke();

      // Primary technical ink line
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.75;
      traceBody();
      ctx.stroke();

      // Blueprint geometric construction inner diagonals
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(-6, -6); ctx.lineTo(8, 8);
      ctx.moveTo(9, -5); ctx.lineTo(-11, 8);
      ctx.stroke();

      // Accent geometric visor eye slits + flowing single-stroke drafting tail
      ctx.globalAlpha = 1;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(2, -3); ctx.lineTo(6.2, -3);
      ctx.moveTo(-4.2, -3); ctx.lineTo(-1, -3);
      ctx.moveTo(-10, 5);
      ctx.bezierCurveTo(-18, 2, -19, -8 + Math.sin(time * 4.8) * 4, -13, -11);
      ctx.stroke();

      // Corner blueprint registration node
      ctx.fillStyle = '#ffffff';
      drawSparkStar(ctx, 10, -15, 2.4, time * 2);
      ctx.restore();
      ctx.restore();
    },
  });
})();
