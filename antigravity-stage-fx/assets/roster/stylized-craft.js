(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).StageFxRoster;
  if (!reg) return;
  const { clamp, lerp, defaultPolitePerch, evalQuad } = reg.math;
  const { drawSparkStar } = reg.draw;

  // ---------- Shared Pure Verlet Physics Chain (used by M5 Ink 8-segment stardust tail) ----------
  function createVerletChain(x, y, segCount, segLen) {
    const pts = [];
    for (let i = 0; i <= segCount; i++) {
      pts.push({ x: x - i * segLen, y, ox: x - i * segLen, oy: y });
    }
    return { pts, segLen };
  }

  function stepVerletChain(chain, anchorX, anchorY, windX, windY, dt) {
    const pts = chain.pts;
    const damp = 0.86;
    const dt2 = dt * dt;
    pts[0].x = anchorX;
    pts[0].y = anchorY;
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i];
      const vx = clamp((p.x - p.ox) * damp, -24, 24);
      const vy = clamp((p.y - p.oy) * damp, -24, 24);
      p.ox = p.x;
      p.oy = p.y;
      p.x += vx + windX * dt2;
      p.y += vy + windY * dt2;
    }
    for (let iter = 0; iter < 3; iter++) {
      pts[0].x = anchorX;
      pts[0].y = anchorY;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const diff = (d - chain.segLen) / d;
        b.x -= dx * diff;
        b.y -= dy * diff;
      }
    }
  }

  // ---------- Shared Zero-Dependency Real-Time 3D Perspective Mesh Engine (M4 poly3d) ----------
  function rotateVec3(v, rx, ry, rz) {
    let x = v[0], y = v[1], z = v[2];
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const y1 = y * cx - z * sx;
    const z1 = y * sx + z * cx;
    y = y1; z = z1;
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const x2 = x * cy + z * sy;
    const z2 = -x * sy + z * cy;
    x = x2; z = z2;
    const cz = Math.cos(rz), sz = Math.sin(rz);
    return [x * cz - y * sz, x * sz + y * cz, z];
  }
  function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function cross3(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function normalize3(v) {
    const len = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / len, v[1] / len, v[2] / len];
  }
  function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function projectPoint3(v, focal, camZ, scale, cx, cy) {
    const denom = Math.max(0.4, camZ - v[2]);
    const p = (focal / denom) * scale;
    return { x: cx + v[0] * p, y: cy + v[1] * p, z: v[2], p };
  }

  const POLY3D_MESH = (() => {
    const verts = [
      [-0.55, -0.45,  0.52], [ 0.55, -0.45,  0.52], [ 0.55,  0.45,  0.52], [-0.55,  0.45,  0.52],
      [-0.55, -0.45, -0.52], [ 0.55, -0.45, -0.52], [ 0.55,  0.45, -0.52], [-0.55,  0.45, -0.52],
      [-0.86,  0.00,  0.00], [ 0.86,  0.00,  0.00], [ 0.00, -0.76,  0.00], [ 0.00,  0.74,  0.00],
      [-0.56, -0.42,  0.22], [-0.18, -0.55,  0.22], [-0.36, -0.42, -0.22], [-0.64, -1.06,  0.00],
      [ 0.18, -0.55,  0.22], [ 0.56, -0.42,  0.22], [ 0.36, -0.42, -0.22], [ 0.64, -1.06,  0.00],
    ];
    const faces = [
      { idx: [0, 3, 2, 1], mat: 'front' },
      { idx: [5, 6, 7, 4], mat: 'shell' },
      { idx: [0, 1, 10], mat: 'trim' }, { idx: [1, 5, 10], mat: 'shell' },
      { idx: [5, 4, 10], mat: 'shell' }, { idx: [4, 0, 10], mat: 'shell' },
      { idx: [3, 11, 2], mat: 'shell' }, { idx: [2, 11, 6], mat: 'shell' },
      { idx: [6, 11, 7], mat: 'shell' }, { idx: [7, 11, 3], mat: 'shell' },
      { idx: [0, 8, 3], mat: 'trim' }, { idx: [4, 8, 0], mat: 'shell' },
      { idx: [7, 8, 4], mat: 'shell' }, { idx: [3, 8, 7], mat: 'shell' },
      { idx: [1, 2, 9], mat: 'trim' }, { idx: [5, 1, 9], mat: 'shell' },
      { idx: [6, 5, 9], mat: 'shell' }, { idx: [2, 6, 9], mat: 'shell' },
      { idx: [12, 13, 15], mat: 'accent' }, { idx: [13, 14, 15], mat: 'shell' }, { idx: [14, 12, 15], mat: 'shell' },
      { idx: [16, 17, 19], mat: 'accent' }, { idx: [17, 18, 19], mat: 'shell' }, { idx: [18, 16, 19], mat: 'shell' },
    ];
    return { verts, faces };
  })();

  const LIGHT_KEY = normalize3([-0.55, -0.75, 0.85]);
  const LIGHT_RIM = normalize3([0.75, -0.35, -0.55]);
  const VIEW_DIR = [0, 0, 1];

  function shadeColor(baseRgb, diff, spec, rim, rimRgb) {
    const r = Math.min(255, Math.round(baseRgb[0] * diff + 255 * spec + rimRgb[0] * rim));
    const g = Math.min(255, Math.round(baseRgb[1] * diff + 245 * spec + rimRgb[1] * rim));
    const b = Math.min(255, Math.round(baseRgb[2] * diff + 230 * spec + rimRgb[2] * rim));
    return `rgb(${r},${g},${b})`;
  }

  function renderMesh3D(ctx, cx, cy, scale, rx, ry, rz, isLight, isDel) {
    const focal = 2.8;
    const camZ = 4.2;
    const transformed = POLY3D_MESH.verts.map((v) => rotateVec3(v, rx, ry, rz));
    const projected = transformed.map((v) => projectPoint3(v, focal, camZ, scale, cx, cy));
    const drawList = [];

    for (const f of POLY3D_MESH.faces) {
      const a = transformed[f.idx[0]];
      const b = transformed[f.idx[1]];
      const c = transformed[f.idx[2]];
      const n = normalize3(cross3(sub3(b, a), sub3(c, a)));
      if (n[2] <= -0.08) continue;

      let avgZ = 0;
      for (const vi of f.idx) avgZ += transformed[vi][2];
      avgZ /= f.idx.length;

      const ndl = Math.max(0, dot3(n, LIGHT_KEY));
      const halfVec = normalize3([LIGHT_KEY[0] + VIEW_DIR[0], LIGHT_KEY[1] + VIEW_DIR[1], LIGHT_KEY[2] + VIEW_DIR[2]]);
      const spec = Math.pow(Math.max(0, dot3(n, halfVec)), 18) * 0.54;
      const rim = Math.pow(1 - Math.max(0, n[2]), 2.2) * Math.max(0.25, dot3(n, LIGHT_RIM) + 0.5) * 0.68;
      drawList.push({ f, avgZ, ndl, spec, rim, n });
    }
    drawList.sort((p, q) => p.avgZ - q.avgZ);

    const rimRgb = isDel ? [251, 146, 60] : [56, 189, 248];
    const palettes = {
      shell: isLight ? [74, 86, 108] : [58, 70, 92],
      trim: isLight ? [126, 142, 168] : [118, 134, 160],
      front: isLight ? [34, 42, 58] : [22, 28, 42],
      accent: isDel ? [234, 88, 12] : [245, 158, 11],
    };

    ctx.save();
    for (const item of drawList) {
      const pts = item.f.idx.map((vi) => projected[vi]);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();

      const base = palettes[item.f.mat] || palettes.shell;
      const diff = 0.28 + item.ndl * 0.78;
      ctx.fillStyle = shadeColor(base, diff, item.spec, item.rim, rimRgb);
      ctx.fill();
      ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.35)' : 'rgba(226,232,240,0.30)';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      if (item.f.mat === 'front' && item.n[2] > 0.12) {
        let fx = 0, fy = 0;
        for (const p of pts) { fx += p.x; fy += p.y; }
        fx /= pts.length;
        fy /= pts.length;
        const lensR = Math.max(2.8, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) * 0.27);
        const lg = ctx.createRadialGradient(fx - lensR * 0.25, fy - lensR * 0.25, lensR * 0.1, fx, fy, lensR);
        lg.addColorStop(0, '#fef9c3');
        lg.addColorStop(0.5, isDel ? '#f97316' : '#fbbf24');
        lg.addColorStop(1, '#451a03');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.arc(fx, fy, lensR, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = isDel ? '#fb7185' : '#38bdf8';
        ctx.lineWidth = 1.15;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // ---------- Shared Crisp 12x11 8-Bit Pixel Cat Frames (M2 pixel) ----------
  const PIXEL_FRAMES = [
    [
      '..11....11..',
      '.1221..1221.',
      '.1222112221.',
      '.1222222221.',
      '.1242222421.',
      '.1222332221.',
      '..15555551..',
      '..12233221..',
      '.1222332221.',
      '.1122..2211.',
      '...11..11...',
    ],
    [
      '..11....11..',
      '.1221..1221.',
      '.1222112221.',
      '.1222222221.',
      '.1242222421.',
      '.1222332221.',
      '..15555551..',
      '.1222332221.',
      '..12233221..',
      '..11....11..',
      '.11......11.',
    ],
  ];

  function stepSpringPos(st, env) {
    const { dt, anchor, target, casting } = env;
    const k = casting ? 320 : 230;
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
    st.bank = lerp(st.bank, clamp(st.vel.x * 0.0005, -0.24, 0.24), clamp(dt * 12, 0, 1));
    st.castPower = lerp(st.castPower, casting ? 1 : 0, clamp(dt * 11, 0, 1));
  }

  // =========================================================================
  // 1. 水墨剪影浮雕 · Ink Silhouette (M5 Obsidian + Moonlight Rim + 8-Seg Tail)
  // =========================================================================
  reg.register({
    id: 'ink',
    category: 'stylized-craft',
    name: '水墨剪影浮雕 · Ink',
    shortName: '水墨剪影',
    tagline: '哑光黑曜石剪影 · 月华描边与 8 节物理星尘尾',
    accent: '#818cf8',
    accentLight: '#4f46e5',
    icon: '☾',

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
        tailChain: createVerletChain(spawnPos.x - 10, spawnPos.y + 2, 8, 4.4),
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && (payload.index || 0) % 2 === 0) {
        fx?.pushParticle?.({
          kind: 'star',
          x: t.x + (Math.random() - 0.5) * 6,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 32,
          vy: -16 - Math.random() * 20,
          gravity: 16,
          drag: 0.93,
          size: 2.5,
          rot: Math.random() * Math.PI,
          vrot: 3.5,
          life: 0,
          maxLife: 0.4,
          color: payload.mode === 'del' ? '#fbbf24' : '#bae6fd',
        });
      }
    },

    step(st, env) {
      stepSpringPos(st, env);
      stepVerletChain(
        st.tailChain,
        st.pos.x - st.facing * 10,
        st.pos.y + 2,
        -st.facing * 48 - st.vel.x * 0.35,
        -14 + Math.sin(env.time * 4.2) * 24,
        env.dt
      );
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion } = env;
      const isDel = mode === 'del';
      const accent = isDel ? '#fbbf24' : (isLight ? '#4f46e5' : '#818cf8');
      const rim = isDel ? '#fbbf24' : (isLight ? '#4f46e5' : '#bae6fd');
      const bob = reducedMotion ? 0 : Math.sin(time * 3.6) * 2.2;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      // 1. 8-Segment Verlet Physics Gossamer Stardust Tail
      const pts = st.tailChain.pts;
      for (let strand = -1; strand <= 1; strand++) {
        ctx.save();
        ctx.strokeStyle = strand === 0 ? rim : accent;
        ctx.lineWidth = strand === 0 ? 3.2 : 1.3;
        ctx.lineCap = 'round';
        ctx.globalAlpha = strand === 0 ? 0.78 : 0.42;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y + bob * 0.4);
        for (let i = 1; i < pts.length; i++) {
          const wave = Math.sin(time * 5 + i * 0.75 + strand * 1.3) * (i * 0.52);
          ctx.lineTo(pts[i].x, pts[i].y + wave);
        }
        ctx.stroke();
        ctx.restore();
      }
      // Stardust flecks along the 8 tail segments
      ctx.save();
      for (let i = 2; i < pts.length; i += 2) {
        ctx.fillStyle = i % 4 === 0 ? '#ffffff' : rim;
        ctx.globalAlpha = (1 - i / pts.length) * 0.85;
        drawSparkStar(ctx, pts[i].x, pts[i].y + Math.sin(time * 6 + i) * 3, 2.2, time * 3 + i);
      }
      ctx.restore();

      // 2. Calligraphic moonlight ink-slash beam on casting
      if ((casting || st.castPower > 0.1) && target) {
        const power = clamp(st.castPower, 0.2, 1);
        const mx = (rx + target.x) * 0.5;
        const my = Math.min(ry, target.y) - 18;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = '#07090f';
        ctx.globalAlpha = 0.65 * power;
        ctx.lineWidth = 4.6;
        ctx.beginPath();
        ctx.moveTo(rx + st.facing * 12, ry - 2);
        ctx.quadraticCurveTo(mx, my, target.x, target.y);
        ctx.stroke();

        ctx.strokeStyle = rim;
        ctx.globalAlpha = 0.9 * power;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        const u = (time * 2.8) % 1;
        const bp = evalQuad(rx + st.facing * 12, ry - 2, mx, my, target.x, target.y, u);
        ctx.fillStyle = '#ffffff';
        drawSparkStar(ctx, bp.x, bp.y, 3.4, time * 5);
        ctx.restore();
      }

      // 3. Matte Obsidian Silhouette Body + Luminous Moonlight Rim
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(st.bank);
      ctx.scale(st.facing * 1.18, 1.18);
      ctx.fillStyle = isLight ? '#181c26' : '#07090f';
      ctx.strokeStyle = rim;
      ctx.lineWidth = 1.7;
      ctx.shadowColor = rim;
      ctx.shadowBlur = isLight ? 4 : 10;

      ctx.beginPath();
      ctx.ellipse(-2, 2, 11.2, 6.4, -0.14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(8.6, -3.5, 5.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(4.8, -7.8); ctx.lineTo(6.2, -14.8); ctx.lineTo(9.8, -8.8);
      ctx.moveTo(9.8, -8.8); ctx.lineTo(13.2, -14.2); ctx.lineTo(14.0, -6.5);
      ctx.fill();
      ctx.stroke();

      ctx.shadowBlur = 5;
      ctx.fillStyle = isDel ? '#fde047' : '#e0f2fe';
      ctx.beginPath();
      ctx.ellipse(10.8, -4, 1.8, mode === 'done' ? 0.6 : 1.3, -0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    },
  });

  // =========================================================================
  // 2. 8-bit 像素侠 · Pixel Sprite (M2 Nearest-Neighbor Crisp Pixel + HD-2D Glow)
  // =========================================================================
  reg.register({
    id: 'pixel',
    category: 'stylized-craft',
    name: '8-bit 像素侠 · Pixel',
    shortName: '像素侠',
    tagline: '整数像素近邻锐利渲染 · HD-2D 体积光与像素弹幕',
    accent: '#4ade80',
    accentLight: '#15803d',
    icon: '▦',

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
        blocks: [],
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && (payload.index || 0) % 2 === 0) {
        fx?.pushParticle?.({
          kind: 'mote',
          x: t.x + (Math.random() - 0.5) * 6,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 38,
          vy: -20 - Math.random() * 18,
          gravity: 40,
          drag: 0.9,
          size: 2.2,
          rot: 0,
          vrot: 0,
          life: 0,
          maxLife: 0.34,
          color: payload.mode === 'del' ? '#fb7185' : '#4ade80',
        });
      }
    },

    step(st, env) {
      stepSpringPos(st, env);
      for (let i = st.blocks.length - 1; i >= 0; i--) {
        st.blocks[i].life += env.dt;
        if (st.blocks[i].life >= st.blocks[i].maxLife) st.blocks.splice(i, 1);
      }
      if (!env.reducedMotion && Math.hypot(st.vel.x, st.vel.y) > 30 && Math.random() < 0.5) {
        st.blocks.push({
          x: Math.round(st.pos.x / 3) * 3,
          y: Math.round(st.pos.y / 3) * 3,
          life: 0,
          maxLife: 0.28,
        });
        if (st.blocks.length > 14) st.blocks.shift();
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion } = env;
      const isDel = mode === 'del';
      const accent = isDel ? '#fb7185' : (isLight ? '#15803d' : '#4ade80');
      const bob = reducedMotion ? 0 : Math.round(Math.sin(time * 6) * 1.8);
      const rx = Math.round(st.pos.x);
      const ry = Math.round(st.pos.y + bob);

      // 1. Subtle HD-2D volumetric light aura & grounded contact shadow
      ctx.save();
      const vol = ctx.createRadialGradient(rx, ry, 2, rx, ry, 30);
      vol.addColorStop(0, isDel ? 'rgba(251,113,133,0.22)' : 'rgba(74,222,128,0.22)');
      vol.addColorStop(0.6, 'rgba(56,189,248,0.08)');
      vol.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = vol;
      ctx.beginPath();
      ctx.arc(rx, ry, 30, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = isLight ? 'rgba(15,23,42,0.18)' : 'rgba(0,0,0,0.46)';
      ctx.beginPath();
      ctx.ellipse(rx, ry + 18, 14, 3.6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 2. Stepped square pixel motion trail
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      for (const b of st.blocks) {
        const f = 1 - b.life / b.maxLife;
        ctx.globalAlpha = f * 0.65;
        ctx.fillStyle = accent;
        ctx.fillRect(Math.round(b.x - 2), Math.round(b.y - 2), 4, 4);
      }
      ctx.restore();

      // 3. Stepped 8-bit pixel projectile stream when casting
      if ((casting || st.castPower > 0.1) && target) {
        const power = clamp(st.castPower, 0.2, 1);
        const mx = (rx + target.x) * 0.5;
        const my = Math.min(ry, target.y) - 16;
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        for (let k = 0; k < 6; k++) {
          const u = (time * 2.6 + k / 6) % 1;
          const pt = evalQuad(rx, ry, mx, my, target.x, target.y, u);
          const sz = k % 2 === 0 ? 4 : 3;
          ctx.globalAlpha = Math.sin(u * Math.PI) * 0.92 * power;
          ctx.fillStyle = k % 2 === 0 ? accent : '#38bdf8';
          ctx.fillRect(Math.round(pt.x / 2) * 2 - 2, Math.round(pt.y / 2) * 2 - 2, sz, sz);
        }
        ctx.restore();
      }

      // 4. Crisp 12x11 integer nearest-neighbor 8-bit pixel cat sprite
      const frameIdx = Math.floor(time * (casting ? 7.5 : 3.2)) % 2;
      const grid = PIXEL_FRAMES[frameIdx];
      const cell = 3;
      const cols = grid[0].length;
      const rows = grid.length;
      const ox = -Math.round((cols * cell) * 0.5);
      const oy = -Math.round((rows * cell) * 0.5);
      const palette = {
        1: '#020617',
        2: isLight ? '#334155' : '#f1f5f9',
        3: isLight ? '#cbd5e1' : '#94a3b8',
        4: accent,
        5: isDel ? '#f59e0b' : '#38bdf8',
      };

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.translate(rx, ry);
      ctx.scale(st.facing, 1);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const ch = grid[r][c];
          if (ch === '.') continue;
          ctx.fillStyle = palette[ch];
          ctx.fillRect(ox + c * cell, oy + r * cell, cell, cell);
        }
      }
      ctx.restore();
    },
  });

  // =========================================================================
  // 3. 实时真 3D 辅助机 · Poly3D (M4 Zero-Dep Perspective 3D Depth-Sorted Mesh)
  // =========================================================================
  reg.register({
    id: 'poly3d',
    category: 'stylized-craft',
    name: '实时真 3D 辅助机 · Poly3D',
    shortName: '真3D辅助机',
    tagline: '零依赖实时 3D 透视投影 · 背面剔除 / 高光着色 / 画家排序',
    accent: '#f59e0b',
    accentLight: '#b45309',
    icon: '◈',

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
        shards: [],
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && (payload.index || 0) % 2 === 0) {
        st.shards.push({
          x: t.x + (Math.random() - 0.5) * 10,
          y: t.y + (Math.random() - 0.5) * 10,
          vx: (Math.random() - 0.5) * 34,
          vy: -16 - Math.random() * 20,
          r: 3.4,
          rot: Math.random() * Math.PI,
          life: 0,
          maxLife: 0.42,
        });
        if (st.shards.length > 14) st.shards.shift();
        fx?.pushParticle?.({
          kind: 'mote',
          x: t.x,
          y: t.y,
          vx: (Math.random() - 0.5) * 36,
          vy: -18,
          gravity: 22,
          drag: 0.92,
          size: 2.0,
          rot: 0,
          vrot: 0,
          life: 0,
          maxLife: 0.34,
          color: payload.mode === 'del' ? '#f97316' : '#38bdf8',
        });
      }
    },

    step(st, env) {
      stepSpringPos(st, env);
      for (let i = st.shards.length - 1; i >= 0; i--) {
        const sh = st.shards[i];
        sh.life += env.dt;
        if (sh.life >= sh.maxLife) { st.shards.splice(i, 1); continue; }
        sh.x += sh.vx * env.dt;
        sh.y += sh.vy * env.dt;
        sh.rot += env.dt * 4;
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
      const isDel = mode === 'del';
      const bob = reducedMotion ? 0 : Math.sin(time * 3.4) * 2.4;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      // 1. Optical laser lock-on beam when casting
      if ((casting || st.castPower > 0.1) && target) {
        const power = clamp(st.castPower, 0.2, 1);
        ctx.save();
        ctx.strokeStyle = isDel ? '#f97316' : '#38bdf8';
        ctx.globalAlpha = 0.28 * power;
        ctx.lineWidth = 5.0;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(target.x, target.y);
        ctx.stroke();

        ctx.strokeStyle = isDel ? '#fde047' : '#e0f2fe';
        ctx.globalAlpha = 0.92 * power;
        ctx.lineWidth = 1.4;
        ctx.stroke();

        ctx.translate(target.x, target.y);
        ctx.rotate(time * 2.5);
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 1.3;
        ctx.strokeRect(-6, -6, 12, 12);
        ctx.restore();
      }

      // 2. Dual plasma micro-thruster jets under keel
      ctx.save();
      const jetH = 7 + Math.sin(time * 22) * 2.6;
      const jetGrad = ctx.createLinearGradient(rx, ry + 11, rx, ry + 11 + jetH);
      jetGrad.addColorStop(0, isDel ? '#f97316' : '#38bdf8');
      jetGrad.addColorStop(1, 'rgba(56,189,248,0)');
      ctx.fillStyle = jetGrad;
      ctx.beginPath();
      ctx.moveTo(rx - 6.5, ry + 11); ctx.lineTo(rx - 4, ry + 11 + jetH); ctx.lineTo(rx - 1.5, ry + 11);
      ctx.moveTo(rx + 1.5, ry + 11); ctx.lineTo(rx + 4, ry + 11 + jetH); ctx.lineTo(rx + 6.5, ry + 11);
      ctx.fill();
      ctx.restore();

      // 3. True 3D perspective depth-sorted companion pod
      const isThinking = activityPhase === 'thinking' || activityPhase === 'waiting';
      const ryAng = time * (isThinking ? 2.2 : 1.05) + st.facing * 0.35 + clamp(st.vel.x * 0.0022, -0.5, 0.5);
      const rxAng = Math.sin(time * 1.4) * 0.22 + clamp(st.vel.y * 0.0018, -0.35, 0.35);
      const rzAng = st.bank * 0.8;
      renderMesh3D(ctx, rx, ry, 23.5, rxAng, ryAng, rzAng, isLight, isDel);

      // 4. Faceted diamond shards
      for (const sh of st.shards) {
        const f = 1 - sh.life / sh.maxLife;
        ctx.save();
        ctx.translate(sh.x, sh.y);
        ctx.rotate(sh.rot);
        ctx.globalAlpha = f * 0.88;
        ctx.fillStyle = '#cbd5e1';
        ctx.strokeStyle = isDel ? '#f97316' : '#f59e0b';
        ctx.lineWidth = 0.9;
        const r = sh.r * (0.5 + f * 0.5);
        ctx.beginPath();
        ctx.moveTo(0, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r); ctx.lineTo(-r, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    },
  });

  // =========================================================================
  // 4. 光学全息流体 · Hologram (M7 Scanline Hologram + RGB Prism Dispersion)
  // =========================================================================
  reg.register({
    id: 'hologram',
    category: 'stylized-craft',
    name: '光学全息流体 · Hologram',
    shortName: '全息流体',
    tagline: '全息扫描线与 RGB 色散环 · 棱镜折射光束',
    accent: '#22d3ee',
    accentLight: '#0891b2',
    icon: '◇',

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
        echoes: [],
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && (payload.index || 0) % 2 === 0) {
        fx?.pushParticle?.({
          kind: 'star',
          x: t.x + (Math.random() - 0.5) * 6,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 34,
          vy: -16 - Math.random() * 18,
          gravity: 14,
          drag: 0.93,
          size: 2.6,
          rot: Math.random() * Math.PI,
          vrot: 4.0,
          life: 0,
          maxLife: 0.36,
          color: (payload.index || 0) % 4 === 0 ? '#f472b6' : '#22d3ee',
        });
      }
    },

    step(st, env) {
      stepSpringPos(st, env);
      for (let i = st.echoes.length - 1; i >= 0; i--) {
        st.echoes[i].life += env.dt;
        if (st.echoes[i].life >= st.echoes[i].maxLife) st.echoes.splice(i, 1);
      }
      if (!env.reducedMotion && Math.hypot(st.vel.x, st.vel.y) > 38 && Math.random() < 0.4) {
        st.echoes.push({ x: st.pos.x, y: st.pos.y, life: 0, maxLife: 0.25 });
        if (st.echoes.length > 8) st.echoes.shift();
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion } = env;
      const isDel = mode === 'del';
      const accent = isDel ? '#fb7185' : (isLight ? '#0891b2' : '#22d3ee');
      const bob = reducedMotion ? 0 : Math.sin(time * 3.8) * 2.4;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      // 1. Chromatic hologram trail echoes
      for (const ec of st.echoes) {
        const f = 1 - ec.life / ec.maxLife;
        ctx.save();
        ctx.globalAlpha = f * 0.36;
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(ec.x, ec.y - 12); ctx.lineTo(ec.x + 9, ec.y - 1);
        ctx.lineTo(ec.x, ec.y + 11); ctx.lineTo(ec.x - 9, ec.y - 1);
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }

      // 2. RGB-split chromatic dispersion casting beam
      if ((casting || st.castPower > 0.1) && target) {
        const power = clamp(st.castPower, 0.2, 1);
        const mx = (rx + target.x) * 0.5;
        const my = Math.min(ry, target.y) - 16;
        const channels = [
          { col: '#22d3ee', dy: -2 },
          { col: '#a78bfa', dy: 0 },
          { col: '#f472b6', dy: 2 },
        ];
        ctx.save();
        ctx.lineCap = 'round';
        for (const ch of channels) {
          ctx.strokeStyle = ch.col;
          ctx.globalAlpha = 0.65 * power;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(rx, ry + ch.dy);
          ctx.quadraticCurveTo(mx, my + ch.dy * 1.4, target.x, target.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3. Outer RGB chromatic dispersion rings + clipped scanline diamond-cat hologram
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(st.bank * 0.5);
      ctx.scale(1.22, 1.22);

      const rings = [
        { col: '#22d3ee', dx: -1.5, rot: time * 1.15, rx: 17, ry: 7 },
        { col: '#a78bfa', dx: 0, rot: -time * 1.55, rx: 14, ry: 12.5 },
        { col: '#f472b6', dx: 1.5, rot: time * 2.05 + 0.8, rx: 11, ry: 4.8 },
      ];
      for (const rg of rings) {
        ctx.save();
        ctx.translate(rg.dx, 0);
        ctx.rotate(rg.rot);
        ctx.strokeStyle = rg.col;
        ctx.globalAlpha = isLight ? 0.68 : 0.78;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.ellipse(0, 0, rg.rx, rg.ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Clipped translucent hologram silhouette with scrolling horizontal scanlines
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, -14);
      ctx.lineTo(10.5, -2);
      ctx.lineTo(0, 12.5);
      ctx.lineTo(-10.5, -2);
      ctx.closePath();
      const bodyGrad = ctx.createLinearGradient(0, -14, 0, 12.5);
      bodyGrad.addColorStop(0, isLight ? 'rgba(8,145,178,0.34)' : 'rgba(34,211,238,0.40)');
      bodyGrad.addColorStop(1, isLight ? 'rgba(124,58,237,0.22)' : 'rgba(167,139,250,0.26)');
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.3;
      ctx.stroke();

      ctx.clip();
      ctx.strokeStyle = isLight ? 'rgba(8,145,178,0.5)' : 'rgba(224,242,254,0.58)';
      ctx.lineWidth = 0.9;
      const scanOffset = (time * 18) % 3.2;
      for (let y = -15 + scanOffset; y <= 15; y += 3.2) {
        ctx.beginPath();
        ctx.moveTo(-13, y);
        ctx.lineTo(13, y);
        ctx.stroke();
      }
      ctx.restore();

      // Glowing prism star core
      ctx.fillStyle = '#ffffff';
      drawSparkStar(ctx, 0, -1, 4.6, time * 2.4);
      ctx.restore();
    },
  });

  // =========================================================================
  // 5. 12fps 折纸定格 · Origami Clockwork (M8 True 12fps Quantized Stop-Motion)
  // =========================================================================
  reg.register({
    id: 'origami',
    category: 'stylized-craft',
    name: '12fps 折纸定格 · Origami',
    shortName: '折纸定格',
    tagline: '真 12fps 量化定格动画 · 暖色多面折纸与黄铜发条齿轮',
    accent: '#fb923c',
    accentLight: '#c2410c',
    icon: '❖',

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
        shards: [],
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && (payload.index || 0) % 2 === 0) {
        st.shards.push({
          x: t.x + (Math.random() - 0.5) * 10,
          y: t.y + (Math.random() - 0.5) * 10,
          vx: (Math.random() - 0.5) * 36,
          vy: -18 - Math.random() * 18,
          size: 3.4,
          rot: Math.random() * Math.PI * 2,
          life: 0,
          maxLife: 0.45,
        });
        if (st.shards.length > 14) st.shards.shift();
        fx?.pushParticle?.({
          kind: 'mote',
          x: t.x,
          y: t.y,
          vx: (Math.random() - 0.5) * 30,
          vy: -16,
          gravity: 22,
          drag: 0.92,
          size: 2.0,
          rot: 0,
          vrot: 0,
          life: 0,
          maxLife: 0.36,
          color: '#fb923c',
        });
      }
    },

    step(st, env) {
      stepSpringPos(st, env);
      for (let i = st.shards.length - 1; i >= 0; i--) {
        const sh = st.shards[i];
        sh.life += env.dt;
        if (sh.life >= sh.maxLife) { st.shards.splice(i, 1); continue; }
        sh.x += sh.vx * env.dt;
        sh.y += sh.vy * env.dt;
        sh.vy += 26 * env.dt;
        sh.rot += env.dt * 5;
      }
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion } = env;
      const isDel = mode === 'del';
      // True 12fps quantized stop-motion clock!
      const qt = reducedMotion ? 0 : Math.floor(time * 12) / 12;
      const gearAng = qt * (casting ? 4.4 : 1.7);
      const wingBeat = Math.sin(qt * 8.4) * 2.5;
      const bob = reducedMotion ? 0 : Math.round(Math.sin(qt * 4.5) * 2.2);
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      // 1. Craft-stitch casting arc & fluttering triangular paper shards
      if ((casting || st.castPower > 0.1) && target) {
        const power = clamp(st.castPower, 0.2, 1);
        const mx = (rx + target.x) * 0.5;
        const my = Math.min(ry, target.y) - 16;
        ctx.save();
        ctx.strokeStyle = isDel ? '#e11d48' : '#fb923c';
        ctx.globalAlpha = 0.78 * power;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.quadraticCurveTo(mx, my, target.x, target.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Quantized 12fps paper-crane shard travelling along arc
        const u = (qt * 2.1) % 1;
        const pt = evalQuad(rx, ry, mx, my, target.x, target.y, u);
        ctx.translate(pt.x, pt.y);
        ctx.rotate(qt * 7);
        ctx.fillStyle = '#fde68a';
        ctx.strokeStyle = '#9a3412';
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(0, -4.5); ctx.lineTo(4, 3); ctx.lineTo(-3.5, 2.5);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // 2. Ticking 16-Tooth Brass Clockwork Gear + Multi-Faceted Origami Cat/Fox
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(Math.round(st.bank * 8) / 8);
      ctx.scale(st.facing * 1.24, 1.24);

      // Ticking brass clockwork gear behind paper folds
      ctx.save();
      ctx.translate(-8, -2);
      ctx.rotate(gearAng);
      ctx.fillStyle = '#d97706';
      ctx.strokeStyle = '#78350f';
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      for (let i = 0; i < 16; i++) {
        const r = i % 2 === 0 ? 7.4 : 5.3;
        const a = (i / 16) * Math.PI * 2;
        if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fef3c7';
      ctx.beginPath();
      ctx.arc(0, 0, 2.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const paperLight = isLight ? '#fff7ed' : '#ffedd5';
      const paperMid = isLight ? '#fed7aa' : '#fdba74';
      const paperDark = isDel ? '#e11d48' : (isLight ? '#fb923c' : '#ea580c');
      const crease = isLight ? '#7c2d12' : '#431407';

      // Back wing fold (12fps stepped flap)
      ctx.fillStyle = paperDark;
      ctx.strokeStyle = crease;
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(-4, 2); ctx.lineTo(-14, -7 + wingBeat); ctx.lineTo(-2, -4);
      ctx.closePath();
      ctx.fill(); ctx.stroke();

      // Main faceted body triangle
      ctx.fillStyle = paperMid;
      ctx.beginPath();
      ctx.moveTo(-8, 9); ctx.lineTo(2, -7); ctx.lineTo(10, 7);
      ctx.closePath();
      ctx.fill(); ctx.stroke();

      // Bright upper paper facet
      ctx.fillStyle = paperLight;
      ctx.beginPath();
      ctx.moveTo(2, -7); ctx.lineTo(13, -4); ctx.lineTo(10, 7);
      ctx.closePath();
      ctx.fill(); ctx.stroke();

      // Folded pointed ears
      ctx.fillStyle = paperLight;
      ctx.beginPath();
      ctx.moveTo(1, -6); ctx.lineTo(3, -15); ctx.lineTo(7, -6);
      ctx.closePath();
      ctx.fill(); ctx.stroke();

      ctx.fillStyle = paperDark;
      ctx.beginPath();
      ctx.moveTo(6, -6); ctx.lineTo(10, -14); ctx.lineTo(11, -5);
      ctx.closePath();
      ctx.fill(); ctx.stroke();

      // Button-stitch eye
      ctx.fillStyle = '#1c1917';
      ctx.beginPath();
      ctx.arc(8.5, -2.5, 1.45, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 3. Fluttering triangular paper shards
      for (const sh of st.shards) {
        const f = 1 - sh.life / sh.maxLife;
        ctx.save();
        ctx.translate(sh.x, sh.y);
        ctx.rotate(Math.round(sh.rot * 4) / 4);
        ctx.globalAlpha = f * 0.9;
        ctx.fillStyle = '#fde68a';
        ctx.strokeStyle = '#9a3412';
        ctx.lineWidth = 0.85;
        const sz = sh.size * (0.5 + f * 0.5);
        ctx.beginPath();
        ctx.moveTo(0, -sz * 1.4); ctx.lineTo(sz * 1.2, sz); ctx.lineTo(-sz, sz * 0.8);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    },
  });
})();
