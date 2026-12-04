(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).StageFxRoster;
  if (!reg) return;
  const { clamp, lerp, dist, evalQuad } = reg.math;
  const { drawSparkStar } = reg.draw;

  // Ironclad Warrior (铁壁狂战 · 肌肉男战士)
  // 6-state despilled transparent PNG sprites × pure real-time Canvas 2D formula VFX:
  //   - L8 orthogonal right-angle vertical light-ladder climb + 90° corner snap spark -> horizontal sprint
  //   - Molten slash arcs on click/cast (`strike`), amber tactical guard pulse on thinking/waiting (`guard`)
  //   - Parabolic leap (`leap`) on rapid long-range chase & grounded contact shadow (never baked into PNG)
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

  reg.register({
    id: 'warrior',
    category: 'sprite-hero',
    name: '铁壁狂战 · 肌肉男战士',
    shortName: '铁壁狂战',
    tagline: '6 态纯透精灵 · L8 直角光梯攀爬 / 熔岩重斩 / 琥珀格挡',
    accent: '#f97316',
    accentLight: '#ea580c',
    icon: '⚔',

    computeAnchor(target, vp) {
      const padX = 40;
      const padY = 40;
      let px = target.x + 48;
      let py = target.y - 6;
      const inControls = px > vp.width - 210 && py < 74;
      if (px > vp.width - padX || inControls) {
        px = Math.max(padX + 18, target.x - 48);
        py = target.y - 26;
      }
      if (py < padY + 8) py = Math.min(vp.height - padY, target.y + 44);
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
        vel: { x: 0, y: 0 },
        facing: 1,
        bank: 0,
        castPower: 0,
        stridePhase: 0,
        slashTimer: 0,
        slashDir: 1,
        embers: [],
        trail: [],
        // L8 orthogonal right-angle stair-stepper state
        stair: {
          active: false,
          axis: 'idle',
          phase: 0,
          cornerTimer: 0,
          cornerFlash: 0,
          cornerX: spawnPos.x,
          cornerY: spawnPos.y,
          startX: spawnPos.x,
          startY: spawnPos.y,
          destX: spawnPos.x,
          destY: spawnPos.y,
          dirY: 0,
          trailAlpha: 0,
          cooldown: 0,
        },
        // Fast parabolic leap state
        leap: {
          active: false,
          p: 1,
          origin: { x: spawnPos.x, y: spawnPos.y },
          dest: { x: spawnPos.x, y: spawnPos.y },
          cooldown: 0,
        },
      };
    },

    onEvent(st, type, payload, fx) {
      ensureSpritesLoaded();
      const t = payload?.target;
      const fireCols = ['#f97316', '#fbbf24', '#e11d48', '#fef3c7'];

      if (type === 'seek' && t) {
        const d = payload.travelDist || dist(st.pos, t);
        const dy = Math.abs(t.y - st.pos.y);
        if (d >= 220 && st.leap.cooldown <= 0) {
          // Far fast-chase parabolic leap
          st.stair.active = false;
          st.leap = {
            active: true,
            p: 0.01,
            origin: { x: st.pos.x, y: st.pos.y },
            dest: { x: t.x + 44, y: t.y - 6 },
            cooldown: 0,
          };
          fx?.emitBurst?.(st.pos.x, st.pos.y + 18, 7, fireCols, { speed: 0.9 });
          fx?.emitRing?.(st.pos.x, st.pos.y + 14, '#f97316', 18);
        } else if (dy >= 28 && st.stair.cooldown <= 0) {
          // L8 Orthogonal Right-Angle Ladder Climb
          st.leap.active = false;
          st.stair.active = true;
          st.stair.axis = 'vertical';
          st.stair.startX = st.pos.x;
          st.stair.startY = st.pos.y;
          st.stair.cornerX = st.pos.x;
          st.stair.cornerY = t.y - 6;
          st.stair.destX = t.x + 44;
          st.stair.destY = t.y - 6;
          st.stair.dirY = st.stair.cornerY >= st.pos.y ? 1 : -1;
          st.stair.cornerTimer = 0;
          st.stair.trailAlpha = 0.85;
        }
      } else if (type === 'char' && t) {
        st.slashTimer = 0.34;
        st.slashDir = (payload.index || 0) % 2 === 0 ? 1 : -1;
        const isDel = payload.mode === 'del';
        const cols = isDel ? ['#e11d48', '#fb7185', '#f97316'] : fireCols;
        if ((payload.index || 0) % 2 === 0) {
          fx?.pushParticle?.({
            kind: (payload.index || 0) % 4 === 0 ? 'slash' : 'ember',
            x: t.x + (Math.random() - 0.5) * 6,
            y: t.y + (Math.random() - 0.5) * 6,
            vx: (Math.random() - 0.5) * 52,
            vy: -22 - Math.random() * 28,
            gravity: 48,
            drag: 0.91,
            size: (payload.index || 0) % 4 === 0 ? 3.8 : 2.1,
            rot: Math.random() * Math.PI,
            vrot: (Math.random() - 0.5) * 6,
            life: 0,
            maxLife: 0.34,
            color: cols[(payload.index || 0) % cols.length],
          });
        }
      } else if (type === 'done') {
        fx?.emitBurst?.(st.pos.x, st.pos.y, 8, fireCols, { speed: 0.85 });
        fx?.emitRing?.(st.pos.x, st.pos.y, '#fbbf24', 18);
      }
    },

    step(st, env) {
      const { dt, anchor, target, casting, reducedMotion } = env;
      st.stair.cooldown = Math.max(0, st.stair.cooldown - dt);
      st.leap.cooldown = Math.max(0, st.leap.cooldown - dt);
      st.slashTimer = Math.max(0, st.slashTimer - dt);
      st.castPower = lerp(st.castPower, casting ? 1 : 0, clamp(dt * 12, 0, 1));

      const dxTotal = anchor.x - st.pos.x;
      const dyTotal = anchor.y - st.pos.y;
      const distToAnchor = Math.hypot(dxTotal, dyTotal);

      // Auto-trigger L8 vertical ladder climb when crossing significant vertical elevation
      if (!st.leap.active && !st.stair.active && st.stair.cooldown <= 0) {
        if (distToAnchor >= 210 && st.leap.cooldown <= 0) {
          st.leap = {
            active: true,
            p: 0.01,
            origin: { x: st.pos.x, y: st.pos.y },
            dest: { x: anchor.x, y: anchor.y },
            cooldown: 0,
          };
        } else if (Math.abs(dyTotal) >= 34 && Math.abs(dxTotal) >= 12) {
          st.stair.active = true;
          st.stair.axis = 'vertical';
          st.stair.startX = st.pos.x;
          st.stair.startY = st.pos.y;
          st.stair.cornerX = st.pos.x;
          st.stair.cornerY = anchor.y;
          st.stair.destX = anchor.x;
          st.stair.destY = anchor.y;
          st.stair.dirY = dyTotal >= 0 ? 1 : -1;
          st.stair.cornerTimer = 0;
          st.stair.trailAlpha = 0.8;
        }
      }

      if (st.leap.active && st.leap.p < 1) {
        // Parabolic aerial vanguard leap
        const dur = 0.36;
        st.leap.dest = { x: anchor.x, y: anchor.y };
        st.leap.p = clamp(st.leap.p + dt / dur, 0, 1);
        const p = st.leap.p;
        const ep = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        const arcH = clamp(dist(st.leap.origin, st.leap.dest) * 0.32, 30, 74);
        const nx = lerp(st.leap.origin.x, st.leap.dest.x, ep);
        const ny = lerp(st.leap.origin.y, st.leap.dest.y, ep) - Math.sin(ep * Math.PI) * arcH;
        st.vel.x = (nx - st.pos.x) / Math.max(0.005, dt);
        st.vel.y = (ny - st.pos.y) / Math.max(0.005, dt);
        st.pos.x = nx;
        st.pos.y = ny;
        st.facing = st.leap.dest.x >= st.leap.origin.x ? 1 : -1;
        st.bank = clamp(Math.cos(ep * Math.PI) * -0.24 * st.facing, -0.30, 0.30);
        if (p >= 1) {
          st.leap.active = false;
          st.leap.cooldown = 0.42;
          // Landing ember dust burst
          for (let i = 0; i < 4; i++) {
            st.embers.push({
              x: st.pos.x + (i - 1.5) * 6,
              y: st.pos.y + 22,
              vx: (i - 1.5) * 28,
              vy: -14 - Math.random() * 14,
              size: 2.0,
              life: 0,
              maxLife: 0.34,
              color: i % 2 === 0 ? '#f97316' : '#fbbf24',
            });
          }
        }
      } else if (st.stair.active) {
        // Strict L8 Orthogonal Stair-Stepper: vertical ladder -> 90° corner pause -> horizontal floor sprint
        st.stair.destX = anchor.x;
        st.stair.destY = anchor.y;
        st.stair.cornerY = anchor.y;
        const climbSpeed = 240;
        const sprintSpeed = 290;

        if (st.stair.axis === 'vertical') {
          const remY = st.stair.cornerY - st.pos.y;
          st.stair.phase += dt * 14.5;
          st.stair.trailAlpha = Math.min(1, st.stair.trailAlpha + dt * 5.5);
          if (Math.abs(remY) <= climbSpeed * dt + 1.5) {
            st.pos.y = st.stair.cornerY;
            st.vel.x = 0;
            st.vel.y = 0;
            st.stair.axis = 'corner_pause';
            st.stair.cornerTimer = 0.065;
            st.stair.cornerFlash = 1.0;
            // Crisp 4-way 90° corner snap sparks
            const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
            for (const [ux, uy] of dirs) {
              st.embers.push({
                x: st.stair.cornerX,
                y: st.stair.cornerY + 14,
                vx: ux * 44,
                vy: uy * 44,
                size: 2.3,
                life: 0,
                maxLife: 0.32,
                color: '#fbbf24',
              });
            }
          } else {
            const dir = remY > 0 ? 1 : -1;
            st.stair.dirY = dir;
            st.pos.y += dir * climbSpeed * dt;
            st.vel.x = 0;
            st.vel.y = dir * climbSpeed;
            st.facing = anchor.x >= st.pos.x ? 1 : -1;
            st.bank = Math.sin(st.stair.phase) * 0.08;
          }
        } else if (st.stair.axis === 'corner_pause') {
          st.stair.cornerTimer -= dt;
          st.vel.x = 0;
          st.vel.y = 0;
          st.facing = anchor.x >= st.pos.x ? 1 : -1;
          st.bank = st.facing * 0.08;
          if (st.stair.cornerTimer <= 0) {
            st.stair.axis = 'horizontal';
          }
        } else if (st.stair.axis === 'horizontal') {
          const remX = st.stair.destX - st.pos.x;
          st.stridePhase += dt * 16.5;
          st.stair.trailAlpha = Math.min(1, st.stair.trailAlpha + dt * 3.0);
          if (Math.abs(remX) <= sprintSpeed * dt + 2.0) {
            st.pos.x = st.stair.destX;
            st.pos.y = st.stair.destY;
            st.vel.x = 0;
            st.vel.y = 0;
            st.stair.active = false;
            st.stair.axis = 'idle';
            st.stair.cooldown = 0.28;
          } else {
            const dir = remX > 0 ? 1 : -1;
            st.pos.x += dir * sprintSpeed * dt;
            st.vel.x = dir * sprintSpeed;
            st.vel.y = 0;
            st.facing = dir;
            st.bank = dir * 0.14;
            if (!reducedMotion && Math.random() < 0.35) {
              st.embers.push({
                x: st.pos.x - dir * 10,
                y: st.pos.y + 20,
                vx: -dir * 32,
                vy: -12,
                size: 1.8,
                life: 0,
                maxLife: 0.26,
                color: '#f97316',
              });
            }
          }
        }
      } else {
        // Critically-damped grounded sprint / hover pursuit
        const k = casting ? 340 : 250;
        const d = casting ? 32 : 26;
        const sub = dt > 0.025 ? 2 : 1;
        const sdt = dt / sub;
        for (let i = 0; i < sub; i++) {
          st.vel.x += ((anchor.x - st.pos.x) * k - st.vel.x * d) * sdt;
          st.vel.y += ((anchor.y - st.pos.y) * k - st.vel.y * d) * sdt;
          st.pos.x += st.vel.x * sdt;
          st.pos.y += st.vel.y * sdt;
        }
        const spd = Math.hypot(st.vel.x, st.vel.y);
        if (spd > 28) st.stridePhase += dt * (11 + Math.min(10, spd * 0.04));
        st.facing = Math.abs(st.vel.x) > 18 ? (st.vel.x > 0 ? 1 : -1) : (target.x >= st.pos.x ? 1 : -1);
        st.bank = lerp(st.bank, clamp(st.vel.x * 0.0005, -0.20, 0.20), clamp(dt * 12, 0, 1));
      }

      st.stair.cornerFlash = Math.max(0, st.stair.cornerFlash - dt * 2.8);
      if (!st.stair.active) {
        st.stair.trailAlpha = Math.max(0, st.stair.trailAlpha - dt * 2.1);
      }

      // Fiery trail ribbon during sprint/leap
      for (let i = st.trail.length - 1; i >= 0; i--) {
        st.trail[i].life += dt;
        if (st.trail[i].life >= st.trail[i].maxLife) st.trail.splice(i, 1);
      }
      if (!reducedMotion && Math.hypot(st.vel.x, st.vel.y) > 36) {
        st.trail.push({ x: st.pos.x, y: st.pos.y + 6, life: 0, maxLife: 0.26 });
        if (st.trail.length > 18) st.trail.shift();
      }

      // Local ember particles
      for (let i = st.embers.length - 1; i >= 0; i--) {
        const em = st.embers[i];
        em.life += dt;
        if (em.life >= em.maxLife) {
          st.embers.splice(i, 1);
          continue;
        }
        em.vx *= Math.pow(0.92, dt * 60);
        em.vy = em.vy * Math.pow(0.92, dt * 60) + 32 * dt;
        em.x += em.vx * dt;
        em.y += em.vy * dt;
      }
      if (st.embers.length > 28) st.embers.splice(0, st.embers.length - 28);
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, isLight, reducedMotion, activityPhase } = env;
      const isDel = mode === 'del';
      const colA = '#f97316';
      const colB = '#e11d48';
      const colC = '#fbbf24';
      const speedMag = Math.hypot(st.vel.x || 0, st.vel.y || 0);

      // Resolve exact 6-state sprite key
      const isGuardPhase =
        !casting &&
        !st.leap.active &&
        !st.stair.active &&
        (activityPhase === 'thinking' ||
          activityPhase === 'waiting' ||
          activityPhase === 'reading' ||
          activityPhase === 'searching' ||
          activityPhase === 'browsing' ||
          activityPhase === 'delegating' ||
          activityPhase === 'mcp');

      let stateKey = 'idle';
      if (st.leap.active && st.leap.p < 1) {
        stateKey = 'leap';
      } else if (st.stair.active && st.stair.axis === 'vertical') {
        stateKey = 'climb';
      } else if (casting || st.slashTimer > 0.04 || mode === 'gen' || mode === 'del' || mode === 'insert') {
        stateKey = 'strike';
      } else if (isGuardPhase) {
        stateKey = 'guard';
      } else if ((st.stair.active && st.stair.axis === 'horizontal') || speedMag > 42) {
        stateKey = 'sprint';
      }

      const rx = st.pos.x;
      const ry = st.pos.y;
      const S = stateKey === 'strike' ? 66 : 62;

      // 1. L8 Orthogonal Light-Ladder & 90° Right-Angle Corner Bracket
      if (st.stair.trailAlpha > 0.04) {
        const footY = 22;
        const cx = st.stair.cornerX;
        const cy = st.stair.cornerY + footY;
        const topY = Math.min(st.stair.startY, st.pos.y, st.stair.cornerY) + footY;
        const botY = Math.max(st.stair.startY, st.pos.y, st.stair.cornerY) + footY;
        const shaftH = Math.abs(botY - topY);

        ctx.save();
        if (shaftH > 6) {
          const halfW = 10;
          ctx.strokeStyle = colA;
          ctx.globalAlpha = (st.stair.axis === 'vertical' ? 0.68 : 0.34) * st.stair.trailAlpha;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(cx - halfW, topY);
          ctx.lineTo(cx - halfW, botY);
          ctx.moveTo(cx + halfW, topY);
          ctx.lineTo(cx + halfW, botY);
          ctx.stroke();

          const rungStep = 9.5;
          ctx.strokeStyle = colC;
          ctx.beginPath();
          for (let y = topY + rungStep * 0.5; y <= botY - rungStep * 0.3; y += rungStep) {
            ctx.moveTo(cx - halfW, y);
            ctx.lineTo(cx + halfW, y);
          }
          ctx.stroke();
        }
        if (Math.abs(st.stair.destX - cx) > 6) {
          ctx.strokeStyle = colA;
          ctx.globalAlpha = (st.stair.axis === 'horizontal' ? 0.7 : 0.38) * st.stair.trailAlpha;
          ctx.lineWidth = 1.6;
          ctx.setLineDash(st.stair.axis === 'vertical' ? [4, 4] : []);
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(st.stair.destX, cy);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        if (shaftH > 6 && Math.abs(st.stair.destX - cx) > 6) {
          const turnX = st.stair.destX >= cx ? 1 : -1;
          const comeY = st.stair.startY <= st.stair.cornerY ? -1 : 1;
          const br = 8 + st.stair.cornerFlash * 6;
          ctx.strokeStyle = colC;
          ctx.globalAlpha = clamp(0.55 * st.stair.trailAlpha + st.stair.cornerFlash * 0.45, 0, 1);
          ctx.lineWidth = 1.8 + st.stair.cornerFlash * 1.2;
          ctx.beginPath();
          ctx.moveTo(cx, cy + comeY * br);
          ctx.lineTo(cx + turnX * br, cy + comeY * br);
          ctx.lineTo(cx + turnX * br, cy);
          ctx.stroke();

          if (st.stair.cornerFlash > 0.12) {
            ctx.fillStyle = colC;
            ctx.globalAlpha = st.stair.cornerFlash * 0.92;
            ctx.font = '700 10px ui-monospace, Consolas, monospace';
            ctx.textAlign = turnX > 0 ? 'left' : 'right';
            ctx.textBaseline = 'middle';
            ctx.fillText('90°', cx + turnX * (br + 4), cy + comeY * (br * 0.6));
          }
        }
        ctx.restore();
      }

      // 2. Crimson-Amber velocity trail during sprint / leap
      if (st.trail.length >= 2) {
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 1; i < st.trail.length; i++) {
          const p0 = st.trail[i - 1];
          const p1 = st.trail[i];
          const f = 1 - p1.life / p1.maxLife;
          ctx.strokeStyle = i % 2 === 0 ? colA : colB;
          ctx.globalAlpha = f * f * (isLight ? 0.38 : 0.56);
          ctx.lineWidth = 1.6 + f * 4.0;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3. Crisp Ground Contact Shadow (strictly formula-drawn, never baked into PNG)
      if (stateKey === 'idle' || stateKey === 'sprint' || stateKey === 'strike' || stateKey === 'guard') {
        ctx.save();
        ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.22)' : 'rgba(0, 0, 0, 0.52)';
        ctx.beginPath();
        ctx.ellipse(rx, ry + 26, 20, 4.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 4. Orbiting molten ember motes behind warrior
      ctx.save();
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + time * 2.5;
        const ex = rx + Math.cos(a) * 29;
        const ey = ry + Math.sin(a) * 11 + 6;
        ctx.fillStyle = i % 2 === 0 ? colA : colB;
        ctx.globalAlpha = stateKey === 'strike' ? 0.78 : 0.52;
        ctx.beginPath();
        ctx.arc(ex, ey, i % 2 === 0 ? 1.9 : 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 5. Render authentic 384x384 despilled transparent PNG sprite
      const sprite = getReadySprite(stateKey);
      const breath = reducedMotion ? 1 : (stateKey === 'idle' || stateKey === 'guard' ? 1 + Math.sin(time * 3.4) * 0.025 : 1);
      const climbSway = stateKey === 'climb' ? Math.sin(st.stair.phase) * 0.08 : 0;
      const bobY =
        stateKey === 'sprint'
          ? Math.abs(Math.sin(st.stridePhase)) * -4.0
          : stateKey === 'climb'
            ? Math.sin(st.stair.phase * 2) * 1.8
            : stateKey === 'idle'
              ? Math.sin(time * 2.6) * 1.2
              : 0;
      const flipDir = stateKey === 'sprint' || stateKey === 'strike' || stateKey === 'leap' ? st.facing : 1;

      ctx.save();
      ctx.translate(rx, ry - 2 + bobY);
      ctx.rotate(st.bank * 0.65 + climbSway);
      ctx.scale(flipDir * breath, 1 / breath);

      if (sprite) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.shadowColor = isLight ? 'rgba(15, 23, 42, 0.28)' : (isDel ? 'rgba(225, 29, 72, 0.48)' : 'rgba(249, 115, 22, 0.42)');
        ctx.shadowBlur = isLight ? 6 : 10;
        ctx.drawImage(sprite, -S * 0.5, -S * 0.5, S, S);
      } else {
        ctx.fillStyle = colA;
        drawSparkStar(ctx, 0, 0, 14, time * 2.4);
      }
      ctx.restore();

      // 6. Molten Slash Arcs & Ember Cleave on Click / Cast (`strike`)
      const showStrikeFx = (casting || st.castPower > 0.1 || st.slashTimer > 0.04) && stateKey === 'strike';
      if (showStrikeFx && target) {
        const power = clamp(Math.max(st.castPower, st.slashTimer * 2.5), 0.22, 1);
        const sx = rx + st.facing * 20;
        const sy = ry - 4;
        const mx = (sx + target.x) * 0.5;
        const my = Math.min(sy, target.y) - 18;

        ctx.save();
        ctx.lineCap = 'round';
        // Outer crimson molten slash curve
        ctx.strokeStyle = isDel ? colB : colA;
        ctx.globalAlpha = 0.34 * power;
        ctx.lineWidth = 6.2;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(mx, my, target.x, target.y);
        ctx.stroke();

        // Sharp incandescent blade core
        ctx.strokeStyle = colC;
        ctx.globalAlpha = 0.92 * power;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(mx, my, target.x, target.y);
        ctx.stroke();

        // Twin sweeping molten cleave arcs right at target impact point
        const sweep = (time * 6.5) % (Math.PI * 2);
        const arcPulse = 0.45 + 0.55 * Math.abs(Math.sin(sweep));
        ctx.translate(target.x, target.y);
        ctx.rotate(st.slashDir * 0.35);
        ctx.strokeStyle = colB;
        ctx.globalAlpha = 0.72 * power * arcPulse;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.arc(0, 0, 14 + arcPulse * 4, -1.15, 0.95);
        ctx.stroke();
        ctx.strokeStyle = '#fef3c7';
        ctx.globalAlpha = 0.92 * power * arcPulse;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(0, 0, 14 + arcPulse * 4, -0.95, 0.75);
        ctx.stroke();
        ctx.restore();

        // Traveling ember spark along cleave curve
        if (!reducedMotion) {
          const u = (time * 3.4) % 1;
          const pt = evalQuad(sx, sy, mx, my, target.x, target.y, u);
          ctx.save();
          ctx.fillStyle = '#fef3c7';
          ctx.globalAlpha = Math.sin(u * Math.PI) * power;
          drawSparkStar(ctx, pt.x, pt.y, 3.8, time * 6);
          ctx.restore();
        }
      }

      // 7. Amber Guard Pulse Shield Arc during thinking / waiting (`guard`)
      if (stateKey === 'guard') {
        const pulse = 0.55 + 0.35 * Math.sin(time * 5.8);
        ctx.save();
        ctx.strokeStyle = colC;
        ctx.globalAlpha = 0.72 * pulse;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(rx, ry, 28 + pulse * 3, -Math.PI * 0.72, Math.PI * 0.28);
        ctx.stroke();
        ctx.strokeStyle = colA;
        ctx.globalAlpha = 0.42 * pulse;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.arc(rx, ry, 34, time * 1.4, time * 1.4 + Math.PI * 1.4);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // 8. Local ember particles
      for (const em of st.embers) {
        const f = 1 - em.life / em.maxLife;
        ctx.save();
        ctx.globalAlpha = f * 0.92;
        ctx.fillStyle = em.color;
        ctx.beginPath();
        ctx.arc(em.x, em.y, em.size * (0.4 + f * 0.6), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    },
  });
})();
