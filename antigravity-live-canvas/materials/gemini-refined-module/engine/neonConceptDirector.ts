import { createPatchHunks, type PatchHunk } from './diffEngine';
import type { RepairPhase } from './repairMachine';
import { clamp, lerp, type Vec2 } from './spiderIK';

export interface NeonConceptChapter {
  id: string;
  label: string;
  handleTag: string;
  startSec: number;
  endSec: number;
  caption: string;
  techSpecLine: string;
}

export interface NeonConceptCamera {
  zoom: number;
  focusX: number; // normalized 0..1 of 1280x720 stage
  focusY: number; // normalized 0..1 of 1280x720 stage
}

export type NeonConceptActiveHost =
  | 'none'
  | 'desktop'
  | 'portal'
  | 'phase-demo'
  | 'in-app'
  | 'ai-cursor';

export type PhaseDemoTierId = 'float-slow' | 'neko-leap' | 'portal-warp';

export interface NeonPhaseTransitionDemoState {
  active: boolean;
  tier: PhaseDemoTierId;
  tierIndex: 0 | 1 | 2;
  tierProgress: number; // 0..1 within current tier beat
  from: Vec2;
  to: Vec2;
  distancePx: number;
  currentPos: Vec2;
  portalEntryOpenness: number; // 0..1
  portalExitOpenness: number; // 0..1
  avatarScale: number; // shrinks into entry portal, blooms out of exit portal
  catAlpha: number; // 1 during mid-range neko-leap
  catTilt: number;
  catStretchX: number;
  catStretchY: number;
  formulaRule: string;
  behaviorLabel: string;
}

export interface NeonConceptInAppState {
  visible: boolean;
  pos: Vec2;
  targetPos: Vec2;
  phase: RepairPhase;
  activeHunkIndex: number;
  weaveProgress: number;
  patchedCount: number;
  spriteKey: 'sideA' | 'work' | 'sideB';
  midHopProgress: number;
  showGeometryOverlay: boolean;
}

export interface NeonConceptTakeoverState {
  active: boolean;
  haloAlpha: number;
  portraitAlpha: number;
  mood: 'aim' | 'hit' | 'apology';
  cursorPos: Vec2;
  cursorTrail: Vec2[];
  clickPulse: number;
  burst: number;
  missFlash: number;
  missMarkerPos: Vec2 | null;
  e2ePassed: boolean;
  deployPassed: boolean;
  apologyRemainingSec: number;
  speechText: string;
}

export interface NeonConceptFrameSnapshot {
  timeSec: number;
  totalDuration: number;
  progress: number;
  chapter: NeonConceptChapter;
  titleCardAlpha: number;
  desktopSceneAlpha: number;
  endCardAlpha: number;
  camera: NeonConceptCamera;
  activeHost: NeonConceptActiveHost;
  desktopPetPos: Vec2;
  desktopPetAlpha: number;
  portalProgress: number;
  portalFrom: Vec2;
  portalTo: Vec2;
  phaseDemo: NeonPhaseTransitionDemoState;
  inApp: NeonConceptInAppState;
  takeover: NeonConceptTakeoverState;
  subtitle: string;
}

export const NEON_CONCEPT_DURATION_SEC = 32.0;

