(() => {
  const reg = (typeof window !== 'undefined' ? window : globalThis).DesktopPetRoster;
  if (!reg) return;

  // Canonical 5 Art Classes -> Default Object + 22 Living Objects Façade
  // Allows seamless resolution of BOTH (classId, variantId) pairs AND legacy concrete IDs.
  const CLASS_SPECS = [
    {
      id: 'sprite-hero',
      name: '精修精灵图 · Sprite Hero',
      shortName: '精修精灵',
      tagline: '高精透明精灵图 × 实时公式光效',
      accent: '#38bdf8',
      accentLight: '#0284c7',
      icon: '❖',
      defaultVariant: 'gemini-neon',
      variants: [
        { id: 'gemini-neon',    name: '霓虹猫耳娘',     accent: '#38bdf8', engineId: 'gemini-neon',    engineVariant: 'neon' },
        { id: 'blackcat',       name: '霓虹异瞳黑猫',   accent: '#22d3ee', engineId: 'gemini-neon',    engineVariant: 'blackcat' },
        { id: 'gemini-classic', name: '双子星芒 · 经典', accent: '#818cf8', engineId: 'gemini-classic', engineVariant: 'classic' },
        { id: 'warrior',        name: '铁壁狂战',       accent: '#f97316', engineId: 'warrior',        engineVariant: 'warrior' },
      ],
    },
    {
      id: 'arthropod',
      name: '节肢机械虫群 · Arthropod IK',
      shortName: '节肢虫群',
      tagline: '5 种程序化多足逆运动学机械节肢',
      accent: '#38bdf8',
      accentLight: '#0284c7',
      icon: '🕷',
      defaultVariant: 'prism',
      variants: [
        { id: 'prism',     name: '棱镜玻璃蛛', accent: '#38bdf8', engineId: 'spider', engineVariant: 'prism' },
        { id: 'carbon',    name: '碳纤机甲蛛', accent: '#f59e0b', engineId: 'spider', engineVariant: 'carbon' },
        { id: 'centipede', name: '机械蜈蚣',   accent: '#34d399', engineId: 'spider', engineVariant: 'centipede' },
        { id: 'walknet',   name: '全息步态蛛', accent: '#a78bfa', engineId: 'spider', engineVariant: 'walknet' },
        { id: 'limbo',     name: '暗影潜行蛛', accent: '#94a3b8', engineId: 'spider', engineVariant: 'limbo' },
      ],
    },
    {
      id: 'glyph-blueprint',
      name: '字符与工程线 · Glyph & Blueprint',
      shortName: '字符蓝图',
      tagline: '代码字符画、盲文点阵与建筑蓝图矢量',
      accent: '#38bdf8',
      accentLight: '#0284c7',
      icon: '⣿',
      defaultVariant: 'whale',
      variants: [
        { id: 'whale',          name: '字符画巨鲸',   accent: '#38bdf8', engineId: 'whale',          engineVariant: 'whale' },
        { id: 'braille-cat',    name: '盲文点阵星猫', accent: '#a78bfa', engineId: 'braille-cat',    engineVariant: 'braille-cat' },
        { id: 'blueprint-line', name: '建筑蓝图线灵', accent: '#0ea5e9', engineId: 'blueprint-line', engineVariant: 'blueprint-line' },
      ],
    },
    {
      id: 'fantasy-actor',
      name: '幻想物理剧场 · Fantasy Actor',
      shortName: '幻想剧场',
      tagline: '钢索、羽翼、弹跳与浮空星光的舞台剧演员',
      accent: '#34d399',
      accentLight: '#059669',
      icon: '⚔',
      defaultVariant: 'odm',
      variants: [
        { id: 'odm',         name: '立体机动斥候', accent: '#34d399', engineId: 'odm',      engineVariant: 'odm' },
        { id: 'angel',       name: '神圣天使',     accent: '#fde68a', engineId: 'angel',    engineVariant: 'angel' },
        { id: 'cat',         name: '可爱橘猫',     accent: '#fb923c', engineId: 'cat',      engineVariant: 'cat' },
        { id: 'skeleton',    name: '幽灵骷髅',     accent: '#22d3ee', engineId: 'skeleton', engineVariant: 'skeleton' },
        { id: 'gemini-star', name: '星浮双子矢量', accent: '#f472b6', engineId: 'gemini',   engineVariant: 'gemini-star' },
      ],
    },
    {
      id: 'stylized-craft',
      name: '风格化工艺材质 · Stylized Craft',
      shortName: '工艺材质',
      tagline: '水墨剪影、8-bit 像素、实时真 3D、全息与 12fps 折纸',
      accent: '#818cf8',
      accentLight: '#4f46e5',
      icon: '◈',
      defaultVariant: 'ink',
      variants: [
        { id: 'ink',      name: '水墨剪影浮雕',   accent: '#818cf8', engineId: 'ink',      engineVariant: 'ink' },
        { id: 'pixel',    name: '8-bit 像素侠',   accent: '#4ade80', engineId: 'pixel',    engineVariant: 'pixel' },
        { id: 'poly3d',   name: '实时真 3D 辅助机', accent: '#f59e0b', engineId: 'poly3d',   engineVariant: 'poly3d' },
        { id: 'hologram', name: '光学全息流体',   accent: '#22d3ee', engineId: 'hologram', engineVariant: 'hologram' },
        { id: 'origami',  name: '12fps 折纸定格', accent: '#fb923c', engineId: 'origami',  engineVariant: 'origami' },
      ],
    },
  ];

  const LEGACY_MAP = {
    'gemini-neon':      { classId: 'sprite-hero',     variantId: 'gemini-neon' },
    'gemini-blackcat':  { classId: 'sprite-hero',     variantId: 'blackcat' },
    'blackcat':         { classId: 'sprite-hero',     variantId: 'blackcat' },
    'gemini-classic':   { classId: 'sprite-hero',     variantId: 'gemini-classic' },
    'warrior':          { classId: 'sprite-hero',     variantId: 'warrior' },
    'ironclad-warrior': { classId: 'sprite-hero',     variantId: 'warrior' },
    'spider':           { classId: 'arthropod',       variantId: 'prism' },
    'whale':            { classId: 'glyph-blueprint', variantId: 'whale' },
    'braille-cat':      { classId: 'glyph-blueprint', variantId: 'braille-cat' },
    'blueprint-line':   { classId: 'glyph-blueprint', variantId: 'blueprint-line' },
    'odm':              { classId: 'fantasy-actor',   variantId: 'odm' },
    'angel':            { classId: 'fantasy-actor',   variantId: 'angel' },
    'prism-spirit':     { classId: 'fantasy-actor',   variantId: 'angel' },
    'cat':              { classId: 'fantasy-actor',   variantId: 'cat' },
    'cyber-cat':        { classId: 'fantasy-actor',   variantId: 'cat' },
    'skeleton':         { classId: 'fantasy-actor',   variantId: 'skeleton' },
    'gemini':           { classId: 'fantasy-actor',   variantId: 'gemini-star' },
    'gemini-star':      { classId: 'fantasy-actor',   variantId: 'gemini-star' },
    'ink':              { classId: 'stylized-craft',  variantId: 'ink' },
    'pixel':            { classId: 'stylized-craft',  variantId: 'pixel' },
    'poly3d':           { classId: 'stylized-craft',  variantId: 'poly3d' },
    'hologram':         { classId: 'stylized-craft',  variantId: 'hologram' },
    'origami':          { classId: 'stylized-craft',  variantId: 'origami' },
  };

  const VARIANT_ALIASES = {
    'sprite-hero': { neon: 'gemini-neon', classic: 'gemini-classic', 'ironclad-warrior': 'warrior' },
    'fantasy-actor': { gemini: 'gemini-star', 'cyber-cat': 'cat', 'prism-spirit': 'angel' },
  };

  const classMap = new Map(CLASS_SPECS.map((c) => [c.id, c]));

  function normalizeVariantForClass(classId, rawVar) {
    const spec = classMap.get(classId);
    if (!spec) return String(rawVar || '').toLowerCase().trim();
    const cleaned = String(rawVar || '').toLowerCase().trim();
    if (!cleaned) return spec.defaultVariant;
    const mapped = (VARIANT_ALIASES[classId] && VARIANT_ALIASES[classId][cleaned]) || cleaned;
    if (spec.variants.some((v) => v.id === mapped)) return mapped;
    return spec.defaultVariant;
  }

  function resolveClassObject(rawId, rawVariant) {
    const idLower = String(rawId || 'sprite-hero').toLowerCase().trim();
    const varLower = String(rawVariant || '').toLowerCase().trim();

    let classId = idLower;
    let variantId = varLower;

    if (classMap.has(idLower)) {
      classId = idLower;
      variantId = normalizeVariantForClass(classId, varLower);
    } else if (LEGACY_MAP[idLower]) {
      const legacy = LEGACY_MAP[idLower];
      classId = legacy.classId;
      // Preserve explicit variant if provided and valid for the target class (including variant aliases like neon -> gemini-neon)
      if (varLower) {
        const spec = classMap.get(classId);
        const mappedVar = (VARIANT_ALIASES[classId] && VARIANT_ALIASES[classId][varLower]) || varLower;
        variantId = spec && spec.variants.some((v) => v.id === mappedVar) ? mappedVar : legacy.variantId;
      } else {
        variantId = legacy.variantId;
      }
    } else {
      classId = 'sprite-hero';
      variantId = 'gemini-neon';
    }

    const spec = classMap.get(classId);
    const vSpec = spec.variants.find((v) => v.id === variantId) || spec.variants[0];
    const enginePet = reg.has(vSpec.engineId) ? reg.get(vSpec.engineId) : null;
    return {
      classId,
      variantId: vSpec.id,
      engineId: vSpec.engineId,
      engineVariant: vSpec.engineVariant,
      pet: enginePet,
    };
  }

  // Register each of the 5 Art Classes as first-class façade delegates on DesktopPetRoster
  for (const spec of CLASS_SPECS) {
    reg.register({
      id: spec.id,
      isArtClass: true,
      category: 'art-classes',
      name: spec.name,
      shortName: spec.shortName,
      tagline: spec.tagline,
      accent: spec.accent,
      accentLight: spec.accentLight,
      icon: spec.icon,
      variants: spec.variants.map((v) => ({ id: v.id, name: v.name, accent: v.accent })),

      computeAnchor(target, vp, variantId) {
        const res = resolveClassObject(spec.id, variantId);
        if (res.pet && typeof res.pet.computeAnchor === 'function') {
          return res.pet.computeAnchor(target, vp);
        }
        return reg.math.defaultPolitePerch(target, vp);
      },

      createState(spawnPos, vp, variantId) {
        const res = resolveClassObject(spec.id, variantId);
        const inner = res.pet && typeof res.pet.createState === 'function'
          ? res.pet.createState(spawnPos, vp, res.engineVariant)
          : { pos: { ...spawnPos }, vel: { x: 0, y: 0 }, facing: 1 };
        return {
          __classId: spec.id,
          __variantId: res.variantId,
          __engineId: res.engineId,
          __engineVariant: res.engineVariant,
          inner,
          pos: inner.pos || { ...spawnPos },
        };
      },

      onEvent(st, type, payload, fx) {
        if (!st || !st.inner) return;
        const pet = reg.has(st.__engineId) ? reg.get(st.__engineId) : null;
        if (pet && typeof pet.onEvent === 'function') {
          pet.onEvent(st.inner, type, payload, fx);
        }
      },

      step(st, env, fx) {
        if (!st) return;
        const desiredVar = normalizeVariantForClass(spec.id, env?.variant || st.__variantId);
        if (desiredVar !== st.__variantId || !st.inner) {
          const res = resolveClassObject(spec.id, desiredVar);
          const pos = st.inner?.pos || env?.anchor || { x: 100, y: 100 };
          st.__variantId = res.variantId;
          st.__engineId = res.engineId;
          st.__engineVariant = res.engineVariant;
          st.inner = res.pet && typeof res.pet.createState === 'function'
            ? res.pet.createState({ x: pos.x, y: pos.y }, env?.viewport, res.engineVariant)
            : { pos: { x: pos.x, y: pos.y }, vel: { x: 0, y: 0 }, facing: 1 };
        }
        const pet = reg.has(st.__engineId) ? reg.get(st.__engineId) : null;
        if (pet) {
          const subEnv = { ...env, variant: st.__engineVariant };
          if (typeof pet.step === 'function') pet.step(st.inner, subEnv, fx);
          else if (typeof pet.update === 'function') pet.update(st.inner, subEnv, fx);
          if (st.inner.pos) st.pos = st.inner.pos;
        }
      },

      render(ctx, st, env) {
        if (!st || !st.inner) return;
        const pet = reg.has(st.__engineId) ? reg.get(st.__engineId) : null;
        if (pet) {
          const subEnv = { ...env, variant: st.__engineVariant };
          if (typeof pet.render === 'function') pet.render(ctx, st.inner, subEnv);
          else if (typeof pet.draw === 'function') pet.draw(ctx, st.inner, subEnv);
        }
      },
    });
  }

  reg.artClasses = CLASS_SPECS;
  reg.resolveClassObject = resolveClassObject;
  reg.normalizeVariantForClass = normalizeVariantForClass;
})();
