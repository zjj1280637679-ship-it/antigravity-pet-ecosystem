(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).DesktopPetRoster;
  if (!reg) return;
  const { clamp, lerp, dist, wrapAngle, localToWorld, defaultPolitePerch } = reg.math;

  // 3. 代码蜘蛛 · 节肢虫群 (Arthropod Swarm — 5 Selectable 2nd-Level Forms!)
  //   - prism     (default): 3D Volumetric Holographic Wireframe Spider + Ground Wireframe Shadow
  //   - carbon:              Matte Obsidian Carbon-Titanium Micro-Mecha Spider + Copper Micro-Pistons
  //   - centipede:           10-Segment Argonaut Distance-Constrained Cyber Centipede + 16-Leg Metachronal Wave
  //   - walknet:             Holk Cruse Walknet Decentralized 6-Leg Cyber Beetle (Adaptive Wave/Tripod Gait)
  //   - limbo:               Limbo-Inspired Atmospheric Ink Harvestman + Hydraulic Curved Arch Legs

  const VARIANTS = [
    {
      id: 'prism',
      name: '3D 全息棱镜蛛',
      shortName: '代码蛛',
      tagline: '3D 体积线框 · 垂直高拱 IK + 地面投影',
      accent: '#00e5ff',
      accentLight: '#0284c7',
      icon: '✳',
    },
    {
      id: 'carbon',
      name: '碳纤微机械蛛',
      shortName: '碳纤蛛',
      tagline: '哑光碳纤钛甲 · 铜质微活塞 + 战术环',
      accent: '#f59e0b',
      accentLight: '#d97706',
      icon: '⚙',
    },
    {
      id: 'centipede',
      name: '异时波霓虹蜈蚣',
      shortName: '霓虹蜈蚣',
      tagline: 'Argonaut 距离约束脊椎 · 16 足异时波',
      accent: '#a855f7',
      accentLight: '#7c3aed',
      icon: '〰',
    },
    {
      id: 'walknet',
      name: 'Walknet 六足甲虫',
      shortName: '六足甲虫',
      tagline: 'Cruse Walknet 去中心化六足 · 自适应步态',
      accent: '#34d399',
      accentLight: '#059669',
      icon: '⬡',
    },
    {
      id: 'limbo',
      name: 'Limbo 剪影盲蛛',
      shortName: '长腿盲蛛',
      tagline: '液压长弓弧腿 · 高悬空弹簧逆光剪影',
      accent: '#e2e8f0',
      accentLight: '#334155',
      icon: '◉',
    },
  ];

  // 2.5D Oblique Camera & Directional Shadow Constants
  const CAM_ELEV_Y = 0.72;
  const CAM_PERSP_X = 0.08;
  const SUN_X = 0.34;
  const SUN_Y = 0.42;
  const BASE_BODY_Z = 20.5;

  function project3D(x, y, z) {
    return { x: x + z * CAM_PERSP_X, y: y - z * CAM_ELEV_Y, z };
  }

  function projectShadow(x, y, z) {
    return { x: x + z * SUN_X, y: y + z * SUN_Y };
  }

  // Authentic biological spider leg proportions: Pair I & IV clearly longer than Pair II & III
  const LEG_CFGS = [
    { id: 0, group: 0, stagger: 0.00, side: -1, mount: { x: 8.8, y: -5.0, z: 1.0 }, rest: { x:  45, y: -32 }, coxa: 5.5, femur: 35, tibia: 45 },
    { id: 1, group: 1, stagger: 0.00, side:  1, mount: { x: 8.8, y:  5.0, z: 1.0 }, rest: { x:  45, y:  32 }, coxa: 5.5, femur: 35, tibia: 45 },
    { id: 2, group: 1, stagger: 0.03, side: -1, mount: { x: 4.0, y: -6.2, z: 1.2 }, rest: { x:  17, y: -46 }, coxa: 5.5, femur: 30, tibia: 39 },
    { id: 3, group: 0, stagger: 0.03, side:  1, mount: { x: 4.0, y:  6.2, z: 1.2 }, rest: { x:  17, y:  46 }, coxa: 5.5, femur: 30, tibia: 39 },
    { id: 4, group: 0, stagger: 0.05, side: -1, mount: { x: -0.8, y: -6.0, z: 1.0 }, rest: { x: -16, y: -44 }, coxa: 5.5, femur: 30, tibia: 38 },
    { id: 5, group: 1, stagger: 0.05, side:  1, mount: { x: -0.8, y:  6.0, z: 1.0 }, rest: { x: -16, y:  44 }, coxa: 5.5, femur: 30, tibia: 38 },
    { id: 6, group: 1, stagger: 0.07, side: -1, mount: { x: -5.4, y: -4.8, z: 0.8 }, rest: { x: -43, y: -34 }, coxa: 5.5, femur: 36, tibia: 47 },
    { id: 7, group: 0, stagger: 0.07, side:  1, mount: { x: -5.4, y:  4.8, z: 0.8 }, rest: { x: -43, y:  34 }, coxa: 5.5, femur: 36, tibia: 47 },
  ];

  // Holk Cruse Walknet 6-Leg Beetle Config (sidecar-proportioned)
  const HEX_CFGS = [
    { id: 0, side: -1, post: 2, contra: 1, mount: [  9.5, -6.8, 1.2], rest: [ 30, -28], femur: 26, tibia: 33 },
    { id: 1, side:  1, post: 3, contra: 0, mount: [  9.5,  6.8, 1.2], rest: [ 30,  28], femur: 26, tibia: 33 },
    { id: 2, side: -1, post: 4, contra: 3, mount: [  0.0, -8.2, 1.2], rest: [  1, -37], femur: 27, tibia: 35 },
    { id: 3, side:  1, post: 5, contra: 2, mount: [  0.0,  8.2, 1.2], rest: [  1,  37], femur: 27, tibia: 35 },
    { id: 4, side: -1, post: -1, contra: 5, mount: [ -9.5, -7.2, 1.0], rest: [-34, -32], femur: 32, tibia: 42 },
    { id: 5, side:  1, post: -1, contra: 4, mount: [ -9.5,  7.2, 1.0], rest: [-34,  32], femur: 32, tibia: 42 },
  ];

  // Limbo Atmospheric Harvestman 8 Long Hydraulic Bow Legs (sidecar-proportioned)
  const LIMBO_CFGS = [
    { id: 0, group: 0, side: -1, angle: -0.58, dist: 64, femur: 42, tibia: 55 },
    { id: 1, group: 1, side:  1, angle:  0.58, dist: 64, femur: 42, tibia: 55 },
    { id: 2, group: 1, side: -1, angle: -1.24, dist: 72, femur: 47, tibia: 62 },
    { id: 3, group: 0, side:  1, angle:  1.24, dist: 72, femur: 47, tibia: 62 },
    { id: 4, group: 0, side: -1, angle: -1.94, dist: 66, femur: 43, tibia: 56 },
    { id: 5, group: 1, side:  1, angle:  1.94, dist: 66, femur: 43, tibia: 56 },
    { id: 6, group: 1, side: -1, angle: -2.56, dist: 60, femur: 40, tibia: 52 },
    { id: 7, group: 0, side:  1, angle:  2.56, dist: 60, femur: 40, tibia: 52 },
  ];

  const PALETTE_DARK = {
    cyan:       '#00e5ff',
    magenta:    '#ff2ea6',
    violet:     '#a855f7',
    mint:       '#34d399',
    amber:      '#fb923c',
    blue:       '#38bdf8',
    rose:       '#fb7185',
    shadowWire: 'rgba(0, 210, 245, 0.24)',
    shadowFill: 'rgba(3, 8, 18, 0.36)',
    shadowFoot: 'rgba(0, 210, 245, 0.36)',
    glassBase:  [14, 24, 46],
    nodeFill:   '#09101d',
  };

  const PALETTE_LIGHT = {
    cyan:       '#0284c7',
    magenta:    '#db2777',
    violet:     '#7c3aed',
    mint:       '#059669',
    amber:      '#ea580c',
    blue:       '#2563eb',
    rose:       '#e11d48',
    shadowWire: 'rgba(15, 23, 42, 0.20)',
    shadowFill: 'rgba(15, 23, 42, 0.12)',
    shadowFoot: 'rgba(2, 132, 199, 0.28)',
    glassBase:  [235, 244, 255],
    nodeFill:   '#ffffff',
  };

  function getPalette(isLight) {
    return isLight ? PALETTE_LIGHT : PALETTE_DARK;
  }

  function defaultLegColor(legId, pal) {
    const cycle = [pal.cyan, pal.magenta, pal.violet, pal.mint, pal.blue, pal.magenta, pal.mint, pal.cyan];
    return cycle[legId % cycle.length];
  }

  function tokenColorForKind(kind, pal) {
    if (kind === 'KW') return pal.violet;
    if (kind === 'STR') return pal.mint;
    if (kind === 'NUM') return pal.magenta;
    if (kind === 'TYPE') return pal.cyan;
    if (kind === 'CMD') return pal.amber;
    if (kind === 'ERR') return pal.rose;
    return pal.blue;
  }

  function worldToLocal(pos, angle, pt) {
    const dx = pt.x - pos.x;
    const dy = pt.y - pos.y;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return { x: dx * c + dy * s, y: -dx * s + dy * c };
  }

  function transformLocal3D(local, pivot, yaw, pitch, roll, scale = 1) {
    const lx = local[0] * scale;
    const ly = local[1] * scale;
    const lz = local[2] * scale;
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const y1 = ly * cr - lz * sr;
    const z1 = ly * sr + lz * cr;
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const x2 = lx * cp + z1 * sp;
    const z2 = -lx * sp + z1 * cp;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    return {
      x: pivot.x + x2 * cy - y1 * sy,
      y: pivot.y + x2 * sy + y1 * cy,
      z: Math.max(0.5, pivot.z + z2),
    };
  }

  function solveVerticalArachnidIK(hip3D, foot3D, coxaLen, L1, L2) {
    const dx = foot3D.x - hip3D.x;
    const dy = foot3D.y - hip3D.y;
    const horizDist = Math.hypot(dx, dy);
    const ux = horizDist > 1e-4 ? dx / horizDist : 1;
    const uy = horizDist > 1e-4 ? dy / horizDist : 0;

    const coxaStep = Math.min(coxaLen, horizDist * 0.25);
    const coxaEnd = { x: hip3D.x + ux * coxaStep, y: hip3D.y + uy * coxaStep, z: hip3D.z + 1.4 };
    const rRaw = Math.max(2, horizDist - coxaStep);
    const dz = foot3D.z - coxaEnd.z;
    const rawD = Math.hypot(rRaw, dz);
    const d = clamp(rawD, Math.abs(L1 - L2) + 3.0, (L1 + L2) * 0.985);

    const baseAng = Math.atan2(dz, rRaw);
    const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
    const femurElev = baseAng + Math.acos(cosA);

    const kneeR = Math.cos(femurElev) * L1;
    const kneeZ = coxaEnd.z + Math.sin(femurElev) * L1;
    const footR = Math.cos(baseAng) * d;
    const footZ = Math.max(0, coxaEnd.z + Math.sin(baseAng) * d);

    return {
      hip3D,
      coxaEnd,
      knee3D: { x: coxaEnd.x + ux * kneeR, y: coxaEnd.y + uy * kneeR, z: Math.max(coxaEnd.z + 4, kneeZ) },
      foot3D: { x: coxaEnd.x + ux * footR, y: coxaEnd.y + uy * footR, z: footZ },
    };
  }

  function drawTaperedQuad(ctx, a, b, w0, w1, fillStyle, strokeStyle, strokeW = 1, alpha = 1) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.8) return;
    const nx = -dy / len, ny = dx / len;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.moveTo(a.x + nx * w0, a.y + ny * w0);
    ctx.lineTo(b.x + nx * w1, b.y + ny * w1);
    ctx.lineTo(b.x - nx * w1, b.y - ny * w1);
    ctx.lineTo(a.x - nx * w0, a.y - ny * w0);
    ctx.closePath();
    if (fillStyle) { ctx.fillStyle = fillStyle; ctx.fill(); }
    if (strokeStyle && strokeW > 0) { ctx.strokeStyle = strokeStyle; ctx.lineWidth = strokeW; ctx.stroke(); }
    ctx.restore();
  }

  // ---------- Closed 3D Polyhedron Meshes (Shared by Prism & Carbon Spider Forms) ----------
  const THORAX_VERTS = [
    [14.8,  0.0,  0.2], [ 9.4, -5.6,  3.0], [ 9.4,  5.6,  3.0],
    [ 2.6, -7.2,  1.2], [ 2.6,  7.2,  1.2], [ 6.4,  0.0,  6.8],
    [-4.2,  0.0,  1.6], [ 5.8,  0.0, -4.6],
  ];
  const THORAX_FACES = [
    [0, 5, 1, 0], [0, 2, 5, 1], [1, 5, 3, 0], [5, 2, 4, 1], [3, 5, 6, 2], [5, 4, 6, 2],
    [0, 1, 7, 0], [0, 7, 2, 1], [1, 3, 7, 2], [2, 7, 4, 2], [3, 6, 7, 3], [4, 7, 6, 3],
  ];
  const ABDOMEN_VERTS = [
    [  0.0,   0.0,  0.4], [ -6.2,  -7.8,  4.4], [ -6.2,   7.8,  4.4],
    [-14.6, -12.2,  3.6], [-14.6,  12.2,  3.6], [-23.4,  -7.2,  2.4],
    [-23.4,   7.2,  2.4], [-29.0,   0.0,  1.2], [-10.4,   0.0, 11.2],
    [-19.2,   0.0,  9.4], [-14.4,   0.0, -4.8],
  ];
  const ABDOMEN_FACES = [
    [0, 8, 1, 0], [0, 2, 8, 1], [1, 8, 3, 0], [8, 2, 4, 1],
    [3, 8, 9, 2], [8, 4, 9, 2], [3, 9, 5, 2], [9, 4, 6, 2], [5, 9, 7, 1], [9, 6, 7, 0],
    [0, 1, 10, 0], [0, 10, 2, 1], [1, 3, 10, 0], [2, 10, 4, 1],
    [3, 5, 10, 2], [4, 10, 6, 2], [5, 7, 10, 1], [6, 10, 7, 0],
  ];
  const CORE_VERTS = [
    [-10.2, 0.0, 3.4], [-18.6, 0.0, 3.4],
    [-14.4, -4.0, 3.4], [-14.4, 4.0, 3.4],
    [-14.4, 0.0, 7.4], [-14.4, 0.0, -0.4],
  ];
  const CORE_EDGES = [
    [0, 2], [0, 3], [0, 4], [0, 5], [1, 2], [1, 3], [1, 4], [1, 5],
    [2, 4], [4, 3], [3, 5], [5, 2],
  ];

  function extractUniqueEdges(faces) {
    const map = new Map();
    for (let i = 0; i < faces.length; i++) {
      const [a, b, c, slot] = faces[i];
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const key = u < v ? `${u}-${v}` : `${v}-${u}`;
        if (!map.has(key)) map.set(key, [u, v, slot]);
      }
    }
    return [...map.values()];
  }
  const THORAX_EDGES = extractUniqueEdges(THORAX_FACES);
  const ABDOMEN_EDGES = extractUniqueEdges(ABDOMEN_FACES);

  // ---------- Live Read-Only DOM Token Scanner ----------
  function classifySpan(el) {
    const cls = el.className || '';
    if (typeof cls !== 'string') return 'SYM';
    if (cls.includes('tok-kw')) return 'KW';
    if (cls.includes('tok-string') || cls.includes('term-ok') || cls.includes('md-check-done')) return 'STR';
    if (cls.includes('tok-number') || cls.includes('tok-color')) return 'NUM';
    if (cls.includes('tok-type') || cls.includes('tok-tag') || cls.includes('card-key') || cls.includes('inline-code')) return 'TYPE';
    if (cls.includes('term-cmd') || cls.includes('tok-attr') || cls.includes('tok-prop')) return 'CMD';
    if (cls.includes('term-err') || cls.includes('md-badge-err')) return 'ERR';
    return 'SYM';
  }

  function scanVisibleTokens(vpEl, vpW, vpH, pal, fallbackTarget) {
    const tokens = [];
    if (vpEl && typeof vpEl.querySelectorAll === 'function') {
      const vr = vpEl.getBoundingClientRect();
      if (vr.width > 20 && vr.height > 20) {
        const rows = vpEl.querySelectorAll('.slot-row:not(.is-filler):not(.is-media-frame)');
        const range = typeof document !== 'undefined' && document.createRange ? document.createRange() : null;
        const MAX_TOKENS = 48;
        const wordRe = /[A-Za-z_$][A-Za-z0-9_$.-]{2,22}|\b\d+(?:\.\d+)?\b/g;

        for (let r = 0; r < rows.length && tokens.length < MAX_TOKENS; r++) {
          const row = rows[r];
          const rr = row.getBoundingClientRect();
          if (rr.height < 8 || rr.bottom < vr.top + 8 || rr.top > vr.bottom - 8) continue;
          const inner = row.querySelector('.slot-inner');
          if (!inner) continue;

          const hasCaret = Boolean(inner.querySelector('.typing-caret'));
          const tf = inner.style && inner.style.transform ? inner.style.transform : '';
          const isPanned = Boolean(tf && tf !== 'translateX(0px)' && tf !== 'none');
          const rowStable = !hasCaret && !isPanned;

          const spans = inner.children;
          for (let s = 0; s < spans.length && tokens.length < MAX_TOKENS; s++) {
            const sp = spans[s];
            const cls = typeof sp.className === 'string' ? sp.className : '';
            if (cls.includes('typing-caret') || cls.includes('dedent-guide') || cls.includes('tok-comment')) continue;
            const txt = (sp.textContent || '').trim();
            if (txt.length < 2 || txt.length > 28) continue;
            const sr = sp.getBoundingClientRect();
            const x = sr.left - vr.left, y = sr.top - vr.top, w = sr.width, h = sr.height;
            if (w < 10 || h < 8 || w > vpW * 0.62 || x < 36 || x + w > vpW - 8) continue;
            if (x + w > vpW - 216 && y < 44) continue;
            const kind = classifySpan(sp);
            tokens.push({
              x, y, w, h, cx: x + w * 0.5, cy: y + h * 0.5,
              text: txt, kind, stable: rowStable, color: tokenColorForKind(kind, pal),
              key: `${Math.round(x / 8)}:${Math.round(y / 8)}:${txt.slice(0, 12)}`,
            });
          }

          if (range && tokens.length < MAX_TOKENS) {
            let rowPlainCount = 0;
            for (let n = 0; n < inner.childNodes.length && rowPlainCount < 3 && tokens.length < MAX_TOKENS; n++) {
              const node = inner.childNodes[n];
              if (node.nodeType !== 3) continue;
              const raw = node.nodeValue || '';
              if (raw.length < 3) continue;
              wordRe.lastIndex = 0;
              let m;
              while ((m = wordRe.exec(raw)) !== null && rowPlainCount < 3 && tokens.length < MAX_TOKENS) {
                const word = m[0];
                try {
                  range.setStart(node, m.index);
                  range.setEnd(node, m.index + word.length);
                  const wr = range.getBoundingClientRect();
                  const x = wr.left - vr.left, y = wr.top - vr.top, w = wr.width, h = wr.height;
                  if (w >= 14 && h >= 8 && w <= vpW * 0.52 && x >= 36 && x + w <= vpW - 8 && !(x + w > vpW - 216 && y < 44)) {
                    const kind = /^\d/.test(word) ? 'NUM' : 'SYM';
                    tokens.push({
                      x, y, w, h, cx: x + w * 0.5, cy: y + h * 0.5,
                      text: word, kind, stable: rowStable, color: tokenColorForKind(kind, pal),
                      key: `${Math.round(x / 8)}:${Math.round(y / 8)}:${word.slice(0, 12)}`,
                    });
                    rowPlainCount++;
                  }
                } catch {}
              }
            }
          }
        }
      }
    }

    if (tokens.length === 0 && fallbackTarget) {
      const baseLeft = clamp(fallbackTarget.rowLeft || 64, 52, vpW - 140);
      const baseY = clamp(fallbackTarget.rowY || vpH * 0.45, 56, vpH - 56);
      const rawWords = String(fallbackTarget.text || 'crawl(graph) index("tokens") link(0x2F)')
        .match(/[A-Za-z_][A-Za-z0-9_]*|"[^"]+"|\d+/g) || ['crawl', 'index', 'node', '0x2F'];
      const kinds = ['TYPE', 'STR', 'NUM', 'KW', 'SYM', 'CMD'];
      for (let rowOff = -1; rowOff <= 1; rowOff++) {
        let curX = baseLeft + (rowOff === 0 ? 0 : 18);
        const ry = clamp(baseY + rowOff * 32 - 8, 48, vpH - 28);
        for (let i = 0; i < Math.min(4, rawWords.length); i++) {
          const wText = rawWords[(i + Math.abs(rowOff)) % rawWords.length];
          const tw = clamp(wText.length * 7.6 + 6, 24, 96);
          if (curX + tw > vpW - 24) break;
          const kind = wText.startsWith('"') ? 'STR' : /^\d/.test(wText) ? 'NUM' : kinds[(i + rowOff + 3) % kinds.length];
          tokens.push({
            x: curX, y: ry, w: tw, h: 17, cx: curX + tw * 0.5, cy: ry + 8.5,
            text: wText, kind, stable: true, color: tokenColorForKind(kind, pal),
            key: `syn:${rowOff}:${i}:${wText}`,
          });
          curX += tw + 16;
        }
      }
    }
    return tokens;
  }

  function pickTokenAnchorPoint(tok, bodyPos, angle, side) {
    const candidates = [
      { x: tok.x, y: tok.y }, { x: tok.x + tok.w, y: tok.y },
      { x: tok.x, y: tok.y + tok.h }, { x: tok.x + tok.w, y: tok.y + tok.h },
      { x: tok.cx, y: tok.y }, { x: tok.cx, y: tok.y + tok.h },
    ];
    let best = null, bestD = Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const loc = worldToLocal(bodyPos, angle, candidates[i]);
      if (loc.y * side < 14) continue;
      const dd = dist(bodyPos, candidates[i]);
      if (dd < bestD) { bestD = dd; best = candidates[i]; }
    }
    return best;
  }

  function createSilkRope(startPos, startZ, count = 8) {
    const nodes = [];
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      nodes.push({
        x: startPos.x, y: startPos.y - i * 6, z: lerp(0, startZ, t),
        ox: startPos.x, oy: startPos.y - i * 6, oz: lerp(0, startZ, t),
      });
    }
    return nodes;
  }

  function stepSilkRope(nodes, anchor3D, tail3D, dt, time) {
    if (!nodes || nodes.length < 2) return;
    const n = nodes.length;
    const totalD = Math.hypot(tail3D.x - anchor3D.x, tail3D.y - anchor3D.y, tail3D.z - anchor3D.z);
    const segLen = clamp(totalD / (n - 1), 3, 28);
    const gravZ = -22 * dt * dt;
    const wind = Math.sin(time * 2.3) * 4.5 * dt * dt;
    for (let i = 1; i < n - 1; i++) {
      const p = nodes[i];
      const vx = (p.x - p.ox) * 0.91, vy = (p.y - p.oy) * 0.91, vz = (p.z - p.oz) * 0.91;
      p.ox = p.x; p.oy = p.y; p.oz = p.z;
      p.x += vx + wind; p.y += vy; p.z = Math.max(0.5, p.z + vz + gravZ);
    }
    for (let iter = 0; iter < 3; iter++) {
      nodes[0].x = anchor3D.x; nodes[0].y = anchor3D.y; nodes[0].z = anchor3D.z;
      nodes[n - 1].x = tail3D.x; nodes[n - 1].y = tail3D.y; nodes[n - 1].z = tail3D.z;
      for (let i = 0; i < n - 1; i++) {
        const a = nodes[i], b = nodes[i + 1];
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        const d = Math.hypot(dx, dy, dz) || 0.001;
        const diff = (d - segLen) / d;
        if (i === 0) { b.x -= dx * diff; b.y -= dy * diff; b.z -= dz * diff; }
        else if (i === n - 2) { a.x += dx * diff; a.y += dy * diff; a.z += dz * diff; }
        else {
          a.x += dx * diff * 0.5; a.y += dy * diff * 0.5; a.z += dz * diff * 0.5;
          b.x -= dx * diff * 0.5; b.y -= dy * diff * 0.5; b.z -= dz * diff * 0.5;
        }
      }
    }
  }

  function drawExtrudedTokenPrism(ctx, x, y, w, h, color, alpha, heightZ = 4.6, isLight = false) {
    const p00 = project3D(x, y, 0), p10 = project3D(x + w, y, 0), p11 = project3D(x + w, y + h, 0), p01 = project3D(x, y + h, 0);
    const t00 = project3D(x, y, heightZ), t10 = project3D(x + w, y, heightZ), t11 = project3D(x + w, y + h, heightZ), t01 = project3D(x, y + h, heightZ);
    ctx.save();
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha * (isLight ? 0.08 : 0.11);
    ctx.fillRect(p00.x, p00.y, w, h);
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha * 0.42;
    ctx.lineWidth = 0.85;
    ctx.strokeRect(p00.x + 0.5, p00.y + 0.5, Math.max(1, w - 1), Math.max(1, h - 1));
    ctx.globalAlpha = alpha * 0.55;
    ctx.beginPath();
    ctx.moveTo(p00.x, p00.y); ctx.lineTo(t00.x, t00.y);
    ctx.moveTo(p10.x, p10.y); ctx.lineTo(t10.x, t10.y);
    ctx.moveTo(p11.x, p11.y); ctx.lineTo(t11.x, t11.y);
    ctx.moveTo(p01.x, p01.y); ctx.lineTo(t01.x, t01.y);
    ctx.stroke();
    ctx.globalAlpha = alpha * 0.94;
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(t00.x, t00.y); ctx.lineTo(t10.x, t10.y); ctx.lineTo(t11.x, t11.y); ctx.lineTo(t01.x, t01.y);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  function drawVolumetricWireStrut(ctx, a, b, halfW0, halfW1, color, isLight, alphaScale = 1) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return;
    const nx = -dy / len, ny = dx / len;
    const aL = { x: a.x + nx * halfW0, y: a.y + ny * halfW0 };
    const aR = { x: a.x - nx * halfW0, y: a.y - ny * halfW0 };
    const bL = { x: b.x + nx * halfW1, y: b.y + ny * halfW1 };
    const bR = { x: b.x - nx * halfW1, y: b.y - ny * halfW1 };

    ctx.save();
    ctx.fillStyle = color;
    ctx.globalAlpha = (isLight ? 0.11 : 0.14) * alphaScale;
    ctx.beginPath(); ctx.moveTo(aL.x, aL.y); ctx.lineTo(bL.x, bL.y); ctx.lineTo(bR.x, bR.y); ctx.lineTo(aR.x, aR.y); ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = color;
    ctx.globalAlpha = (isLight ? 0.14 : 0.24) * alphaScale;
    ctx.lineWidth = 3.0; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();

    ctx.globalAlpha = (isLight ? 0.94 : 0.96) * alphaScale;
    ctx.lineWidth = 1.05;
    ctx.beginPath(); ctx.moveTo(aL.x, aL.y); ctx.lineTo(bL.x, bL.y); ctx.stroke();

    ctx.globalAlpha = (isLight ? 0.62 : 0.66) * alphaScale;
    ctx.lineWidth = 0.85;
    ctx.beginPath(); ctx.moveTo(aR.x, aR.y); ctx.lineTo(bR.x, bR.y); ctx.stroke();

    if (halfW0 >= 1.5) {
      ctx.globalAlpha = (isLight ? 0.34 : 0.42) * alphaScale;
      ctx.lineWidth = 0.65;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    ctx.restore();
  }

  function draw3DSpiderLeg(ctx, solved, leg, pal, isLight, isErrOrDel, time, legIdx, reducedMotion, isCarbon) {
    const pHip  = project3D(solved.hip3D.x, solved.hip3D.y, solved.hip3D.z);
    const pCoxa = project3D(solved.coxaEnd.x, solved.coxaEnd.y, solved.coxaEnd.z);
    const jitter = isErrOrDel && !reducedMotion ? Math.sin(time * 44 + legIdx * 2.1) * 1.1 : 0;
    const pKnee = project3D(solved.knee3D.x + jitter, solved.knee3D.y, solved.knee3D.z);
    const pFoot = project3D(solved.foot3D.x, solved.foot3D.y, solved.foot3D.z);

    const legCol = isErrOrDel
      ? (legIdx <= 1 ? pal.rose : (legIdx % 2 === 0 ? pal.magenta : pal.violet))
      : isCarbon
        ? (legIdx < 4 ? pal.cyan : pal.amber)
        : (leg.color || defaultLegColor(legIdx, pal));
    const depthAlpha = solved.knee3D.y < solved.hip3D.y - 6 ? 0.88 : 1.0;

    if (isCarbon) {
      // Carbon-Titanium Micro-Mecha Caliper Leg + Exposed Copper Micro-Piston!
      const darkBody = isLight ? '#334155' : '#1b2230';
      const midBody = isLight ? '#1e293b' : '#263042';
      const rimCol = isLight ? '#94a3b8' : '#cbd5e1';

      const pistA = { x: lerp(pHip.x, pCoxa.x, 0.5), y: lerp(pHip.y, pCoxa.y, 0.5) + 3 };
      const pistB = { x: lerp(pCoxa.x, pKnee.x, 0.66), y: lerp(pCoxa.y, pKnee.y, 0.66) + 2.5 };
      ctx.save();
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 2.0; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(pistA.x, pistA.y); ctx.lineTo(pistB.x, pistB.y); ctx.stroke();
      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = 0.75;
      ctx.beginPath(); ctx.moveTo(lerp(pistA.x, pistB.x, 0.45), lerp(pistA.y, pistB.y, 0.45)); ctx.lineTo(pistB.x, pistB.y); ctx.stroke();
      ctx.restore();

      drawTaperedQuad(ctx, pHip, pCoxa, 2.6, 3.0, darkBody, '#475569', 0.85, 0.96 * depthAlpha);
      drawTaperedQuad(ctx, pCoxa, pKnee, 3.4, 2.2, midBody, '#475569', 0.9, 0.98 * depthAlpha);
      drawTaperedQuad(ctx, pKnee, pFoot, 2.3, 0.45, darkBody, '#64748b', 0.8, 0.98 * depthAlpha);

      ctx.save();
      ctx.strokeStyle = rimCol;
      ctx.globalAlpha = (isLight ? 0.52 : 0.65) * depthAlpha;
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(pCoxa.x, pCoxa.y - 1.5); ctx.lineTo(pKnee.x, pKnee.y - 1.3);
      ctx.lineTo(lerp(pKnee.x, pFoot.x, 0.7), lerp(pKnee.y, pFoot.y, 0.7) - 0.6);
      ctx.stroke();

      ctx.fillStyle = '#0f172a'; ctx.strokeStyle = '#64748b'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(pKnee.x, pKnee.y, 3.0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = legCol;
      ctx.beginPath(); ctx.arc(pKnee.x, pKnee.y, 1.35, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      return { pHip, pCoxa, pKnee, pFoot };
    }

    // Prism Volumetric Wireframe Leg
    const kneeGround = project3D(solved.knee3D.x, solved.knee3D.y, 0);
    ctx.save();
    ctx.strokeStyle = legCol;
    ctx.globalAlpha = (isLight ? 0.14 : 0.16) * depthAlpha;
    ctx.lineWidth = 0.65;
    ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(pKnee.x, pKnee.y + 3); ctx.lineTo(kneeGround.x, kneeGround.y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    drawVolumetricWireStrut(ctx, pHip, pCoxa, 1.3, 1.8, legCol, isLight, depthAlpha);
    drawVolumetricWireStrut(ctx, pCoxa, pKnee, 2.2, 1.6, legCol, isLight, depthAlpha);
    drawVolumetricWireStrut(ctx, pKnee, pFoot, 1.5, 0.35, legCol, isLight, depthAlpha);

    ctx.save();
    ctx.fillStyle = legCol; ctx.globalAlpha = (isLight ? 0.22 : 0.34) * depthAlpha;
    ctx.beginPath(); ctx.arc(pKnee.x, pKnee.y, 4.4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = pal.nodeFill; ctx.strokeStyle = legCol; ctx.globalAlpha = 0.96 * depthAlpha; ctx.lineWidth = 1.25;
    ctx.beginPath(); ctx.arc(pKnee.x, pKnee.y, 2.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#ffffff'; ctx.globalAlpha = 0.95 * depthAlpha;
    ctx.beginPath(); ctx.arc(pKnee.x, pKnee.y, 0.9, 0, Math.PI * 2); ctx.fill();

    const grounded = solved.foot3D.z < 1.2;
    ctx.fillStyle = grounded ? '#ffffff' : legCol; ctx.strokeStyle = legCol; ctx.lineWidth = 1.05;
    ctx.beginPath(); ctx.arc(pFoot.x, pFoot.y, grounded ? 2.1 : 1.55, 0, Math.PI * 2); ctx.fill();
    if (grounded) ctx.stroke();
    ctx.restore();
    return { pHip, pCoxa, pKnee, pFoot };
  }

  function drawVolumetricMesh(ctx, verts3D, faces, edges, edgeColors, pal, isLight, isErrOrDel, isCarbon) {
    const proj = verts3D.map((v) => project3D(v.x, v.y, v.z));
    const [gr, gg, gb] = pal.glassBase;
    const camDir = { x: -CAM_PERSP_X, y: CAM_ELEV_Y, z: 1.0 };
    const lightDir = { x: -0.35, y: -0.45, z: 0.82 };

    const faceList = [];
    const frontEdgeKeys = new Set();
    for (let i = 0; i < faces.length; i++) {
      const [ia, ib, ic, slot] = faces[i];
      const a = verts3D[ia], b = verts3D[ib], c = verts3D[ic];
      let nx = (b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y);
      let ny = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
      let nz = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen; ny /= nLen; nz /= nLen;
      const facing = nx * camDir.x + ny * camDir.y + nz * camDir.z;
      const lit = clamp((nx * lightDir.x + ny * lightDir.y + nz * lightDir.z) * 0.5 + 0.5, 0, 1);
      const isFront = facing >= -0.05;
      if (isFront) {
        for (const [u, v] of [[ia, ib], [ib, ic], [ic, ia]]) frontEdgeKeys.add(u < v ? `${u}-${v}` : `${v}-${u}`);
      }
      faceList.push({ ia, ib, ic, slot, isFront, lit, sortKey: (a.z + b.z + c.z) / 3 * 2 + (a.y + b.y + c.y) / 3 * 0.15 });
    }
    faceList.sort((p, q) => p.sortKey - q.sortKey);

    ctx.save();
    if (isCarbon) {
      for (let i = 0; i < faceList.length; i++) {
        const f = faceList[i];
        if (!f.isFront) continue;
        const pa = proj[f.ia], pb = proj[f.ib], pc = proj[f.ic];
        const shade = Math.round((isLight ? 42 : 22) + f.lit * (isLight ? 46 : 40));
        ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.lineTo(pc.x, pc.y); ctx.closePath();
        ctx.fillStyle = `rgb(${shade}, ${shade + 7}, ${shade + 17})`;
        ctx.globalAlpha = 0.96;
        ctx.fill();
        ctx.strokeStyle = isErrOrDel ? pal.rose : `rgba(203, 213, 225, ${0.18 + f.lit * 0.36})`;
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
      if (proj[5] && proj[6]) {
        ctx.strokeStyle = isErrOrDel ? pal.rose : '#d97706';
        ctx.globalAlpha = 0.85; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(proj[5].x, proj[5].y); ctx.lineTo(proj[6].x, proj[6].y); ctx.stroke();
      }
      ctx.restore();
      return;
    }

    for (let i = 0; i < edges.length; i++) {
      const [u, v, slot] = edges[i];
      const key = u < v ? `${u}-${v}` : `${v}-${u}`;
      if (frontEdgeKeys.has(key)) continue;
      const col = isErrOrDel ? (slot % 2 === 0 ? pal.rose : pal.magenta) : edgeColors[slot % edgeColors.length];
      ctx.strokeStyle = col; ctx.globalAlpha = isLight ? 0.22 : 0.26; ctx.lineWidth = 0.75;
      ctx.beginPath(); ctx.moveTo(proj[u].x, proj[u].y); ctx.lineTo(proj[v].x, proj[v].y); ctx.stroke();
    }
    for (let i = 0; i < faceList.length; i++) {
      const f = faceList[i];
      const pa = proj[f.ia], pb = proj[f.ib], pc = proj[f.ic];
      const col = isErrOrDel ? (f.slot % 2 === 0 ? pal.rose : pal.magenta) : edgeColors[f.slot % edgeColors.length];
      ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.lineTo(pc.x, pc.y); ctx.closePath();
      ctx.fillStyle = `rgb(${gr},${gg},${gb})`;
      ctx.globalAlpha = f.isFront ? (isLight ? 0.30 : 0.34) : (isLight ? 0.14 : 0.16);
      ctx.fill();
      if (f.isFront) {
        ctx.fillStyle = col;
        ctx.globalAlpha = (isLight ? 0.08 : 0.11) + f.lit * (isLight ? 0.08 : 0.13);
        ctx.fill();
      }
    }
    for (let i = 0; i < edges.length; i++) {
      const [u, v, slot] = edges[i];
      const key = u < v ? `${u}-${v}` : `${v}-${u}`;
      if (!frontEdgeKeys.has(key)) continue;
      const col = isErrOrDel ? (slot % 2 === 0 ? pal.rose : pal.magenta) : edgeColors[slot % edgeColors.length];
      const highCrest = (verts3D[u].z + verts3D[v].z) * 0.5 > BASE_BODY_Z + 3;
      ctx.strokeStyle = col; ctx.globalAlpha = isLight ? 0.16 : 0.26; ctx.lineWidth = highCrest ? 3.2 : 2.3;
      ctx.beginPath(); ctx.moveTo(proj[u].x, proj[u].y); ctx.lineTo(proj[v].x, proj[v].y); ctx.stroke();
      ctx.globalAlpha = highCrest ? 0.98 : (isLight ? 0.88 : 0.90); ctx.lineWidth = highCrest ? 1.35 : 1.05;
      ctx.stroke();
    }
    for (let i = 0; i < proj.length; i++) {
      const p = proj[i];
      const isPeak = verts3D[i].z > BASE_BODY_Z + 4;
      if (!isPeak && verts3D[i].z < BASE_BODY_Z - 2) continue;
      ctx.fillStyle = isPeak ? '#ffffff' : edgeColors[i % edgeColors.length];
      ctx.globalAlpha = isPeak ? 0.95 : 0.78;
      ctx.beginPath(); ctx.arc(p.x, p.y, isPeak ? 1.55 : 1.05, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  function drawMeshGroundShadow(ctx, verts3D, edges, hullOrder, pal, wireShadow) {
    const sh = verts3D.map((v) => projectShadow(v.x, v.y, v.z));
    ctx.save();
    if (hullOrder && hullOrder.length >= 3) {
      ctx.fillStyle = pal.shadowFill;
      ctx.beginPath();
      ctx.moveTo(sh[hullOrder[0]].x, sh[hullOrder[0]].y);
      for (let i = 1; i < hullOrder.length; i++) ctx.lineTo(sh[hullOrder[i]].x, sh[hullOrder[i]].y);
      ctx.closePath();
      ctx.fill();
    }
    if (wireShadow) {
      ctx.strokeStyle = pal.shadowWire;
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      for (let i = 0; i < edges.length; i++) {
        const [u, v] = edges[i];
        ctx.moveTo(sh[u].x, sh[u].y); ctx.lineTo(sh[v].x, sh[v].y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- Helpers for Shared Kinetic Harvest Badges & Caret Telemetry Beams ----------
  function drawCaretBeams(ctx, lTip, rTip, target, isDel, pal, isLight, time) {
    const beamCol = isDel ? pal.magenta : pal.cyan;
    const beamCol2 = isDel ? pal.rose : pal.mint;
    ctx.save();
    ctx.strokeStyle = beamCol;
    ctx.globalAlpha = isLight ? 0.2 : 0.26;
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.moveTo(lTip.x, lTip.y); ctx.lineTo(target.x, target.y);
    ctx.moveTo(rTip.x, rTip.y); ctx.lineTo(target.x, target.y);
    ctx.stroke();

    ctx.globalAlpha = 0.94; ctx.lineWidth = 1.15;
    ctx.strokeStyle = beamCol;
    ctx.beginPath(); ctx.moveTo(lTip.x, lTip.y); ctx.lineTo(target.x, target.y); ctx.stroke();
    ctx.strokeStyle = beamCol2;
    ctx.beginPath(); ctx.moveTo(rTip.x, rTip.y); ctx.lineTo(target.x, target.y); ctx.stroke();

    const bp = (time * 5.2) % 1;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(lerp(lTip.x, target.x, bp), lerp(lTip.y, target.y, bp), 1.8, 0, Math.PI * 2);
    ctx.fill();
    drawExtrudedTokenPrism(ctx, target.x - 5.5, target.y - 8, 11, 16, beamCol, 0.9, 5.5, isLight);
    ctx.restore();
  }

  function drawHarvestPops(ctx, harvestPops, isLight) {
    if (!harvestPops.length) return;
    ctx.save();
    for (let i = 0; i < harvestPops.length; i++) {
      const hp = harvestPops[i];
      const p = hp.life / hp.maxLife;
      const alpha = p < 0.16 ? p / 0.16 : p > 0.62 ? (1 - p) / 0.38 : 1;
      const popScale = p < 0.22 ? 1 + Math.sin((p / 0.22) * Math.PI * 0.5) * 0.13 : 1 + (1 - p) * 0.06;
      const cx = hp.x + hp.w * 0.5, cy = hp.y + hp.h * 0.5;
      const bw = Math.max(hp.w + 8, 28), bh = Math.max(hp.h + 4, 18);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(popScale, popScale);
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.96)' : 'rgba(13, 17, 23, 0.94)';
      ctx.fillRect(-bw * 0.5, -bh * 0.5, bw, bh);
      ctx.fillStyle = hp.color;
      ctx.globalAlpha = clamp(alpha, 0, 1) * (isLight ? 0.16 : 0.24);
      ctx.fillRect(-bw * 0.5, -bh * 0.5, bw, bh);
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.strokeStyle = hp.color; ctx.lineWidth = 1.35;
      ctx.strokeRect(-bw * 0.5 + 0.5, -bh * 0.5 + 0.5, bw - 1, bh - 1);

      ctx.font = '600 11.5px "JetBrains Mono", "Cascadia Code", Consolas, monospace';
      ctx.fillStyle = isLight ? hp.color : '#f8fafc';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(hp.text.length > 20 ? hp.text.slice(0, 19) + '…' : hp.text, 0, 0.5);

      const tag = hp.kind || 'SYM';
      ctx.font = '700 8px "JetBrains Mono", Consolas, monospace';
      const tagW = Math.ceil(ctx.measureText(tag).width) + 6;
      const tagH = 10.5;
      const tx = bw * 0.5 - tagW + 2, ty = -bh * 0.5 - tagH + 1;
      ctx.fillStyle = hp.color;
      ctx.fillRect(tx, ty, tagW, tagH);
      ctx.fillStyle = isLight ? '#ffffff' : '#090d16';
      ctx.fillText(tag, tx + tagW * 0.5, ty + tagH * 0.5 + 0.4);
      ctx.restore();
    }
    ctx.restore();
  }

  // ---------- Form-Specific Sub-State Builders & Step/Render Routines ----------
  function createCentipedeData(spawnPos, angle) {
    const segCount = 10;
    const spacing = 12.5;
    const segments = [];
    for (let i = 0; i < segCount; i++) {
      const t = i / (segCount - 1);
      const r = i === 0 ? 7.8 : Math.max(4.0, 7.6 - Math.pow(Math.abs(t - 0.35), 1.5) * 4.2);
      segments.push({
        x: spawnPos.x - Math.cos(angle) * i * spacing,
        y: spawnPos.y - Math.sin(angle) * i * spacing,
        angle,
        radius: r,
        z: 9,
      });
    }
    const legs = [];
    for (let s = 1; s < segCount - 1; s++) {
      for (const side of [-1, 1]) {
        const rest = localToWorld(segments[s], angle, { x: 2, y: side * (segments[s].radius + 14) });
        legs.push({ segIdx: s, side, foot: { x: rest.x, y: rest.y, z: 0 }, start: { ...rest }, target: { ...rest }, stepping: false, p: 1 });
      }
    }
    return { segCount, spacing, segments, legs, wavePhase: 0 };
  }

  function createWalknetData(spawnPos, angle) {
    return {
      legs: HEX_CFGS.map((cfg) => {
        const r = localToWorld(spawnPos, angle, { x: cfg.rest[0], y: cfg.rest[1] });
        return { foot: { x: r.x, y: r.y, z: 0 }, start: { ...r }, target: { ...r }, stepping: false, p: 1, justLanded: 0, token: null };
      }),
    };
  }

  function createLimboData(spawnPos, angle) {
    return {
      legs: LIMBO_CFGS.map((cfg) => {
        const a = angle + cfg.angle;
        const fx = spawnPos.x + Math.cos(a) * cfg.dist;
        const fy = spawnPos.y + Math.sin(a) * cfg.dist;
        return { foot: { x: fx, y: fy, z: 0 }, start: { x: fx, y: fy }, target: { x: fx, y: fy }, stepping: false, p: 1, jitter: Math.random() * 10 };
      }),
    };
  }

  function stepCentipede(st, env) {
    const { dt, time, anchor, target, casting, viewport, isLight, reducedMotion } = env;
    const pal = getPalette(isLight);
    const cd = st.centipede;
    const head = cd.segments[0];

    const dx = anchor.x - head.x, dy = anchor.y - head.y;
    const d = Math.hypot(dx, dy);
    const maxSpd = 285;
    const dvx = d > 2 ? (dx / d) * Math.min(maxSpd, d * 7.2) : 0;
    const dvy = d > 2 ? (dy / d) * Math.min(maxSpd, d * 7.2) : 0;
    st.vel.x = lerp(st.vel.x, dvx, clamp(dt * 10, 0, 1));
    st.vel.y = lerp(st.vel.y, dvy, clamp(dt * 10, 0, 1));
    const spd = Math.hypot(st.vel.x, st.vel.y);

    const lookX = spd > 36 ? head.x + st.vel.x : (anchor.lookX ?? target.x);
    const lookY = spd > 36 ? head.y + st.vel.y : (anchor.lookY ?? target.y);
    const lookAng = Math.atan2(lookY - head.y, lookX - head.x);
    const slither = !reducedMotion && spd > 12 ? Math.sin(time * 7.5) * clamp(spd * 0.14, 0, 22) : 0;

    head.x += (st.vel.x - Math.sin(head.angle) * slither) * dt;
    head.y += (st.vel.y + Math.cos(head.angle) * slither) * dt;
    head.angle = wrapAngle(head.angle + wrapAngle(lookAng - head.angle) * clamp(dt * 11, 0, 1));
    head.z = 9 + Math.sin(time * 4.6) * 1.0;

    st.pos.x = head.x;
    st.pos.y = head.y;
    st.angle = head.angle;
    const hc = project3D(head.x, head.y, head.z + 10);
    st.headScreenPos = { x: hc.x, y: hc.y };

    // Argonaut distance + max-angle constrained spine chain
    const maxTurn = 0.46;
    for (let i = 1; i < cd.segCount; i++) {
      const prev = cd.segments[i - 1], cur = cd.segments[i];
      let ang = Math.atan2(prev.y - cur.y, prev.x - cur.x);
      const diff = wrapAngle(ang - prev.angle);
      if (Math.abs(diff) > maxTurn) ang = wrapAngle(prev.angle + Math.sign(diff) * maxTurn);
      cur.angle = ang;
      cur.x = prev.x - Math.cos(ang) * cd.spacing;
      cur.y = prev.y - Math.sin(ang) * cd.spacing;
      cur.z = 8.8 + Math.sin(cd.wavePhase - i * 0.58) * 1.1;
    }

    cd.wavePhase += dt * (3.2 + spd * 0.06);
    for (let i = 0; i < cd.legs.length; i++) {
      const leg = cd.legs[i];
      const seg = cd.segments[leg.segIdx];
      const waveArg = cd.wavePhase + leg.segIdx * 0.65 + (leg.side > 0 ? Math.PI : 0);
      const waveSwing = Math.sin(waveArg);
      const lead = clamp(spd * 0.06, 0, 10);
      const ideal = localToWorld(seg, seg.angle, { x: 2 + lead + waveSwing * 6, y: leg.side * (seg.radius + 15) });
      if (leg.stepping) {
        leg.p = Math.min(1, leg.p + dt / 0.11);
        const ep = leg.p < 0.5 ? 2 * leg.p * leg.p : 1 - Math.pow(-2 * leg.p + 2, 2) / 2;
        leg.foot.x = lerp(leg.start.x, leg.target.x, ep);
        leg.foot.y = lerp(leg.start.y, leg.target.y, ep);
        leg.foot.z = Math.sin(leg.p * Math.PI) * 8.5;
        if (leg.p >= 1) { leg.stepping = false; leg.foot.z = 0; }
      } else if (dist(leg.foot, ideal) > (waveSwing > 0.4 ? 12 : 22)) {
        leg.stepping = true; leg.p = 0;
        leg.start = { x: leg.foot.x, y: leg.foot.y };
        leg.target = { x: ideal.x, y: ideal.y };
      }
    }

    if (time - st.tokenScanAt >= 0.16 || st.tokenScanAt < 0) {
      st.tokenScanAt = time;
      st.tokens = scanVisibleTokens(viewport?.el, viewport?.width || 320, viewport?.height || 320, pal, target);
    }
    if (casting) st.weavePhase += dt * 13;
    st.corePulse = Math.max(0, st.corePulse - dt * 2.2);
  }

  function renderCentipede(ctx, st, env) {
    const { time, mode, casting, target, isLight, activityPhase } = env;
    const pal = getPalette(isLight);
    const cd = st.centipede;
    const isDel = mode === 'del';
    const isErr = activityPhase === 'error';

    // Ground shadows
    ctx.save();
    ctx.strokeStyle = pal.shadowFill; ctx.lineCap = 'round';
    for (let i = 0; i < cd.legs.length; i++) {
      const leg = cd.legs[i], seg = cd.segments[leg.segIdx];
      const hip = localToWorld(seg, seg.angle, { x: 0, y: leg.side * seg.radius * 0.8 });
      const sH = projectShadow(hip.x, hip.y, seg.z), sF = projectShadow(leg.foot.x, leg.foot.y, leg.foot.z);
      ctx.lineWidth = 2.0; ctx.beginPath(); ctx.moveTo(sH.x, sH.y); ctx.lineTo(sF.x, sF.y); ctx.stroke();
    }
    ctx.fillStyle = pal.shadowFill;
    for (let i = 0; i < cd.segCount; i++) {
      const seg = cd.segments[i], s = projectShadow(seg.x, seg.y, seg.z);
      ctx.beginPath(); ctx.ellipse(s.x, s.y, seg.radius * 1.15, seg.radius * 0.82, seg.angle, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();

    // 16 Metachronal 3D Arched Legs
    for (let i = 0; i < cd.legs.length; i++) {
      const leg = cd.legs[i], seg = cd.segments[leg.segIdx];
      const t = leg.segIdx / (cd.segCount - 1);
      const hue = isErr || isDel ? 340 : Math.round(188 + t * 135);
      const col = isLight ? `hsl(${hue}, 82%, 40%)` : `hsl(${hue}, 95%, 62%)`;
      const hip = localToWorld(seg, seg.angle, { x: 0, y: leg.side * seg.radius * 0.82 });
      const sl = solveVerticalArachnidIK({ x: hip.x, y: hip.y, z: seg.z }, leg.foot, 3, 14, 18);
      const pH = project3D(sl.hip3D.x, sl.hip3D.y, sl.hip3D.z);
      const pK = project3D(sl.knee3D.x, sl.knee3D.y, sl.knee3D.z);
      const pF = project3D(sl.foot3D.x, sl.foot3D.y, sl.foot3D.z);
      drawTaperedQuad(ctx, pH, pK, 1.6, 1.0, col, col, 0.5, 0.86);
      drawTaperedQuad(ctx, pK, pF, 1.0, 0.25, col, col, 0.5, 0.94);
      ctx.save();
      ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(pK.x, pK.y, 0.9, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(pF.x, pF.y, sl.foot3D.z < 1 ? 1.4 : 0.9, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    // Overlapping Chitin Tergite Armor Plates (tail -> head)
    for (let i = cd.segCount - 1; i >= 0; i--) {
      const seg = cd.segments[i];
      const t = i / (cd.segCount - 1);
      const hue = isErr || isDel ? 342 : Math.round(188 + t * 135);
      const edgeCol = isLight ? `hsl(${hue}, 82%, 42%)` : `hsl(${hue}, 95%, 64%)`;
      const p = project3D(seg.x, seg.y, seg.z);
      const rx = seg.radius * 1.18, ry = seg.radius * 0.94;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(seg.angle);
      ctx.fillStyle = isLight ? 'rgba(241, 245, 249, 0.90)' : 'rgba(13, 20, 36, 0.88)';
      ctx.strokeStyle = edgeCol;
      ctx.lineWidth = i === 0 ? 1.45 : 1.1;
      ctx.beginPath();
      ctx.moveTo(rx, 0); ctx.lineTo(rx * 0.35, -ry); ctx.lineTo(-rx * 0.72, -ry * 0.85);
      ctx.lineTo(-rx, 0); ctx.lineTo(-rx * 0.72, ry * 0.85); ctx.lineTo(rx * 0.35, ry);
      ctx.closePath();
      ctx.fill(); ctx.stroke();

      ctx.strokeStyle = edgeCol; ctx.globalAlpha = 0.65; ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(rx * 0.55, 0); ctx.lineTo(-rx * 0.25, -ry * 0.45);
      ctx.moveTo(rx * 0.55, 0); ctx.lineTo(-rx * 0.25, ry * 0.45);
      ctx.stroke();

      if (i === 0) {
        const wave = Math.sin(time * 5.8) * 0.22;
        for (const side of [-1, 1]) {
          ctx.globalAlpha = 0.95; ctx.strokeStyle = edgeCol; ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(rx * 0.75, side * 3);
          ctx.quadraticCurveTo(rx + 12, side * (8 + wave * 12), rx + 24, side * (13 - wave * 16));
          ctx.stroke();
          ctx.strokeStyle = pal.magenta; ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(rx * 0.65, side * 3.5);
          ctx.quadraticCurveTo(rx + 6, side * 6.5, rx + 8.5, side * 1.5);
          ctx.stroke();
        }
      }
      if (i === cd.segCount - 1) {
        for (const side of [-1, 1]) {
          ctx.globalAlpha = 0.9; ctx.strokeStyle = edgeCol; ctx.lineWidth = 1.05;
          ctx.beginPath();
          ctx.moveTo(-rx * 0.8, side * 2);
          ctx.quadraticCurveTo(-rx - 10, side * 7, -rx - 18, side * 10);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    if (casting) {
      const head = cd.segments[0];
      const l3 = localToWorld(head, head.angle, { x: 14, y: -3.5 });
      const r3 = localToWorld(head, head.angle, { x: 14, y:  3.5 });
      drawCaretBeams(ctx, project3D(l3.x, l3.y, head.z), project3D(r3.x, r3.y, head.z), target, isDel, pal, isLight, time);
    }
  }

  function stepWalknet(st, env) {
    const { dt, time, anchor, target, casting, viewport, isLight } = env;
    const pal = getPalette(isLight);
    const wd = st.walknet;

    if (time - st.tokenScanAt >= 0.14 || st.tokenScanAt < 0) {
      st.tokenScanAt = time;
      st.tokens = scanVisibleTokens(viewport?.el, viewport?.width || 320, viewport?.height || 320, pal, target);
    }

    const dx = anchor.x - st.pos.x, dy = anchor.y - st.pos.y;
    const d = Math.hypot(dx, dy);
    const dvx = d > 1.5 ? (dx / d) * Math.min(310, d * 7.8) : 0;
    const dvy = d > 1.5 ? (dy / d) * Math.min(310, d * 7.8) : 0;
    st.vel.x = lerp(st.vel.x, dvx, clamp(dt * 11, 0, 1));
    st.vel.y = lerp(st.vel.y, dvy, clamp(dt * 11, 0, 1));
    st.pos.x += st.vel.x * dt;
    st.pos.y += st.vel.y * dt;

    const spd = Math.hypot(st.vel.x, st.vel.y);
    const lookX = spd > 36 ? st.pos.x + st.vel.x : (anchor.lookX ?? target.x);
    const lookY = spd > 36 ? st.pos.y + st.vel.y : (anchor.lookY ?? target.y);
    const angDelta = wrapAngle(Math.atan2(lookY - st.pos.y, lookX - st.pos.x) - st.angle);
    st.angle = wrapAngle(st.angle + angDelta * clamp(dt * 11, 0, 1));

    // True Holk Cruse Walknet Decentralized Local Rules (Zero hardcoded global groups!)
    let grounded = 0;
    for (let i = 0; i < HEX_CFGS.length; i++) {
      const cfg = HEX_CFGS[i], leg = wd.legs[i];
      leg.justLanded = Math.max(0, leg.justLanded - dt * 4.5);
      const lead = clamp(spd * 0.1, 0, 22);
      const ideal = localToWorld({ x: st.pos.x + Math.cos(st.angle) * lead, y: st.pos.y + Math.sin(st.angle) * lead }, st.angle, { x: cfg.rest[0], y: cfg.rest[1] });
      if (leg.stepping) {
        leg.p = Math.min(1, leg.p + dt / 0.125);
        const ep = leg.p < 0.5 ? 2 * leg.p * leg.p : 1 - Math.pow(-2 * leg.p + 2, 2) / 2;
        leg.foot.x = lerp(leg.start.x, leg.target.x, ep);
        leg.foot.y = lerp(leg.start.y, leg.target.y, ep);
        leg.foot.z = Math.sin(leg.p * Math.PI) * 14;
        if (leg.p >= 1) { leg.stepping = false; leg.foot.z = 0; leg.justLanded = 1; st.bodyZVel -= 15; }
      } else {
        grounded++;
        const loc = worldToLocal(st.pos, st.angle, leg.foot);
        const err = dist(leg.foot, ideal);
        let thresh = 25;
        if (cfg.post >= 0 && wd.legs[cfg.post].stepping) thresh += 20;
        if (cfg.post >= 0 && wd.legs[cfg.post].justLanded > 0.2) thresh -= 8;
        if (cfg.contra >= 0 && wd.legs[cfg.contra].stepping) thresh += 18;
        if (err > 46 || loc.y * cfg.side < 9 || err > thresh) {
          let snapTok = null, snapPt = null, bestD = 36;
          for (let k = 0; k < st.tokens.length; k++) {
            const tok = st.tokens[k];
            const dT = Math.hypot(tok.cx - ideal.x, tok.cy - ideal.y);
            if (dT < bestD) {
              const pt = pickTokenAnchorPoint(tok, st.pos, st.angle, cfg.side);
              if (pt && dist(st.pos, pt) < (cfg.femur + cfg.tibia) * 0.86) { bestD = dT; snapTok = tok; snapPt = pt; }
            }
          }
          leg.stepping = true; leg.p = 0;
          leg.start = { x: leg.foot.x, y: leg.foot.y };
          leg.target = snapPt || { x: ideal.x, y: ideal.y };
          leg.token = snapTok;
        }
      }
    }

    const targetZ = 16.5 - (6 - grounded) * 0.8 + Math.sin(time * 3.4) * 1.0;
    st.bodyZVel += ((targetZ - st.bodyZ) * 135 - st.bodyZVel * 12) * dt;
    st.bodyZ = clamp(st.bodyZ + st.bodyZVel * dt, 11, 24);
    st.roll = lerp(st.roll, clamp(angDelta * 0.3, -0.22, 0.22), clamp(dt * 8, 0, 1));
    const hc = project3D(st.pos.x, st.pos.y, st.bodyZ + 11);
    st.headScreenPos = { x: hc.x, y: hc.y };
    if (casting) st.weavePhase += dt * 13;
    st.corePulse = Math.max(0, st.corePulse - dt * 2.2);
  }

  function renderWalknet(ctx, st, env) {
    const { time, mode, casting, target, isLight, activityPhase } = env;
    const pal = getPalette(isLight);
    const wd = st.walknet;
    const isDel = mode === 'del';
    const isErr = activityPhase === 'error';
    const accent = isErr || isDel ? pal.rose : pal.mint;
    const accent2 = isErr || isDel ? pal.magenta : pal.cyan;
    const pivot = { x: st.pos.x, y: st.pos.y, z: st.bodyZ };

    const solved = HEX_CFGS.map((cfg, i) => {
      const hip = transformLocal3D(cfg.mount, pivot, st.angle, 0, st.roll, 1);
      return solveVerticalArachnidIK(hip, wd.legs[i].foot, 5, cfg.femur, cfg.tibia);
    });

    // Ground shadows
    ctx.save();
    ctx.strokeStyle = pal.shadowFill; ctx.lineCap = 'round';
    for (let i = 0; i < solved.length; i++) {
      const sl = solved[i];
      const sH = projectShadow(sl.hip3D.x, sl.hip3D.y, sl.hip3D.z);
      const sK = projectShadow(sl.knee3D.x, sl.knee3D.y, sl.knee3D.z);
      const sF = projectShadow(sl.foot3D.x, sl.foot3D.y, sl.foot3D.z);
      ctx.lineWidth = 3.2; ctx.beginPath(); ctx.moveTo(sH.x, sH.y); ctx.lineTo(sK.x, sK.y); ctx.lineTo(sF.x, sF.y); ctx.stroke();
    }
    const sB = projectShadow(st.pos.x, st.pos.y, st.bodyZ);
    ctx.fillStyle = pal.shadowFill;
    ctx.beginPath(); ctx.ellipse(sB.x, sB.y, 23, 13, st.angle, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    // Token boxes under planted feet
    for (let i = 0; i < wd.legs.length; i++) {
      const tok = wd.legs[i].token;
      if (tok) drawExtrudedTokenPrism(ctx, tok.x - 2, tok.y - 1, tok.w + 4, tok.h + 2, accent, 0.78, 3.8, isLight);
    }

    const drawHexLeg = (i) => {
      const sl = solved[i];
      const pH = project3D(sl.hip3D.x, sl.hip3D.y, sl.hip3D.z);
      const pK = project3D(sl.knee3D.x, sl.knee3D.y, sl.knee3D.z);
      const pF = project3D(sl.foot3D.x, sl.foot3D.y, sl.foot3D.z);
      const col = wd.legs[i].stepping ? pal.amber : (i % 2 === 0 ? accent : accent2);
      drawTaperedQuad(ctx, pH, pK, 2.7, 1.8, isLight ? '#1e293b' : '#132030', col, 1.05, 0.96);
      drawTaperedQuad(ctx, pK, pF, 1.8, 0.4, isLight ? '#0f172a' : '#0b1420', col, 0.95, 0.96);
      ctx.save();
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(pK.x, pK.y, 1.9, 0, Math.PI * 2); ctx.fill();
      if (sl.foot3D.z < 1.5) {
        ctx.strokeStyle = col; ctx.globalAlpha = 0.65;
        ctx.beginPath(); ctx.ellipse(pF.x, pF.y, 4.4, 2.5, 0, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
    };

    const back = [], front = [];
    for (let i = 0; i < solved.length; i++) {
      if ((solved[i].knee3D.y + solved[i].foot3D.y) * 0.5 < st.pos.y) back.push(i); else front.push(i);
    }
    for (const i of back) drawHexLeg(i);

    // 3-Tagma Cyber Beetle Carapace (Head + Pronotum + Split Iridescent Elytra)
    const pB = project3D(st.pos.x, st.pos.y, st.bodyZ);
    ctx.save();
    ctx.translate(pB.x, pB.y);
    ctx.rotate(st.angle);
    const grad = ctx.createLinearGradient(-22, -12, 8, 12);
    grad.addColorStop(0, isErr || isDel ? '#881337' : (isLight ? '#065f46' : '#064e3b'));
    grad.addColorStop(0.55, isErr || isDel ? '#be123c' : (isLight ? '#0284c7' : '#0e7490'));
    grad.addColorStop(1, isLight ? '#1e3a8a' : '#1e1b4b');
    ctx.fillStyle = grad; ctx.strokeStyle = accent; ctx.lineWidth = 1.25;
    ctx.beginPath(); ctx.ellipse(-8, 0, 16.5, 10.8, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    ctx.strokeStyle = '#a7f3d0'; ctx.globalAlpha = 0.72; ctx.lineWidth = 1.0;
    ctx.beginPath(); ctx.moveTo(-24, 0); ctx.lineTo(7, 0); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.beginPath(); ctx.ellipse(-7, -4.5, 9.5, 2.5, -0.1, 0, Math.PI * 2); ctx.fill();

    ctx.globalAlpha = 1; ctx.fillStyle = isLight ? '#0f172a' : '#111c2d'; ctx.strokeStyle = accent2; ctx.lineWidth = 1.25;
    ctx.beginPath(); ctx.ellipse(8.2, 0, 7.8, 9.2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    ctx.fillStyle = isLight ? '#1e293b' : '#182438';
    ctx.beginPath(); ctx.ellipse(16, 0, 4.8, 5.5, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    for (const side of [-1, 1]) {
      ctx.strokeStyle = accent; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(18.5, side * 2.8); ctx.quadraticCurveTo(25, side * 6.5, 28, side * 2.2); ctx.stroke();
      ctx.strokeStyle = accent2; ctx.lineWidth = 0.9;
      ctx.beginPath(); ctx.moveTo(17.5, side * 4); ctx.quadraticCurveTo(23.5, side * 12, 29, side * 14.5); ctx.stroke();
    }
    ctx.restore();

    for (const i of front) drawHexLeg(i);

    if (casting) {
      const l3 = localToWorld(st.pos, st.angle, { x: 26, y: -3 });
      const r3 = localToWorld(st.pos, st.angle, { x: 26, y:  3 });
      drawCaretBeams(ctx, project3D(l3.x, l3.y, st.bodyZ), project3D(r3.x, r3.y, st.bodyZ), target, isDel, pal, isLight, time);
    }
  }

  function stepLimbo(st, env) {
    const { dt, time, anchor, target, casting, viewport, isLight, reducedMotion } = env;
    const pal = getPalette(isLight);
    const ld = st.limbo;

    if (time - st.tokenScanAt >= 0.16 || st.tokenScanAt < 0) {
      st.tokenScanAt = time;
      st.tokens = scanVisibleTokens(viewport?.el, viewport?.width || 320, viewport?.height || 320, pal, target);
    }

    const dx = anchor.x - st.pos.x, dy = anchor.y - st.pos.y;
    const d = Math.hypot(dx, dy);
    const dvx = d > 2 ? (dx / d) * Math.min(280, d * 6.5) : 0;
    const dvy = d > 2 ? (dy / d) * Math.min(280, d * 6.5) : 0;
    st.vel.x = lerp(st.vel.x, dvx, clamp(dt * 8.5, 0, 1));
    st.vel.y = lerp(st.vel.y, dvy, clamp(dt * 8.5, 0, 1));
    st.pos.x += st.vel.x * dt;
    st.pos.y += st.vel.y * dt;

    const spd = Math.hypot(st.vel.x, st.vel.y);
    const lookX = spd > 28 ? st.pos.x + st.vel.x : (anchor.lookX ?? target.x);
    const lookY = spd > 28 ? st.pos.y + st.vel.y : (anchor.lookY ?? target.y);
    st.angle = wrapAngle(st.angle + wrapAngle(Math.atan2(lookY - st.pos.y, lookX - st.pos.x) - st.angle) * clamp(dt * 7.5, 0, 1));

    const otherGroup = st.activeGroup === 0 ? 1 : 0;
    const otherStepping = ld.legs.some((l, i) => LIMBO_CFGS[i].group === otherGroup && l.stepping);
    let anyTrig = false, grounded = 0;

    let fidgetId = -1;
    if (!casting && spd < 12 && time >= st.idleFidgetAt && !reducedMotion) {
      st.idleFidgetAt = time + 1.6 + Math.random() * 1.4;
      fidgetId = Math.floor(Math.random() * LIMBO_CFGS.length);
    }

    for (let i = 0; i < LIMBO_CFGS.length; i++) {
      const cfg = LIMBO_CFGS[i], leg = ld.legs[i];
      const a = st.angle + cfg.angle;
      const ideal = { x: st.pos.x + st.vel.x * 0.14 + Math.cos(a) * cfg.dist, y: st.pos.y + st.vel.y * 0.14 + Math.sin(a) * cfg.dist };
      if (leg.stepping) {
        leg.p = Math.min(1, leg.p + dt / 0.18);
        const ep = leg.p < 0.5 ? 2 * leg.p * leg.p : 1 - Math.pow(-2 * leg.p + 2, 2) / 2;
        leg.foot.x = lerp(leg.start.x, leg.target.x, ep);
        leg.foot.y = lerp(leg.start.y, leg.target.y, ep);
        leg.foot.z = Math.sin(leg.p * Math.PI) * 18;
        if (leg.p >= 1) { leg.stepping = false; leg.foot.z = 0; st.bodyZVel -= 20; }
      } else {
        grounded++;
        const err = dist(leg.foot, ideal);
        if ((i === fidgetId && !otherStepping) || (err > 28 && (cfg.group === st.activeGroup || !otherStepping || err > 52))) {
          leg.stepping = true; leg.p = 0;
          leg.start = { x: leg.foot.x, y: leg.foot.y };
          leg.target = {
            x: ideal.x + (i === fidgetId ? (Math.random() - 0.5) * 12 : 0),
            y: ideal.y + (i === fidgetId ? (Math.random() - 0.5) * 12 : 0),
          };
          anyTrig = true;
        }
      }
    }
    if (anyTrig) st.activeGroup = otherGroup;

    const targetZ = 27 - (8 - grounded) * 0.9 + Math.sin(time * 2.5) * 2.6;
    st.bodyZVel += ((targetZ - st.bodyZ) * 78 - st.bodyZVel * 7.2) * dt;
    st.bodyZ = clamp(st.bodyZ + st.bodyZVel * dt, 18, 42);
    const hc = project3D(st.pos.x, st.pos.y, st.bodyZ + 12);
    st.headScreenPos = { x: hc.x, y: hc.y };
    if (casting) st.weavePhase += dt * 13;
  }

  function renderLimbo(ctx, st, env) {
    const { time, mode, casting, target, isLight, activityPhase } = env;
    const pal = getPalette(isLight);
    const ld = st.limbo;
    const isDel = mode === 'del';
    const isErr = activityPhase === 'error';
    const ink = isLight ? '#0f172a' : '#05070c';
    const rim = isErr || isDel ? pal.rose : (isLight ? 'rgba(15,23,42,0.72)' : 'rgba(226,232,240,0.72)');

    const solved = LIMBO_CFGS.map((cfg, i) => {
      const a = st.angle + cfg.angle;
      const hip = { x: st.pos.x + Math.cos(a) * 6.5, y: st.pos.y + Math.sin(a) * 6.5, z: st.bodyZ };
      return solveVerticalArachnidIK(hip, ld.legs[i].foot, 3, cfg.femur, cfg.tibia);
    });

    const pBody = project3D(st.pos.x, st.pos.y, st.bodyZ);
    ctx.save();
    const halo = ctx.createRadialGradient(pBody.x, pBody.y, 4, pBody.x, pBody.y, 68);
    if (isLight) {
      halo.addColorStop(0, 'rgba(15,23,42,0.10)'); halo.addColorStop(1, 'rgba(15,23,42,0)');
    } else {
      halo.addColorStop(0, 'rgba(226,232,240,0.18)'); halo.addColorStop(0.55, 'rgba(148,163,184,0.05)'); halo.addColorStop(1, 'rgba(0,0,0,0)');
    }
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(pBody.x, pBody.y, 68, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    // Long dramatic cast shadows
    ctx.save();
    ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.13)' : 'rgba(0,0,0,0.42)';
    ctx.lineCap = 'round';
    for (let i = 0; i < solved.length; i++) {
      const sl = solved[i];
      const sH = projectShadow(sl.hip3D.x, sl.hip3D.y, sl.hip3D.z);
      const sK = projectShadow(sl.knee3D.x, sl.knee3D.y, sl.knee3D.z);
      const sF = projectShadow(sl.foot3D.x, sl.foot3D.y, sl.foot3D.z);
      ctx.lineWidth = 1.9; ctx.beginPath(); ctx.moveTo(sH.x, sH.y); ctx.quadraticCurveTo(sK.x, sK.y, sF.x, sF.y); ctx.stroke();
    }
    const sB = projectShadow(st.pos.x, st.pos.y, st.bodyZ);
    ctx.fillStyle = isLight ? 'rgba(15,23,42,0.14)' : 'rgba(0,0,0,0.45)';
    ctx.beginPath(); ctx.ellipse(sB.x, sB.y, 12, 8, st.angle, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    const drawArcLeg = (i) => {
      const sl = solved[i];
      const jit = Math.sin(time * 9 + ld.legs[i].jitter) * 0.65;
      const pH = project3D(sl.hip3D.x, sl.hip3D.y, sl.hip3D.z);
      const pK = project3D(sl.knee3D.x + jit, sl.knee3D.y, sl.knee3D.z);
      const pF = project3D(sl.foot3D.x, sl.foot3D.y, sl.foot3D.z);
      const fCtrl = { x: (pH.x + pK.x) * 0.5, y: (pH.y + pK.y) * 0.5 - 4.5 };
      const tCtrl = { x: lerp(pK.x, pF.x, 0.42), y: lerp(pK.y, pF.y, 0.42) - 4 };

      ctx.save(); ctx.lineCap = 'round';
      ctx.strokeStyle = rim;
      ctx.lineWidth = 3.2; ctx.beginPath(); ctx.moveTo(pH.x, pH.y); ctx.quadraticCurveTo(fCtrl.x, fCtrl.y, pK.x, pK.y); ctx.stroke();
      ctx.lineWidth = 1.9; ctx.beginPath(); ctx.moveTo(pK.x, pK.y); ctx.quadraticCurveTo(tCtrl.x, tCtrl.y, pF.x, pF.y); ctx.stroke();

      ctx.strokeStyle = ink;
      ctx.lineWidth = 2.1; ctx.beginPath(); ctx.moveTo(pH.x, pH.y); ctx.quadraticCurveTo(fCtrl.x, fCtrl.y, pK.x, pK.y); ctx.stroke();
      ctx.lineWidth = 1.1; ctx.beginPath(); ctx.moveTo(pK.x, pK.y); ctx.quadraticCurveTo(tCtrl.x, tCtrl.y, pF.x, pF.y); ctx.stroke();

      ctx.fillStyle = ink; ctx.strokeStyle = rim; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.arc(pK.x, pK.y, 1.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.restore();
    };

    const back = [], front = [];
    for (let i = 0; i < solved.length; i++) {
      if ((solved[i].knee3D.y + solved[i].foot3D.y) * 0.5 < st.pos.y) back.push(i); else front.push(i);
    }
    for (const i of back) drawArcLeg(i);

    ctx.save();
    ctx.translate(pBody.x, pBody.y);
    ctx.rotate(st.angle);
    ctx.fillStyle = ink; ctx.strokeStyle = rim; ctx.lineWidth = 1.15;
    ctx.beginPath(); ctx.ellipse(-2.5, 0, 11.5, 9.2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    ctx.fillStyle = isErr || isDel ? pal.rose : (isLight ? '#38bdf8' : '#ffffff');
    ctx.beginPath(); ctx.arc(6.0, -2.2, 1.6, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(6.0,  2.2, 1.6, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    for (const i of front) drawArcLeg(i);

    if (casting) {
      const l3 = localToWorld(st.pos, st.angle, { x: 10, y: -2 });
      const r3 = localToWorld(st.pos, st.angle, { x: 10, y:  2 });
      drawCaretBeams(ctx, project3D(l3.x, l3.y, st.bodyZ), project3D(r3.x, r3.y, st.bodyZ), target, isDel, pal, isLight, time);
    }
  }

  // ============================================================================
  // REGISTER ARTHROPOD ARCHETYPE WITH 5 SECOND-LEVEL SELECTABLE FORMS
  // ============================================================================
  reg.register({
    id: 'spider',
    category: 'arthropod',
    name: '代码蜘蛛 · 节肢虫群',
    shortName: '代码蛛',
    tagline: '3D 体积线框 · 5 种节肢形态可切换',
    accent: '#00e5ff',
    accentLight: '#0284c7',
    icon: '✳',
    variants: VARIANTS,

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 64, dy: 14, flipDy: -30, padX: 50, padY: 46 });
    },

    computeActivityAnchor(st, vp, time, phase) {
      const tokens = st.tokens || [];
      if (tokens.length > 0) {
        if (!st.patrolTarget || time >= st.patrolUntil) {
          const pool = tokens.filter((t) => t.y > 60 && t.y < vp.height - 56 && t.x > 58 && t.x < vp.width - 74);
          const src = pool.length > 0 ? pool : tokens;
          const idx = (st.patrolIdx++ * 3 + Math.floor(time * 2)) % src.length;
          const chosen = src[idx];
          st.patrolTarget = {
            x: clamp(chosen.cx + (chosen.cx > vp.width * 0.56 ? -30 : 32), 58, vp.width - 58),
            y: clamp(chosen.cy + 10, 60, vp.height - 56),
            lookX: chosen.cx,
            lookY: chosen.cy,
          };
          const dwell = phase === 'searching' || phase === 'browsing' ? 1.2 : phase === 'running' ? 1.45 : 1.95;
          st.patrolUntil = time + dwell;
        }
        return st.patrolTarget;
      }
      const cx = vp.width * 0.54 + Math.cos(time * 0.92) * Math.min(72, vp.width * 0.18);
      const cy = vp.height * 0.45 + Math.sin(time * 1.4) * Math.min(44, vp.height * 0.12);
      return { x: cx, y: cy, lookX: vp.width * 0.42, lookY: cy };
    },

    createState(spawnPos, _vp, variantId = 'prism') {
      const angle = Math.PI;
      const pal = PALETTE_DARK;
      const v = variantId || 'prism';
      return {
        variant: v,
        pos: { x: spawnPos.x, y: spawnPos.y },
        headScreenPos: project3D(spawnPos.x, spawnPos.y, BASE_BODY_Z + 12),
        vel: { x: 0, y: 0 },
        prevVel: { x: 0, y: 0 },
        bodyZ: v === 'limbo' ? 27 : v === 'walknet' ? 16.5 : BASE_BODY_Z,
        bodyZVel: 0,
        angle,
        abdomenAngle: angle,
        pitch: 0,
        roll: 0,
        activeGroup: 0,
        weavePhase: 0,
        corePulse: 0,
        radarWave: 0,
        idleFidgetAt: 1.8,
        tokens: [],
        tokenScanAt: -1,
        patrolTarget: null,
        patrolUntil: 0,
        patrolIdx: 0,
        harvestedKeys: new Map(),
        harvestPops: [],
        fadingBoxes: [],
        touchRipples: [],
        graphNodes: [],
        packets: [],
        grapple: null,
        silkAnchor: { x: spawnPos.x, y: Math.max(0, spawnPos.y - 84), z: 0 },
        silkRope: createSilkRope(spawnPos, BASE_BODY_Z, 8),
        legs: LEG_CFGS.map((cfg) => {
          const rest = localToWorld(spawnPos, angle, cfg.rest);
          return {
            foot: { x: rest.x, y: rest.y, z: 0 },
            start: { x: rest.x, y: rest.y },
            target: { x: rest.x, y: rest.y },
            p: 1, delay: 0, stepping: false, settle: 0, onCode: false,
            color: defaultLegColor(cfg.id, pal), token: null,
          };
        }),
        centipede: v === 'centipede' ? createCentipedeData(spawnPos, angle) : null,
        walknet:   v === 'walknet'   ? createWalknetData(spawnPos, angle)   : null,
        limbo:     v === 'limbo'     ? createLimboData(spawnPos, angle)     : null,
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'seek' && t) {
        const travel = payload.travelDist ?? dist(st.pos, t);
        if (travel > 98 && (st.variant === 'prism' || st.variant === 'carbon')) {
          st.grapple = {
            from: { x: st.pos.x, y: st.pos.y, z: st.bodyZ },
            to: { x: t.x, y: t.y, z: 0 },
            p: 0,
            dur: clamp(travel / 720, 0.2, 0.36),
            color: payload.mode === 'del' ? '#ff2ea6' : (st.variant === 'carbon' ? '#f59e0b' : '#00e5ff'),
          };
          st.silkAnchor = { x: clamp(st.pos.x, 32, 9999), y: clamp(st.pos.y, 8, 9999), z: 0 };
          st.corePulse = 1;
        } else if (travel > 98 && st.variant === 'limbo') {
          st.bodyZVel += 95; // springy vault across rows
        }
      } else if (type === 'scan' && t) {
        st.corePulse = Math.max(st.corePulse, 0.78);
        st.radarWave = 1;
        st.tokenScanAt = -1;
      } else if (type === 'activity') {
        st.corePulse = Math.max(st.corePulse, 0.85);
        st.radarWave = 1;
        st.patrolUntil = 0;
        st.tokenScanAt = -1;
      } else if (type === 'char' && t && payload.ch && payload.ch !== ' ') {
        const isDel = payload.mode === 'del';
        st.corePulse = Math.max(st.corePulse, 0.65);
        st.bodyZVel -= 14;
        if (payload.index % 2 === 0) {
          fx?.pushParticle?.({
            kind: isDel ? 'slash' : (payload.index % 4 === 0 ? 'glyph' : 'mote'),
            glyph: payload.index % 4 === 0 ? payload.ch : null,
            x: t.x, y: t.y,
            vx: (Math.random() - 0.5) * 48, vy: -16 - Math.random() * 28,
            gravity: 48, drag: 0.91, size: isDel ? 2.4 : 2.1,
            rot: (Math.random() - 0.5) * 1.4, vrot: (Math.random() - 0.5) * 4,
            life: 0, maxLife: 0.38,
            color: isDel ? '#ff2ea6' : (payload.index % 4 === 0 ? '#00e5ff' : '#34d399'),
          });
        }
      } else if (type === 'insert' && t) {
        st.corePulse = 1;
        st.harvestPops.length = 0;
        st.tokenScanAt = -1;
        fx?.emitWave?.(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 260), '#00e5ff');
        fx?.emitBurst?.(t.rowLeft + 18, t.rowY, 6, ['#00e5ff', '#a855f7', '#34d399'], { speed: 0.72 });
      } else if (type === 'collapse' || type === 'glide') {
        st.harvestPops.length = 0;
        st.fadingBoxes.length = 0;
        st.tokenScanAt = -1;
      } else if (type === 'lineComplete' && t) {
        st.corePulse = Math.max(st.corePulse, 0.7);
        fx?.emitRing?.(t.x, t.y, '#34d399', 13);
      }
    },

    step(st, env, fx) {
      const v = env?.variant || st.variant || 'prism';
      if (v !== st.variant) {
        st.variant = v;
        if (v === 'centipede' && !st.centipede) st.centipede = createCentipedeData(st.pos, st.angle);
        if (v === 'walknet' && !st.walknet) st.walknet = createWalknetData(st.pos, st.angle);
        if (v === 'limbo' && !st.limbo) st.limbo = createLimboData(st.pos, st.angle);
      }
      if (v === 'centipede') return stepCentipede(st, env);
      if (v === 'walknet') return stepWalknet(st, env);
      if (v === 'limbo') return stepLimbo(st, env);

      // Default: 'prism' & 'carbon' 3D Arachnid Spider Engine
      const { dt, time, anchor, target, casting, viewport, isLight, mode, activityPhase, reducedMotion } = env;
      const vpW = viewport?.width || 320;
      const vpH = viewport?.height || 320;
      const pal = getPalette(isLight);

      if (time - st.tokenScanAt >= 0.125 || st.tokenScanAt < 0) {
        st.tokenScanAt = time;
        st.tokens = scanVisibleTokens(viewport?.el, vpW, vpH, pal, target);
      }

      st.prevVel.x = st.vel.x;
      st.prevVel.y = st.vel.y;

      if (st.grapple && !reducedMotion) {
        st.grapple.p = Math.min(1, st.grapple.p + dt / st.grapple.dur);
        const ep = 1 - Math.pow(1 - st.grapple.p, 3);
        const nextX = lerp(st.grapple.from.x, anchor.x, ep);
        const nextY = lerp(st.grapple.from.y, anchor.y, ep);
        st.vel.x = (nextX - st.pos.x) / Math.max(0.008, dt);
        st.vel.y = (nextY - st.pos.y) / Math.max(0.008, dt);
        st.pos.x = nextX;
        st.pos.y = nextY;
        st.bodyZ = BASE_BODY_Z + Math.sin(st.grapple.p * Math.PI) * 14;
        if (st.grapple.p >= 1) {
          st.grapple = null;
          st.bodyZVel = -55;
          st.radarWave = 1;
          fx?.emitRing?.(st.pos.x, st.pos.y, v === 'carbon' ? pal.amber : pal.cyan, 18);
        }
      } else {
        const dx = anchor.x - st.pos.x, dy = anchor.y - st.pos.y;
        const d = Math.hypot(dx, dy);
        const dvx = d > 1.5 ? (dx / d) * Math.min(320, d * 8.2) : 0;
        const dvy = d > 1.5 ? (dy / d) * Math.min(320, d * 8.2) : 0;
        st.vel.x = lerp(st.vel.x, dvx, clamp(dt * 12, 0, 1));
        st.vel.y = lerp(st.vel.y, dvy, clamp(dt * 12, 0, 1));
        st.pos.x += st.vel.x * dt;
        st.pos.y += st.vel.y * dt;
      }

      const spd = Math.hypot(st.vel.x, st.vel.y);
      const accX = (st.vel.x - st.prevVel.x) / Math.max(0.008, dt);
      const accY = (st.vel.y - st.prevVel.y) / Math.max(0.008, dt);
      const lookX = spd > 42 ? st.pos.x + st.vel.x : (anchor.lookX ?? target.x);
      const lookY = spd > 42 ? st.pos.y + st.vel.y : (anchor.lookY ?? target.y);
      const angDelta = wrapAngle(Math.atan2(lookY - st.pos.y, lookX - st.pos.x) - st.angle);
      st.angle = wrapAngle(st.angle + angDelta * clamp(dt * 12.5, 0, 1));
      st.abdomenAngle = wrapAngle(st.abdomenAngle + wrapAngle(st.angle - st.abdomenAngle) * clamp(dt * 7.2, 0, 1));

      const otherGroup = st.activeGroup === 0 ? 1 : 0;
      const otherStepping = st.legs.some((l, i) => LEG_CFGS[i].group === otherGroup && l.stepping);
      let anyTriggered = false;

      const claimedKeys = new Set();
      for (let i = 0; i < st.legs.length; i++) {
        if (st.legs[i].token?.key) claimedKeys.add(st.legs[i].token.key);
      }

      if (st.tokens.length > 0) {
        const byKey = new Map();
        for (let k = 0; k < st.tokens.length; k++) byKey.set(st.tokens[k].key, st.tokens[k]);
        for (let i = 0; i < st.legs.length; i++) {
          if (!st.legs[i].stepping && st.legs[i].token) {
            const fresh = byKey.get(st.legs[i].token.key);
            if (fresh) st.legs[i].token = fresh;
          }
        }
        for (let i = 0; i < st.harvestPops.length; i++) {
          const hp = st.harvestPops[i];
          const fresh = hp.key ? byKey.get(hp.key) : null;
          if (fresh && fresh.stable) { hp.x = fresh.x; hp.y = fresh.y; hp.w = fresh.w; hp.h = fresh.h; }
        }
      }

      let fidgetLegId = -1;
      if (!st.grapple && !casting && spd < 8 && time >= st.idleFidgetAt && !reducedMotion) {
        st.idleFidgetAt = time + 2.4 + Math.random() * 1.8;
        fidgetLegId = Math.floor(Math.random() * 4);
      }

      let groundedCount = 0, supportBiasX = 0, supportBiasY = 0, avgStretch = 0;
      for (let i = 0; i < LEG_CFGS.length; i++) {
        const cfg = LEG_CFGS[i], leg = st.legs[i];
        const ideal = localToWorld({ x: st.pos.x + st.vel.x * 0.085, y: st.pos.y + st.vel.y * 0.085 }, st.angle, cfg.rest);
        leg.settle = Math.max(0, leg.settle - dt * 5.5);

        if (st.grapple) {
          const tucked = localToWorld(st.pos, st.angle, { x: cfg.rest.x * 0.56 - 8, y: cfg.rest.y * 0.65 });
          leg.foot.x = lerp(leg.foot.x, tucked.x, clamp(dt * 18, 0, 1));
          leg.foot.y = lerp(leg.foot.y, tucked.y, clamp(dt * 18, 0, 1));
          leg.foot.z = lerp(leg.foot.z, 11, clamp(dt * 16, 0, 1));
          leg.stepping = false; leg.token = null;
          continue;
        }

        if (leg.stepping) {
          if (leg.delay > 0) {
            leg.delay = Math.max(0, leg.delay - dt);
            groundedCount++;
          } else {
            leg.p = Math.min(1, leg.p + dt / 0.13);
            const ep = leg.p < 0.5 ? 2 * leg.p * leg.p : 1 - Math.pow(-2 * leg.p + 2, 2) / 2;
            leg.foot.x = lerp(leg.start.x, leg.target.x, ep);
            leg.foot.y = lerp(leg.start.y, leg.target.y, ep);
            const stepSpan = dist(leg.start, leg.target);
            leg.foot.z = Math.sin(leg.p * Math.PI) * clamp(9 + stepSpan * 0.18, 9, 18);

            if (leg.p >= 1) {
              leg.stepping = false; leg.foot.z = 0; leg.settle = 1;
              st.bodyZVel -= 16;
              st.touchRipples.push({ x: leg.foot.x, y: leg.foot.y, color: v === 'carbon' ? (i < 4 ? pal.cyan : pal.amber) : (leg.color || defaultLegColor(i, pal)), life: 0, maxLife: 0.30 });
              if (st.touchRipples.length > 14) st.touchRipples.shift();

              if (leg.token) {
                leg.color = leg.token.color;
                st.graphNodes.push({ x: leg.foot.x, y: leg.foot.y, color: leg.token.color, life: 0, maxLife: 3.0 });
                if (st.graphNodes.length > 10) st.graphNodes.shift();
                if (!reducedMotion && st.packets.length < 14) {
                  st.packets.push({ legId: i, p: 0, speed: 2.7 + Math.random(), color: leg.token.color });
                }
                const lastH = st.harvestedKeys.get(leg.token.key) ?? -99;
                if (!reducedMotion && i <= 3 && leg.token.stable && time - lastH > 2.6 && st.harvestPops.length < 2 && leg.token.text.length >= 2 && leg.token.text.length <= 22) {
                  st.harvestedKeys.set(leg.token.key, time);
                  if (st.harvestedKeys.size > 48) st.harvestedKeys.delete(st.harvestedKeys.keys().next().value);
                  st.harvestPops.push({
                    key: leg.token.key, x: leg.token.x, y: leg.token.y, w: leg.token.w, h: leg.token.h,
                    text: leg.token.text, kind: leg.token.kind, color: leg.token.color, life: 0, maxLife: 0.74,
                  });
                  st.corePulse = Math.max(st.corePulse, 0.75);
                }
              }
            }
          }
        } else {
          groundedCount++;
          const footLoc = worldToLocal(st.pos, st.angle, leg.foot);
          supportBiasX += footLoc.x; supportBiasY += footLoc.y;
          avgStretch += dist(st.pos, leg.foot);
          const err = dist(leg.foot, ideal);
          const wantFidget = i === fidgetLegId && !otherStepping;
          if (wantFidget || footLoc.y * cfg.side < 10 || (err > (leg.token ? 26 : 20) && (cfg.group === st.activeGroup || !otherStepping || err > 42))) {
            if (leg.token) {
              st.fadingBoxes.push({ x: leg.token.x, y: leg.token.y, w: leg.token.w, h: leg.token.h, color: leg.token.color, life: 0, maxLife: 0.75 });
              if (st.fadingBoxes.length > 14) st.fadingBoxes.shift();
              claimedKeys.delete(leg.token.key);
            }
            const maxReachXY = (cfg.femur + cfg.tibia) * 0.84;
            let bestTok = null, bestAnchor = null, bestScore = Infinity;
            for (let k = 0; k < st.tokens.length; k++) {
              const tok = st.tokens[k];
              if (claimedKeys.has(tok.key) || Math.hypot(tok.cx - ideal.x, tok.cy - ideal.y) > 64) continue;
              const pt = pickTokenAnchorPoint(tok, st.pos, st.angle, cfg.side);
              if (!pt) continue;
              const ptLoc = worldToLocal(st.pos, st.angle, pt);
              if (Math.abs(ptLoc.x - cfg.rest.x) > 42) continue;
              const dBody = dist(st.pos, pt);
              if (dBody > maxReachXY || dBody < 28) continue;
              const score = dist(ideal, pt) + (tok.stable ? 0 : 12) + (tok.kind === 'SYM' ? 4 : 0);
              if (score < bestScore) { bestScore = score; bestTok = tok; bestAnchor = pt; }
            }
            leg.stepping = true; leg.p = 0; leg.delay = wantFidget ? 0 : cfg.stagger;
            leg.start = { x: leg.foot.x, y: leg.foot.y };
            if (bestTok && bestAnchor) {
              leg.target = bestAnchor; leg.token = bestTok; leg.onCode = true; leg.color = bestTok.color;
              claimedKeys.add(bestTok.key);
            } else {
              leg.target = { x: ideal.x + (wantFidget ? (Math.random() - 0.5) * 10 : 0), y: ideal.y + (wantFidget ? (Math.random() - 0.5) * 8 : 0) };
              leg.token = null; leg.onCode = Math.abs(ideal.y - (target.rowY ?? target.y)) < 18 && ideal.x < target.x + 20;
              leg.color = defaultLegColor(cfg.id, pal);
            }
            anyTriggered = true;
          }
        }
      }
      if (anyTriggered) st.activeGroup = otherGroup;

      if (!st.grapple) {
        const meanStretch = groundedCount > 0 ? avgStretch / groundedCount : 48;
        const targetZ = clamp(BASE_BODY_Z - clamp((meanStretch - 46) * 0.14, -2.5, 4.5) - (8 - groundedCount) * 0.45 + Math.sin(time * 2.9) * 1.15, 12.5, 25);
        st.bodyZVel += ((targetZ - st.bodyZ) * 140 - st.bodyZVel * 13.5) * dt;
        st.bodyZ = clamp(st.bodyZ + st.bodyZVel * dt, 10, 32);
        const cA = Math.cos(st.angle), sA = Math.sin(st.angle);
        const localAccFwd = accX * cA + accY * sA;
        const supportPitch = groundedCount > 0 ? clamp((supportBiasX / groundedCount) * 0.004, -0.1, 0.1) : 0;
        const supportRoll = groundedCount > 0 ? clamp((supportBiasY / groundedCount) * 0.004, -0.12, 0.12) : 0;
        st.pitch = lerp(st.pitch, clamp(-localAccFwd * 0.00025 + supportPitch + (casting ? 0.09 : 0), -0.24, 0.24), clamp(dt * 9.5, 0, 1));
        st.roll = lerp(st.roll, clamp(angDelta * 0.34 - supportRoll, -0.28, 0.28), clamp(dt * 9.5, 0, 1));
      }

      if (casting) st.weavePhase += dt * 13;
      st.corePulse = Math.max(0, st.corePulse - dt * 2.2);
      st.radarWave = Math.max(0, st.radarWave - dt * 1.45);
      if (activityPhase === 'searching' || activityPhase === 'browsing') {
        if (st.radarWave <= 0.02) st.radarWave = 1;
      }

      for (let i = st.packets.length - 1; i >= 0; i--) {
        st.packets[i].p += dt * st.packets[i].speed;
        if (st.packets[i].p >= 1) { st.corePulse = Math.max(st.corePulse, 0.48); st.packets.splice(i, 1); }
      }
      for (const arr of [st.touchRipples, st.fadingBoxes, st.harvestPops, st.graphNodes]) {
        for (let i = arr.length - 1; i >= 0; i--) {
          arr[i].life += dt;
          if (arr[i].life >= arr[i].maxLife) arr.splice(i, 1);
        }
      }

      const headCrown = project3D(st.pos.x, st.pos.y, st.bodyZ + 13);
      st.headScreenPos = { x: headCrown.x, y: headCrown.y };

      const pedicelPivot = transformLocal3D([-4.2, 0, 1.6], { x: st.pos.x, y: st.pos.y, z: st.bodyZ }, st.angle, st.pitch, st.roll, 1);
      const spinneret3D = transformLocal3D([-29.0, 0, 1.2], pedicelPivot, st.abdomenAngle, st.pitch * 0.8, st.roll * 1.1, 1);
      if (dist(st.silkAnchor, spinneret3D) > 205) {
        st.silkAnchor = { x: clamp(st.pos.x + (st.pos.x > vpW * 0.5 ? 24 : -24), 24, vpW - 24), y: Math.max(0, st.pos.y - 96), z: 0 };
      } else if (st.silkAnchor.y <= 4) {
        st.silkAnchor.x = lerp(st.silkAnchor.x, clamp(st.pos.x, 48, vpW - 48), clamp(dt * 1.4, 0, 1));
      }
      stepSilkRope(st.silkRope, st.silkAnchor, spinneret3D, dt, time);
      if ((activityPhase === 'error' || mode === 'del') && !reducedMotion) {
        st.corePulse = Math.max(st.corePulse, 0.55 + 0.35 * Math.sin(time * 18));
      }
    },

    render(ctx, st, env) {
      const v = env?.variant || st.variant || 'prism';
      if (v === 'centipede') {
        if (!st.centipede) st.centipede = createCentipedeData(st.pos, st.angle);
        return renderCentipede(ctx, st, env);
      }
      if (v === 'walknet') {
        if (!st.walknet) st.walknet = createWalknetData(st.pos, st.angle);
        return renderWalknet(ctx, st, env);
      }
      if (v === 'limbo') {
        if (!st.limbo) st.limbo = createLimboData(st.pos, st.angle);
        return renderLimbo(ctx, st, env);
      }

      const isCarbon = v === 'carbon';
      const { time, mode, casting, target, isLight, activityPhase, reducedMotion } = env;
      const pal = getPalette(isLight);
      const isDel = mode === 'del';
      const isErr = activityPhase === 'error';
      const isRun = activityPhase === 'running';
      const isSearch = activityPhase === 'searching' || activityPhase === 'browsing';
      const isMcp = activityPhase === 'mcp' || activityPhase === 'delegating';
      const isErrOrDel = isErr || isDel;

      const primaryAccent = isErrOrDel ? pal.rose : isRun ? pal.amber : isMcp ? pal.violet : mode === 'done' ? pal.mint : (isCarbon ? pal.amber : pal.cyan);
      const secondaryAccent = isErrOrDel ? pal.magenta : isSearch ? pal.blue : isRun ? pal.mint : (isCarbon ? pal.cyan : pal.magenta);
      const edgeColors = [st.legs[0]?.color || primaryAccent, st.legs[1]?.color || secondaryAccent, st.legs[4]?.color || pal.violet, primaryAccent];

      const breath = 1 + Math.sin(time * 3.1) * 0.025 + st.corePulse * 0.038;
      const bodyPivot = { x: st.pos.x, y: st.pos.y, z: st.bodyZ };
      const thorax3D = THORAX_VERTS.map((vt) => transformLocal3D(vt, bodyPivot, st.angle, st.pitch, st.roll, breath));
      const pedicelPivot = thorax3D[6];
      const abdomen3D = ABDOMEN_VERTS.map((vt) => transformLocal3D(vt, pedicelPivot, st.abdomenAngle, st.pitch * 0.85, st.roll * 1.12, breath));
      const core3D = CORE_VERTS.map((vt) => transformLocal3D(vt, pedicelPivot, st.abdomenAngle + time * 0.9, st.pitch * 0.6, st.roll, 1 + st.corePulse * 0.26));

      const solvedLegs = LEG_CFGS.map((cfg, i) => {
        const hip3D = transformLocal3D([cfg.mount.x, cfg.mount.y, cfg.mount.z], bodyPivot, st.angle, st.pitch, st.roll, breath);
        return solveVerticalArachnidIK(hip3D, st.legs[i].foot, cfg.coxa, cfg.femur, cfg.tibia);
      });

      // LAYER 0: Ground Shadows (Wireframe+Soft for Prism; Soft Studio Shadow for Carbon)
      ctx.save();
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (let i = 0; i < solvedLegs.length; i++) {
        const sl = solvedLegs[i];
        const sH = projectShadow(sl.hip3D.x, sl.hip3D.y, sl.hip3D.z);
        const sC = projectShadow(sl.coxaEnd.x, sl.coxaEnd.y, sl.coxaEnd.z);
        const sK = projectShadow(sl.knee3D.x, sl.knee3D.y, sl.knee3D.z);
        const sF = projectShadow(sl.foot3D.x, sl.foot3D.y, sl.foot3D.z);
        ctx.strokeStyle = pal.shadowFill; ctx.lineWidth = isCarbon ? 4.2 : 3.2;
        ctx.beginPath(); ctx.moveTo(sH.x, sH.y); ctx.lineTo(sC.x, sC.y); ctx.lineTo(sK.x, sK.y); ctx.lineTo(sF.x, sF.y); ctx.stroke();
        if (!isCarbon) {
          ctx.strokeStyle = pal.shadowWire; ctx.lineWidth = 0.95; ctx.stroke();
        }
        ctx.fillStyle = pal.shadowFoot;
        ctx.beginPath(); ctx.ellipse(sF.x, sF.y, 2.4, 1.4, 0, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      drawMeshGroundShadow(ctx, abdomen3D, ABDOMEN_EDGES, [0, 1, 3, 5, 7, 6, 4, 2], pal, !isCarbon);
      drawMeshGroundShadow(ctx, thorax3D, THORAX_EDGES, [0, 1, 3, 6, 4, 2], pal, !isCarbon);

      // LAYER 1: Graph Trail, Radar Wave, Extruded Token Prisms & Contact Rings
      if (!isCarbon && st.graphNodes.length >= 2) {
        ctx.save();
        for (let i = 1; i < st.graphNodes.length; i++) {
          const a = st.graphNodes[i - 1], b = st.graphNodes[i];
          if (dist(a, b) > 180) continue;
          const fade = Math.min(1 - a.life / a.maxLife, 1 - b.life / b.maxLife);
          if (fade <= 0.02) continue;
          ctx.strokeStyle = b.color; ctx.globalAlpha = fade * (isLight ? 0.28 : 0.24); ctx.lineWidth = 0.8;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
        ctx.restore();
      }

      if (st.radarWave > 0.02 && !reducedMotion) {
        const p = 1 - st.radarWave;
        const radX = 24 + p * 84, radY = radX * 0.72;
        ctx.save();
        ctx.strokeStyle = primaryAccent; ctx.globalAlpha = st.radarWave * (isLight ? 0.34 : 0.38); ctx.lineWidth = 1.05;
        ctx.beginPath();
        for (let s = 0; s < 8; s++) {
          const a = (s * Math.PI) / 4 + time * 0.35;
          const px = st.pos.x + Math.cos(a) * radX, py = st.pos.y + Math.sin(a) * radY;
          if (s === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath(); ctx.stroke(); ctx.restore();
      }

      for (let i = 0; i < st.fadingBoxes.length; i++) {
        const fb = st.fadingBoxes[i];
        drawExtrudedTokenPrism(ctx, fb.x - 2, fb.y - 1, fb.w + 4, fb.h + 2, fb.color, (1 - fb.life / fb.maxLife) * 0.52, 4.0, isLight);
      }
      const drawnActiveKeys = new Set();
      for (let i = 0; i < st.legs.length; i++) {
        const tok = st.legs[i].token;
        if (!tok || drawnActiveKeys.has(tok.key)) continue;
        drawnActiveKeys.add(tok.key);
        drawExtrudedTokenPrism(ctx, tok.x - 2.5, tok.y - 1.5, tok.w + 5, tok.h + 3, isErrOrDel ? pal.rose : tok.color, isLight ? 0.88 : 0.94, 4.8, isLight);
      }

      ctx.save();
      for (let i = 0; i < solvedLegs.length; i++) {
        const sl = solvedLegs[i], leg = st.legs[i];
        if (sl.foot3D.z > 2.0) continue;
        const col = isErrOrDel ? pal.rose : isCarbon ? (i < 4 ? pal.cyan : pal.amber) : (leg.color || defaultLegColor(i, pal));
        const rBase = leg.token ? 5.2 : 4.2;
        ctx.strokeStyle = col; ctx.globalAlpha = isLight ? 0.58 : 0.72;
        ctx.lineWidth = isCarbon ? 1.3 : 1.0;
        if (isCarbon) ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.ellipse(sl.foot3D.x, sl.foot3D.y, rBase, rBase * 0.56, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
      }
      for (let i = 0; i < st.touchRipples.length; i++) {
        const tr = st.touchRipples[i], p = tr.life / tr.maxLife, r = 3.0 + p * 6.5;
        ctx.strokeStyle = tr.color; ctx.globalAlpha = (1 - p) * (isLight ? 0.42 : 0.52); ctx.lineWidth = 0.85;
        ctx.beginPath(); ctx.ellipse(tr.x, tr.y, r, r * 0.56, 0, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();

      // LAYER 2: 3D Silk Tether + Back Legs
      if (st.silkRope && st.silkRope.length >= 2) {
        ctx.save();
        ctx.strokeStyle = isLight ? 'rgba(2, 132, 199, 0.30)' : (isCarbon ? 'rgba(251, 146, 60, 0.28)' : 'rgba(0, 229, 255, 0.30)');
        ctx.lineWidth = 0.95;
        const r0 = project3D(st.silkRope[0].x, st.silkRope[0].y, st.silkRope[0].z);
        ctx.beginPath(); ctx.moveTo(r0.x, r0.y);
        for (let i = 1; i < st.silkRope.length; i++) {
          const rp = project3D(st.silkRope[i].x, st.silkRope[i].y, st.silkRope[i].z);
          ctx.lineTo(rp.x, rp.y);
        }
        ctx.stroke(); ctx.restore();
      }

      if (st.grapple) {
        const gFrom = project3D(st.pos.x, st.pos.y, st.bodyZ);
        const gTo = project3D(st.grapple.to.x, st.grapple.to.y, 0);
        ctx.save();
        ctx.strokeStyle = st.grapple.color; ctx.globalAlpha = 0.88; ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 3]); ctx.beginPath(); ctx.moveTo(gFrom.x, gFrom.y); ctx.lineTo(gTo.x, gTo.y); ctx.stroke();
        ctx.setLineDash([]);
        drawExtrudedTokenPrism(ctx, st.grapple.to.x - 8, st.grapple.to.y - 8, 16, 16, st.grapple.color, 0.92, 6, isLight);
        ctx.restore();
      }

      const backLegIds = [], frontLegIds = [];
      for (let i = 0; i < solvedLegs.length; i++) {
        const avgY = (solvedLegs[i].knee3D.y + solvedLegs[i].foot3D.y) * 0.5;
        if (avgY < st.pos.y) backLegIds.push({ i, y: avgY }); else frontLegIds.push({ i, y: avgY });
      }
      backLegIds.sort((a, b) => a.y - b.y);
      frontLegIds.sort((a, b) => a.y - b.y);

      const legScreenPts = new Array(LEG_CFGS.length);
      for (let k = 0; k < backLegIds.length; k++) {
        const idx = backLegIds[k].i;
        legScreenPts[idx] = draw3DSpiderLeg(ctx, solvedLegs[idx], st.legs[idx], pal, isLight, isErrOrDel, time, idx, reducedMotion, isCarbon);
      }

      // LAYER 3: 3D Polyhedron Body
      const renderAbd = () => {
        drawVolumetricMesh(ctx, abdomen3D, ABDOMEN_FACES, ABDOMEN_EDGES, edgeColors, pal, isLight, isErrOrDel, isCarbon);
        if (!isCarbon) {
          const pCore = core3D.map((vt) => project3D(vt.x, vt.y, vt.z));
          ctx.save();
          ctx.strokeStyle = primaryAccent; ctx.globalAlpha = (isLight ? 0.65 : 0.78) + st.corePulse * 0.22; ctx.lineWidth = 1.0;
          ctx.beginPath();
          for (let i = 0; i < CORE_EDGES.length; i++) {
            const [u, vIdx] = CORE_EDGES[i];
            ctx.moveTo(pCore[u].x, pCore[u].y); ctx.lineTo(pCore[vIdx].x, pCore[vIdx].y);
          }
          ctx.stroke();
          const cg = project3D((core3D[0].x + core3D[1].x) * 0.5, (core3D[0].y + core3D[1].y) * 0.5, (core3D[0].z + core3D[1].z) * 0.5);
          ctx.fillStyle = primaryAccent; ctx.globalAlpha = (isLight ? 0.24 : 0.36) + st.corePulse * 0.32;
          ctx.beginPath(); ctx.arc(cg.x, cg.y, 4.2 + st.corePulse * 2.4, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        }
      };

      const renderThx = () => {
        drawVolumetricMesh(ctx, thorax3D, THORAX_FACES, THORAX_EDGES, edgeColors, pal, isLight, isErrOrDel, isCarbon);
        const palp = casting ? Math.sin(st.weavePhase * 1.5) * 0.26 : Math.sin(time * 3.1) * 0.08;
        ctx.save();
        for (const side of [-1, 1]) {
          const c0 = transformLocal3D([11.4, side * 2.8,  0.4], bodyPivot, st.angle, st.pitch, st.roll, breath);
          const c1 = transformLocal3D([16.8, side * 4.8, -2.0], bodyPivot, st.angle + side * palp, st.pitch, st.roll, breath);
          const c2 = transformLocal3D([19.2, side * 2.2, -5.2], bodyPivot, st.angle + side * palp, st.pitch, st.roll, breath);
          const p0 = project3D(c0.x, c0.y, c0.z), p1 = project3D(c1.x, c1.y, c1.z), p2 = project3D(c2.x, c2.y, c2.z);
          ctx.strokeStyle = side < 0 ? primaryAccent : secondaryAccent;
          ctx.globalAlpha = 0.94; ctx.lineWidth = isCarbon ? 1.5 : 1.25;
          ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
          ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(p2.x, p2.y, 1.1, 0, Math.PI * 2); ctx.fill();
        }
        const eyeSpec = isCarbon
          ? [[12.2, -2.0, 1.5, 1.5, pal.cyan], [12.2, 2.0, 1.5, 1.5, pal.amber], [10.4, -3.9, 2.0, 1.1, pal.cyan], [10.4, 3.9, 2.0, 1.1, pal.amber]]
          : [[11.8, -1.9, 1.5, 1.35, primaryAccent], [11.8, 1.9, 1.5, 1.35, secondaryAccent], [10.0, -3.7, 2.0, 0.95, pal.mint], [10.0, 3.7, 2.0, 0.95, pal.violet]];
        for (const [ex, ey, ez, er, col] of eyeSpec) {
          const e3 = transformLocal3D([ex, ey, ez], bodyPivot, st.angle, st.pitch, st.roll, breath);
          const pe = project3D(e3.x, e3.y, e3.z);
          ctx.fillStyle = col; ctx.globalAlpha = 0.98;
          ctx.beginPath(); ctx.arc(pe.x, pe.y, er, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      };

      if ((abdomen3D[3].y + abdomen3D[4].y) * 0.5 <= (thorax3D[1].y + thorax3D[2].y) * 0.5) { renderAbd(); renderThx(); }
      else { renderThx(); renderAbd(); }

      // LAYER 4: Front Legs
      for (let k = 0; k < frontLegIds.length; k++) {
        const idx = frontLegIds[k].i;
        legScreenPts[idx] = draw3DSpiderLeg(ctx, solvedLegs[idx], st.legs[idx], pal, isLight, isErrOrDel, time, idx, reducedMotion, isCarbon);
      }

      // LAYER 5: Packets, Caret Beams & Harvest Badges
      if (st.packets.length > 0) {
        ctx.save();
        for (let i = 0; i < st.packets.length; i++) {
          const pk = st.packets[i], sp = legScreenPts[pk.legId];
          if (!sp) continue;
          const t = pk.p < 0.55 ? pk.p / 0.55 : (pk.p - 0.55) / 0.45;
          const a = pk.p < 0.55 ? sp.pFoot : sp.pKnee, b = pk.p < 0.55 ? sp.pKnee : sp.pHip;
          const px = lerp(a.x, b.x, t), py = lerp(a.y, b.y, t);
          ctx.fillStyle = pk.color; ctx.globalAlpha = 0.34; ctx.beginPath(); ctx.arc(px, py, 4.2, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#ffffff'; ctx.globalAlpha = 0.96; ctx.beginPath(); ctx.arc(px, py, 1.75, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }

      if (casting) {
        const l3 = transformLocal3D([18.8, -2.6, -4.8], bodyPivot, st.angle, st.pitch, st.roll, breath);
        const r3 = transformLocal3D([18.8,  2.6, -4.8], bodyPivot, st.angle, st.pitch, st.roll, breath);
        drawCaretBeams(ctx, project3D(l3.x, l3.y, l3.z), project3D(r3.x, r3.y, r3.z), target, isDel, pal, isLight, time);
      }
      drawHarvestPops(ctx, st.harvestPops, isLight);
    },
  });
})();