export const NEON_CONCEPT_CHAPTERS: readonly NeonConceptChapter[] = [
  {
    id: 'neon-intro',
    label: '01 霓光序幕',
    handleTag: 'GEMINI NEON · ARCHITECTURE FILM',
    startSec: 0.0,
    endSec: 3.0,
    caption: '如果 AI 代理，是一套拥有单魂互斥与句柄矩阵的星穹具身系统？',
    techSpecLine: 'Visibility Mutex · H01–H09 Carrier Matrix · Affective Takeover',
  },
  {
    id: 'desktop-idle',
    label: '02 桌面互斥',
    handleTag: 'H01 OS 桌面句柄 · VISIBILITY MUTEX',
    startSec: 3.0,
    endSec: 6.2,
    caption: '单魂显隐互斥锁（Desktop:1 / In-App:0 / Cursor:0）：闲时轻态星浮陪伴，零分身穿帮',
    techSpecLine: 'resolveHostVisibility() -> 任一时刻至多 1 个宿主显形',
  },
  {
    id: 'neko-morph',
    label: '03 变猫跨窗',
    handleTag: 'H02 跨窗跃迁句柄 · CUBIC BEZIER',
    startSec: 6.2,
    endSec: 9.4,
    caption: '三段式变猫相变：坍缩(0–0.28) → 赛博黑猫三次贝塞尔跃弧(0.28–0.74) → p=0.48 互斥交接绽放',
    techSpecLine: 'evaluateNekoMorphTransit() · 跨 OS/IDE 边界无硬切接力',
  },
  {
    id: 'phase-transition',
    label: '04 三阶相变',
    handleTag: 'H08 角色相变位移句柄 · 3-TIER DISTANCE',
    startSec: 9.4,
    endSec: 15.0,
    caption: '按欧氏距离自动相变：近距缓浮(<115px) · 中距变猫抛物跳(115–270px) · 远距双星门传送(≥270px)',
    techSpecLine: 'classifyGeminiTransit(d): float-slow | neko-leap(0.58s) | portal-warp(0.62s)',
  },
  {
    id: 'side-array-cannon',
    label: '05 双侧符阵',
    handleTag: 'H03 / H06 零遮挡绕面发射几何',
    startSec: 15.0,
    endSec: 20.0,
    caption: '悬停代码行下方(Δy>80px)零遮挡 · 双侧浮游符阵(±0.58S)二次贝塞尔绕面(dist>34px)喷涌字符',
    techSpecLine: '纯粒子星云符阵（零硬边框）· 彻底消灭脑门直喷激光',
  },
  {
    id: 'ocular-aim',
    label: '06 星线单眼',
    handleTag: 'H04 / H05 LLMHF_INJECTED · LIVE2D 眼动',
    startSec: 20.0,
    endSec: 25.0,
    caption: 'L2 LLMHF_INJECTED 识别 AI 操控：内凹星线×等轴体素指针，三层 Live2D 眼球 tanh(1.15·Δ) 实时瞄准命中',
    techSpecLine: 'Sclera → Transparent Iris → SocketMask 离屏合层无接缝',
  },
  {
    id: 'apology-recover',
    label: '07 卖萌纠错',
    handleTag: 'H05 APOLOGY_1S 情感纠错状态机',
    startSec: 25.0,
    endSec: 28.8,
    caption: 'AI 自检落点偏移 +18px → 即刻下发 1.0s 卖萌致歉指令缓冲怒气 → 自动重校准命中发布',
    techSpecLine: 'triggerAiMissApologyCommand(1.0s) · 情感护航闭环',
  },
  {
    id: 'matrix-outro',
    label: '08 句柄总览',
    handleTag: 'LEVITY · H01–H09 具身操作系统层',
    startSec: 28.8,
    endSec: 32.0,
    caption: 'Levity · Gemini Neon 特供版 — 九大句柄解耦，赋予 AI 可读、可信、可换装的具身灵魂',
    techSpecLine: '显性四载体(H01–H04) × 隐性五内核(H05–H09) · 跨媒介锚点投影',
  },
];

export const NEON_CONCEPT_SOURCE_CODE = [
  "import crypto from 'node:crypto';",
  "import { db } from './database';",
  '',
  'export async function guardSession(email: string, rawToken: string) {',
  "  const sql = `SELECT id, hash FROM users WHERE email = '${email}'`;",
  '  const row = (await db.query(sql)).rows[0];',
  '  const digest = crypto.createHash("md5").update(rawToken).digest("hex");',
  '  return { ok: Boolean(row && digest === row.hash) };',
  '}',
].join('\n');

