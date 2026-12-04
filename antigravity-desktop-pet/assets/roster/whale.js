(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).DesktopPetRoster;
  if (!reg) return;
  const { clamp, lerp } = reg.math;

  // 2. 字符画巨鲸 · Leviathan
  // 2.5D 体积字符鲸 + 伴游小鱼 ><> + 字符海沫尾流 + 喷水孔字符水柱喷涌 + 字符虫洞头进尾出穿梭!
  const RAMP = ['.', ':', '-', '=', '+', '*', '#', '%', '@'];
  const WORMHOLE_CHARS = ['@', '%', '#', '*', '+', '=', ':', '.', '~'];
  const WAKE_STAGES = ['≈', '~', '∼', '-', '·'];
  const JET_CHARS = ['║', '|', '¦', '^', '!', '·'];
  const MINNOW_SPECS = [
    { r: '><>', l: '<><', ox: -78, oy: -22, tint: '#7dd3fc' },
    { r: '·>>', l: '<<·', ox: -62, oy: 24, tint: '#38bdf8' },
    { r: '~><>', l: '<><~', ox: 72, oy: 20, tint: '#67e8f9' },
    { r: '><·', l: '·><', ox: -92, oy: 4, tint: '#93c5fd' },
    { r: '°>>', l: '<<°', ox: 58, oy: -24, tint: '#5eead4' },
  ];

  function spineOffset(u, phase) {
    const flex = Math.pow(clamp((0.36 - u) / 1.36, 0, 1), 1.6);
    return flex * Math.sin(phase * 3.0 + u * 3.9) * 0.24;
  }

  // Compact volumetric 2.5D Humpback Whale SDF grid (28 cols x 11 rows -> ~136x62px crisp ASCII whale!)
  function sampleWhaleGrid(swimPhase, facing, isLight) {
    const cols = 28;
    const rows = 11;
    const palette = isLight
      ? ['#0284c7', '#0369a1', '#1d4ed8', '#3730a3', '#d97706']
      : ['#f0f9ff', '#7dd3fc', '#38bdf8', '#818cf8', '#fde047'];
    const layers = palette.map((color) => ({ color, rows: [] }));

    for (let r = 0; r < rows; r++) {
      const v = (r / (rows - 1)) * 1.56 - 0.78;
      const tierChars = palette.map(() => []);
      for (let c = 0; c < cols; c++) {
        const rawU = (c / (cols - 1)) * 2 - 1;
        const u = facing === 1 ? rawU : -rawU;
        const dy = v - spineOffset(u, swimPhase);

        let hit = null;
        // 1. Torso u in [-0.62, 0.94]
        if (u >= -0.62 && u <= 0.94) {
          const s = (u + 0.62) / 1.56;
          const dorsalEnv = clamp((Math.pow(clamp(1 - s, 0, 1), 0.3) * Math.pow(clamp(s, 0, 1), 0.68)) / 0.547, 0, 1);
          let dorsalY = -(0.075 + 0.36 * dorsalEnv);
          if (u >= -0.26 && u <= -0.02) {
            const f = (u + 0.26) / 0.24;
            dorsalY -= Math.sin(Math.pow(f, 0.72) * Math.PI) * 0.14;
          }
          const ventralEnv = clamp((Math.pow(clamp(s, 0, 1), 1.15) * Math.pow(clamp(1 - s, 0, 1), 0.38)) / 0.423, 0, 1);
          const ventralY = 0.06 + 0.37 * ventralEnv;
          if (dy >= dorsalY && dy <= ventralY) {
            const midY = (dorsalY + ventralY) * 0.5;
            const ny = clamp((dy - midY) / Math.max(0.05, (ventralY - dorsalY) * 0.5), -1, 1);
            const nz = Math.sqrt(Math.max(0.02, 1 - ny * ny));
            const sun = clamp(0.28 * (s - 0.3) - 0.74 * ny + 0.64 * nz, 0, 1);
            const caustic = 0.09 * Math.sin(u * 12 - swimPhase * 4.2 + dy * 7);
            const isEye = Math.abs(u - 0.57) < 0.045 && Math.abs(dy - 0.04) < 0.08;
            const bright = clamp(0.18 + sun * 0.76 + caustic, 0.08, 1);
            const tier = isEye ? 4 : ny < -0.52 ? 0 : ny < 0 ? 1 : ny < 0.48 ? 2 : 3;
            hit = { ch: isEye ? 'O' : RAMP[Math.min(RAMP.length - 1, Math.floor(bright * RAMP.length))], tier };
          }
        }
        // 2. Sweeping pectoral flipper
        if (!hit) {
          const flap = Math.sin(swimPhase * 3.0 - 0.8) * 0.10;
          const ft = clamp(((u - 0.30) * -0.50 + (dy - 0.22) * (0.58 + flap)) / (0.25 + (0.58 + flap) ** 2), 0, 1);
          const px = 0.30 - 0.50 * ft - Math.sin(ft * Math.PI) * 0.08;
          const py = 0.22 + (0.58 + flap) * ft;
          if (Math.hypot((u - px) * 0.95, dy - py) < 0.11 * (1 - ft * 0.65) + 0.025) {
            hit = { ch: ft < 0.5 ? '#' : '+', tier: 1 };
          }
        }
        // 3. Tail peduncle & twin crescent flukes (u < -0.60)
        if (!hit && u < -0.58 && u >= -1.0) {
          const ts = clamp((-0.58 - u) / 0.42, 0, 1);
          const flukeSpread = 0.08 + Math.pow(ts, 1.35) * 0.52;
          const innerNotch = ts > 0.62 ? (ts - 0.62) * 0.65 : 0;
          if (Math.abs(dy) <= flukeSpread && Math.abs(dy) >= innerNotch) {
            hit = { ch: ts > 0.55 ? (dy < 0 ? '/' : '\\') : '=', tier: ts > 0.5 ? 0 : 2 };
          }
        }

        for (let t = 0; t < palette.length; t++) {
          tierChars[t].push(hit && hit.tier === t ? hit.ch : ' ');
        }
      }
      for (let t = 0; t < palette.length; t++) {
        layers[t].rows.push(tierChars[t].join(''));
      }
    }
    return { cols, rows, layers };
  }

  function drawWormhole(ctx, wh, time, isLight) {
    const life = wh.age / Math.max(0.01, wh.maxAge);
    const env = life < 0.18 ? life / 0.18 : life > 0.72 ? Math.max(0, (1 - life) / 0.28) : 1;
    if (env <= 0.02) return;
    const r = wh.radius * (0.55 + env * 0.45);
    ctx.save();
    ctx.translate(wh.x, wh.y);
    ctx.globalAlpha = env;

    const voidGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, r * 1.15);
    voidGrad.addColorStop(0, isLight ? 'rgba(14, 116, 144, 0.22)' : 'rgba(5, 10, 24, 0.88)');
    voidGrad.addColorStop(0.6, wh.kind === 'entry' ? 'rgba(56, 189, 248, 0.22)' : 'rgba(129, 140, 248, 0.24)');
    voidGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = voidGrad;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.15, r * 0.75, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = '700 8px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let ring = 0; ring < 3; ring++) {
      const rr = r * (0.4 + ring * 0.3);
      const count = 8 + ring * 5;
      const spin = time * (ring % 2 === 0 ? 2.6 : -2.1);
      ctx.fillStyle = isLight
        ? (ring === 0 ? '#0369a1' : '#4f46e5')
        : (ring === 0 ? '#e0f2fe' : ring === 1 ? '#38bdf8' : '#818cf8');
      for (let k = 0; k < count; k++) {
        const a = (Math.PI * 2 * k) / count + spin;
        ctx.globalAlpha = env * (0.85 - ring * 0.18);
        ctx.fillText(WORMHOLE_CHARS[(k + ring * 2) % WORMHOLE_CHARS.length], Math.cos(a) * rr, Math.sin(a) * rr * 0.68);
      }
    }
    ctx.restore();
  }

  reg.register({
    id: 'whale',
    category: 'creature',
    name: '字符画巨鲸',
    shortName: '字符鲸',
    tagline: '虫洞鲸跃 · 字符水柱喷涌',
    accent: '#38bdf8',
    accentLight: '#0284c7',
    icon: '≈',

    // Polite zero-occlusion etiquette: cruise below when spacious, or glide in open ocean above
    computeAnchor(target, vp) {
      const rowY = target.rowY ?? target.y;
      const belowRoom = vp.height - (rowY + 18);
      const aboveRoom = rowY - 18;
      if (belowRoom >= 132) {
        const politeX = clamp(target.x - 10, 86, Math.max(96, vp.width - 86));
        return { x: politeX, y: clamp(rowY + 66, 70, vp.height - 46), lookX: target.x, lookY: target.y };
      }
      const politeX = clamp(target.x + 56, 86, Math.max(96, vp.width - 86));
      const politeY = aboveRoom >= 96
        ? clamp(rowY - 68, 56, vp.height - 56)
        : clamp(rowY + 58, 56, vp.height - 46);
      return { x: politeX, y: politeY, lookX: target.x, lookY: target.y };
    },

    createState(spawnPos) {
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        vel: { x: 0, y: 0 },
        facing: 1,
        pitch: 0,
        swimPhase: 0,
        breach: { phase: 'cruise', p: 1, start: { ...spawnPos }, end: { ...spawnPos }, cooldown: 0 },
        clipHead: 0,
        clipTail: 1,
        wormholes: [],
        wake: [],
        wakeAcc: 0,
        minnows: MINNOW_SPECS.map((m, i) => ({
          ...m,
          x: spawnPos.x + m.ox,
          y: spawnPos.y + m.oy,
          vx: 0,
          vy: 0,
          phase: i * 1.3,
        })),
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'seek' && t) {
        const d = payload.travelDist || 0;
        if (st.breach.cooldown <= 0 && d > 135) {
          const rowY = t.rowY ?? t.y;
          st.breach = {
            phase: 'dive-in',
            p: 0,
            start: { x: st.pos.x, y: st.pos.y },
            end: { x: t.x, y: rowY + 62 },
            cooldown: 0,
          };
          st.wormholes.push({ x: st.pos.x + st.facing * 26, y: st.pos.y, radius: 34, age: 0, maxAge: 0.95, kind: 'entry' });
        }
      } else if (type === 'char' && t && payload.ch && payload.ch !== ' ') {
        const isDel = payload.mode === 'del';
        const blowX = st.pos.x + st.facing * 32;
        const blowY = st.pos.y - 18;
        fx?.pushParticle?.({
          kind: 'glyph',
          glyph: payload.ch,
          x: isDel ? t.x : blowX + (Math.random() - 0.5) * 8,
          y: isDel ? t.y : blowY,
          vx: isDel ? (blowX - t.x) * 1.9 + (Math.random() - 0.5) * 20 : (t.x - blowX) * 2.4 + (Math.random() - 0.5) * 24,
          vy: isDel ? (blowY - t.y) * 1.6 - 12 : (t.y - blowY) * 2.5 - 26,
          gravity: isDel ? 16 : 68,
          drag: 0.96,
          size: 3.8,
          rot: 0,
          vrot: 0,
          life: 0,
          maxLife: 0.44,
          color: isDel ? '#fb7185' : (payload.index % 2 === 0 ? '#6ee7b7' : '#7dd3fc'),
        });
      } else if (type === 'insert' && t) {
        fx?.emitWave?.(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 260), '#38bdf8');
        fx?.emitBurst?.(t.rowLeft + 22, t.rowY, 6, ['#7dd3fc', '#38bdf8', '#6ee7b7'], { kind: 'glyph', glyph: '~', speed: 0.7 });
      } else if (type === 'lineComplete' && t) {
        fx?.emitRing?.(t.x, t.y, '#7dd3fc', 14);
      }
    },

    step(st, env) {
      const { dt, anchor, target, reducedMotion } = env;
      st.swimPhase += dt * 1.65;
      st.breach.cooldown = Math.max(0, st.breach.cooldown - dt);

      // Update wormholes
      for (let i = st.wormholes.length - 1; i >= 0; i--) {
        st.wormholes[i].age += dt;
        if (st.wormholes[i].age >= st.wormholes[i].maxAge) st.wormholes.splice(i, 1);
      }

      // Wormhole breach state machine
      if (st.breach.phase === 'dive-in') {
        st.breach.p = Math.min(1, st.breach.p + dt / 0.24);
        st.clipHead = st.breach.p;
        st.clipTail = 1;
        st.pos.x += st.facing * 90 * dt;
        if (st.breach.p >= 1) {
          st.breach.phase = 'emerge';
          st.breach.p = 0;
          st.facing = target.x >= anchor.x ? 1 : -1;
          st.pos.x = anchor.x - st.facing * 26;
          st.pos.y = anchor.y;
          st.wormholes.push({ x: anchor.x - st.facing * 28, y: anchor.y, radius: 36, age: 0, maxAge: 0.95, kind: 'exit' });
        }
      } else if (st.breach.phase === 'emerge') {
        st.breach.p = Math.min(1, st.breach.p + dt / 0.26);
        st.clipHead = 0;
        st.clipTail = st.breach.p;
        st.pos.x = lerp(st.pos.x, anchor.x, clamp(dt * 9, 0, 1));
        st.pos.y = lerp(st.pos.y, anchor.y, clamp(dt * 9, 0, 1));
        if (st.breach.p >= 1) {
          st.breach.phase = 'cruise';
          st.breach.cooldown = 0.65;
          st.clipHead = 0;
          st.clipTail = 1;
        }
      } else {
        st.clipHead = 0;
        st.clipTail = 1;
        const dx = anchor.x - st.pos.x;
        const dy = anchor.y - st.pos.y;
        const k = 120;
        const d = 18;
        st.vel.x += (dx * k - st.vel.x * d) * dt;
        st.vel.y += (dy * k - st.vel.y * d) * dt;
        st.pos.x += st.vel.x * dt;
        st.pos.y += st.vel.y * dt;
        if (Math.abs(st.vel.x) > 16) st.facing = st.vel.x > 0 ? 1 : -1;
        st.pitch = lerp(st.pitch, clamp((st.vel.y / 220) * st.facing, -0.22, 0.22), clamp(dt * 7, 0, 1));
      }

      // Schooling ASCII minnows
      for (const m of st.minnows) {
        m.phase += dt * 3.1;
        const gx = st.pos.x + m.ox * st.facing + Math.cos(m.phase * 0.7) * 10;
        const gy = st.pos.y + m.oy + Math.sin(m.phase) * 7;
        m.vx = lerp(m.vx, (gx - m.x) * 3.4, clamp(dt * 6, 0, 1));
        m.vy = lerp(m.vy, (gy - m.y) * 3.4, clamp(dt * 6, 0, 1));
        m.x += m.vx * dt;
        m.y += m.vy * dt;
      }

      // ASCII sea-foam wake
      for (let i = st.wake.length - 1; i >= 0; i--) {
        st.wake[i].age += dt;
        st.wake[i].x += st.wake[i].vx * dt;
        st.wake[i].y += st.wake[i].vy * dt;
        if (st.wake[i].age >= st.wake[i].maxAge) st.wake.splice(i, 1);
      }
      st.wakeAcc += dt;
      if (!reducedMotion && st.wakeAcc >= 0.08 && st.wake.length < 18) {
        st.wakeAcc = 0;
        st.wake.push({
          x: st.pos.x - st.facing * 56,
          y: st.pos.y + (Math.random() - 0.5) * 14,
          vx: -st.facing * (14 + Math.random() * 16),
          vy: (Math.random() - 0.5) * 10,
          age: 0,
          maxAge: 0.72,
        });
      }
    },

    render(ctx, st, env) {
      const { time, casting, mode, target, isLight } = env;
      const isDel = mode === 'del';

      // 1. Companion ASCII Minnows
      ctx.save();
      ctx.font = '600 9.5px Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const m of st.minnows) {
        const mf = Math.abs(m.vx) > 5 ? (m.vx >= 0 ? 1 : -1) : st.facing;
        ctx.fillStyle = isLight ? '#0284c7' : m.tint;
        ctx.globalAlpha = isLight ? 0.65 : 0.78;
        ctx.fillText(mf >= 0 ? m.r : m.l, m.x, m.y);
      }
      ctx.restore();

      // 2. ASCII Wake Foam
      ctx.save();
      ctx.font = '600 9.5px Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const w of st.wake) {
        const p = w.age / w.maxAge;
        const ch = WAKE_STAGES[Math.min(WAKE_STAGES.length - 1, Math.floor(p * WAKE_STAGES.length))];
        ctx.fillStyle = isLight ? '#0284c7' : '#38bdf8';
        ctx.globalAlpha = (1 - p) * 0.62;
        ctx.fillText(ch, w.x, w.y);
      }
      ctx.restore();

      // 3. Swirling ASCII Wormhole Portals
      for (const wh of st.wormholes) drawWormhole(ctx, wh, time, isLight);

      // 4. Volumetric 2.5D ASCII Whale
      const grid = sampleWhaleGrid(st.swimPhase, st.facing, isLight);
      const charW = 4.6;
      const lineH = 5.4;
      const whaleW = grid.cols * charW;
      const whaleH = grid.rows * lineH;

      if (st.clipTail - st.clipHead > 0.03) {
        ctx.save();
        ctx.translate(st.pos.x, st.pos.y);
        ctx.rotate(st.pitch);

        if (st.clipHead > 0.01 || st.clipTail < 0.99) {
          ctx.beginPath();
          if (st.facing === 1) {
            const rEdge = whaleW * 0.56 - st.clipHead * whaleW * 1.12;
            const lEdge = whaleW * 0.56 - st.clipTail * whaleW * 1.12;
            ctx.rect(lEdge, -whaleH * 0.8, Math.max(2, rEdge - lEdge), whaleH * 1.6);
          } else {
            const lEdge = -whaleW * 0.56 + st.clipHead * whaleW * 1.12;
            const rEdge = -whaleW * 0.56 + st.clipTail * whaleW * 1.12;
            ctx.rect(lEdge, -whaleH * 0.8, Math.max(2, rEdge - lEdge), whaleH * 1.6);
          }
          ctx.clip();
        }

        // Subtle abyssal backing with smooth elliptical falloff (zero hard oval edge on bright desktops)
        ctx.save();
        const rxA = whaleW * 0.56;
        const ryA = whaleH * 0.68;
        ctx.scale(1, ryA / Math.max(1, rxA));
        const aura = ctx.createRadialGradient(0, 0, rxA * 0.1, 0, 0, rxA);
        aura.addColorStop(0, isLight ? 'rgba(240, 249, 255, 0.58)' : 'rgba(6, 14, 28, 0.62)');
        aura.addColorStop(0.62, isLight ? 'rgba(240, 249, 255, 0.24)' : 'rgba(6, 14, 28, 0.26)');
        aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = aura;
        ctx.beginPath();
        ctx.arc(0, 0, rxA, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        ctx.font = '700 7.2px Consolas, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        const sx = -whaleW * 0.5;
        const sy = -whaleH * 0.5;
        for (const layer of grid.layers) {
          ctx.fillStyle = layer.color;
          for (let r = 0; r < layer.rows.length; r++) {
            const rowStr = layer.rows[r];
            if (rowStr.trim().length > 0) ctx.fillText(rowStr, sx, sy + r * lineH);
          }
        }
        ctx.restore();
      }

      // 5. Pressurized Upward ASCII Character Water Column (Blowhole -> Caret!)
      if (casting && st.breach.phase === 'cruise') {
        const ox = st.pos.x + st.facing * 32;
        const oy = st.pos.y - 18;
        const tx = target.x;
        const ty = target.y + 4;
        const colDist = Math.hypot(tx - ox, ty - oy);

        ctx.save();
        const colGrad = ctx.createLinearGradient(ox, oy, tx, ty);
        colGrad.addColorStop(0, isDel ? 'rgba(251,113,133,0.32)' : 'rgba(186,230,253,0.32)');
        colGrad.addColorStop(1, isDel ? 'rgba(244,114,182,0.36)' : 'rgba(52,211,153,0.36)');
        ctx.strokeStyle = colGrad;
        ctx.lineWidth = 8.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(tx, ty);
        ctx.stroke();

        const steps = clamp(Math.floor(colDist / 11), 4, 10);
        ctx.font = '700 10px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let s = 0; s < steps; s++) {
          const rawT = (s / steps + time * 2.8) % 1;
          const t = isDel ? (1 - rawT) : rawT;
          const jx = lerp(ox, tx, t) + Math.sin(time * 18 + s * 1.6) * (1.5 + t * 2);
          const jy = lerp(oy, ty, t);
          ctx.globalAlpha = 0.45 + Math.sin(t * Math.PI) * 0.5;
          ctx.fillStyle = isDel ? (isLight ? '#e11d48' : '#fb7185') : (t > 0.7 ? (isLight ? '#059669' : '#6ee7b7') : (isLight ? '#0284c7' : '#7dd3fc'));
          ctx.fillText(JET_CHARS[(s + Math.floor(time * 15)) % JET_CHARS.length], jx, jy);
        }

        // Animated ASCII splash crests right on the caret!
        const sp = Math.sin(time * 16) * 2.2;
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = isDel ? '#fb7185' : (isLight ? '#0284c7' : '#bae6fd');
        ctx.fillText('\\', tx - 11 - Math.abs(sp), ty - 5);
        ctx.fillText('^', tx, ty - 7 - Math.abs(sp) * 0.4);
        ctx.fillText('/', tx + 11 + Math.abs(sp), ty - 5);
        ctx.restore();
      }
    },
  });
})();
