(() => {
  const reg = window.LiveCanvasPetRegistry;
  if (!reg) return;
  const { defaultPolitePerch } = reg.math;

  // Class 4: 幻想物理剧场 · Fantasy Actor (5 Objects: odm, angel, cat, skeleton, gemini-star)
  // Delegates 100% cleanly to the authentic underlying physics engines with ZERO quality loss!
  const VARIANTS = [
    {
      id: 'odm',
      engineId: 'odm',
      name: '立体机动斥候',
      shortName: '机动斥候',
      tagline: '双锚钢索喷射 · 气压喷雾与双刃斩修',
      accent: '#34D399',
      accentLight: '#059669',
      icon: '⚔',
      isDefault: true,
    },
    {
      id: 'angel',
      engineId: 'angel',
      name: '神圣天使',
      shortName: '天使',
      tagline: '双翼滑翔 · 飘落羽翼与圣光铭刻',
      accent: '#FDE68A',
      accentLight: '#D97706',
      icon: '✧',
    },
    {
      id: 'cat',
      engineId: 'cat',
      name: '可爱橘猫',
      shortName: '橘猫',
      tagline: '抛物弹跳 · 挤压拉伸与肉垫踩奶拍字',
      accent: '#FB923C',
      accentLight: '#EA580C',
      icon: '🐾',
    },
    {
      id: 'skeleton',
      engineId: 'skeleton',
      name: '幽灵骷髅',
      shortName: '骷髅',
      tagline: '幽浮瞬步残影 · 离体骨爪隔空刻蚀',
      accent: '#22D3EE',
      accentLight: '#0891B2',
      icon: '☠',
    },
    {
      id: 'gemini-star',
      engineId: 'gemini',
      name: '星浮双子矢量',
      shortName: '星浮双子',
      tagline: '矢量星浮光炮 · 变猫跃迁/星门传送',
      accent: '#818CF8',
      accentLight: '#4F46E5',
      icon: '✦',
    },
  ];

  const VARIANT_ENGINE = new Map(VARIANTS.map((v) => [v.id, v.engineId]));

  function getSubEngine(variantId) {
    const eid = VARIANT_ENGINE.get(variantId) || 'odm';
    return reg.getEngine ? reg.getEngine(eid) : null;
  }

  reg.register({
    id: 'fantasy-actor',
    defaultVariant: 'odm',
    category: 'art-class',
    name: '幻想物理剧场 · Fantasy Actor',
    shortName: '幻想剧场',
    tagline: '机动斥候 / 天使 / 橘猫 / 骷髅 / 星浮双子',
    accent: '#34D399',
    accentLight: '#059669',
    icon: '⚔',
    variants: VARIANTS,

    computeAnchor(target, vp, st) {
      const eng = getSubEngine(st?.variant || 'odm');
      if (eng && typeof eng.computeAnchor === 'function') {
        return eng.computeAnchor(target, vp, st?.sub);
      }
      return defaultPolitePerch(target, vp);
    },

    createState(spawnPos, vp, variantId = 'odm') {
      const v = VARIANT_ENGINE.has(variantId) ? variantId : 'odm';
      const eng = getSubEngine(v);
      const sub = eng ? eng.createState(spawnPos, vp) : { pos: { x: spawnPos.x, y: spawnPos.y } };
      return {
        variant: v,
        sub,
        pos: sub.pos,
        headScreenPos: sub.headScreenPos || { x: sub.pos.x, y: sub.pos.y - 24 },
      };
    },

    onEvent(st, type, payload, fx) {
      if (!st?.sub) return;
      const eng = getSubEngine(st.variant);
      eng?.onEvent?.(st.sub, type, payload, fx);
    },

    step(st, env, fx) {
      if (!st?.sub) return;
      const eng = getSubEngine(st.variant);
      eng?.step?.(st.sub, env, fx);
      st.pos = st.sub.pos;
      st.headScreenPos = st.sub.headScreenPos || { x: st.pos.x, y: st.pos.y - 24 };
    },

    render(ctx, st, env, fx) {
      if (!st?.sub) return;
      const eng = getSubEngine(st.variant);
      eng?.render?.(ctx, st.sub, env, fx);
    },
  });
})();