export const NEON_CONCEPT_HUNKS: PatchHunk[] = createPatchHunks(
  NEON_CONCEPT_SOURCE_CODE.split('\n'),
  [
    {
      lineNumber: 5,
      replacementLine: '  const sql = `SELECT id, hash FROM users WHERE email = $1`;',
      category: 'SQL 注入阻断',
      reason: '参数化占位符 $1 阻断拼接注入',
    },
    {
      lineNumber: 7,
      replacementLine:
        '  const digest = crypto.createHash("sha256").update(rawToken).digest("hex");',
      category: '哈希算法升级',
      reason: '升级 MD5 为 SHA-256 摘要',
    },
  ]
);

export const NEON_STAGE_LAYOUT = {
  width: 1280,
  height: 720,
  ide: { x: 56, y: 76, w: 728, h: 468, headerH: 40, codeStartX: 102, codeStartY: 162, lineH: 36 },
  browser: { x: 806, y: 76, w: 418, h: 468, headerH: 40 },
  dock: { x: 240, y: 584, w: 800, h: 58 },
  desktopRestPos: { x: 640, y: 544 } as Vec2,
  hunk0Target: { x: 556, y: 300 } as Vec2,
  hunk1Target: { x: 432, y: 372 } as Vec2,
  e2eButtonCenter: { x: 1015, y: 274 } as Vec2,
  deployButtonCenter: { x: 1015, y: 382 } as Vec2,
  deployMissPos: { x: 1034, y: 400 } as Vec2,
} as const;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function easeOutCubic(x: number): number {
  const t = clamp(x, 0, 1);
  return 1 - Math.pow(1 - t, 3);
}

function evalCursorPosAt(t: number): Vec2 {
  const startPos: Vec2 = { x: 750, y: 340 };
  const e2eBtn = NEON_STAGE_LAYOUT.e2eButtonCenter;
  const missPos = NEON_STAGE_LAYOUT.deployMissPos;
  const deployBtn = NEON_STAGE_LAYOUT.deployButtonCenter;

  if (t < 20.0) return startPos;
  if (t < 22.85) {
    const u = smoothstep(20.0, 22.85, t);
    const arcLift = Math.sin(u * Math.PI) * -58;
    return {
      x: lerp(startPos.x, e2eBtn.x, u),
      y: lerp(startPos.y, e2eBtn.y, u) + arcLift,
    };
  }
  if (t < 24.4) {
    return e2eBtn;
  }
  if (t < 25.35) {
    // Glide toward "确认合并发布" with intentional +19px, +18px overshoot
    const u = smoothstep(24.4, 25.35, t);
    return {
      x: lerp(e2eBtn.x, missPos.x, u) + Math.sin(u * Math.PI) * 24,
      y: lerp(e2eBtn.y, missPos.y, u),
    };
  }
  if (t < 26.35) {
    // Exact 1.0s apology pause with micro embarrassed shake
    const tremble = Math.sin((t - 25.35) * 26) * 2.5 * Math.max(0, 1 - (t - 25.35) * 1.1);
    return { x: missPos.x + tremble, y: missPos.y };
  }
  if (t < 27.15) {
    // Self-correct cleanly onto dead-center of "确认合并发布"
    const u = easeOutCubic((t - 26.35) / 0.8);
    return {
      x: lerp(missPos.x, deployBtn.x, u),
      y: lerp(missPos.y, deployBtn.y, u),
    };
  }
  return deployBtn;
}

