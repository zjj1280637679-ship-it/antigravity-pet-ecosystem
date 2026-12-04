(() => {
  const reg = window.LiveCanvasPetRegistry;
  if (!reg) return;
  const { clamp, lerp, dist, defaultPolitePerch, evalQuad } = reg.math;
  const { drawSparkStar } = reg.draw;

  // Class 3: 字符与工程线 · Glyph & Blueprint (3 Objects: whale, braille-cat, blueprint-line)
  //   - whale          (default): Authentic 2.5D volumetric ASCII SDF whale + ><> minnows + spout + wormhole
  //   - braille-cat:              M6 Monospace/Braille living companion + code-native glyph stream
  //   - blueprint-line:           M1 Crisp engineering blueprint vector line companion + drafting ticks & compass arcs
  const VARIANTS = [
    {
      id: 'whale',
      name: '字符画巨鲸',
      shortName: '字符鲸',
      tagline: '2.5D 体积 ASCII 巨鲸 · 伴游小鱼/虫洞水柱',
      accent: '#38BDF8',
      accentLight: '#0284C7',
      icon: '≈',
      isDefault: true,
    },
    {
      id: 'braille-cat',
      name: '盲文点阵星猫',
      shortName: '盲文星猫',
      tagline: 'M6 盲文点阵活体猫 · 代码原生字符流',
      accent: '#A78BFA',
      accentLight: '#7C3AED',
      icon: '⣿',
    },
    {
      id: 'blueprint-line',
      name: '建筑蓝图线灵',
      shortName: '蓝图线灵',
      tagline: 'M1 工程蓝图矢量线 · 制图刻度/圆规弧线',
      accent: '#38BDF8',
      accentLight: '#0284C7',
      icon: '◫',
    },
  ];

  const CODE_GLYPHS = ['{', '}', '=>', '✦', '⣿', '01', '::', 'λ', '/*', '[]'];
  const BRAILLE_SPIN = ['⣿', '⣷', '⣯', '⣟', '⡿', '⢿', '⣻', '⣽'];

  // Shared lightweight spring + rift state for M6 braille-cat & M1 blueprint-line
  function createGlyphActorState(spawnPos) {
    const px = spawnPos?.x ?? 180;
    const py = spawnPos?.y ?? 200;
    return {
      pos: { x: px, y: py },
      headScreenPos: { x: px, y: py - 28 },
      vel: { x: 0, y: 0 },
      facing: 1,
      tilt: 0,
      castPower: 0,
      rift: { active: false, p: 1, fromX: px, fromY: py, toX: px, toY: py, cooldown: 0 },
      trail: [],
    };
  }

  function stepGlyphActor(st, env) {
    const { dt, anchor, target, casting, reducedMotion } = env;
    st.rift.cooldown = Math.max(0, st.rift.cooldown - dt);
    st.castPower = lerp(st.castPower, casting ? 1 : 0, clamp(dt * 11, 0, 1));

    if (st.rift.active) {
      st.rift.toX = anchor.x;
      st.rift.toY = anchor.y;
      st.rift.p = clamp(st.rift.p + dt / 0.44, 0, 1);
      const p = st.rift.p;
      st.pos.x = p < 0.48 ? st.rift.fromX : st.rift.toX;
      st.pos.y = p < 0.48 ? st.rift.fromY : st.rift.toY;
      st.vel.x = 0;
      st.vel.y = 0;
      st.tilt = 0;
      st.facing = target.x >= st.pos.x ? 1 : -1;
      if (p >= 1) {
        st.rift.active = false;
        st.rift.cooldown = 0.55;
      }
    } else {
      const k = casting ? 300 : 210;
      const d = casting ? 28 : 23;
      st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * dt;
      st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * dt;
      st.pos.x += st.vel.x * dt;
      st.pos.y += st.vel.y * dt;
      st.facing = Math.abs(st.vel.x) > 16 ? (st.vel.x >= 0 ? 1 : -1) : (target.x >= st.pos.x ? 1 : -1);
      st.tilt = lerp(st.tilt, clamp(st.vel.x * 0.00055, -0.22, 0.22), clamp(dt * 10, 0, 1));
    }

    st.headScreenPos = { x: st.pos.x, y: st.pos.y - 28 };

    for (let i = st.trail.length - 1; i >= 0; i--) {
      st.trail[i].life += dt;
      if (st.trail[i].life >= st.trail[i].maxLife) st.trail.splice(i, 1);
    }
    if (!reducedMotion && !st.rift.active && Math.hypot(st.vel.x, st.vel.y) > 32 && st.trail.length < 14) {
      st.trail.push({
        x: st.pos.x,
        y: st.pos.y,
        life: 0,
        maxLife: 0.34,
        ch: CODE_GLYPHS[st.trail.length % CODE_GLYPHS.length],
      });
    }
  }

  function glyphActorOnEvent(st, variant, type, payload, fx) {
    const t = payload?.target;
    const isBraille = variant === 'braille-cat';
    const accent = isBraille ? '#A78BFA' : '#38BDF8';
    const delCol = '#FB7185';

    if (type === 'seek' && t) {
      const d = payload.travelDist || 0;
      if (st.rift.cooldown <= 0 && d >= 165) {
        st.rift = {
          active: true,
          p: 0.01,
          fromX: st.pos.x,
          fromY: st.pos.y,
          toX: t.x + 38,
          toY: t.y - 10,
          cooldown: 0,
        };
        fx.emitRing(st.pos.x, st.pos.y, accent, 16);
      }
    } else if (type === 'char' && t && payload.ch && payload.ch !== ' ' && payload.index % 2 === 0) {
      const isDel = payload.mode === 'del';
      fx.pushParticle({
        kind: isBraille ? 'glyph' : (payload.index % 4 === 0 ? 'star' : 'mote'),
        glyph: isBraille ? (payload.index % 4 === 0 ? payload.ch : CODE_GLYPHS[payload.index % CODE_GLYPHS.length]) : null,
        x: t.x + (Math.random() - 0.5) * 6,
        y: t.y + (Math.random() - 0.5) * 6,
        vx: (Math.random() - 0.5) * 34,
        vy: -16 - Math.random() * 22,
        gravity: isBraille ? 18 : 28,
        drag: 0.93,
        size: isBraille ? 3.5 : (payload.index % 4 === 0 ? 3.0 : 1.5),
        rot: Math.random() * Math.PI,
        vrot: (Math.random() - 0.5) * 4,
        life: 0,
        maxLife: 0.42,
        color: isDel ? delCol : accent,
      });
    } else if (type === 'insert' && t) {
      fx.emitWave(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 250), accent);
      fx.emitBurst(t.rowLeft + 18, t.rowY, 6, [accent, '#E0F2FE', '#C4B5FD'], {
        kind: isBraille ? 'glyph' : 'mix',
        glyph: isBraille ? '⣿' : null,
        speed: 0.72,
      });
    } else if (type === 'collapse' && t) {
      fx.emitWave(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 190), delCol);
    } else if (type === 'lineComplete' && t) {
      fx.emitRing(t.x, t.y, accent, 14);
    } else if (type === 'done') {
      fx.emitBurst(st.pos.x, st.pos.y, 6, [accent, '#FDE68A', '#7DD3FC'], { speed: 0.7 });
    }
  }

  // Authentic M6 Braille Dot-Matrix Star Cat Renderer
  function renderBrailleCat(ctx, st, env) {
    const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
    const isDel = mode === 'del';
    const isThink = !casting && Boolean(activityPhase && activityPhase !== 'idle');
    const accent = isDel ? (isLight ? '#E11D48' : '#FB7185') : (isLight ? '#7C3AED' : '#A78BFA');
    const bob = reducedMotion ? 0 : Math.sin(time * 3.6) * 2.6;
    const rx = st.pos.x;
    const ry = st.pos.y + bob;

    // 1. Braille singularity rift portals during long jump
    if (st.rift.active && st.rift.p < 1) {
      const p = st.rift.p;
      for (const [pt, ph] of [[{ x: st.rift.fromX, y: st.rift.fromY }, 1 - p], [{ x: st.rift.toX, y: st.rift.toY }, p]]) {
        const bell = Math.sin(clamp(ph * 1.45, 0, 1) * Math.PI);
        if (bell <= 0.03) continue;
        const r = 18 * bell + 4;
        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.globalAlpha = bell * 0.92;
        ctx.font = '700 10.5px ui-monospace, Consolas, monospace';
        ctx.fillStyle = accent;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let i = 0; i < BRAILLE_SPIN.length; i++) {
          const ang = (i / BRAILLE_SPIN.length) * Math.PI * 2 + time * 5.2;
          ctx.fillText(BRAILLE_SPIN[i], Math.cos(ang) * r, Math.sin(ang) * r * 0.72);
        }
        ctx.restore();
      }
    }

    // 2. Trailing code glyphs while gliding
    if (st.trail.length > 0) {
      ctx.save();
      ctx.font = '600 9px ui-monospace, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const tr of st.trail) {
        const f = 1 - tr.life / tr.maxLife;
        ctx.fillStyle = accent;
        ctx.globalAlpha = f * 0.45;
        ctx.fillText(tr.ch, tr.x, tr.y);
      }
      ctx.restore();
    }

    // 3. Code-native glyph stream from Braille Cat to active caret during casting
    if ((casting || st.castPower > 0.08) && !st.rift.active) {
      const power = clamp(st.castPower, 0.2, 1);
      const mx = (rx + target.x) * 0.5;
      const my = Math.min(ry, target.y) - 16;
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.globalAlpha = (isLight ? 0.28 : 0.36) * power;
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
      for (let i = 0; i < 4; i++) {
        const rawT = (time * 2.2 + i * 0.25) % 1;
        const bt = isDel ? 1 - rawT : rawT;
        const pt = evalQuad(rx, ry, mx, my, target.x, target.y, bt);
        ctx.fillStyle = i % 2 === 0 ? accent : (isLight ? '#1E293B' : '#E2E8F0');
        ctx.globalAlpha = Math.sin(bt * Math.PI) * 0.92 * power;
        ctx.fillText(CODE_GLYPHS[(i + Math.floor(time * 8)) % CODE_GLYPHS.length], pt.x, pt.y);
      }
      ctx.restore();
    }

    // 4. Scale envelope during rift transit
    let scale = 1.12;
    if (st.rift.active) {
      const p = st.rift.p;
      scale *= p < 0.48 ? Math.max(0.06, 1 - p / 0.48) : clamp((p - 0.48) / 0.52, 0.06, 1);
    }

    const face =
      isDel
        ? 'ฅ`皿´ฅ'
        : isThink
          ? 'ฅ•?•ฅ'
          : mode === 'done'
            ? 'ฅ^‿^ฅ'
            : (time % 3.5) > 3.35
              ? 'ฅ-ﻌ-ฅ'
              : 'ฅ•ﻌ•ฅ';
    const ears = '⢀⣾⣦⡀⢀⣾⣦⡀';
    const body = '⢸⣿⣿⣿⣿⣿⣿⡇';
    const paws = Math.floor(time * (casting ? 8 : 4.5)) % 2 === 0 ? '⠈⠿⠋ ⠈⠿⠋' : ' ⠈⠿⠋⠈⠿⠋';

    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(st.tilt * 0.55);
    ctx.scale(scale, scale);

    // Subtle soft contrast halo behind Braille glyphs
    const halo = ctx.createRadialGradient(0, 0, 4, 0, 0, 28);
    halo.addColorStop(0, isLight ? 'rgba(255, 255, 255, 0.85)' : 'rgba(15, 18, 32, 0.82)');
    halo.addColorStop(0.65, isLight ? 'rgba(124, 58, 237, 0.14)' : 'rgba(167, 139, 250, 0.22)');
    halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, 0, 28, 0, Math.PI * 2);
    ctx.fill();

    // Pensive/scanning Braille ring
    if (isThink && !reducedMotion) {
      ctx.font = '600 8px ui-monospace, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = accent;
      for (let i = 0; i < 6; i++) {
        const a = time * 1.8 + (i * Math.PI * 2) / 6;
        ctx.globalAlpha = 0.55;
        ctx.fillText(BRAILLE_SPIN[i % BRAILLE_SPIN.length], Math.cos(a) * 26, Math.sin(a) * 18);
      }
      ctx.globalAlpha = 1;
    }

    const fs = 10;
    ctx.font = `700 ${fs}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = accent;
    ctx.fillText(ears, 0, -fs * 1.15);
    ctx.fillStyle = isLight ? '#0F172A' : '#F8FAFC';
    ctx.fillText(face, 0, -fs * 0.15);
    ctx.fillStyle = isLight ? '#475569' : '#94A3B8';
    ctx.fillText(body, 0, fs * 0.85);
    ctx.fillStyle = accent;
    ctx.fillText(paws, 0, fs * 1.7);

    // Orbiting syntax star
    const ox = Math.cos(time * 3.1) * 22;
    const oy = Math.sin(time * 3.1) * 9 - 6;
    ctx.fillStyle = isDel ? '#FB7185' : '#FBBF24';
    ctx.fillText('✦', ox, oy);
    ctx.restore();
  }

  // Authentic M1 Engineering Blueprint Vector Line Companion Renderer
  function renderBlueprintLine(ctx, st, env) {
    const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
    const isDel = mode === 'del';
    const isThink = !casting && Boolean(activityPhase && activityPhase !== 'idle');
    const accent = isDel ? (isLight ? '#DC2626' : '#FB7185') : (isLight ? '#0284C7' : '#38BDF8');
    const stroke = isLight ? '#0F172A' : '#E2E8F0';
    const bob = reducedMotion ? 0 : Math.sin(time * 3.2) * 2.4;
    const rx = st.pos.x;
    const ry = st.pos.y + bob;

    // 1. Blueprint wireframe geometric aperture on long jump
    if (st.rift.active && st.rift.p < 1) {
      const p = st.rift.p;
      for (const [pt, ph] of [[{ x: st.rift.fromX, y: st.rift.fromY }, 1 - p], [{ x: st.rift.toX, y: st.rift.toY }, p]]) {
        const bell = Math.sin(clamp(ph * 1.45, 0, 1) * Math.PI);
        if (bell <= 0.03) continue;
        const r = 18 * bell + 4;
        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.globalAlpha = bell * 0.9;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([3.5, 3]);
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.15, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.rotate(time * 3.5);
        ctx.strokeRect(-r * 0.65, -r * 0.65, r * 1.3, r * 1.3);
        ctx.restore();
      }
    }

    // 2. Drafting dimension leader-line & precision target crosshair during casting
    if ((casting || st.castPower > 0.08) && !st.rift.active) {
      const power = clamp(st.castPower, 0.2, 1);
      const elbowX = rx + (target.x - rx) * 0.35;
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.78 * power;
      ctx.lineWidth = 1.15;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(elbowX, target.y);
      ctx.lineTo(target.x, target.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Precision CAD reticle & dimension ticks at caret
      const rr = 7 + Math.sin(time * 7) * 1.2;
      ctx.beginPath();
      ctx.arc(target.x, target.y, rr, 0, Math.PI * 2);
      ctx.moveTo(target.x - rr - 3, target.y);
      ctx.lineTo(target.x - rr + 2, target.y);
      ctx.moveTo(target.x + rr - 2, target.y);
      ctx.lineTo(target.x + rr + 3, target.y);
      ctx.moveTo(target.x, target.y - rr - 3);
      ctx.lineTo(target.x, target.y - rr + 2);
      ctx.moveTo(target.x, target.y + rr - 2);
      ctx.lineTo(target.x, target.y + rr + 3);
      ctx.stroke();

      ctx.fillStyle = accent;
      drawSparkStar(ctx, target.x, target.y, 3.4, time * 3.2);
      ctx.restore();
    }

    // 3. Scale envelope during rift transit
    let scale = 1.18;
    if (st.rift.active) {
      const p = st.rift.p;
      scale *= p < 0.48 ? Math.max(0.06, 1 - p / 0.48) : clamp((p - 0.48) / 0.52, 0.06, 1);
    }

    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(st.tilt * 0.8);
    ctx.scale(st.facing * scale, scale);

    // Subtle blueprint backing plate for contrast over dense code
    const bg = ctx.createRadialGradient(0, 0, 2, 0, 0, 24);
    bg.addColorStop(0, isLight ? 'rgba(240, 249, 255, 0.76)' : 'rgba(8, 16, 30, 0.72)');
    bg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(0, 0, 24, 0, Math.PI * 2);
    ctx.fill();

    // Blueprint calibration circle + rotating drafting compass arc & degree ticks
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.52;
    ctx.lineWidth = 0.9;
    ctx.setLineDash([2.5, 3]);
    ctx.beginPath();
    ctx.arc(0, -1, 17, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Rotating compass arc & 4 cardinal ticks
    ctx.rotate(reducedMotion ? 0 : time * (isThink ? 2.4 : 0.7));
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(0, -1, 20.5, -0.5, 1.1);
    ctx.stroke();
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 15, -1 + Math.sin(a) * 15);
      ctx.lineTo(Math.cos(a) * 19, -1 + Math.sin(a) * 19);
      ctx.stroke();
    }
    ctx.restore();

    // Crisp single-line geometric cat silhouette (pure blueprint vector strokes)
    ctx.globalAlpha = 1;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.65;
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

    // Construction vertex dots (CAD anchor points)
    ctx.fillStyle = accent;
    for (const [vx, vy] of [[-8, -15], [10, -15], [-11, 8], [8, 8]]) {
      ctx.beginPath();
      ctx.arc(vx, vy, 1.15, 0, Math.PI * 2);
      ctx.fill();
    }

    // Accent calligraphic eyes & flowing single-stroke Bezier tail
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.45;
    ctx.beginPath();
    if (isDel) {
      ctx.moveTo(2, -4); ctx.lineTo(6, -2);
      ctx.moveTo(-4, -2); ctx.lineTo(-1, -4);
    } else {
      ctx.moveTo(2, -3); ctx.lineTo(6, -3);
      ctx.moveTo(-4, -3); ctx.lineTo(-1, -3);
    }
    ctx.moveTo(-10, 5);
    ctx.bezierCurveTo(-18, 2, -19, -8 + (reducedMotion ? 0 : Math.sin(time * 5) * 4), -13, -11);
    ctx.stroke();
    ctx.restore();
  }

  // ============================================================================
  // REGISTER CLASS 3: glyph-blueprint (3 Living Objects)
  // ============================================================================
  function getWhaleEngine() {
    return reg.getEngine ? reg.getEngine('whale') : null;
  }

  reg.register({
    id: 'glyph-blueprint',
    defaultVariant: 'whale',
    category: 'art-class',
    name: '字符与工程线 · Glyph & Blueprint',
    shortName: '字符蓝图',
    tagline: '字符画巨鲸 / 盲文点阵星猫 / 建筑蓝图线灵',
    accent: '#38BDF8',
    accentLight: '#0284C7',
    icon: '≈',
    variants: VARIANTS,

    computeAnchor(target, vp, st) {
      const v = st?.variant || 'whale';
      if (v === 'whale') {
        const eng = getWhaleEngine();
        return eng ? eng.computeAnchor(target, vp, st?.sub) : defaultPolitePerch(target, vp);
      }
      return defaultPolitePerch(target, vp, { dx: 40, dy: -10, flipDy: -24, padX: 34, padY: 32 });
    },

    createState(spawnPos, vp, variantId = 'whale') {
      const v = VARIANTS.some((x) => x.id === variantId) ? variantId : 'whale';
      if (v === 'whale') {
        const eng = getWhaleEngine();
        const sub = eng ? eng.createState(spawnPos, vp) : { pos: { x: spawnPos.x, y: spawnPos.y } };
        return { variant: v, sub, pos: sub.pos, headScreenPos: { x: sub.pos.x, y: sub.pos.y - 26 } };
      }
      const sub = createGlyphActorState(spawnPos);
      return { variant: v, sub, pos: sub.pos, headScreenPos: sub.headScreenPos };
    },

    onEvent(st, type, payload, fx) {
      if (!st?.sub) return;
      if (st.variant === 'whale') {
        getWhaleEngine()?.onEvent?.(st.sub, type, payload, fx);
        return;
      }
      glyphActorOnEvent(st.sub, st.variant, type, payload, fx);
    },

    step(st, env, fx) {
      if (!st?.sub) return;
      if (st.variant === 'whale') {
        getWhaleEngine()?.step?.(st.sub, env, fx);
        st.pos = st.sub.pos;
        st.headScreenPos = { x: st.pos.x, y: st.pos.y - 28 };
        return;
      }
      stepGlyphActor(st.sub, env);
      st.pos = st.sub.pos;
      st.headScreenPos = st.sub.headScreenPos;
    },

    render(ctx, st, env, fx) {
      if (!st?.sub) return;
      if (st.variant === 'whale') {
        getWhaleEngine()?.render?.(ctx, st.sub, env, fx);
        return;
      }
      if (st.variant === 'braille-cat') {
        renderBrailleCat(ctx, st.sub, env);
        return;
      }
      renderBlueprintLine(ctx, st.sub, env);
    },
  });
})();
