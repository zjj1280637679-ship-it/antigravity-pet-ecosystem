(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).DesktopPetRoster;
  if (!reg) return;
  const { clamp, lerp } = reg.math;
  const { drawSparkStar } = reg.draw;

  // M10: 铁壁狂战 · Ironclad Vanguard Warrior (6-State Despilled Transparent PNGs × Real-Time Math VFX)
  // Signature mechanics:
  //   - L8 Orthogonal Right-Angle Stair-Stepper (strict non-diagonal vertical light-ladder -> 90° pivot spark -> horizontal stride)
  //   - 6 pure sprites: idle / strike / sprint / climb / guard / leap (ZERO baked VFX or shadows in PNGs)
  //   - Molten crimson-amber slash arcs on gen/del, amber guard shield pulse on thinking/waiting/review
  //   - Grounded native contact shadow + warm ember dust motes
  const SPRITE_FILES = {
    idle: 'assets/avatars/warrior/idle.png',
    strike: 'assets/avatars/warrior/strike.png',
    sprint: 'assets/avatars/warrior/sprint.png',
    climb: 'assets/avatars/warrior/climb.png',
    guard: 'assets/avatars/warrior/guard.png',
    leap: 'assets/avatars/warrior/leap.png',
  };

  const spriteCache = {};
  let preloadStarted = false;

  function resolveSpriteUrl(rel) {
    if (reg && typeof reg.resolveAssetUrl === 'function') {
      return reg.resolveAssetUrl(rel);
    }
    const clean = String(rel || '').replace(/^\/+/, '');
    return clean.startsWith('assets/') ? `/${clean}` : `/assets/${clean}`;
  }

  function ensureSpritesLoaded() {
    if (preloadStarted || typeof Image === 'undefined') return;
    preloadStarted = true;
    for (const [key, rel] of Object.entries(SPRITE_FILES)) {
      const img = new Image();
      img.decoding = 'async';
      img.src = resolveSpriteUrl(rel);
      spriteCache[key] = img;
    }
  }

  function getReadySprite(key) {
    ensureSpritesLoaded();
    const img = spriteCache[key] || spriteCache.idle;
    if (img && img.complete && img.naturalWidth > 0) return img;
    return null;
  }

  // Pure L8 Orthogonal Stair-Stepper Solver (Strict Non-Diagonal Manhattan Movement):
  // Always climbs/descends vertically to targetY first (dx === 0), snaps a 90° corner pivot,
  // then marches horizontally along targetY (dy === 0).
  function stepOrthogonalStair(stairState, targetX, targetY, dt, speedX = 128, speedY = 112, cornerPauseSec = 0.07) {
    const x = Number(stairState?.x) || 0;
    const y = Number(stairState?.y) || 0;
    const prevAxis = stairState?.axis || 'idle';
    let cornerTimer = Math.max(0, Number(stairState?.cornerTimer) || 0);
    let cornerX = Number.isFinite(stairState?.cornerX) ? stairState.cornerX : x;
    let cornerY = Number.isFinite(stairState?.cornerY) ? stairState.cornerY : targetY;
    let startX = Number.isFinite(stairState?.startX) ? stairState.startX : x;
    let startY = Number.isFinite(stairState?.startY) ? stairState.startY : y;

    const safeDt = Math.max(0.001, Number(dt) || 0.016);
    const vxMag = Math.max(1, Number(speedX) || 128);
    const vyMag = Math.max(1, Number(speedY) || 112);
    const eps = 1.25;
    const remY = targetY - y;
    const remX = targetX - x;

    if (cornerTimer > 0 && Math.abs(remY) <= eps) {
      const nextTimer = Math.max(0, cornerTimer - safeDt);
      return {
        x, y, dx: 0, dy: 0, vx: 0, vy: 0,
        axis: nextTimer > 0 ? 'corner_pause' : Math.abs(remX) > eps ? 'horizontal' : 'idle',
        dirX: remX >= 0 ? 1 : -1,
        dirY: 0,
        cornerSnap: false,
        cornerTimer: nextTimer,
        cornerX, cornerY, startX, startY,
        arrived: false,
      };
    }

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
        if (Math.abs(remX) > 2.0 && cornerPauseSec > 0) {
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
        x, y: ny, dx: 0, dy: ny - y, vx: 0, vy: dirY * vyMag,
        axis, dirX: 0, dirY, cornerSnap, cornerTimer,
        cornerX, cornerY, startX, startY,
        arrived: arrivedPlane && Math.abs(remX) <= eps,
      };
    }

    if (Math.abs(remX) > eps) {
      const dirX = remX > 0 ? 1 : -1;
      const stepX = Math.min(Math.abs(remX), vxMag * safeDt);
      let nx = x + dirX * stepX;
      const reached = Math.abs(targetX - nx) <= eps;
      if (reached) nx = targetX;
      return {
        x: nx, y, dx: nx - x, dy: 0, vx: dirX * vxMag, vy: 0,
        axis: reached ? 'idle' : 'horizontal',
        dirX, dirY: 0, cornerSnap: false, cornerTimer: 0,
        cornerX, cornerY, startX, startY,
        arrived: reached,
      };
    }

    return {
      x, y, dx: 0, dy: 0, vx: 0, vy: 0,
      axis: 'idle', dirX: 0, dirY: 0, cornerSnap: false, cornerTimer: 0,
      cornerX, cornerY, startX, startY, arrived: true,
    };
  }

  reg.register({
    id: 'warrior',
    category: 'starlight',
    name: '铁壁狂战 · 肌肉男战士',
    shortName: '铁壁狂战',
    tagline: '6 态纯精灵图 · L8 直角爬梯、90° 拐角火花与熔岩重斩',
    accent: '#f97316',
    accentLight: '#ea580c',
    icon: '⚔',

    computeAnchor(target, vp) {
      const padX = 40;
      const padY = 40;
      let px = target.x + 48;
      let py = target.y - 6;
      if (px > vp.width - padX || (px > vp.width - 210 && py < 74)) {
        px = Math.max(padX + 18, target.x - 48);
        py = target.y - 32;
      }
      if (py < padY + 8) py = Math.min(vp.height - padY, target.y + 42);
      if (py > vp.height - padY) py = Math.max(padY + 12, target.y - 42);
      return {
        x: clamp(px, padX, Math.max(padX, vp.width - padX)),
        y: clamp(py, padY, Math.max(padY, vp.height - padY)),
        lookX: target.x,
        lookY: target.y,
      };
    },

    createState(spawnPos) {
      ensureSpritesLoaded();
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        headScreenPos: { x: spawnPos.x, y: spawnPos.y - 34 },
        vel: { x: 0, y: 0 },
        facing: 1,
        bank: 0,
        stridePhase: 0,
        stairAxis: 'idle',
        stairPhase: 0,
        stairCornerTimer: 0,
        stairCornerFlash: 0,
        stairCornerX: spawnPos.x,
        stairCornerY: spawnPos.y,
        stairStartX: spawnPos.x,
        stairStartY: spawnPos.y,
        stairTrailAlpha: 0,
        stairTargetOffsetX: 0,
        stairTargetOffsetY: 0,
        stairDemoTimer: 0,
        slashPhase: 0,
        sparks: [],
        lastStateKey: 'idle',
      };
    },

    onEvent(st, type, payload, fx) {
      ensureSpritesLoaded();
      const t = payload?.target;
      const cols = ['#f97316', '#e11d48', '#fbbf24', '#fef3c7'];
      if (type === 'char' && t && payload.ch && payload.ch !== ' ' && payload.index % 2 === 0) {
        const isDel = payload.mode === 'del';
        fx?.pushParticle?.({
          kind: payload.index % 4 === 0 ? 'slash' : 'ember',
          x: t.x + (Math.random() - 0.5) * 8,
          y: t.y + (Math.random() - 0.5) * 8,
          vx: (Math.random() - 0.5) * 48,
          vy: -16 - Math.random() * 24,
          gravity: 34,
          drag: 0.91,
          size: payload.index % 4 === 0 ? 3.4 : 2.1,
          rot: Math.random() * Math.PI,
          vrot: (Math.random() - 0.5) * 6,
          life: 0,
          maxLife: 0.34,
          color: isDel ? '#e11d48' : cols[payload.index % cols.length],
        });
      } else if (type === 'seek' && t) {
        fx?.emitRing?.(st.pos.x, st.pos.y, '#f97316', 16);
      } else if (type === 'done') {
        fx?.emitBurst?.(st.pos.x, st.pos.y, 8, cols, { speed: 0.9 });
      }
    },

    step(st, env, fx) {
      const { dt, anchor, target, casting, mode, reducedMotion, desktopState, activityPhase } = env;

      // Update local corner & ember sparks
      for (let i = st.sparks.length - 1; i >= 0; i--) {
        const sp = st.sparks[i];
        sp.life += dt;
        if (sp.life >= sp.maxLife) {
          st.sparks.splice(i, 1);
          continue;
        }
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vx *= Math.pow(0.92, dt * 60);
        sp.vy = sp.vy * Math.pow(0.92, dt * 60) + 16 * dt;
      }

      // Compute L8 desired target. When desktop is in REVIEW or seek mode (or anchor shifts vertically),
      // execute strict L8 Orthogonal Stair-Stepper (vertical light-ladder -> 90° snap -> horizontal march).
      const isPatrol = desktopState === 'running-left' || desktopState === 'running-right';
      const isJump = desktopState === 'jumping' || mode === 'done';
      const isStrike = casting || mode === 'gen' || mode === 'del' || mode === 'insert' || desktopState === 'running';
      const isGuard = !isStrike && !isJump && !isPatrol && (
        activityPhase === 'thinking' ||
        activityPhase === 'waiting' ||
        desktopState === 'waiting'
      );
      const wantL8Demo = !reducedMotion && (
        desktopState === 'review' ||
        activityPhase === 'reading' ||
        mode === 'seek' ||
        Boolean(env.demoL8)
      );

      let desiredX = anchor.x;
      let desiredY = anchor.y;
      if (wantL8Demo) {
        st.stairDemoTimer += dt;
        const cycle = Math.floor(st.stairDemoTimer / 1.45) % 4;
        const offsets = [
          { dx: -14, dy: 10 },
          { dx: 14, dy: -16 },
          { dx: -12, dy: -14 },
          { dx: 12, dy: 10 },
        ];
        desiredX = anchor.x + offsets[cycle].dx;
        desiredY = anchor.y + offsets[cycle].dy;
      } else {
        st.stairDemoTimer = 0;
      }

      const speedX = isStrike ? 160 : 124;
      const speedY = isStrike ? 142 : 108;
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
        desiredX,
        desiredY,
        dt,
        speedX,
        speedY,
        0.07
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

      if (stepRes.cornerSnap) {
        st.stairCornerFlash = 1.0;
        const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (const [ux, uy] of dirs) {
          if (st.sparks.length > 24) st.sparks.shift();
          st.sparks.push({
            x: st.stairCornerX,
            y: st.stairCornerY + 14,
            vx: ux * 36,
            vy: uy * 36,
            color: '#fbbf24',
            size: 2.2,
            life: 0,
            maxLife: 0.34,
          });
        }
        fx?.emitRing?.(st.stairCornerX, st.stairCornerY + 14, '#fbbf24', 12);
      }
      st.stairCornerFlash = Math.max(0, st.stairCornerFlash - dt * 2.6);

      if (stepRes.axis === 'vertical' || stepRes.axis === 'corner_pause' || stepRes.axis === 'horizontal') {
        st.stairTrailAlpha = Math.min(1, st.stairTrailAlpha + dt * 5.2);
      } else {
        st.stairTrailAlpha = Math.max(0, st.stairTrailAlpha - dt * 2.1);
      }

      if (stepRes.axis === 'vertical') {
        st.stairPhase += dt * 13.5;
      }
      if (isPatrol || stepRes.axis === 'horizontal') {
        st.stridePhase += dt * 15.0;
        if (!reducedMotion && Math.random() < 0.25 && st.sparks.length < 24) {
          st.sparks.push({
            x: st.pos.x - st.facing * 9,
            y: st.pos.y + 22,
            vx: -st.facing * (20 + Math.random() * 14),
            vy: -10 - Math.random() * 10,
            color: '#f97316',
            size: 1.7,
            life: 0,
            maxLife: 0.28,
          });
        }
      }
      if (isStrike) {
        st.slashPhase += dt * 11.0;
      }

      if (isPatrol) {
        st.facing = desktopState === 'running-left' ? -1 : 1;
      } else if (stepRes.axis === 'horizontal' && stepRes.dirX !== 0) {
        st.facing = stepRes.dirX;
      } else if (target) {
        st.facing = target.x >= st.pos.x ? 1 : -1;
      }

      const rawBank =
        stepRes.axis === 'vertical'
          ? Math.sin(st.stairPhase) * 0.085
          : stepRes.axis === 'horizontal' || isPatrol
            ? st.facing * 0.10
            : isStrike
              ? st.facing * 0.09
              : isGuard
                ? Math.sin(env.time * 18) * 0.016
                : 0;
      st.bank = lerp(st.bank, rawBank, clamp(dt * 12, 0, 1));
      st.headScreenPos = { x: st.pos.x, y: st.pos.y - 34 };
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion, desktopState, activityPhase } = env;
      const isDel = mode === 'del' || activityPhase === 'error';
      const colA = '#f97316';
      const colB = '#e11d48';
      const colGold = '#fbbf24';

      const isPatrol = desktopState === 'running-left' || desktopState === 'running-right';
      const isJump = desktopState === 'jumping' || mode === 'done';
      const isStrike = casting || mode === 'gen' || mode === 'del' || mode === 'insert' || desktopState === 'running';
      const isGuard = !isStrike && !isJump && !isPatrol && (
        activityPhase === 'thinking' ||
        activityPhase === 'waiting' ||
        desktopState === 'waiting' ||
        (desktopState === 'review' && st.stairAxis === 'idle')
      );

      // Resolve exact 6-state warrior pose
      let stateKey = 'idle';
      if (st.stairAxis === 'vertical') stateKey = 'climb';
      else if (isJump) stateKey = 'leap';
      else if (isGuard) stateKey = 'guard';
      else if (isPatrol || st.stairAxis === 'horizontal') stateKey = 'sprint';
      else if (isStrike) stateKey = 'strike';
      else stateKey = 'idle';
      st.lastStateKey = stateKey;

      const rx = st.pos.x;
      const ry = st.pos.y;
      const S = stateKey === 'strike' ? 66 : 62;

      // 1. L8 Orthogonal Vertical Light-Ladder + 90° Right-Angle Corner Bracket & Pivot Flash
      if (st.stairTrailAlpha > 0.04) {
        const footOff = 22;
        const cx = st.stairCornerX;
        const cy = st.stairCornerY + footOff;
        const topY = Math.min(st.stairStartY, st.pos.y, st.stairCornerY) + footOff;
        const botY = Math.max(st.stairStartY, st.pos.y, st.stairCornerY) + footOff;
        const shaftH = Math.abs(botY - topY);

        ctx.save();
        if (shaftH > 4) {
          const halfW = 8.5;
          ctx.strokeStyle = colA;
          ctx.globalAlpha = (st.stairAxis === 'vertical' ? 0.68 : 0.32) * st.stairTrailAlpha;
          ctx.lineWidth = 1.45;
          ctx.beginPath();
          ctx.moveTo(cx - halfW, topY);
          ctx.lineTo(cx - halfW, botY);
          ctx.moveTo(cx + halfW, topY);
          ctx.lineTo(cx + halfW, botY);
          ctx.stroke();

          const rungStep = 7.5;
          ctx.beginPath();
          for (let rgy = topY + rungStep * 0.5; rgy <= botY - rungStep * 0.3; rgy += rungStep) {
            ctx.moveTo(cx - halfW, rgy);
            ctx.lineTo(cx + halfW, rgy);
          }
          ctx.stroke();
        }

        // Horizontal ledge rail + 90° right-angle corner bracket
        const ledgeEndX = st.pos.x;
        if (Math.abs(ledgeEndX - cx) > 3) {
          ctx.strokeStyle = colGold;
          ctx.globalAlpha = (st.stairAxis === 'horizontal' ? 0.65 : 0.35) * st.stairTrailAlpha;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(ledgeEndX, cy);
          ctx.stroke();
        }

        if (shaftH > 4) {
          const turnSignX = (ledgeEndX >= cx ? 1 : -1);
          const comeSignY = st.stairStartY <= st.stairCornerY ? -1 : 1;
          const br = 7 + st.stairCornerFlash * 5;
          ctx.strokeStyle = colGold;
          ctx.globalAlpha = clamp(0.45 * st.stairTrailAlpha + st.stairCornerFlash * 0.55, 0, 1);
          ctx.lineWidth = 1.5 + st.stairCornerFlash * 1.1;
          ctx.beginPath();
          ctx.moveTo(cx, cy + comeSignY * br);
          ctx.lineTo(cx + turnSignX * br, cy + comeSignY * br);
          ctx.lineTo(cx + turnSignX * br, cy);
          ctx.stroke();

          if (st.stairCornerFlash > 0.14) {
            ctx.fillStyle = colGold;
            ctx.globalAlpha = st.stairCornerFlash * 0.92;
            ctx.font = '700 9px ui-monospace, Consolas, monospace';
            ctx.textAlign = turnSignX > 0 ? 'left' : 'right';
            ctx.textBaseline = 'middle';
            ctx.fillText('90°', cx + turnSignX * (br + 3), cy + comeSignY * (br * 0.65));
          }
        }
        ctx.restore();
      }

      // 2. Native grounded contact shadow (respects renderCapabilities.intrinsicShadow = true -> zero double shadow!)
      if (stateKey === 'idle' || stateKey === 'sprint' || stateKey === 'strike' || stateKey === 'guard') {
        ctx.save();
        ctx.fillStyle = isLight ? 'rgba(15,23,42,0.20)' : 'rgba(2,6,23,0.46)';
        ctx.beginPath();
        ctx.ellipse(rx, ry + 25, 19, 4.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (stateKey === 'leap') {
        ctx.save();
        ctx.fillStyle = isLight ? 'rgba(15,23,42,0.10)' : 'rgba(2,6,23,0.24)';
        ctx.beginPath();
        ctx.ellipse(rx, ry + 28, 12, 2.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 3. Warm orbiting ember dust behind warrior (pure math formula)
      if (!reducedMotion) {
        ctx.save();
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2 + time * 2.4;
          const ex = rx + Math.cos(a) * 28;
          const ey = ry + Math.sin(a) * 11 + 6;
          ctx.fillStyle = i % 2 === 0 ? colA : (i === 1 ? colGold : colB);
          ctx.globalAlpha = stateKey === 'strike' ? 0.78 : 0.52;
          ctx.beginPath();
          ctx.arc(ex, ey, i % 2 === 0 ? 1.8 : 1.3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // 4. Draw crisp 6-state transparent Warrior PNG sprite
      const sprite = getReadySprite(stateKey);
      const breathe = reducedMotion ? 1 : (stateKey === 'idle' || stateKey === 'guard' ? 1 + Math.sin(time * 3.4) * 0.025 : 1);
      const sprintBob =
        reducedMotion
          ? 0
          : stateKey === 'sprint'
            ? Math.abs(Math.sin(st.stridePhase)) * -3.6
            : stateKey === 'climb'
              ? Math.sin(st.stairPhase * 2) * 1.8
              : 0;
      const flipDir = (stateKey === 'sprint' || stateKey === 'strike' || stateKey === 'leap') ? st.facing : 1;

      ctx.save();
      ctx.translate(rx, ry + sprintBob);
      ctx.rotate(st.bank);
      ctx.scale(flipDir * breathe, 1 / breathe);
      if (sprite) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.shadowColor = isDel ? 'rgba(225, 29, 72, 0.42)' : 'rgba(249, 115, 22, 0.34)';
        ctx.shadowBlur = isLight ? 5 : 9;
        ctx.drawImage(sprite, -S * 0.5, -S * 0.5, S, S);
      } else {
        ctx.fillStyle = colA;
        drawSparkStar(ctx, 0, 0, 14, time * 2.2);
      }
      ctx.restore();

      // 5. Molten greatsword slash arcs on gen / del / strike
      if (stateKey === 'strike') {
        const sw = st.slashPhase % (Math.PI * 2);
        const pulse = Math.max(0.22, Math.abs(Math.sin(sw)));
        const sx = rx + st.facing * 18;
        const sy = ry - 2;
        const startA = st.facing > 0 ? -1.15 : Math.PI - 0.95;
        const endA = st.facing > 0 ? 0.95 : Math.PI + 1.15;

        ctx.save();
        ctx.lineCap = 'round';
        // Outer crimson molten aura
        ctx.strokeStyle = isDel ? colB : colA;
        ctx.globalAlpha = 0.36 * pulse;
        ctx.lineWidth = 7.5;
        ctx.beginPath();
        ctx.arc(sx, sy, 23, startA, endA);
        ctx.stroke();

        // Main blazing slash blade arc
        ctx.strokeStyle = isDel ? '#fb7185' : colGold;
        ctx.globalAlpha = 0.88 * pulse;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(sx, sy, 23, startA, endA);
        ctx.stroke();

        // Secondary trailing inner ember arc
        ctx.strokeStyle = '#ffffff';
        ctx.globalAlpha = 0.72 * pulse;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(sx, sy, 20.5, startA + 0.18, endA - 0.18);
        ctx.stroke();
        ctx.restore();
      }

      // 6. Amber tactical guard pulse ring on thinking / waiting / review
      if (stateKey === 'guard') {
        const pulse = 0.5 + 0.5 * Math.sin(time * 5.2);
        ctx.save();
        ctx.strokeStyle = colA;
        ctx.globalAlpha = 0.38 + pulse * 0.32;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(rx, ry, 27 + pulse * 3, -Math.PI * 0.72, Math.PI * 0.28);
        ctx.stroke();

        ctx.strokeStyle = colGold;
        ctx.globalAlpha = 0.28 + pulse * 0.22;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(rx, ry, 31, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // 7. Local 90° corner & footstep ember sparks
      for (const sp of st.sparks) {
        const f = 1 - sp.life / sp.maxLife;
        ctx.save();
        ctx.globalAlpha = f * 0.92;
        ctx.fillStyle = sp.color;
        drawSparkStar(ctx, sp.x, sp.y, sp.size * (0.6 + f * 0.7), time * 6);
        ctx.restore();
      }
    },
  });
})();