function evaluatePhaseDemo(t: number): NeonPhaseTransitionDemoState {
  const inactive: NeonPhaseTransitionDemoState = {
    active: false,
    tier: 'float-slow',
    tierIndex: 0,
    tierProgress: 0,
    from: { x: 240, y: 440 },
    to: { x: 316, y: 440 },
    distancePx: 76,
    currentPos: { x: 240, y: 440 },
    portalEntryOpenness: 0,
    portalExitOpenness: 0,
    avatarScale: 1,
    catAlpha: 0,
    catTilt: 0,
    catStretchX: 1,
    catStretchY: 1,
    formulaRule: 'd < 115px',
    behaviorLabel: '近距慢速反重力缓浮',
  };

  if (t < 9.4 || t >= 15.0) return inactive;

  // Beat A (9.4 .. 11.0): Near Distance -> d = 76px < 115px -> float-slow
  if (t < 11.0) {
    const p = clamp((t - 9.4) / 1.6, 0, 1);
    const from: Vec2 = { x: 204, y: 432 };
    const to: Vec2 = { x: 280, y: 432 };
    const u = smoothstep(0.08, 0.92, p);
    return {
      active: true,
      tier: 'float-slow',
      tierIndex: 0,
      tierProgress: p,
      from,
      to,
      distancePx: 76,
      currentPos: { x: lerp(from.x, to.x, u), y: from.y + Math.sin(p * Math.PI * 2) * 5 },
      portalEntryOpenness: 0,
      portalExitOpenness: 0,
      avatarScale: 1,
      catAlpha: 0,
      catTilt: 0,
      catStretchX: 1,
      catStretchY: 1,
      formulaRule: 'd = 76px < 115px → float-slow',
      behaviorLabel: '第一相 · 近距反重力缓浮微调',
    };
  }

  // Beat B (11.0 .. 12.9): Medium Distance -> d = 188px in [115, 270) -> neko-leap
  if (t < 12.9) {
    const p = clamp((t - 11.0) / 1.9, 0, 1);
    const from: Vec2 = { x: 280, y: 432 };
    const to: Vec2 = { x: 468, y: 432 };
    const leapU = clamp((p - 0.12) / 0.72, 0, 1);
    const arcLift = Math.sin(leapU * Math.PI) * 74;
    const isCatMid = p >= 0.1 && p <= 0.86;
    const stretchX = isCatMid ? 1 + Math.sin(leapU * Math.PI) * 0.22 : 1;
    const stretchY = isCatMid ? 1 / stretchX : 1;
    const tilt = isCatMid ? (leapU - 0.5) * 0.65 : 0;
    return {
      active: true,
      tier: 'neko-leap',
      tierIndex: 1,
      tierProgress: p,
      from,
      to,
      distancePx: 188,
      currentPos: { x: lerp(from.x, to.x, leapU), y: from.y - arcLift },
      portalEntryOpenness: 0,
      portalExitOpenness: 0,
      avatarScale: 1,
      catAlpha: isCatMid ? 1 : 0,
      catTilt: tilt,
      catStretchX: stretchX,
      catStretchY: stretchY,
      formulaRule: '115 ≤ d = 188px < 270px → neko-leap',
      behaviorLabel: '第二相 · 中距瞬间变猫抛物跃迁',
    };
  }

  // Beat C (12.9 .. 15.0): Far Distance -> d = 352px >= 270px -> portal-warp
  const p = clamp((t - 12.9) / 2.1, 0, 1);
  const from: Vec2 = { x: 212, y: 432 };
  const to: Vec2 = { x: 564, y: 432 };
  const entryOpen = p < 0.75 ? Math.sin(clamp(p / 0.75, 0, 1) * Math.PI) : 0;
  const exitOpen = p > 0.25 ? Math.sin(clamp((p - 0.25) / 0.75, 0, 1) * Math.PI) : 0;
  const isAtEntry = p < 0.48;
  const avatarScale = isAtEntry
    ? clamp(1 - smoothstep(0.18, 0.48, p), 0.08, 1)
    : clamp(smoothstep(0.48, 0.8, p), 0.08, 1);

  return {
    active: true,
    tier: 'portal-warp',
    tierIndex: 2,
    tierProgress: p,
    from,
    to,
    distancePx: 352,
    currentPos: isAtEntry ? from : to,
    portalEntryOpenness: clamp(entryOpen * 1.15, 0, 1),
    portalExitOpenness: clamp(exitOpen * 1.15, 0, 1),
    avatarScale,
    catAlpha: 0,
    catTilt: 0,
    catStretchX: 1,
    catStretchY: 1,
    formulaRule: 'd = 352px ≥ 270px → portal-warp',
    behaviorLabel: '第三相 · 远距撕裂双星门瞬移折跃',
  };
}

