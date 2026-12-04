(() => {
  // Extensible Pet Character Registry (5 Art Classes -> Default + Extension Variants) & Pure Canvas Drawing Helpers
  // Third-party pet scripts can also register new archetypes via window.LiveCanvasPetRegistry.register(def)
  const pets = new Map();
  const engines = new Map();
  const order = [];
  const listeners = new Set();

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function dist(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function localToWorld(pos, angle, local) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return {
      x: pos.x + local.x * c - local.y * s,
      y: pos.y + local.x * s + local.y * c,
    };
  }

  // Standard polite hover perch: sits in open air ahead of the caret without obscuring active or previous line
  function defaultPolitePerch(target, vp, opts = null) {
    const dx = opts?.dx ?? 36;
    const dy = opts?.dy ?? -8;
    const flipDy = opts?.flipDy ?? -22;
    const padX = opts?.padX ?? 28;
    const padY = opts?.padY ?? 26;
    let px = target.x + dx;
    let py = target.y + dy;
    const inControls = px > vp.width - 185 && py < 52;
    if (px > vp.width - padX || inControls) {
      px = Math.max(58, target.x - dx);
      py = target.y + flipDy;
    }
    if (py < padY) {
      py = Math.min(vp.height - padY, target.y + Math.abs(flipDy) + 6);
    }
    return {
      x: clamp(px, padX, Math.max(padX, vp.width - padX)),
      y: clamp(py, padY, Math.max(padY, vp.height - padY)),
      lookX: target.x,
      lookY: target.y,
    };
  }

  // Crisp 4-point Gemini sparkle silhouette (concave diamond)
  function drawSparkStar(ctx, x, y, r, rot = 0) {
    const inner = r * 0.24;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const rad = i % 2 === 0 ? r : inner;
      const a = (i * Math.PI) / 4;
      const px = Math.cos(a) * rad;
      const py = Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Authentic faceted 4-point concave Gemini prism star (inspired by codespider-studio drawFourPointPrismStar)
  function drawPrismStar(ctx, x, y, outerR, rot, isLight) {
    const rx = outerR * 0.94;
    const ry = outerR * 1.14;
    const wx = rx * 0.14;
    const wy = ry * 0.14;
    const quads = isLight
      ? [
          [[0, -ry], [wx, -wy], [rx, 0], '#38bdf8'],
          [[rx, 0], [wx, wy], [0, ry], '#6366f1'],
          [[0, ry], [-wx, wy], [-rx, 0], '#db2777'],
          [[-rx, 0], [-wx, -wy], [0, -ry], '#2563eb'],
        ]
      : [
          [[0, -ry], [wx, -wy], [rx, 0], '#7dd3fc'],
          [[rx, 0], [wx, wy], [0, ry], '#818cf8'],
          [[0, ry], [-wx, wy], [-rx, 0], '#ec4899'],
          [[-rx, 0], [-wx, -wy], [0, -ry], '#60a5fa'],
        ];

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    for (const [a, c, b, fill] of quads) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(a[0], a[1]);
      ctx.quadraticCurveTo(c[0], c[1], b[0], b[1]);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = isLight ? 'rgba(255,255,255,0.85)' : '#fde68a';
    ctx.lineWidth = Math.max(0.75, outerR * 0.085);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -ry);
    ctx.quadraticCurveTo(wx, -wy, rx, 0);
    ctx.quadraticCurveTo(wx, wy, 0, ry);
    ctx.quadraticCurveTo(-wx, wy, -rx, 0);
    ctx.quadraticCurveTo(-wx, -wy, 0, -ry);
    ctx.closePath();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 0.92;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(1, outerR * 0.13), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawCurvedBeam(ctx, x0, y0, x1, y1, colorA, colorB, alpha, lift = 10) {
    const mx = (x0 + x1) * 0.5;
    const my = Math.min(y0, y1) - lift;
    const grad = ctx.createLinearGradient(x0, y0, x1, y1);
    grad.addColorStop(0, colorA);
    grad.addColorStop(1, colorB);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = grad;
    ctx.globalAlpha = alpha * 0.25;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(mx, my, x1, y1);
    ctx.stroke();

    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(mx, my, x1, y1);
    ctx.stroke();
    ctx.restore();
    return { mx, my };
  }

  function evalQuad(x0, y0, mx, my, x1, y1, t) {
    const inv = 1 - t;
    return {
      x: inv * inv * x0 + 2 * inv * t * mx + t * t * x1,
      y: inv * inv * y0 + 2 * inv * t * my + t * t * y1,
    };
  }

  const CATEGORIES = [
    { id: 'art-class', label: '五大美术大类 · 5 ART CLASSES' },
    { id: 'custom',    label: '自制精灵 · CUSTOM' },
  ];

  const CANONICAL_DEFAULTS = {
    'sprite-hero': 'gemini-neon',
    arthropod: 'prism',
    'glyph-blueprint': 'whale',
    'fantasy-actor': 'odm',
    'stylized-craft': 'ink',
  };

  const ARTHROPOD_VARIANTS = new Set(['prism', 'carbon', 'centipede', 'walknet', 'limbo']);

  function pickValidVariant(classId, candidate) {
    const def = pets.get(classId);
    if (def && Array.isArray(def.variants) && def.variants.length > 0) {
      if (candidate && def.variants.some((v) => v.id === candidate)) return candidate;
      if (def.defaultVariant && def.variants.some((v) => v.id === def.defaultVariant)) return def.defaultVariant;
      return def.variants[0].id;
    }
    return candidate || CANONICAL_DEFAULTS[classId] || '';
  }

  /**
   * Resolves any canonical Art Class ID, custom bundle ID, or legacy v1/v2 pet ID into
   * `{ id, variant }` matching the 5-Art-Class × 22-Object taxonomy.
   * Returns `null` if `rawId` is unrecognized.
   */
  function resolveAlias(rawId, rawVariant = '') {
    if (typeof rawId !== 'string') return null;
    const id = rawId.trim();
    if (!id) return null;
    const v = typeof rawVariant === 'string' ? rawVariant.trim() : '';

    if (id === 'off') return { id: 'off', variant: '' };

    // Legacy & cross-surface aliases (exact canonical contract)
    switch (id) {
      case 'gemini-neon':
        return { id: 'sprite-hero', variant: v === 'blackcat' ? 'blackcat' : 'gemini-neon' };
      case 'gemini-blackcat':
      case 'blackcat':
        return { id: 'sprite-hero', variant: 'blackcat' };
      case 'gemini-classic':
        return { id: 'sprite-hero', variant: 'gemini-classic' };
      case 'warrior':
      case 'ironclad-warrior':
        return { id: 'sprite-hero', variant: 'warrior' };
      case 'spider':
        return { id: 'arthropod', variant: (v && ARTHROPOD_VARIANTS.has(v)) ? v : (v || 'prism') };
      case 'prism':
      case 'carbon':
      case 'centipede':
      case 'walknet':
      case 'limbo':
        return { id: 'arthropod', variant: id };
      case 'whale':
        return { id: 'glyph-blueprint', variant: 'whale' };
      case 'braille-cat':
      case 'blueprint-line':
        return { id: 'glyph-blueprint', variant: id };
      case 'odm':
        return { id: 'fantasy-actor', variant: 'odm' };
      case 'angel':
      case 'prism-spirit':
        return { id: 'fantasy-actor', variant: 'angel' };
      case 'cat':
      case 'cyber-cat':
        return { id: 'fantasy-actor', variant: 'cat' };
      case 'skeleton':
        return { id: 'fantasy-actor', variant: 'skeleton' };
      case 'gemini':
      case 'gemini-star':
        return { id: 'fantasy-actor', variant: 'gemini-star' };
      case 'ink':
      case 'pixel':
      case 'poly3d':
      case 'hologram':
      case 'origami':
        return { id: 'stylized-craft', variant: id };
      default:
        break;
    }

    // Canonical Art Class IDs
    if (Object.prototype.hasOwnProperty.call(CANONICAL_DEFAULTS, id)) {
      return { id, variant: pickValidVariant(id, v) };
    }

    // Registered public pet (e.g. custom Codex sprite-pet bundle or third-party archetype)
    if (pets.has(id)) {
      const def = pets.get(id);
      const hasVars = Array.isArray(def.variants) && def.variants.length > 0;
      return { id, variant: hasVars ? pickValidVariant(id, v) : '' };
    }

    return null;
  }

  const registry = {
    registerEngine(def) {
      if (!def || typeof def.id !== 'string') return;
      engines.set(def.id, def);
    },
    getEngine(id) {
      if (!id) return null;
      return engines.get(id) || pets.get(id) || null;
    },
    register(def) {
      if (!def || typeof def.id !== 'string') return;
      if (!pets.has(def.id)) order.push(def.id);
      pets.set(def.id, def);
      engines.set(def.id, def);
      for (const fn of listeners) {
        try { fn(def); } catch {}
      }
    },
    unregister(id) {
      if (!pets.has(id)) return false;
      pets.delete(id);
      const idx = order.indexOf(id);
      if (idx >= 0) order.splice(idx, 1);
      for (const fn of listeners) {
        try { fn(null); } catch {}
      }
      return true;
    },
    resolveAlias,
    has(id) {
      if (pets.has(id)) return true;
      const aliased = resolveAlias(id);
      return Boolean(aliased && aliased.id !== 'off' && pets.has(aliased.id));
    },
    get(id) {
      if (pets.has(id)) return pets.get(id);
      const aliased = resolveAlias(id);
      if (aliased && aliased.id !== 'off' && pets.has(aliased.id)) {
        return pets.get(aliased.id);
      }
      return pets.get(order[0]) || null;
    },
    list() {
      return order.map((id) => pets.get(id)).filter(Boolean);
    },
    categories() {
      const all = registry.list();
      const groups = [];
      const seen = new Set();
      for (const cat of CATEGORIES) {
        const items = all.filter((p) => (p.category || 'art-class') === cat.id);
        if (items.length > 0) {
          groups.push({ id: cat.id, label: cat.label, pets: items });
          seen.add(cat.id);
        }
      }
      // Support any custom category added by third-party pet scripts
      for (const p of all) {
        const cid = p.category || 'art-class';
        if (!seen.has(cid)) {
          seen.add(cid);
          groups.push({
            id: cid,
            label: p.categoryLabel || cid,
            pets: all.filter((x) => (x.category || 'art-class') === cid),
          });
        }
      }
      return groups;
    },
    getVariant(pet, variantId) {
      if (!pet || !Array.isArray(pet.variants) || pet.variants.length === 0) return null;
      return (
        pet.variants.find((v) => v.id === variantId) ||
        (pet.defaultVariant ? pet.variants.find((v) => v.id === pet.defaultVariant) : null) ||
        pet.variants[0]
      );
    },
    onRegister(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    math: { clamp, lerp, dist, wrapAngle, localToWorld, defaultPolitePerch, evalQuad },
    draw: { drawSparkStar, drawPrismStar, drawCurvedBeam },
  };

  window.LiveCanvasPetRegistry = registry;
})();
