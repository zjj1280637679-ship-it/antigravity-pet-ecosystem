(() => {
  const reg = window.LiveCanvasPetRegistry;
  if (!reg) return;
  const { clamp, lerp, dist } = reg.math;
  const { drawSparkStar } = reg.draw;

  // Class 1: 精修精灵图 · Sprite Hero (4 Objects: gemini-neon, blackcat, gemini-classic, warrior)
  //   - gemini-neon    (default): Authentic Gemini Neon 4-state transparent sprite + neon voxel formula VFX
  //   - blackcat:                 Heterochromia cyber blackcat across all poses (never flipped)
  //   - gemini-classic:           Classic 4-state Gemini transparent sprites + soft blue-violet starlight VFX
  //   - warrior:                  M10 Ironclad Vanguard 6-state transparent sprites + L8 orthogonal right-angle ladder climb
  const VARIANTS = [
    {
      id: 'gemini-neon',
      name: '霓虹猫耳娘',
      shortName: '霓虹猫娘',
      tagline: '双子星 Neon · 黑猫跃迁/双侧符阵',
      accent: '#38BDF8',
      accentLight: '#0284C7',
      icon: '❖',
      previewAsset: 'assets/gemini-neon/neon_sideA_idle.png',
      isDefault: true,
    },
    {
      id: 'blackcat',
      name: '霓虹异瞳黑猫',
      shortName: '异瞳黑猫',
      tagline: '异瞳赛博黑猫 · 全姿态常驻/星芒符阵',
      accent: '#22D3EE',
      accentLight: '#0891B2',
      icon: '🐈‍⬛',
      previewAsset: 'assets/gemini-neon/neon_blackcat_idle.png',
    },
    {
      id: 'gemini-classic',
      name: '双子星芒 · 经典',
      shortName: '经典双子',
      tagline: '经典透明精灵 · 蓝紫星芒公式光效',
      accent: '#818CF8',
      accentLight: '#4F46E5',
      icon: '✦',
      previewAsset: 'assets/gemini-classic/gemini_sideA_idle.png',
    },
    {
      id: 'warrior',
      name: '铁壁狂战 · 肌肉男战士',
      shortName: '铁壁狂战',
      tagline: '6 态纯透明精灵 · L8 直角光梯/熔岩重斩',
      accent: '#F97316',
      accentLight: '#EA580C',
      icon: '⚔',
      previewAsset: 'assets/warrior/warrior_idle.png',
    },
  ];

  // ============================================================================
  // M10 IRONCLAD WARRIOR ENGINE (6 Transparent PNGs × L8 Orthogonal Stair × 100% Math VFX)
  // ============================================================================
  const WARRIOR_FILES = {
    idle: 'assets/warrior/warrior_idle.png',
    strike: 'assets/warrior/warrior_strike.png',
    sprint: 'assets/warrior/warrior_sprint.png',
    climb: 'assets/warrior/warrior_climb.png',
    guard: 'assets/warrior/warrior_guard.png',
    leap: 'assets/warrior/warrior_leap.png',
  };

  const warriorCache = {};
  let warriorPreloadStarted = false;

  function resolveExtAsset(rel) {
    if (typeof window !== 'undefined' && window.LiveCanvasPetAssets?.extAsset) {
      return window.LiveCanvasPetAssets.extAsset(rel, 'pet-stage-fx');
    }
    return `/api/ext-asset?id=pet-stage-fx&file=${encodeURIComponent(rel)}`;
  }

  function ensureWarriorSpritesLoaded() {
    if (warriorPreloadStarted || typeof Image === 'undefined') return;
    warriorPreloadStarted = true;
    for (const [key, rel] of Object.entries(WARRIOR_FILES)) {
      const img = new Image();
      img.decoding = 'async';
      img.src = resolveExtAsset(rel);
      warriorCache[key] = img;
    }
  }

  function getWarriorSprite(key) {
    ensureWarriorSpritesLoaded();
    const img = warriorCache[key] || warriorCache.idle;
    if (img && img.complete && img.naturalWidth > 0) return img;
    return null;
  }

  // Strict Zero-Diagonal L8 Orthogonal Stair-Stepper Solver (dx * dy === 0 guaranteed on every step!)
  // Always climbs/descends vertically onto targetY first, triggers a crisp 65ms 90° pivot spark,
  // then sprints purely horizontally along targetY.
  function stepOrthogonalStair(stair, targetX, targetY, dt, speedX = 165, speedY = 148, cornerPauseSec = 0.065) {
    const x = Number(stair.x) || 0;
    const y = Number(stair.y) || 0;
    const prevAxis = stair.axis || 'idle';
    let cornerTimer = Math.max(0, Number(stair.cornerTimer) || 0);
    let cornerX = Number.isFinite(stair.cornerX) ? stair.cornerX : x;
    let cornerY = Number.isFinite(stair.cornerY) ? stair.cornerY : targetY;
    let startX = Number.isFinite(stair.startX) ? stair.startX : x;
    let startY = Number.isFinite(stair.startY) ? stair.startY : y;

    const safeDt = Math.max(0.001, Number(dt) || 0.016);
    const vxMag = Math.max(1, Number(speedX) || 165);
    const vyMag = Math.max(1, Number(speedY) || 148);
    const eps = 1.5;

    const remY = targetY - y;
    const remX = targetX - x;

    // Maintain crisp 65ms 90° pivot pause if floor hasn't changed
    if (cornerTimer > 0 && Math.abs(remY) <= eps) {
      const nextTimer = Math.max(0, cornerTimer - safeDt);
      return {
        x,
        y,
        dx: 0,
        dy: 0,
        vx: 0,
        vy: 0,
        axis: nextTimer > 0 ? 'corner_pause' : Math.abs(remX) > eps ? 'horizontal' : 'idle',
        dirX: remX >= 0 ? 1 : -1,
        dirY: 0,
        cornerSnap: false,
        cornerTimer: nextTimer,
        cornerX,
        cornerY,
        startX,
        startY,
        arrived: false,
      };
    }

    // Stage 1: Pure Vertical Climb / Descend onto Target Plane (dx === 0)
    if (Math.abs(remY) > eps) {
      if (prevAxis !== 'vertical') {
        startX = x;
        startY = y;
      }
      const dirY = remY > 0 ? 1 : -1;
      const stepY = Math.min(Math.abs(remY), vyMag * safeDt);
      let ny = y + dirY * stepY;
      const arrivedPlane = Math.abs(targetY - ny) <= eps;
      let cornerSnap = false;
      let axis = 'vertical';

      if (arrivedPlane) {
        ny = targetY;
        cornerX = x;
        cornerY = ny;
        if (Math.abs(remX) > 2.5 && cornerPauseSec > 0) {
          cornerSnap = true;
          cornerTimer = cornerPauseSec;
          axis = 'corner_pause';
        } else {
          cornerTimer = 0;
          axis = Math.abs(remX) > eps ? 'horizontal' : 'idle';
        }
      } else {
        cornerX = x;
        cornerY = targetY;
        cornerTimer = 0;
      }

      return {
        x,
        y: ny,
        dx: 0,
        dy: ny - y,
        vx: 0,
        vy: dirY * vyMag,
        axis,
        dirX: 0,
        dirY,
        cornerSnap,
        cornerTimer,
        cornerX,
        cornerY,
        startX,
        startY,
        arrived: arrivedPlane && Math.abs(remX) <= eps,
      };
    }

    // Stage 2: Pure Horizontal Sprint along Target Plane (dy === 0)
    if (Math.abs(remX) > eps) {
      const dirX = remX > 0 ? 1 : -1;
      const stepX = Math.min(Math.abs(remX), vxMag * safeDt);
      let nx = x + dirX * stepX;
      const reached = Math.abs(targetX - nx) <= eps;
      if (reached) nx = targetX;
      return {
        x: nx,
        y,
        dx: nx - x,
        dy: 0,
        vx: dirX * vxMag,
        vy: 0,
        axis: reached ? 'idle' : 'horizontal',
        dirX,
        dirY: 0,
        cornerSnap: false,
        cornerTimer: 0,
        cornerX,
        cornerY,
        startX,
        startY,
        arrived: reached,
      };
    }

    return {
      x,
      y,
      dx: 0,
      dy: 0,
      vx: 0,
      vy: 0,
      axis: 'idle',
      dirX: 0,
      dirY: 0,
      cornerSnap: false,
      cornerTimer: 0,
      cornerX,
      cornerY,
      startX,
      startY,
      arrived: true,
    };
  }

  function createWarriorState(spawnPos) {
    ensureWarriorSpritesLoaded();
    const px = spawnPos?.x ?? 180;
    const py = spawnPos?.y ?? 200;
    return {
      pos: { x: px, y: py },
      headScreenPos: { x: px, y: py - 34 },
      vel: { x: 0, y: 0 },
      facing: 1,
      tilt: 0,
      stridePhase: 0,
      stairPhase: 0,
      slashPhase: 0,
      strikePulse: 0,
      // L8 orthogonal stair-stepper state
      stairAxis: 'idle',
      stairCornerTimer: 0,
      stairCornerFlash: 0,
      stairCornerX: px,
      stairCornerY: py,
      stairStartX: px,
      stairStartY: py,
      stairDirY: 0,
      stairTrailAlpha: 0,
      // Long-hop airborne leap state
      leap: { active: false, p: 1, fromX: px, fromY: py, toX: px, toY: py, cooldown: 0 },
      slashArcs: [],
      embers: [],
    };
  }

  function warriorComputeAnchor(target, vp) {
    const padX = 42;
    const padY = 40;
    let px = target.x + 50;
    let py = target.y - 6;
    const inControls = px > vp.width - 210 && py < 74;
    if (px > vp.width - padX || inControls) {
      px = Math.max(padX + 18, target.x - 50);
      py = target.y - 26;
    }
    if (py < padY + 8) py = Math.min(vp.height - padY, target.y + 44);
    if (py > vp.height - padY) py = Math.max(padY + 12, target.y - 40);
    return {
      x: clamp(px, padX, Math.max(padX, vp.width - padX)),
      y: clamp(py, padY, Math.max(padY, vp.height - padY)),
      lookX: target.x,
      lookY: target.y,
    };
  }

  function warriorOnEvent(st, type, payload, fx) {
    ensureWarriorSpritesLoaded();
    const t = payload?.target;
    const emberCols = ['#F97316', '#FBBF24', '#FB923C', '#FEF3C7'];
    const crimsonCols = ['#E11D48', '#FB7185', '#F97316', '#FDE047'];

    if (type === 'seek' && t) {
      const d = payload.travelDist || 0;
      const dy = Math.abs(t.y - st.pos.y);
      // Long horizontal/arena hop triggers airborne leap; vertical row shifts prefer L8 orthogonal ladder climb!
      if (st.leap.cooldown <= 0 && d >= 220 && dy < 72) {
        st.leap = {
          active: true,
          p: 0.01,
          fromX: st.pos.x,
          fromY: st.pos.y,
          toX: t.x + 50,
          toY: t.y - 6,
          cooldown: 0,
        };
        st.stairAxis = 'idle';
        fx.emitBurst(st.pos.x, st.pos.y + 12, 7, crimsonCols, { speed: 0.9, gravity: 42 });
        fx.emitRing(st.pos.x, st.pos.y + 12, '#F97316', 18);
      }
    } else if (type === 'char' && t && payload.ch && payload.ch !== ' ') {
      const isDel = payload.mode === 'del';
      st.strikePulse = 1;
      if (payload.index % 2 === 0) {
        const cols = isDel ? crimsonCols : emberCols;
        fx.pushParticle({
          kind: payload.index % 4 === 0 ? 'slash' : 'ember',
          x: t.x + (Math.random() - 0.5) * 6,
          y: t.y + (Math.random() - 0.5) * 6,
          vx: (isDel ? -18 : 16) + (Math.random() - 0.5) * 44,
          vy: -18 - Math.random() * 28,
          gravity: 56,
          drag: 0.92,
          size: payload.index % 4 === 0 ? 3.8 : 2.3,
          rot: (Math.random() - 0.5) * 1.4,
          vrot: (Math.random() - 0.5) * 5,
          life: 0,
          maxLife: 0.30 + Math.random() * 0.16,
          color: cols[payload.index % cols.length],
        });
      }
      if (payload.index % 3 === 0) {
        st.slashArcs.push({
          x: t.x,
          y: t.y,
          r: 13 + Math.random() * 7,
          rot: (isDel ? -0.6 : 0.4) + (Math.random() - 0.5) * 0.9,
          life: 0,
          maxLife: 0.24,
          isDel,
        });
        if (st.slashArcs.length > 8) st.slashArcs.shift();
      }
    } else if (type === 'insert' && t) {
      st.strikePulse = 1;
      fx.emitWave(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 260), '#F97316');
      fx.emitBurst(t.rowLeft + 18, t.rowY, 7, emberCols, { speed: 0.92, gravity: 48 });
      fx.emitRing(t.rowLeft + 16, t.rowY, '#FBBF24', 16);
    } else if (type === 'collapse' && t) {
      st.strikePulse = 1;
      fx.emitWave(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 200), '#E11D48');
      fx.emitBurst(t.rowLeft + 18, t.rowY, 6, crimsonCols, { speed: 0.78 });
    } else if (type === 'lineComplete' && t) {
      fx.emitBurst(t.x, t.y, 6, emberCols, { speed: 0.75 });
      fx.emitRing(t.x, t.y, '#F97316', 15);
    } else if (type === 'done') {
      fx.emitBurst(st.pos.x, st.pos.y, 7, emberCols, { speed: 0.8 });
    }
  }

  function warriorStep(st, env, fx) {
    const { dt, anchor, target, casting, mode, reducedMotion } = env;
    const isDel = mode === 'del';
    st.leap.cooldown = Math.max(0, st.leap.cooldown - dt);
    st.strikePulse = Math.max(0, st.strikePulse - dt * 3.4);
    st.stairCornerFlash = Math.max(0, st.stairCornerFlash - dt * 2.8);
    if (casting || st.strikePulse > 0.05) st.slashPhase += dt * 13;

    // 1. Long-hop airborne leap mode
    if (st.leap.active) {
      st.leap.toX = anchor.x;
      st.leap.toY = anchor.y;
      st.leap.p = clamp(st.leap.p + dt / 0.38, 0, 1);
      const p = st.leap.p;
      const ep = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      const arcH = clamp(Math.hypot(st.leap.toX - st.leap.fromX, st.leap.toY - st.leap.fromY) * 0.28, 32, 74);
      const nx = lerp(st.leap.fromX, st.leap.toX, ep);
      const ny = lerp(st.leap.fromY, st.leap.toY, ep) - Math.sin(ep * Math.PI) * arcH;
      st.vel.x = (nx - st.pos.x) / Math.max(0.005, dt);
      st.vel.y = (ny - st.pos.y) / Math.max(0.005, dt);
      st.pos.x = nx;
      st.pos.y = ny;
      st.facing = st.leap.toX >= st.leap.fromX ? 1 : -1;
      st.tilt = clamp(Math.cos(ep * Math.PI) * -0.24 * st.facing, -0.30, 0.30);

      if (!reducedMotion && Math.random() < 0.55 && st.embers.length < 24) {
        st.embers.push({
          x: st.pos.x - st.facing * 8,
          y: st.pos.y + 8,
          vx: -st.facing * 28 + (Math.random() - 0.5) * 18,
          vy: -10 + (Math.random() - 0.5) * 16,
          r: 1.8 + Math.random() * 1.4,
          life: 0,
          maxLife: 0.32,
          color: Math.random() < 0.5 ? '#E11D48' : '#F97316',
        });
      }

      if (p >= 1) {
        st.leap.active = false;
        st.leap.cooldown = 0.55;
        st.pos.x = anchor.x;
        st.pos.y = anchor.y;
        st.vel.x = 0;
        st.vel.y = 0;
        st.tilt = 0;
        st.stairStartX = st.pos.x;
        st.stairStartY = st.pos.y;
        st.stairCornerX = st.pos.x;
        st.stairCornerY = st.pos.y;
        if (fx) fx.emitRing(st.pos.x, st.pos.y + 16, '#F97316', 16);
      }
    } else {
      // 2. Authentic L8 Orthogonal Stair-Stepper Locomotion (dx * dy === 0)
      const speedX = isDel ? 255 : casting ? 230 : 185;
      const speedY = isDel ? 235 : casting ? 210 : 165;
      const stepRes = stepOrthogonalStair(
        {
          x: st.pos.x,
          y: st.pos.y,
          axis: st.stairAxis,
          cornerTimer: st.stairCornerTimer,
          cornerX: st.stairCornerX,
          cornerY: st.stairCornerY,
          startX: st.stairStartX,
          startY: st.stairStartY,
        },
        anchor.x,
        anchor.y,
        dt,
        speedX,
        speedY,
        0.065
      );

      st.pos.x = stepRes.x;
      st.pos.y = stepRes.y;
      st.vel.x = stepRes.vx;
      st.vel.y = stepRes.vy;
      st.stairAxis = stepRes.axis;
      st.stairCornerTimer = stepRes.cornerTimer;
      st.stairCornerX = stepRes.cornerX;
      st.stairCornerY = stepRes.cornerY;
      st.stairStartX = stepRes.startX;
      st.stairStartY = stepRes.startY;
      if (stepRes.dirY !== 0) st.stairDirY = stepRes.dirY;

      if (stepRes.cornerSnap) {
        st.stairCornerFlash = 1.0;
        // 4-way crisp 90° orthogonal corner snap sparks
        const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (const [ux, uy] of dirs) {
          st.embers.push({
            x: st.stairCornerX,
            y: st.stairCornerY + 14,
            vx: ux * 42,
            vy: uy * 42,
            r: 2.1,
            life: 0,
            maxLife: 0.34,
            color: '#FBBF24',
          });
        }
        if (fx) fx.emitRing(st.stairCornerX, st.stairCornerY + 14, '#FBBF24', 14);
      }

      if (stepRes.axis === 'vertical' || stepRes.axis === 'corner_pause' || stepRes.axis === 'horizontal') {
        st.stairTrailAlpha = Math.min(1, st.stairTrailAlpha + dt * 5.8);
      } else {
        st.stairTrailAlpha = Math.max(0, st.stairTrailAlpha - dt * 2.1);
      }

      if (stepRes.axis === 'vertical') {
        st.stairPhase += dt * 13.5;
        st.facing = anchor.x >= st.pos.x ? 1 : -1;
        st.tilt = Math.sin(st.stairPhase) * 0.075;
        if (!reducedMotion && Math.random() < 0.25 && st.embers.length < 24) {
          st.embers.push({
            x: st.pos.x + (Math.random() - 0.5) * 10,
            y: st.pos.y + 12,
            vx: (Math.random() - 0.5) * 14,
            vy: -stepRes.dirY * 18,
            r: 1.5,
            life: 0,
            maxLife: 0.26,
            color: '#F97316',
          });
        }
      } else if (stepRes.axis === 'corner_pause') {
        st.facing = anchor.x >= st.pos.x ? 1 : -1;
        st.tilt = st.facing * 0.08;
      } else if (stepRes.axis === 'horizontal') {
        st.stridePhase += dt * 16.0;
        st.facing = stepRes.dirX || (target.x >= st.pos.x ? 1 : -1);
        st.tilt = st.facing * 0.12;
        if (!reducedMotion && Math.random() < 0.32 && st.embers.length < 24) {
          st.embers.push({
            x: st.pos.x - st.facing * 8,
            y: st.pos.y + 18,
            vx: -st.facing * 26,
            vy: -10 - Math.random() * 10,
            r: 1.6,
            life: 0,
            maxLife: 0.28,
            color: '#FB923C',
          });
        }
      } else {
        st.facing = target.x >= st.pos.x ? 1 : -1;
        st.tilt = lerp(st.tilt, casting ? st.facing * 0.08 : 0, clamp(dt * 10, 0, 1));
      }
    }

    st.headScreenPos = { x: st.pos.x, y: st.pos.y - 34 };

    for (let i = st.slashArcs.length - 1; i >= 0; i--) {
      st.slashArcs[i].life += dt;
      if (st.slashArcs[i].life >= st.slashArcs[i].maxLife) st.slashArcs.splice(i, 1);
    }
    for (let i = st.embers.length - 1; i >= 0; i--) {
      const em = st.embers[i];
      em.life += dt;
      if (em.life >= em.maxLife) { st.embers.splice(i, 1); continue; }
      em.x += em.vx * dt;
      em.y += em.vy * dt;
      em.vx *= Math.pow(0.92, dt * 60);
      em.vy *= Math.pow(0.92, dt * 60);
    }
  }

  function warriorRender(ctx, st, env) {
    const { time, mode, casting, target, anchor, isLight, reducedMotion, activityPhase } = env;
    const isDel = mode === 'del';
    const colA = isLight ? '#EA580C' : '#F97316';
    const colB = isLight ? '#BE123C' : '#E11D48';
    const colGold = isLight ? '#D97706' : '#FBBF24';

    // 1. L8 Architectural Glowing Amber Light-Ladder + Destination Floor Rail + 90° Pivot Bracket
    if (st.stairTrailAlpha > 0.04) {
      const footOff = 18;
      const cx = st.stairCornerX;
      const cy = st.stairCornerY + footOff;
      const topY = Math.min(st.stairStartY, st.pos.y, st.stairCornerY) + footOff;
      const botY = Math.max(st.stairStartY, st.pos.y, st.stairCornerY) + footOff;
      const shaftH = Math.abs(botY - topY);

      ctx.save();
      if (shaftH > 5) {
        const ladderAlpha = (st.stairAxis === 'vertical' ? 0.68 : 0.32) * st.stairTrailAlpha;
        const halfW = 8.5;
        ctx.strokeStyle = colA;
        ctx.globalAlpha = ladderAlpha;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cx - halfW, topY);
        ctx.lineTo(cx - halfW, botY);
        ctx.moveTo(cx + halfW, topY);
        ctx.lineTo(cx + halfW, botY);
        ctx.stroke();

        ctx.strokeStyle = colGold;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        for (let ry = topY + 4.5; ry <= botY - 2.5; ry += 8.2) {
          ctx.moveTo(cx - halfW, ry);
          ctx.lineTo(cx + halfW, ry);
        }
        ctx.stroke();
      }

      if (Math.abs(anchor.x - cx) > 6) {
        ctx.strokeStyle = colA;
        ctx.globalAlpha = (st.stairAxis === 'horizontal' ? 0.65 : 0.34) * st.stairTrailAlpha;
        ctx.lineWidth = 1.5;
        ctx.setLineDash(st.stairAxis === 'vertical' ? [4, 4] : []);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(anchor.x, cy);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 90° Right-Angle Corner Bracket & Flash Label
      if (shaftH > 5 && Math.abs(anchor.x - cx) > 6) {
        const turnSignX = anchor.x >= cx ? 1 : -1;
        const comeSignY = st.stairStartY <= st.stairCornerY ? -1 : 1;
        const br = 7 + st.stairCornerFlash * 5;
        ctx.strokeStyle = colGold;
        ctx.globalAlpha = clamp(0.48 * st.stairTrailAlpha + st.stairCornerFlash * 0.52, 0, 1);
        ctx.lineWidth = 1.5 + st.stairCornerFlash * 1.1;
        ctx.beginPath();
        ctx.moveTo(cx, cy + comeSignY * br);
        ctx.lineTo(cx + turnSignX * br, cy + comeSignY * br);
        ctx.lineTo(cx + turnSignX * br, cy);
        ctx.stroke();

        if (st.stairCornerFlash > 0.12) {
          ctx.fillStyle = colGold;
          ctx.globalAlpha = st.stairCornerFlash * 0.92;
          ctx.font = '700 9.5px ui-monospace, Consolas, monospace';
          ctx.textAlign = turnSignX > 0 ? 'left' : 'right';
          ctx.textBaseline = 'middle';
          ctx.fillText('90°', cx + turnSignX * (br + 4), cy + comeSignY * (br * 0.65));
        }
      }
      ctx.restore();
    }

    // 2. Resolve Active 6-State Warrior Sprite Key
    const isGuardPhase =
      !casting &&
      !st.leap.active &&
      st.stairAxis === 'idle' &&
      (activityPhase === 'thinking' ||
        activityPhase === 'reading' ||
        activityPhase === 'searching' ||
        activityPhase === 'running' ||
        activityPhase === 'browsing' ||
        activityPhase === 'delegating' ||
        activityPhase === 'mcp' ||
        activityPhase === 'error');

    let stateKey = 'idle';
    if (st.stairAxis === 'vertical') stateKey = 'climb';
    else if (st.leap.active) stateKey = 'leap';
    else if (st.stairAxis === 'horizontal') stateKey = 'sprint';
    else if (casting || mode === 'gen' || mode === 'del' || mode === 'insert' || st.strikePulse > 0.15) stateKey = 'strike';
    else if (isGuardPhase) stateKey = 'guard';

    const rx = st.pos.x;
    const ry = st.pos.y;
    const drawSize = stateKey === 'strike' ? 68 : 62;

    // 3. Grounded Contact Shadow (pure math, never baked!)
    if (stateKey !== 'climb' && stateKey !== 'leap') {
      ctx.save();
      ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.18)' : 'rgba(0, 0, 0, 0.44)';
      ctx.beginPath();
      ctx.ellipse(rx, ry + 24, 17, 4.0, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 4. Orbiting Warm Ember Dust Motes (pure math)
    if (!reducedMotion) {
      ctx.save();
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + time * 2.4;
        const ox = Math.cos(a) * 26;
        const oy = Math.sin(a) * 10 + 6;
        ctx.fillStyle = i % 2 === 0 ? colA : colGold;
        ctx.globalAlpha = stateKey === 'strike' ? 0.78 : 0.46;
        ctx.beginPath();
        ctx.arc(rx + ox, ry + oy, i % 2 === 0 ? 1.8 : 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 5. Render Pure Despilled Transparent Warrior PNG Sprite
    const img = getWarriorSprite(stateKey);
    const breathe = !reducedMotion && (stateKey === 'idle' || stateKey === 'guard') ? 1 + Math.sin(time * 3.4) * 0.025 : 1;
    const climbBob = stateKey === 'climb' && !reducedMotion ? Math.sin(st.stairPhase * 2) * 1.6 : 0;
    const sprintBob = stateKey === 'sprint' && !reducedMotion ? Math.abs(Math.sin(st.stridePhase)) * -3.4 : 0;
    const cornerSquashX = st.stairAxis === 'corner_pause' ? 1.14 : 1;
    const cornerSquashY = st.stairAxis === 'corner_pause' ? 0.88 : 1;
    const flipDir = stateKey === 'sprint' || stateKey === 'strike' || stateKey === 'leap' ? st.facing : 1;

    ctx.save();
    ctx.translate(rx, ry - 2 + climbBob + sprintBob);
    ctx.rotate(st.tilt);
    ctx.scale(flipDir * breathe * cornerSquashX, (1 / breathe) * cornerSquashY);

    if (img) {
      const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
      const dh = drawSize;
      const dw = dh * aspect;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.shadowColor = isLight ? 'rgba(15, 23, 42, 0.24)' : (isDel ? 'rgba(225, 29, 72, 0.42)' : 'rgba(249, 115, 22, 0.36)');
      ctx.shadowBlur = isLight ? 6 : 9;
      ctx.drawImage(img, -dw * 0.5, -dh * 0.5, dw, dh);
    } else {
      ctx.fillStyle = colA;
      drawSparkStar(ctx, 0, 0, 14, time * 2.4);
    }
    ctx.restore();

    // 6. Tactical Guard Amber Scan Pulse Ring (thinking / waiting / error)
    if (stateKey === 'guard') {
      const pulse = 0.48 + Math.sin(time * 6.0) * 0.22;
      ctx.save();
      ctx.strokeStyle = activityPhase === 'error' ? colB : colA;
      ctx.globalAlpha = pulse;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(rx, ry, 28 + Math.sin(time * 4.2) * 2.5, -Math.PI * 0.72, Math.PI * 0.28);
      ctx.stroke();

      ctx.strokeStyle = colGold;
      ctx.globalAlpha = pulse * 0.65;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(rx, ry, 34, time * 1.4, time * 1.4 + Math.PI * 1.25);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 7. Molten Formula Slash Arcs at Active Caret during Strike / Casting
    if ((casting || st.strikePulse > 0.1) && st.stairAxis === 'idle' && !st.leap.active) {
      const slashAlpha = clamp(0.38 + Math.abs(Math.sin(st.slashPhase)) * 0.55, 0.25, 0.95);
      ctx.save();
      // Molten kinetic arc linking greatsword swing to caret
      ctx.strokeStyle = isDel ? colB : colA;
      ctx.globalAlpha = slashAlpha * 0.42;
      ctx.lineWidth = 4.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(rx + st.facing * 12, ry - 4);
      ctx.quadraticCurveTo((rx + target.x) * 0.5, Math.min(ry, target.y) - 18, target.x, target.y);
      ctx.stroke();

      ctx.strokeStyle = isDel ? '#FDA4AF' : colGold;
      ctx.globalAlpha = slashAlpha;
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Molten crescent cleave directly on caret
      ctx.strokeStyle = isDel ? colB : colA;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(target.x, target.y, 14, st.slashPhase * 0.5 - 0.9, st.slashPhase * 0.5 + 0.85);
      ctx.stroke();

      ctx.fillStyle = colGold;
      drawSparkStar(ctx, target.x, target.y, 4.6, time * 5.2);
      ctx.restore();
    }

    // 8. Transient Slash Arcs & Local Embers
    for (const sa of st.slashArcs) {
      const f = 1 - sa.life / sa.maxLife;
      ctx.save();
      ctx.translate(sa.x, sa.y);
      ctx.rotate(sa.rot);
      ctx.strokeStyle = sa.isDel ? colB : colGold;
      ctx.globalAlpha = f * 0.88;
      ctx.lineWidth = 2.2 * f + 0.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, sa.r, -0.85, 0.85);
      ctx.stroke();
      ctx.restore();
    }
    for (const em of st.embers) {
      const f = 1 - em.life / em.maxLife;
      ctx.save();
      ctx.fillStyle = em.color;
      ctx.globalAlpha = f * 0.9;
      ctx.beginPath();
      ctx.arc(em.x, em.y, em.r * (0.4 + f * 0.6), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // ============================================================================
  // REGISTER CLASS 1: sprite-hero (4 Living Objects)
  // ============================================================================
  function getGeminiEngine() {
    return reg.getEngine ? reg.getEngine('gemini-neon') : null;
  }

  reg.register({
    id: 'sprite-hero',
    defaultVariant: 'gemini-neon',
    category: 'art-class',
    name: '精修精灵图 · Sprite Hero',
    shortName: '精修精灵',
    tagline: '霓虹猫娘 / 异瞳黑猫 / 经典双子 / 铁壁狂战',
    accent: '#38BDF8',
    accentLight: '#0284C7',
    icon: '❖',
    variants: VARIANTS,

    computeAnchor(target, vp, st) {
      const v = st?.variant || 'gemini-neon';
      if (v === 'warrior') return warriorComputeAnchor(target, vp);
      const eng = getGeminiEngine();
      return eng ? eng.computeAnchor(target, vp, st?.sub) : reg.math.defaultPolitePerch(target, vp);
    },

    createState(spawnPos, vp, variantId = 'gemini-neon') {
      const v = VARIANTS.some((x) => x.id === variantId) ? variantId : 'gemini-neon';
      if (v === 'warrior') {
        const sub = createWarriorState(spawnPos);
        return { variant: v, sub, pos: sub.pos, headScreenPos: sub.headScreenPos };
      }
      const eng = getGeminiEngine();
      const sub = eng ? eng.createState(spawnPos, vp, v) : { pos: { x: spawnPos.x, y: spawnPos.y } };
      return { variant: v, sub, pos: sub.pos, headScreenPos: sub.headScreenPos || { x: sub.pos.x, y: sub.pos.y - 32 } };
    },

    onEvent(st, type, payload, fx) {
      if (!st?.sub) return;
      if (st.variant === 'warrior') {
        warriorOnEvent(st.sub, type, payload, fx);
        return;
      }
      const eng = getGeminiEngine();
      eng?.onEvent?.(st.sub, type, payload, fx);
    },

    step(st, env, fx) {
      if (!st?.sub) return;
      const v = env.variant || st.variant || 'gemini-neon';
      if (v === 'warrior') {
        warriorStep(st.sub, env, fx);
      } else {
        const eng = getGeminiEngine();
        eng?.step?.(st.sub, { ...env, variant: v }, fx);
      }
      st.pos = st.sub.pos;
      st.headScreenPos = st.sub.headScreenPos || { x: st.pos.x, y: st.pos.y - 32 };
    },

    render(ctx, st, env, fx) {
      if (!st?.sub) return;
      const v = env.variant || st.variant || 'gemini-neon';
      if (v === 'warrior') {
        warriorRender(ctx, st.sub, env, fx);
        return;
      }
      const eng = getGeminiEngine();
      eng?.render?.(ctx, st.sub, { ...env, variant: v }, fx);
    },
  });
})();