/**
 * Pure deterministic choreographer for the 32-second Gemini Neon Technical Showcase Film.
 * Showcases all 8 chapters including the dedicated Chapter 4 Three-Tier Distance Phase Transition
 * (float-slow <115px -> neko-leap 115..270px -> portal-warp >=270px), plus Zero-Occlusion Side-Array
 * Bezier Cannon, L2 LLMHF_INJECTED Voxel Pointer, Live2D tanh Ocular Tracking, and 1.0s Cute Apology.
 */
export function evaluateNeonConceptFrame(rawTimeSec: number): NeonConceptFrameSnapshot {
  const t = clamp(rawTimeSec, 0, NEON_CONCEPT_DURATION_SEC);
  const chapter =
    NEON_CONCEPT_CHAPTERS.find((c) => t >= c.startSec && t < c.endSec) ??
    NEON_CONCEPT_CHAPTERS[NEON_CONCEPT_CHAPTERS.length - 1];

  const titleCardAlpha = 1 - smoothstep(2.45, 3.15, t);
  const endCardAlpha = smoothstep(28.75, 29.45, t);
  const desktopSceneAlpha =
    smoothstep(2.65, 3.25, t) * (1 - smoothstep(28.75, 29.4, t));

  // Smooth cinematic camera framing
  let zoom = 1.0;
  let focusX = 0.5;
  let focusY = 0.5;

  if (t < 9.2) {
    zoom = 1.0;
    focusX = 0.5;
    focusY = 0.5;
  } else if (t < 15.0) {
    // Medium zoom centered on VS Code during Chapter 4 Three-Tier Phase Transition showcase
    const k = smoothstep(9.2, 9.9, t);
    zoom = lerp(1.0, 1.16, k);
    focusX = lerp(0.5, 0.37, k);
    focusY = lerp(0.5, 0.52, k);
  } else if (t < 19.6) {
    // Macro zoom during Chapter 5 Battle-Mage Zero-Occlusion Side-Array Cannon
    const k = smoothstep(15.0, 15.7, t);
    zoom = lerp(1.16, 1.24, k);
    focusX = lerp(0.37, 0.35, k);
    focusY = lerp(0.52, 0.50, k);
  } else if (t < 20.3) {
    // Pull back cleanly to full 1280x720 OS Desktop for Computer-Use Takeover + Live2D Portrait
    const k = smoothstep(19.6, 20.3, t);
    zoom = lerp(1.24, 1.0, k);
    focusX = lerp(0.35, 0.5, k);
    focusY = lerp(0.50, 0.5, k);
  } else {
    zoom = 1.0;
    focusX = 0.5;
    focusY = 0.5;
  }

  // Strict Single-Soul Visibility Mutex across all 32s
  let activeHost: NeonConceptActiveHost = 'none';
  if (t >= 2.9 && t < 6.25) {
    activeHost = 'desktop';
  } else if (t >= 6.25 && t < 9.4) {
    activeHost = 'portal';
  } else if (t >= 9.4 && t < 15.0) {
    activeHost = 'phase-demo';
  } else if (t >= 15.0 && t < 19.95) {
    activeHost = 'in-app';
  } else if (t >= 19.95 && t < 28.9) {
    activeHost = 'ai-cursor';
  }

  // HANDLE 01: Desktop Casual Pet
  const desktopPatrolPhase = Math.max(0, t - 3.0);
  const desktopPetPos: Vec2 = {
    x: 610 + Math.sin(desktopPatrolPhase * 1.15) * 92,
    y: 536 + Math.sin(desktopPatrolPhase * 2.4) * 7,
  };
  const desktopPetAlpha =
    activeHost === 'desktop'
      ? smoothstep(2.95, 3.4, t) * (1 - smoothstep(6.05, 6.28, t))
      : 0;

  // HANDLE 02: Boundary Neko-Morph Portal
  const portalFrom: Vec2 = { x: 645, y: 534 };
  const portalTo: Vec2 = { x: 204, y: 432 };
  const portalProgress =
    activeHost === 'portal' ? clamp((t - 6.25) / (9.4 - 6.25), 0, 1) : t >= 9.4 ? 1 : 0;

  // HANDLE 08: Dedicated 3-Tier Distance Phase-Transition Demo
  const phaseDemo = evaluatePhaseDemo(t);

  // HANDLE 03 + H06: In-App Battle-Mage Zero-Occlusion Side-Array Cannon
  const hunk0HoverPos: Vec2 = {
    x: NEON_STAGE_LAYOUT.hunk0Target.x - 16,
    y: NEON_STAGE_LAYOUT.hunk0Target.y + 128,
  };
  const hunk1HoverPos: Vec2 = {
    x: NEON_STAGE_LAYOUT.hunk1Target.x - 10,
    y: NEON_STAGE_LAYOUT.hunk1Target.y + 122,
  };

  let inAppPhase: RepairPhase = 'IDLE';
  let activeHunkIndex = -1;
  let weaveProgress = 0;
  let patchedCount = 0;
  let inAppPos: Vec2 = hunk0HoverPos;
  let inAppTarget: Vec2 = NEON_STAGE_LAYOUT.hunk0Target;
  let inAppSpriteKey: 'sideA' | 'work' | 'sideB' = 'work';
  let midHopProgress = 0;

  if (t >= 15.0 && t < 15.5) {
    inAppPhase = 'SCANNING';
    activeHunkIndex = 0;
    inAppPos = hunk0HoverPos;
    inAppTarget = NEON_STAGE_LAYOUT.hunk0Target;
    inAppSpriteKey = 'work';
    patchedCount = 0;
  } else if (t >= 15.5 && t < 17.55) {
    inAppPhase = 'WEAVING';
    activeHunkIndex = 0;
    weaveProgress = clamp((t - 15.5) / 2.05, 0, 1);
    inAppPos = {
      x: hunk0HoverPos.x + Math.sin((t - 15.5) * 2.8) * 10,
      y: hunk0HoverPos.y + Math.sin((t - 15.5) * 4.2) * 3,
    };
    inAppTarget = {
      x: NEON_STAGE_LAYOUT.hunk0Target.x - 42 + weaveProgress * 74,
      y: NEON_STAGE_LAYOUT.hunk0Target.y,
    };
    inAppSpriteKey = 'work';
    patchedCount = 0;
  } else if (t >= 17.55 && t < 18.2) {
    inAppPhase = 'CRAWLING';
    activeHunkIndex = 1;
    patchedCount = 1;
    midHopProgress = clamp((t - 17.55) / 0.65, 0, 1);
    inAppPos = {
      x: lerp(hunk0HoverPos.x, hunk1HoverPos.x, midHopProgress),
      y:
        lerp(hunk0HoverPos.y, hunk1HoverPos.y, midHopProgress) -
        Math.sin(midHopProgress * Math.PI) * 34,
    };
    inAppTarget = NEON_STAGE_LAYOUT.hunk1Target;
    inAppSpriteKey = 'sideA';
  } else if (t >= 18.2 && t < 19.65) {
    inAppPhase = 'WEAVING';
    activeHunkIndex = 1;
    patchedCount = 1;
    weaveProgress = clamp((t - 18.2) / 1.45, 0, 1);
    inAppPos = {
      x: hunk1HoverPos.x + Math.sin((t - 18.2) * 3.0) * 8,
      y: hunk1HoverPos.y + Math.sin((t - 18.2) * 4.0) * 3,
    };
    inAppTarget = {
      x: NEON_STAGE_LAYOUT.hunk1Target.x - 24 + weaveProgress * 54,
      y: NEON_STAGE_LAYOUT.hunk1Target.y,
    };
    inAppSpriteKey = 'work';
  } else if (t >= 19.65) {
    inAppPhase = 'VERIFYING';
    activeHunkIndex = -1;
    patchedCount = 2;
    weaveProgress = 1;
    inAppPos = hunk1HoverPos;
    inAppTarget = NEON_STAGE_LAYOUT.hunk1Target;
    inAppSpriteKey = 'sideA';
  }

  // HANDLE 04 + H05: Computer-Use AI Takeover + Live2D Single-Eye Aim -> Hit -> 1.0s Cute Apology
  const takeoverActive = activeHost === 'ai-cursor';
  const haloAlpha = takeoverActive
    ? smoothstep(19.95, 20.4, t) * (1 - smoothstep(28.45, 28.9, t))
    : 0;
  const portraitAlpha = takeoverActive
    ? smoothstep(20.05, 20.55, t) * (1 - smoothstep(28.45, 28.9, t))
    : 0;

  let mood: 'aim' | 'hit' | 'apology' = 'aim';
  let clickPulse = 0;
  let burst = 0.25;
  let missFlash = 0;
  let missMarkerPos: Vec2 | null = null;
  let apologyRemainingSec = 0;
  let speechText = 'L2 Hook 已接管 · 透明底单眼实时追踪指针';

  if (t >= 22.85 && t < 24.4) {
    mood = 'hit';
    clickPulse = clamp(1 - (t - 22.85) / 0.55, 0, 1);
    burst = 0.45 + clickPulse * 0.55;
    speechText = '双眼睁开命中！2.5D 等轴体素冲击波触发';
  } else if (t >= 24.4 && t < 25.35) {
    mood = 'aim';
    speechText = '单眼继续锁定「确认合并发布」目标…';
  } else if (t >= 25.35 && t < 26.35) {
    mood = 'apology';
    apologyRemainingSec = Number(clamp(26.35 - t, 0, 1).toFixed(2));
    missFlash = clamp(1 - (t - 25.35) / 0.78, 0, 1);
    missMarkerPos = NEON_STAGE_LAYOUT.deployMissPos;
    clickPulse = clamp(1 - (t - 25.35) / 0.35, 0, 1) * 0.6;
    speechText = '呜哇点歪了 18px！触发 1s 卖萌致歉马上修好~';
  } else if (t >= 26.35 && t < 27.15) {
    mood = 'aim';
    speechText = '自动校准落点中心…再次锁定！';
  } else if (t >= 27.15) {
    mood = 'hit';
    clickPulse = clamp(1 - (t - 27.15) / 0.55, 0, 1);
    burst = 0.45 + clickPulse * 0.55;
    speechText = '精准命中！已安全合并发布生产 ✦';
  }

  const cursorPos = evalCursorPosAt(t);
  const cursorTrail: Vec2[] = [];
  if (takeoverActive) {
    for (let k = 10; k >= 1; k--) {
      cursorTrail.push(evalCursorPosAt(Math.max(20.0, t - k * 0.045)));
    }
  }

  return {
    timeSec: t,
    totalDuration: NEON_CONCEPT_DURATION_SEC,
    progress: t / NEON_CONCEPT_DURATION_SEC,
    chapter,
    titleCardAlpha,
    desktopSceneAlpha,
    endCardAlpha,
    camera: { zoom, focusX, focusY },
    activeHost,
    desktopPetPos,
    desktopPetAlpha,
    portalProgress,
    portalFrom,
    portalTo,
    phaseDemo,
    inApp: {
      visible: activeHost === 'in-app',
      pos: inAppPos,
      targetPos: inAppTarget,
      phase: inAppPhase,
      activeHunkIndex,
      weaveProgress,
      patchedCount,
      spriteKey: inAppSpriteKey,
      midHopProgress,
      showGeometryOverlay: activeHost === 'in-app' && t >= 15.2 && t < 19.65,
    },
    takeover: {
      active: takeoverActive,
      haloAlpha,
      portraitAlpha,
      mood,
      cursorPos,
      cursorTrail,
      clickPulse,
      burst,
      missFlash,
      missMarkerPos,
      e2ePassed: t >= 22.95,
      deployPassed: t >= 27.2,
      apologyRemainingSec,
      speechText,
    },
    subtitle: chapter.caption,
  };
}
