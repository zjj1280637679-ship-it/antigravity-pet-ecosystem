(() => {
  const reg = window.LiveCanvasPetRegistry;
  if (!reg) return;
  const { clamp, lerp, dist, defaultPolitePerch, evalQuad } = reg.math;
  const { drawSparkStar, drawCurvedBeam } = reg.draw;

  // Class 5: 风格化工艺材质 · Stylized Craft (5 Objects: ink, pixel, poly3d, hologram, origami)
  // Pure Canvas 2D zero-dependency implementations adapted faithfully from aesthetic-matrix (M5/M2/M4/M7/M8 + engine3d).
  const VARIANTS = [
    {
      id: 'ink',
      name: '水墨剪影浮雕',
      shortName: '水墨浮雕',
      tagline: 'M5 哑光黑曜剪影 · 月光轮廓/8 节星尘尾',
      accent: '#818CF8',
      accentLight: '#4F46E5',
      icon: '◐',
      isDefault: true,
    },
    {
      id: 'pixel',
      name: '8-bit 像素侠',
      shortName: '8-bit 像素',
      tagline: 'M2 整数最近邻像素精灵 · HD-2D 体积光晕',
      accent: '#4ADE80',
      accentLight: '#16A34A',
      icon: '▪',
    },
    {
      id: 'poly3d',
      name: '实时真 3D 辅助机',
      shortName: '真 3D 机',
      tagline: 'M4 实时透视 3D 多面体 · 深度排序/高光镜',
      accent: '#F59E0B',
      accentLight: '#B45309',
      icon: '⬡',
    },
    {
      id: 'hologram',
      name: '光学全息流体',
      shortName: '光学全息',
      tagline: 'M7 扫描线全息投影 · RGB 色散环/数据流',
      accent: '#22D3EE',
      accentLight: '#0891B2',
      icon: '◇',
    },
    {
      id: 'origami',
      name: '12fps 折纸定格',
      shortName: '折纸定格',
      tagline: 'M8 12fps 抽帧定格 · 折纸多面/黄铜齿轮',
      accent: '#FB923C',
      accentLight: '#C2410C',
      icon: '❖',
    },
  ];

  const VARIANT_SET = new Set(VARIANTS.map((v) => v.id));

  // ============================================================================
  // 1. Verlet Chain (8-segment flowing stardust tail for M5 Ink Silhouette)
  // ============================================================================
  function createVerletChain(x, y, count = 8, segLen = 5.2) {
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

  function snapVerletChain(chain, x, y) {
    if (!chain) return;
    for (let i = 0; i < chain.pts.length; i++) {
      chain.pts[i].x = x - i * chain.segLen * 0.4;
      chain.pts[i].y = y;
      chain.pts[i].ox = chain.pts[i].x;
      chain.pts[i].oy = y;
    }
  }

  // ============================================================================
  // 2. Real-Time 3D Perspective Polygon Engine (M4 Poly3D from engine3d.js)
  // ============================================================================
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
  }

  const COMPANION_MESH = buildCompanionMesh();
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
      const spec = Math.pow(Math.max(0, dot3(n, halfVec)), 18) * 0.54;
      const rim = Math.pow(1 - Math.max(0, n[2]), 2.2) * Math.max(0.25, dot3(n, LIGHT_RIM) + 0.5) * 0.65;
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
      ctx.lineWidth = 0.85;
      ctx.stroke();

      if (item.f.mat === 'front' && item.n[2] > 0.12) {
        let fx = 0, fy = 0;
        for (const pt of pts) { fx += pt.x; fy += pt.y; }
        fx /= pts.length;
        fy /= pts.length;
        const lensR = Math.max(2.6, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) * 0.27);
        const lg = ctx.createRadialGradient(fx - lensR * 0.25, fy - lensR * 0.25, lensR * 0.1, fx, fy, lensR);
        lg.addColorStop(0, '#FEF9C3');
        lg.addColorStop(0.5, isDel ? '#F97316' : '#FBBF24');
        lg.addColorStop(1, '#451A03');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.arc(fx, fy, lensR, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = isDel ? '#FB7185' : '#38BDF8';
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // ============================================================================
  // 3. Crisp 12x11 8-bit Pixel Sprite Frames (M2 Pixel)
  // ============================================================================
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

  // ============================================================================
  // 4. Material-Authentic Portal & Shard Renderers
  // ============================================================================
  function drawCraftPortal(ctx, x, y, progress, variant, accent, isLight) {
    if (progress <= 0.02 || progress >= 0.98) return;
    const bell = Math.sin(progress * Math.PI);
    const r = 18 * bell + 3;
    ctx.save();
    ctx.translate(x, y);

    if (variant === 'pixel') {
      const px = 3;
      ctx.fillStyle = isLight ? '#141820' : '#020617';
      const inner = Math.round((r * 0.7) / px) * px;
      ctx.fillRect(-inner, -inner, inner * 2, inner * 2);
      ctx.fillStyle = accent;
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2 + progress * 6;
        const rx = Math.round((Math.cos(ang) * r) / px) * px;
        const ry = Math.round((Math.sin(ang) * r) / px) * px;
        ctx.fillRect(rx - px * 0.5, ry - px * 0.5, px, px);
      }
    } else {
      const glow = ctx.createRadialGradient(0, 0, r * 0.25, 0, 0, r * 1.5);
      glow.addColorStop(0, '#02040A');
      glow.addColorStop(0.55, '#070A14');
      glow.addColorStop(0.76, accent);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#FFFFFF';
      ctx.globalAlpha = 0.8 * bell;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 1.45, r * 0.42, -0.35 + progress * 1.4, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawLocalShard(ctx, sh, variant, accent, isLight) {
    const f = 1 - sh.life / sh.maxLife;
    if (f <= 0.02) return;
    ctx.save();
    ctx.globalAlpha = f * 0.9;
    ctx.translate(sh.x, sh.y);
    ctx.rotate(sh.rot);

    if (variant === 'pixel') {
      const sz = Math.max(2, Math.round(sh.size * 1.7));
      ctx.fillStyle = sh.color || accent;
      ctx.fillRect(-sz * 0.5, -sz * 0.5, sz, sz);
    } else if (variant === 'origami') {
      ctx.fillStyle = sh.color || (isLight ? '#FED7AA' : '#FDE68A');
      ctx.strokeStyle = isLight ? '#9A3412' : '#FB923C';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(0, -sh.size * 1.6);
      ctx.lineTo(sh.size * 1.3, sh.size);
      ctx.lineTo(-sh.size * 1.1, sh.size * 0.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (variant === 'poly3d') {
      ctx.fillStyle = sh.color || '#CBD5E1';
      ctx.strokeStyle = accent;
      ctx.lineWidth = 0.85;
      const r = sh.size * 1.3;
      ctx.beginPath();
      ctx.moveTo(0, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r); ctx.lineTo(-r, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (variant === 'hologram') {
      ctx.fillStyle = sh.color || accent;
      drawSparkStar(ctx, 0, 0, sh.size * 1.4, 0);
    } else {
      // M5 ink droplet
      ctx.fillStyle = isLight ? '#1E293B' : '#0B0E17';
      ctx.strokeStyle = sh.color || accent;
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc(0, 0, sh.size * 1.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // ============================================================================
  // 5. Five Distinct Craft Painters (ink / pixel / poly3d / hologram / origami)
  // ============================================================================
  function paintInk(ctx, st, env, rx, ry, scale) {
    const { time, mode, casting, target, isLight, reducedMotion } = env;
    const isDel = mode === 'del';
    const accent = isDel ? '#FB7185' : (isLight ? '#4F46E5' : '#818CF8');
    const rim = isDel ? '#FBBF24' : (isLight ? '#4F46E5' : '#BAE6FD');

    if ((casting || st.castPower > 0.08) && !st.rift.active) {
      drawCurvedBeam(ctx, rx + st.facing * 10, ry - 2, target.x, target.y, rim, accent, clamp(st.castPower, 0.25, 0.9) * (isLight ? 0.65 : 0.82), 10);
      ctx.save();
      ctx.fillStyle = rim;
      ctx.globalAlpha = 0.85 * st.castPower;
      drawSparkStar(ctx, target.x, target.y, 4.5, time * 4);
      ctx.restore();
    }

    // 8-segment flowing stardust Verlet tail (3 luminous strands!)
    if (st.tailChain && scale > 0.35) {
      const pts = st.tailChain.pts;
      for (let strand = -1; strand <= 1; strand++) {
        ctx.save();
        ctx.strokeStyle = strand === 0 ? rim : accent;
        ctx.lineWidth = strand === 0 ? 3.2 : 1.3;
        ctx.lineCap = 'round';
        ctx.globalAlpha = strand === 0 ? 0.78 : 0.42;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          const wave = reducedMotion ? 0 : Math.sin(time * 5 + i * 0.8 + strand * 1.4) * (i * 0.6);
          ctx.lineTo(pts[i].x, pts[i].y + wave);
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(st.tilt);
    ctx.scale(st.facing * scale * 1.25, scale * 1.25);

    ctx.fillStyle = isLight ? '#181C26' : '#07090F';
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1.65;
    ctx.shadowColor = rim;
    ctx.shadowBlur = isLight ? 4 : 9;

    // Sleek matte obsidian silhouette body
    ctx.beginPath();
    ctx.ellipse(-2, 2, 10.8, 6.2, -0.14, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Head + pointed Hollow Knight / Ori ears
    ctx.beginPath();
    ctx.arc(8.5, -3.5, 5.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(4.8, -7.8); ctx.lineTo(6.2, -14.5); ctx.lineTo(9.6, -8.8);
    ctx.moveTo(9.6, -8.8); ctx.lineTo(13, -14); ctx.lineTo(13.8, -6.5);
    ctx.fill();
    ctx.stroke();

    // Luminous moonlight eye
    ctx.shadowBlur = 5;
    ctx.fillStyle = isDel ? '#FDE047' : '#E0F2FE';
    ctx.beginPath();
    ctx.ellipse(10.8, -4, 1.7, mode === 'done' ? 0.6 : 1.25, -0.15, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function paintPixel(ctx, st, env, rx, ry, scale) {
    const { time, mode, casting, target, isLight, reducedMotion } = env;
    const isDel = mode === 'del';
    const accent = isDel ? '#FB7185' : (isLight ? '#16A34A' : '#4ADE80');

    // Subtle HD-2D volumetric radial aura behind crisp integer pixel blocks
    ctx.save();
    const vol = ctx.createRadialGradient(rx, ry, 2, rx, ry, 34 * scale);
    vol.addColorStop(0, isDel ? 'rgba(251,113,133,0.22)' : (isLight ? 'rgba(22,163,74,0.16)' : 'rgba(74,222,128,0.26)'));
    vol.addColorStop(0.6, isLight ? 'rgba(56,189,248,0.06)' : 'rgba(56,189,248,0.10)');
    vol.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = vol;
    ctx.beginPath();
    ctx.arc(rx, ry, 34 * scale, 0, Math.PI * 2);
    ctx.fill();

    // Ground contact shadow ellipse
    ctx.fillStyle = isLight ? 'rgba(15,23,42,0.14)' : 'rgba(0,0,0,0.40)';
    ctx.beginPath();
    ctx.ellipse(rx, ry + 18 * scale, 13 * scale, 3.4 * scale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Stepped 8-bit pixel projectile stream during casting
    if ((casting || st.castPower > 0.08) && !st.rift.active) {
      const steps = 6;
      const px = 3;
      ctx.save();
      ctx.fillStyle = accent;
      for (let i = 0; i < steps; i++) {
        const rawT = (i / steps + time * 2.5) % 1;
        const bt = isDel ? 1 - rawT : rawT;
        const bx = Math.round(lerp(rx, target.x, bt) / px) * px;
        const by = Math.round((lerp(ry, target.y, bt) - Math.sin(bt * Math.PI) * 10) / px) * px;
        ctx.globalAlpha = Math.sin(bt * Math.PI) * 0.9 * st.castPower;
        ctx.fillRect(bx - 1.5, by - 1.5, px, px);
      }
      ctx.globalAlpha = 0.85 * st.castPower;
      ctx.fillRect(Math.round(target.x) - 3, Math.round(target.y) - 3, 6, 6);
      ctx.restore();
    }

    const frameIdx = reducedMotion ? 0 : Math.floor(time * (casting ? 7.5 : 2.8)) % 2;
    const grid = PIXEL_FRAMES[frameIdx];
    const cell = 3;
    const cols = grid[0].length;
    const rows = grid.length;
    const ox = -(cols * cell) * 0.5;
    const oy = -(rows * cell) * 0.5;
    const palette = {
      1: isLight ? '#0F172A' : '#020617',
      2: isLight ? '#334155' : '#E2E8F0',
      3: isLight ? '#CBD5E1' : '#94A3B8',
      4: accent,
      5: isDel ? '#F59E0B' : '#38BDF8',
    };

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.translate(Math.round(rx), Math.round(ry));
    ctx.scale(st.facing * scale, scale);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const ch = grid[r][c];
        if (ch === '.') continue;
        ctx.fillStyle = palette[ch];
        ctx.fillRect(Math.round(ox + c * cell), Math.round(oy + r * cell), cell, cell);
      }
    }
    ctx.restore();
  }

  function paintPoly3D(ctx, st, env, rx, ry, scale) {
    const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
    const isDel = mode === 'del';
    const isThink = !casting && Boolean(activityPhase && activityPhase !== 'idle');
    const accent = isDel ? '#F97316' : (isLight ? '#B45309' : '#F59E0B');

    // Precision optical laser lock-on beam onto caret
    if ((casting || st.castPower > 0.08) && !st.rift.active) {
      drawCurvedBeam(ctx, rx, ry + 2, target.x, target.y, accent, isDel ? '#FB7185' : '#38BDF8', clamp(st.castPower, 0.25, 0.92), 6);
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.82 * st.castPower;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(target.x, target.y, 7.5 + Math.sin(time * 8) * 1.2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Dual plasma micro-thruster jets beneath 3D pod
    ctx.save();
    const jetH = (7 + (reducedMotion ? 0 : Math.sin(time * 22) * 3)) * scale;
    const jetGrad = ctx.createLinearGradient(rx, ry + 11 * scale, rx, ry + 11 * scale + jetH);
    jetGrad.addColorStop(0, isDel ? '#F97316' : '#38BDF8');
    jetGrad.addColorStop(1, 'rgba(56,189,248,0)');
    ctx.fillStyle = jetGrad;
    ctx.beginPath();
    ctx.moveTo(rx - 6.5 * scale, ry + 11 * scale);
    ctx.lineTo(rx - 4 * scale, ry + 11 * scale + jetH);
    ctx.lineTo(rx - 1.5 * scale, ry + 11 * scale);
    ctx.moveTo(rx + 1.5 * scale, ry + 11 * scale);
    ctx.lineTo(rx + 4 * scale, ry + 11 * scale + jetH);
    ctx.lineTo(rx + 6.5 * scale, ry + 11 * scale);
    ctx.fill();
    ctx.restore();

    const rotY = (reducedMotion ? 0.35 : time * (isThink ? 2.1 : casting ? 1.5 : 0.95)) + st.facing * 0.35 + clamp(st.vel.x * 0.0022, -0.5, 0.5);
    const rotX = (reducedMotion ? 0.12 : Math.sin(time * 1.4) * 0.22) + clamp(st.vel.y * 0.0018, -0.35, 0.35);
    const rotZ = st.tilt * 0.75;
    renderMesh3D(ctx, rx, ry, 25 * scale, rotX, rotY, rotZ, isLight, isDel);
  }

  function paintHologram(ctx, st, env, rx, ry, scale) {
    const { time, mode, casting, target, isLight, reducedMotion } = env;
    const isDel = mode === 'del';
    const accent = isDel ? '#FB7185' : (isLight ? '#0891B2' : '#22D3EE');

    // Prismatic chromatic dispersion beam + data stream during casting
    if ((casting || st.castPower > 0.08) && !st.rift.active) {
      const power = clamp(st.castPower, 0.25, 1);
      drawCurvedBeam(ctx, rx - 2, ry, target.x, target.y, '#22D3EE', '#A78BFA', power * 0.72, 12);
      drawCurvedBeam(ctx, rx + 2, ry, target.x, target.y, '#F472B6', '#22D3EE', power * 0.48, 7);
      const mx = (rx + target.x) * 0.5;
      const my = Math.min(ry, target.y) - 10;
      ctx.save();
      ctx.font = '700 8.5px ui-monospace, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < 3; i++) {
        const bt = (time * 2.6 + i * 0.33) % 1;
        const pt = evalQuad(rx, ry, mx, my, target.x, target.y, isDel ? 1 - bt : bt);
        ctx.fillStyle = i % 2 === 0 ? '#22D3EE' : '#F472B6';
        ctx.globalAlpha = Math.sin(bt * Math.PI) * 0.9 * power;
        ctx.fillText(i % 2 === 0 ? '01' : '10', pt.x, pt.y);
      }
      ctx.restore();
    }

    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(st.tilt * 0.5);
    ctx.scale(scale * 1.25, scale * 1.25);

    // 3-ring RGB chromatic dispersion
    const rings = [
      { col: '#22D3EE', dx: -1.5, rot: reducedMotion ? 0.3 : time * 1.15, rx: 17, ry: 6.8 },
      { col: '#A78BFA', dx: 0, rot: reducedMotion ? -0.4 : -time * 1.55, rx: 14, ry: 12.5 },
      { col: '#F472B6', dx: 1.5, rot: reducedMotion ? 0.8 : time * 2.05 + 0.8, rx: 11, ry: 4.8 },
    ];
    for (const rg of rings) {
      ctx.save();
      ctx.translate(rg.dx, 0);
      ctx.rotate(rg.rot);
      ctx.strokeStyle = rg.col;
      ctx.globalAlpha = isLight ? 0.68 : 0.78;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.ellipse(0, 0, rg.rx, rg.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Translucent holographic diamond-cat prism with clipped horizontal scanlines
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, -14);
    ctx.lineTo(10.5, -2);
    ctx.lineTo(0, 12.5);
    ctx.lineTo(-10.5, -2);
    ctx.closePath();
    const bodyGrad = ctx.createLinearGradient(0, -14, 0, 12.5);
    bodyGrad.addColorStop(0, isLight ? 'rgba(8,145,178,0.32)' : 'rgba(34,211,238,0.40)');
    bodyGrad.addColorStop(1, isLight ? 'rgba(124,58,237,0.20)' : 'rgba(167,139,250,0.26)');
    ctx.fillStyle = bodyGrad;
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.clip();
    ctx.strokeStyle = isLight ? 'rgba(8,145,178,0.48)' : 'rgba(224,242,254,0.56)';
    ctx.lineWidth = 0.9;
    const scanOffset = reducedMotion ? 0 : (time * 18) % 3.2;
    for (let y = -15 + scanOffset; y <= 15; y += 3.2) {
      ctx.beginPath();
      ctx.moveTo(-13, y);
      ctx.lineTo(13, y);
      ctx.stroke();
    }
    ctx.restore();

    ctx.fillStyle = '#FFFFFF';
    drawSparkStar(ctx, 0, -1, 4.6, reducedMotion ? 0 : time * 2.4);
    ctx.restore();
  }

  function paintOrigami(ctx, st, env, rx, ry, scale) {
    const { time, mode, casting, target, isLight, reducedMotion } = env;
    const isDel = mode === 'del';
    const accent = isDel ? '#E11D48' : (isLight ? '#C2410C' : '#FB923C');

    // Genuine 12fps quantized stop-motion clock!
    const qt = reducedMotion ? 0 : Math.floor(time * 12) / 12;
    const qx = st.quantPos ? st.quantPos.x : rx;
    const qy = (st.quantPos ? st.quantPos.y : ry) + Math.sin(qt * 5.2) * 2.0;
    const gearAng = qt * (casting ? 4.8 : 1.6);
    const wingBeat = Math.sin(qt * 8.5) * 2.5;

    // Stitched craft thread beam onto active caret
    if ((casting || st.castPower > 0.08) && !st.rift.active) {
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.78 * st.castPower;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(qx + st.facing * 10, qy);
      ctx.quadraticCurveTo((qx + target.x) * 0.5, Math.min(qy, target.y) - 14, target.x, target.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#FDE68A';
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(target.x, target.y - 5);
      ctx.lineTo(target.x + 4.5, target.y + 3);
      ctx.lineTo(target.x - 4.5, target.y + 3);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.translate(qx, qy);
    ctx.rotate(Math.round(st.tilt * 8) / 8);
    ctx.scale(st.facing * scale * 1.24, scale * 1.24);

    // Ticking 16-tooth brass clockwork gear behind paper fold
    ctx.save();
    ctx.translate(-8.5, -2);
    ctx.rotate(gearAng);
    ctx.fillStyle = '#D97706';
    ctx.strokeStyle = '#78350F';
    ctx.lineWidth = 0.9;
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
    ctx.fillStyle = '#FEF3C7';
    ctx.beginPath();
    ctx.arc(0, 0, 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Multi-faceted warm origami paper planes + sharp creases
    const paperLight = isLight ? '#FFF7ED' : '#FFEDD5';
    const paperMid = isLight ? '#FED7AA' : '#FDBA74';
    const paperDark = isDel ? '#FB7185' : (isLight ? '#FB923C' : '#EA580C');
    const crease = isLight ? '#7C2D12' : '#431407';

    ctx.strokeStyle = crease;
    ctx.lineWidth = 1.05;
    ctx.lineJoin = 'round';

    // Back folded wing
    ctx.fillStyle = paperDark;
    ctx.beginPath();
    ctx.moveTo(-4, 2); ctx.lineTo(-14.5, -7 + wingBeat); ctx.lineTo(-2, -4);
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
    ctx.fillStyle = '#1C1917';
    ctx.beginPath();
    ctx.arc(8.5, -2.5, 1.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ============================================================================
  // REGISTER CLASS 5: stylized-craft (5 Living Objects)
  // ============================================================================
  reg.register({
    id: 'stylized-craft',
    defaultVariant: 'ink',
    category: 'art-class',
    name: '风格化工艺材质 · Stylized Craft',
    shortName: '工艺材质',
    tagline: '水墨浮雕 / 8-bit 像素 / 真 3D / 全息 / 折纸定格',
    accent: '#818CF8',
    accentLight: '#4F46E5',
    icon: '◈',
    variants: VARIANTS,

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 42, dy: -10, flipDy: -24, padX: 36, padY: 32 });
    },

    createState(spawnPos, _vp, variantId = 'ink') {
      const v = VARIANT_SET.has(variantId) ? variantId : 'ink';
      const px = spawnPos?.x ?? 180;
      const py = spawnPos?.y ?? 200;
      return {
        variant: v,
        pos: { x: px, y: py },
        quantPos: { x: px, y: py },
        quantTick: -1,
        headScreenPos: { x: px, y: py - 28 },
        vel: { x: 0, y: 0 },
        facing: 1,
        tilt: 0,
        castPower: 0,
        tailChain: createVerletChain(px, py, 8, 5.2),
        rift: { active: false, p: 1, fromX: px, fromY: py, toX: px, toY: py, cooldown: 0 },
        shards: [],
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      const vDef = VARIANTS.find((x) => x.id === st.variant) || VARIANTS[0];
      const accent = vDef.accent;
      const delCol = '#FB7185';

      if (type === 'seek' && t) {
        const d = payload.travelDist || 0;
        if (st.rift.cooldown <= 0 && d >= 165) {
          st.rift = {
            active: true,
            p: 0.01,
            fromX: st.pos.x,
            fromY: st.pos.y,
            toX: t.x + 42,
            toY: t.y - 10,
            cooldown: 0,
          };
          fx.emitRing(st.pos.x, st.pos.y, accent, 16);
        }
      } else if (type === 'char' && t && payload.ch && payload.ch !== ' ' && payload.index % 2 === 0) {
        const isDel = payload.mode === 'del';
        if (!fx.reducedMotion && st.shards.length < 24) {
          st.shards.push({
            x: t.x + (Math.random() - 0.5) * 8,
            y: t.y + (Math.random() - 0.5) * 8,
            vx: (Math.random() - 0.5) * 44,
            vy: -16 - Math.random() * 24,
            size: 2.0 + Math.random() * 1.8,
            rot: Math.random() * Math.PI * 2,
            vrot: (Math.random() - 0.5) * 5.5,
            life: 0,
            maxLife: 0.42 + Math.random() * 0.18,
            color: isDel ? delCol : accent,
          });
        }
      } else if (type === 'insert' && t) {
        fx.emitWave(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 250), accent);
        fx.emitBurst(t.rowLeft + 18, t.rowY, 6, [accent, '#FFFFFF', '#FDE68A'], { speed: 0.78 });
      } else if (type === 'collapse' && t) {
        fx.emitWave(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 190), delCol);
      } else if (type === 'lineComplete' && t) {
        fx.emitRing(t.x, t.y, accent, 14);
      } else if (type === 'done') {
        fx.emitBurst(st.pos.x, st.pos.y, 7, [accent, '#FDE68A', '#7DD3FC'], { speed: 0.75 });
      }
    },

    step(st, env) {
      const { dt, time, anchor, target, casting, reducedMotion } = env;
      if (env.variant && VARIANT_SET.has(env.variant)) st.variant = env.variant;
      st.rift.cooldown = Math.max(0, st.rift.cooldown - dt);
      st.castPower = lerp(st.castPower, casting ? 1 : 0, clamp(dt * 11, 0, 1));

      if (st.rift.active) {
        st.rift.toX = anchor.x;
        st.rift.toY = anchor.y;
        st.rift.p = clamp(st.rift.p + dt / 0.44, 0, 1);
        const p = st.rift.p;
        const prevHalf = p < 0.48;
        st.pos.x = prevHalf ? st.rift.fromX : st.rift.toX;
        st.pos.y = prevHalf ? st.rift.fromY : st.rift.toY;
        st.vel.x = 0;
        st.vel.y = 0;
        st.tilt = prevHalf ? (p / 0.48) * 1.4 : 0;
        st.facing = target.x >= st.pos.x ? 1 : -1;
        if (!prevHalf && st.tailChain) snapVerletChain(st.tailChain, st.pos.x, st.pos.y);
        if (p >= 1) {
          st.rift.active = false;
          st.rift.cooldown = 0.55;
        }
      } else {
        const k = casting ? 300 : 215;
        const d = casting ? 28 : 23;
        st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * dt;
        st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * dt;
        st.pos.x += st.vel.x * dt;
        st.pos.y += st.vel.y * dt;
        st.facing = Math.abs(st.vel.x) > 16 ? (st.vel.x >= 0 ? 1 : -1) : (target.x >= st.pos.x ? 1 : -1);
        st.tilt = lerp(st.tilt, clamp(st.vel.x * 0.00055, -0.24, 0.24), clamp(dt * 10, 0, 1));
      }

      // 12fps quantized position snapshot for authentic M8 Origami stop-motion!
      const qTick = Math.floor(time * 12);
      if (qTick !== st.quantTick || reducedMotion) {
        st.quantTick = qTick;
        st.quantPos = { x: st.pos.x, y: st.pos.y };
      }

      // Step 8-segment flowing stardust Verlet tail for M5 Ink Silhouette
      if (st.variant === 'ink' && st.tailChain) {
        stepVerletChain(
          st.tailChain,
          st.pos.x - st.facing * 11,
          st.pos.y + 3,
          -st.facing * 52 - st.vel.x * 0.38,
          -16 + Math.sin(time * 4) * 24,
          dt
        );
      }

      st.headScreenPos = { x: st.pos.x, y: st.pos.y - 28 };

      for (let i = st.shards.length - 1; i >= 0; i--) {
        const sh = st.shards[i];
        sh.life += dt;
        if (sh.life >= sh.maxLife) { st.shards.splice(i, 1); continue; }
        sh.vx *= Math.pow(0.92, dt * 60);
        sh.vy = sh.vy * Math.pow(0.92, dt * 60) + 22 * dt;
        sh.x += sh.vx * dt;
        sh.y += sh.vy * dt;
        sh.rot += sh.vrot * dt;
      }
    },

    render(ctx, st, env) {
      const { time, isLight, reducedMotion } = env;
      const v = env.variant || st.variant || 'ink';
      const vDef = VARIANTS.find((x) => x.id === v) || VARIANTS[0];
      const accent = isLight ? vDef.accentLight : vDef.accent;
      const bob = reducedMotion || v === 'origami' ? 0 : Math.sin(time * 3.6) * 2.8;
      const rx = st.pos.x;
      const ry = st.pos.y + bob;

      // 1. Material-authentic portal rift on long jumps
      if (st.rift.active && st.rift.p < 1) {
        const p = st.rift.p;
        drawCraftPortal(ctx, st.rift.fromX, st.rift.fromY, clamp((1 - p) * 1.4, 0, 1), v, accent, isLight);
        drawCraftPortal(ctx, st.rift.toX, st.rift.toY, clamp(p * 1.4, 0, 1), v, accent, isLight);
      }

      // 2. Rift scale envelope
      let scale = 1;
      if (st.rift.active) {
        const p = st.rift.p;
        scale = p < 0.48 ? Math.max(0.06, 1 - p / 0.48) : clamp((p - 0.48) / 0.52, 0.06, 1);
      }

      // 3. Dispatch to active craft painter
      if (v === 'pixel') paintPixel(ctx, st, env, rx, ry, scale);
      else if (v === 'poly3d') paintPoly3D(ctx, st, env, rx, ry, scale);
      else if (v === 'hologram') paintHologram(ctx, st, env, rx, ry, scale);
      else if (v === 'origami') paintOrigami(ctx, st, env, rx, ry, scale);
      else paintInk(ctx, st, env, rx, ry, scale);

      // 4. Material-authentic local shard particles
      for (const sh of st.shards) {
        drawLocalShard(ctx, sh, v, accent, isLight);
      }
    },
  });
})();
