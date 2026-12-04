(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).DesktopPetRoster;
  if (!reg) return;
  const { clamp, lerp, defaultPolitePerch } = reg.math;
  const { drawSparkStar } = reg.draw;

  // ===========================================================================
  // Self-Contained Verlet Chain Helper (8-segment stardust tail for M5 Ink)
  // ===========================================================================
  function createVerletChain(x, y, count, segLen) {
    const pts = [];
    for (let i = 0; i < count; i++) {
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
      const vx = clamp((p.x - p.ox) * damp, -18, 18);
      const vy = clamp((p.y - p.oy) * damp, -18, 18);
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

  // ===========================================================================
  // Self-Contained Zero-Dependency 3D Perspective Mesh Engine for M4 (poly3d)
  // Euler rotations + backface culling + Lambert/Blinn-Phong + rim + depth sort
  // ===========================================================================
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
    const x3 = x * cz - y * sz;
    const y3 = x * sz + y * cz;
    return [x3, y3, z];
  }

  function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function cross3(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
  }
  function normalize3(v) {
    const len = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / len, v[1] / len, v[2] / len];
  }
  function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

  function projectPoint(v, focal, camZ, scale, cx, cy) {
    const denom = Math.max(0.4, camZ - v[2]);
    const p = (focal / denom) * scale;
    return { x: cx + v[0] * p, y: cy + v[1] * p, z: v[2], p };
  }

  function buildCompanionMesh() {
    const verts = [
      [-0.55, -0.45,  0.52], // 0
      [ 0.55, -0.45,  0.52], // 1
      [ 0.55,  0.45,  0.52], // 2
      [-0.55,  0.45,  0.52], // 3
      [-0.55, -0.45, -0.52], // 4
      [ 0.55, -0.45, -0.52], // 5
      [ 0.55,  0.45, -0.52], // 6
      [-0.55,  0.45, -0.52], // 7
      [-0.86,  0.00,  0.00], // 8 left apex
      [ 0.86,  0.00,  0.00], // 9 right apex
      [ 0.00, -0.76,  0.00], // 10 top crown
      [ 0.00,  0.74,  0.00], // 11 bottom keel
      [-0.56, -0.42,  0.22], // 12 left ear
      [-0.18, -0.55,  0.22], // 13
      [-0.36, -0.42, -0.22], // 14
      [-0.64, -1.06,  0.00], // 15 tip
      [ 0.18, -0.55,  0.22], // 16 right ear
      [ 0.56, -0.42,  0.22], // 17
      [ 0.36, -0.42, -0.22], // 18
      [ 0.64, -1.06,  0.00], // 19 tip
    ];
    const faces = [
      { idx: [0, 3, 2, 1], mat: 'front' },
      { idx: [5, 6, 7, 4], mat: 'shell' },
      { idx: [0, 1, 10], mat: 'trim' },
      { idx: [1, 5, 10], mat: 'shell' },
      { idx: [5, 4, 10], mat: 'shell' },
      { idx: [4, 0, 10], mat: 'shell' },
      { idx: [3, 11, 2], mat: 'shell' },
      { idx: [2, 11, 6], mat: 'shell' },
      { idx: [6, 11, 7], mat: 'shell' },
      { idx: [7, 11, 3], mat: 'shell' },
      { idx: [0, 8, 3], mat: 'trim' },
      { idx: [4, 8, 0], mat: 'shell' },
      { idx: [7, 8, 4], mat: 'shell' },
      { idx: [3, 8, 7], mat: 'shell' },
      { idx: [1, 2, 9], mat: 'trim' },
      { idx: [5, 1, 9], mat: 'shell' },
      { idx: [6, 5, 9], mat: 'shell' },
      { idx: [2, 6, 9], mat: 'shell' },
      { idx: [12, 13, 15], mat: 'accent' },
      { idx: [13, 14, 15], mat: 'shell' },
      { idx: [14, 12, 15], mat: 'shell' },
      { idx: [16, 17, 19], mat: 'accent' },
      { idx: [17, 18, 19], mat: 'shell' },
      { idx: [18, 16, 19], mat: 'shell' },
    ];
    return { verts, faces };
  }

  const COMPANION_MESH = buildCompanionMesh();
  const LIGHT_KEY = normalize3([-0.55, -0.75, 0.85]);
  const LIGHT_RIM = normalize3([0.75, -0.35, -0.55]);
  const VIEW_DIR = [0, 0, 1];

  function shadeRgb(baseRgb, diff, spec, rim, rimRgb) {
    const r = Math.min(255, Math.round(baseRgb[0] * diff + 255 * spec + rimRgb[0] * rim));
    const g = Math.min(255, Math.round(baseRgb[1] * diff + 245 * spec + rimRgb[1] * rim));
    const b = Math.min(255, Math.round(baseRgb[2] * diff + 230 * spec + rimRgb[2] * rim));
    return `rgb(${r},${g},${b})`;
  }

  function renderMesh3D(ctx, cx, cy, scale, rx, ry, rz, opts = {}) {
    const isLight = Boolean(opts.isLight);
    const isDel = Boolean(opts.isDel);
    const focal = 2.8;
    const camZ = 4.2;
    const transformed = COMPANION_MESH.verts.map((v) => rotateVec3(v, rx, ry, rz));
    const projected = transformed.map((v) => projectPoint(v, focal, camZ, scale, cx, cy));

    const drawList = [];
    for (const f of COMPANION_MESH.faces) {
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
      const spec = Math.pow(Math.max(0, dot3(n, halfVec)), 18) * 0.52;
      const rim = Math.pow(1 - Math.max(0, n[2]), 2.2) * Math.max(0.25, dot3(n, LIGHT_RIM) + 0.5) * 0.65;
      drawList.push({ f, avgZ, ndl, spec, rim, n });
    }

    drawList.sort((p, q) => p.avgZ - q.avgZ);

    const rimRgb = isDel ? [251, 146, 60] : [56, 189, 248];
    const palettes = {
      shell: isLight ? [74, 86, 108] : [60, 74, 98],
      trim: isLight ? [126, 142, 168] : [124, 140, 168],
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
      ctx.fillStyle = shadeRgb(base, diff, item.spec, item.rim, rimRgb);
      ctx.fill();

      ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.35)' : 'rgba(226,232,240,0.32)';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      if (item.f.mat === 'front' && item.n[2] > 0.12) {
        let fx = 0, fy = 0;
        for (const p of pts) { fx += p.x; fy += p.y; }
        fx /= pts.length;
        fy /= pts.length;
        const lensR = Math.max(2.6, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) * 0.27);
        const lg = ctx.createRadialGradient(fx - lensR * 0.25, fy - lensR * 0.25, lensR * 0.1, fx, fy, lensR);
        lg.addColorStop(0, '#fef9c3');
        lg.addColorStop(0.5, isDel ? '#f97316' : '#fbbf24');
        lg.addColorStop(1, '#451a03');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.arc(fx, fy, lensR, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = isDel ? '#fb7185' : '#38bdf8';
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
    }
    ctx.restore();
    return drawList.length;
  }

  // Shared 12x11 8-bit Pixel Sprite Frames (M2)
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

  // Shared spring follower step helper
  function stepSpring(st, env, stiffness = 210, damping = 22) {
    const { dt, anchor, target } = env;
    st.vel.x += ((anchor.x - st.pos.x) * stiffness - st.vel.x * damping) * dt;
    st.vel.y += ((anchor.y - st.pos.y) * stiffness - st.vel.y * damping) * dt;
    st.pos.x += st.vel.x * dt;
    st.pos.y += st.vel.y * dt;
    st.facing = target.x >= st.pos.x ? 1 : -1;
    st.bank = lerp(st.bank, clamp(st.vel.x * 0.0005, -0.22, 0.22), clamp(dt * 10, 0, 1));
    st.headScreenPos = { x: st.pos.x, y: st.pos.y - 24 };
  }

  // ===========================================================================
  // 1. M5: 水墨剪影浮雕 · Ink Silhouette (Obsidian Matte + Moonlight Rim + 8-Seg Verlet Tail)
  // ===========================================================================
  reg.register({
    id: 'ink',
    category: 'creature',
    name: '水墨剪影浮雕 · Ink',
    shortName: '水墨剪影',
    tagline: '黑曜石剪影 · 月光轮廓光与 8 节星尘柔尾',
    accent: '#818cf8',
    accentLight: '#4f46e5',
    icon: '☾',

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
        chain: createVerletChain(spawnPos.x, spawnPos.y, 8, 4.4),
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && payload.index % 2 === 0) {
        fx?.pushParticle?.({
          kind: 'mote',
          x: t.x + (Math.random() - 0.5) * 6,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 28,
          vy: -14 - Math.random() * 16,
          gravity: 16,
          drag: 0.92,
          size: 2.0,
          life: 0,
          maxLife: 0.36,
          color: payload.mode === 'del' ? '#fbbf24' : '#bae6fd',
        });
      }
    },

    step(st, env) {
      stepSpring(st, env, env.casting ? 260 : 195, env.casting ? 26 : 21);
      stepVerletChain(
        st.chain,
        st.pos.x - st.facing * 9.5,
        st.pos.y + 2,
        -st.facing * 48 - st.vel.x * 0.35,
        -16 + Math.sin(env.time * 4.2) * 24,
        env.dt
      );
    },

    render(ctx, st, env) {
      const { time, mode, casting, isLight, reducedMotion, activityPhase } = env;
      const isDel = mode === 'del' || activityPhase === 'error';
      const accent = isDel ? '#fb7185' : '#818cf8';
      const rim = isDel ? '#fbbf24' : (isLight ? '#4f46e5' : '#bae6fd');
      const bob = reducedMotion ? 0 : Math.sin(time * 3.3) * 2.4;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      // 1. 8-segment gossamer Verlet stardust tail (3 luminous strands)
      const pts = st.chain.pts;
      for (let strand = -1; strand <= 1; strand++) {
        ctx.save();
        ctx.strokeStyle = strand === 0 ? rim : accent;
        ctx.lineWidth = strand === 0 ? 3.2 : 1.3;
        ctx.lineCap = 'round';
        ctx.globalAlpha = strand === 0 ? 0.78 : 0.44;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y + bob * 0.5);
        for (let i = 1; i < pts.length; i++) {
          const wave = Math.sin(time * 5.0 + i * 0.8 + strand * 1.4) * (i * 0.55);
          ctx.lineTo(pts[i].x, pts[i].y + bob * 0.5 + wave);
        }
        ctx.stroke();
        ctx.restore();
      }

      // 2. Matte obsidian silhouette body + moonlight rim glow
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(st.bank);
      ctx.scale(st.facing * 1.18, 1.18);

      ctx.fillStyle = isLight ? '#181c26' : '#07090f';
      ctx.strokeStyle = rim;
      ctx.lineWidth = 1.75;
      ctx.shadowColor = rim;
      ctx.shadowBlur = isLight ? 5 : 10;

      ctx.beginPath();
      ctx.ellipse(-2, 2, 10.8, 6.2, -0.14, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();

      ctx.beginPath();
      ctx.arc(8.5, -3.5, 5.8, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(4.8, -7.8); ctx.lineTo(6.2, -14.8); ctx.lineTo(9.6, -8.8);
      ctx.moveTo(9.6, -8.8); ctx.lineTo(13.2, -14.2); ctx.lineTo(13.8, -6.5);
      ctx.fill(); ctx.stroke();

      // Glowing moonlight eye
      ctx.shadowBlur = 6;
      ctx.fillStyle = isDel ? '#fde047' : '#e0f2fe';
      ctx.beginPath();
      ctx.ellipse(10.8, -4, 1.8, mode === 'done' ? 0.65 : 1.3, -0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 3. Trailing moonlight star sparks when casting
      if (casting && !reducedMotion) {
        const tip = pts[pts.length - 1];
        ctx.save();
        ctx.fillStyle = rim;
        ctx.globalAlpha = 0.88;
        drawSparkStar(ctx, tip.x, tip.y + bob * 0.5, 4.2, time * 4);
        ctx.restore();
      }
    },
  });

  // ===========================================================================
  // 2. M2: 8-bit 像素侠 · Pixel Companion (Crisp Nearest-Neighbor + HD-2D Glow)
  // ===========================================================================
  reg.register({
    id: 'pixel',
    category: 'creature',
    name: '8-bit 像素侠 · Pixel',
    shortName: '像素侠',
    tagline: '硬边缘最近邻 8-bit 像素块 · HD-2D 体积微光',
    accent: '#4ade80',
    accentLight: '#16a34a',
    icon: '▦',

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
      if (type === 'char' && t && payload.index % 2 === 0) {
        fx?.pushParticle?.({
          kind: 'mote',
          x: Math.round(t.x),
          y: Math.round(t.y),
          vx: (Math.random() - 0.5) * 32,
          vy: -16 - Math.random() * 16,
          gravity: 24,
          drag: 0.9,
          size: 2.2,
          life: 0,
          maxLife: 0.34,
          color: payload.mode === 'del' ? '#fb7185' : '#4ade80',
        });
      }
    },

    step(st, env) {
      stepSpring(st, env, env.casting ? 280 : 210, env.casting ? 27 : 22);
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
      const isDel = mode === 'del' || activityPhase === 'error';
      const accent = isDel ? '#fb7185' : (isLight ? '#15803d' : '#4ade80');
      const frameIdx = Math.floor(time * (casting ? 6.5 : 2.6)) % 2;
      const grid = PIXEL_FRAMES[frameIdx];
      const cell = 3.0;
      const cols = grid[0].length;
      const rows = grid.length;
      const ox = -(cols * cell) * 0.5;
      const oy = -(rows * cell) * 0.5;
      const hop = reducedMotion ? 0 : (frameIdx === 1 ? -2 : 0);
      const rx = Math.round(st.pos.x);
      const ry = Math.round(st.pos.y + hop);

      // 1. Subtle HD-2D volumetric aura behind crisp pixels
      ctx.save();
      const vol = ctx.createRadialGradient(rx, ry, 2, rx, ry, 28);
      vol.addColorStop(0, isDel ? 'rgba(251,113,133,0.24)' : 'rgba(74,222,128,0.24)');
      vol.addColorStop(0.6, 'rgba(56,189,248,0.08)');
      vol.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = vol;
      ctx.beginPath();
      ctx.arc(rx, ry, 28, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 2. Stepped 8-bit pixel laser blocks when casting
      if (casting && target) {
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        const steps = 6;
        for (let i = 1; i <= steps; i++) {
          const u = ((i / steps) + (time * 1.8) % (1 / steps));
          const px = Math.round(lerp(rx + st.facing * 12, target.x, u) / 3) * 3;
          const py = Math.round(lerp(ry, target.y, u) / 3) * 3;
          ctx.fillStyle = i % 2 === 0 ? accent : '#38bdf8';
          ctx.fillRect(px - 1.5, py - 1.5, 3, 3);
        }
        ctx.restore();
      }

      // 3. Nearest-neighbor integer-grid pixel sprite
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
          ctx.fillRect(Math.round(ox + c * cell), Math.round(oy + r * cell), cell, cell);
        }
      }
      ctx.restore();
    },
  });

  // ===========================================================================
  // 3. M4: 实时真 3D 辅助机 · Poly3D Companion (Real Perspective Projection + Depth Sort)
  // ===========================================================================
  reg.register({
    id: 'poly3d',
    category: 'creature',
    name: '实时真 3D 辅助机 · Poly3D',
    shortName: '真3D机',
    tagline: '零依赖实时 3D 透视多边形投影 · 深度排序与高光',
    accent: '#f59e0b',
    accentLight: '#d97706',
    icon: '◆',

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
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && payload.index % 3 === 0) {
        fx?.pushParticle?.({
          kind: 'star',
          x: t.x,
          y: t.y,
          vx: (Math.random() - 0.5) * 34,
          vy: -16 - Math.random() * 14,
          gravity: 16,
          drag: 0.92,
          size: 2.6,
          life: 0,
          maxLife: 0.36,
          color: payload.mode === 'del' ? '#fb7185' : '#f59e0b',
        });
      }
    },

    step(st, env) {
      stepSpring(st, env, env.casting ? 250 : 185, env.casting ? 26 : 21);
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
      const isDel = mode === 'del' || activityPhase === 'error';
      const isThink = activityPhase === 'thinking' || activityPhase === 'waiting' || activityPhase === 'reading';
      const bob = reducedMotion ? 0 : Math.sin(time * 3.0) * 2.5;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      // 1. Dual plasma micro-thruster jets
      ctx.save();
      const jetH = 7 + (reducedMotion ? 0 : Math.sin(time * 22) * 2.8);
      const jetGrad = ctx.createLinearGradient(rx, ry + 11, rx, ry + 11 + jetH);
      jetGrad.addColorStop(0, isDel ? '#f97316' : '#38bdf8');
      jetGrad.addColorStop(1, 'rgba(56,189,248,0)');
      ctx.fillStyle = jetGrad;
      ctx.beginPath();
      ctx.moveTo(rx - 7, ry + 11); ctx.lineTo(rx - 4, ry + 11 + jetH); ctx.lineTo(rx - 1, ry + 11);
      ctx.moveTo(rx + 1, ry + 11); ctx.lineTo(rx + 4, ry + 11 + jetH); ctx.lineTo(rx + 7, ry + 11);
      ctx.fill();
      ctx.restore();

      // 2. Optical targeting beam when casting
      if (casting && target) {
        ctx.save();
        ctx.strokeStyle = isDel ? '#f97316' : '#fbbf24';
        ctx.globalAlpha = 0.62;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(target.x, target.y);
        ctx.stroke();
        ctx.restore();
      }

      // 3. Real-time 3D perspective mesh projection with painter's depth sort
      const rotY = time * (isThink ? 2.1 : casting ? 1.5 : 0.9) + st.facing * 0.35;
      const rotX = Math.sin(time * 1.4) * 0.24;
      const rotZ = st.bank * 0.8;
      renderMesh3D(ctx, rx, ry, 24.5, rotX, rotY, rotZ, { isLight, isDel });
    },
  });

  // ===========================================================================
  // 4. M7: 光学全息流体 · Hologram (Scanline Prism + RGB Chromatic Dispersion)
  // ===========================================================================
  reg.register({
    id: 'hologram',
    category: 'creature',
    name: '光学全息流体 · Hologram',
    shortName: '光学全息',
    tagline: '全息扫描线 · RGB 棱镜色散环与光核呼吸',
    accent: '#22d3ee',
    accentLight: '#0891b2',
    icon: '◈',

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
      if (type === 'char' && t && payload.index % 2 === 0) {
        fx?.pushParticle?.({
          kind: 'star',
          x: t.x,
          y: t.y,
          vx: (Math.random() - 0.5) * 36,
          vy: -14 - Math.random() * 18,
          gravity: 8,
          drag: 0.93,
          size: 2.8,
          life: 0,
          maxLife: 0.38,
          color: payload.index % 4 === 0 ? '#22d3ee' : '#f472b6',
        });
      }
    },

    step(st, env) {
      stepSpring(st, env, env.casting ? 260 : 190, env.casting ? 25 : 21);
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
      const isDel = mode === 'del' || activityPhase === 'error';
      const accent = isDel ? '#fb7185' : '#22d3ee';
      const bob = reducedMotion ? 0 : Math.sin(time * 3.6) * 2.6;
      const glitchX = isDel && !reducedMotion && Math.sin(time * 38) > 0.65 ? (Math.sin(time * 91) * 2.4) : 0;
      const rx = st.pos.x + glitchX;
      const ry = st.pos.y + bob;

      // Holographic projection cone to target when casting
      if (casting && target) {
        ctx.save();
        const grad = ctx.createLinearGradient(rx, ry, target.x, target.y);
        grad.addColorStop(0, isDel ? 'rgba(251,113,133,0.34)' : 'rgba(34,211,238,0.34)');
        grad.addColorStop(1, 'rgba(167,139,250,0.03)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(target.x - 8, target.y - 6);
        ctx.lineTo(target.x + 8, target.y + 6);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(st.bank * 0.5);
      ctx.scale(1.25, 1.25);

      // RGB chromatic dispersion orbital rings
      const rings = [
        { col: '#22d3ee', dx: -1.6, rot: time * 1.15, rx: 17, ry: 6.8 },
        { col: '#a78bfa', dx: 0,    rot: -time * 1.55, rx: 14, ry: 12.2 },
        { col: '#f472b6', dx: 1.6,  rot: time * 2.05 + 0.8, rx: 11, ry: 4.8 },
      ];
      for (const rg of rings) {
        ctx.save();
        ctx.translate(rg.dx, 0);
        ctx.rotate(reducedMotion ? 0 : rg.rot);
        ctx.strokeStyle = rg.col;
        ctx.globalAlpha = isLight ? 0.68 : 0.78;
        ctx.lineWidth = 1.35;
        ctx.beginPath();
        ctx.ellipse(0, 0, rg.rx, rg.ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Translucent faceted diamond hologram silhouette with animated scanlines
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, -14);
      ctx.lineTo(11, -2);
      ctx.lineTo(0, 13);
      ctx.lineTo(-11, -2);
      ctx.closePath();

      const bodyGrad = ctx.createLinearGradient(0, -14, 0, 13);
      bodyGrad.addColorStop(0, isDel ? 'rgba(251,113,133,0.42)' : 'rgba(34,211,238,0.42)');
      bodyGrad.addColorStop(1, 'rgba(167,139,250,0.28)');
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.35;
      ctx.stroke();

      ctx.clip();
      ctx.strokeStyle = isLight ? 'rgba(8,145,178,0.52)' : 'rgba(224,242,254,0.60)';
      ctx.lineWidth = 0.95;
      const scanOffset = reducedMotion ? 0 : (time * 18) % 3.4;
      for (let y = -15 + scanOffset; y <= 15; y += 3.4) {
        ctx.beginPath();
        ctx.moveTo(-13, y);
        ctx.lineTo(13, y);
        ctx.stroke();
      }
      ctx.restore();

      // Glowing prism star core
      ctx.fillStyle = '#ffffff';
      drawSparkStar(ctx, 0, -1, 5.2, time * 2.4);
      ctx.restore();
    },
  });

  // ===========================================================================
  // 5. M8: 12fps 折纸定格 · Origami Clockwork (True 12fps Stop-Motion + Brass Gear)
  // ===========================================================================
  reg.register({
    id: 'origami',
    category: 'creature',
    name: '12fps 折纸定格 · Origami',
    shortName: '折纸定格',
    tagline: '真 12fps 定格折纸质感 · 黄铜发条齿轮律动',
    accent: '#fb923c',
    accentLight: '#ea580c',
    icon: '❖',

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
          kind: 'feather',
          x: t.x,
          y: t.y,
          vx: (Math.random() - 0.5) * 30,
          vy: -16 - Math.random() * 14,
          gravity: 18,
          drag: 0.91,
          size: 3.4,
          rot: Math.random() * Math.PI,
          vrot: (Math.random() - 0.5) * 5,
          life: 0,
          maxLife: 0.42,
          color: '#fde68a',
        });
      }
    },

    step(st, env) {
      stepSpring(st, env, env.casting ? 245 : 185, env.casting ? 25 : 21);
    },

    render(ctx, st, env) {
      const { time, mode, casting, isLight, reducedMotion, activityPhase } = env;
      const isDel = mode === 'del' || activityPhase === 'error';
      // Authentic 12fps quantized stop-motion clock!
      const qt = reducedMotion ? 0 : Math.floor(time * 12) / 12;
      const gearAng = qt * (casting ? 4.4 : 1.6);
      const wingBeat = Math.sin(qt * 8.0) * 2.6;
      const bob = Math.sin(qt * 3.8) * 2.2;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(Math.round(st.bank * 8) / 8);
      ctx.scale(st.facing * 1.24, 1.24);

      // 1. Ticking brass clockwork gear behind paper folds
      ctx.save();
      ctx.translate(-8.5, -2);
      ctx.rotate(gearAng);
      ctx.fillStyle = isDel ? '#dc2626' : '#d97706';
      ctx.strokeStyle = '#78350f';
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      for (let i = 0; i < 16; i++) {
        const r = i % 2 === 0 ? 7.6 : 5.4;
        const a = (i / 16) * Math.PI * 2;
        if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#fef3c7';
      ctx.beginPath();
      ctx.arc(0, 0, 2.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 2. Multi-faceted origami paper fox/cat planes with sharp creases
      const paperLight = isLight ? '#fff7ed' : '#ffedd5';
      const paperMid = isLight ? '#fed7aa' : '#fdba74';
      const paperDark = isDel ? '#fb7185' : (isLight ? '#fb923c' : '#ea580c');
      const crease = isLight ? '#7c2d12' : '#431407';

      ctx.lineWidth = 1.05;
      ctx.lineJoin = 'miter';
      ctx.strokeStyle = crease;

      // Flapping back wing fold
      ctx.fillStyle = paperDark;
      ctx.beginPath();
      ctx.moveTo(-4, 2); ctx.lineTo(-15, -7 + wingBeat); ctx.lineTo(-2, -4);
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
      ctx.moveTo(2, -7); ctx.lineTo(13.5, -4); ctx.lineTo(10, 7);
      ctx.closePath();
      ctx.fill(); ctx.stroke();

      // Folded pointed paper ears
      ctx.fillStyle = paperLight;
      ctx.beginPath();
      ctx.moveTo(1, -6); ctx.lineTo(3, -15.5); ctx.lineTo(7, -6);
      ctx.closePath();
      ctx.fill(); ctx.stroke();

      ctx.fillStyle = paperDark;
      ctx.beginPath();
      ctx.moveTo(6, -6); ctx.lineTo(10.5, -14.5); ctx.lineTo(11, -5);
      ctx.closePath();
      ctx.fill(); ctx.stroke();

      // Stitched button eye
      ctx.fillStyle = '#1c1917';
      ctx.beginPath();
      ctx.arc(8.6, -2.5, 1.45, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    },
  });
})();
