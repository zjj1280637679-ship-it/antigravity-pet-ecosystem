import { interpolateLineText, tokenizeCodeLine, type TokenKind } from './diffEngine';
import { getGeminiEdition } from './geminiEditions';
import {
  NEON_CONCEPT_HUNKS,
  NEON_CONCEPT_SOURCE_CODE,
  NEON_STAGE_LAYOUT,
  type NeonConceptFrameSnapshot,
} from './neonConceptDirector';
import { sampleBattleMageArray } from './battleMageArray';
import {
  drawBattleMageBackArray,
  drawBattleMageFrontCannon,
  drawGeminiStarBody,
  drawGeminiStarPortalGate,
} from './petRenderers';
import {
  computeAimEyeGaze,
  evaluateNekoMorphTransit,
  sampleGeminiVoxelField,
  type VoxelParticle,
} from './triStateHandoff';
import { getGeminiOverlayImage, getGeminiSprite } from '../utils/geminiSprites';
import type { Vec2 } from './spiderIK';

const CANVAS_W = NEON_STAGE_LAYOUT.width;
const CANVAS_H = NEON_STAGE_LAYOUT.height;
const SOURCE_LINES = NEON_CONCEPT_SOURCE_CODE.split('\n');
const NEON_SPEC = getGeminiEdition('neon');

// Cached offscreen compositor for the 3-layer Live2D Single-Eye Aiming rig so socket mask
// covers the sclera at 100% opacity before blending the translucent portrait onto the scene.
let live2dCompositeCanvas: HTMLCanvasElement | null = null;
function getLive2dCompositeCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!live2dCompositeCanvas) {
    live2dCompositeCanvas = document.createElement('canvas');
  }
  if (live2dCompositeCanvas.width !== w || live2dCompositeCanvas.height !== h) {
    live2dCompositeCanvas.width = w;
    live2dCompositeCanvas.height = h;
  }
  return live2dCompositeCanvas;
}

const TOKEN_HEX: Record<TokenKind, string> = {
  plain: '#E2E8F0',
  keyword: '#38BDF8',
  string: '#FCD34D',
  comment: '#64748B',
  number: '#C4B5FD',
  type: '#5EEAD4',
  function: '#A5B4FC',
  operator: '#94A3B8',
};

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawSyntaxRun(ctx: CanvasRenderingContext2D, text: string, x: number, y: number): number {
  let cursorX = x;
  const tokens = tokenizeCodeLine(text);
  for (const tok of tokens) {
    ctx.fillStyle = TOKEN_HEX[tok.kind];
    ctx.fillText(tok.text, cursorX, y);
    cursorX += ctx.measureText(tok.text).width;
  }
  return cursorX;
}

function drawIsoVoxel(ctx: CanvasRenderingContext2D, v: VoxelParticle) {
  if (v.alpha <= 0.02 || v.size <= 0.4) return;
  const pal = NEON_SPEC.voxelPalette[v.colorIndex % NEON_SPEC.voxelPalette.length];
  const s = v.size;
  const h = v.height;
  const rx = s * 0.88;
  const ry = s * 0.46;

  ctx.save();
  ctx.globalAlpha = v.alpha;
  ctx.translate(v.x, v.y);

  ctx.fillStyle = pal.top;
  ctx.beginPath();
  ctx.moveTo(0, -ry - h * 0.5);
  ctx.lineTo(rx, -h * 0.5);
  ctx.lineTo(0, ry - h * 0.5);
  ctx.lineTo(-rx, -h * 0.5);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = pal.left;
  ctx.beginPath();
  ctx.moveTo(-rx, -h * 0.5);
  ctx.lineTo(0, ry - h * 0.5);
  ctx.lineTo(0, ry + h * 0.5);
  ctx.lineTo(-rx, h * 0.5);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = pal.right;
  ctx.beginPath();
  ctx.moveTo(rx, -h * 0.5);
  ctx.lineTo(0, ry - h * 0.5);
  ctx.lineTo(0, ry + h * 0.5);
  ctx.lineTo(rx, h * 0.5);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = pal.edge;
  ctx.lineWidth = 0.65;
  ctx.beginPath();
  ctx.moveTo(0, -ry - h * 0.5);
  ctx.lineTo(rx, -h * 0.5);
  ctx.lineTo(0, ry - h * 0.5);
  ctx.lineTo(-rx, -h * 0.5);
  ctx.closePath();
  ctx.stroke();

  ctx.restore();
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  alignX = 0.5,
  alignY = 0.25,
  extraScale = 1.0,
  offsetX = 0,
  offsetY = 0
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(dw / iw, dh / ih) * extraScale;
  const rw = iw * scale;
  const rh = ih * scale;
  const ox = dx + (dw - rw) * alignX + offsetX;
  const oy = dy + (dh - rh) * alignY + offsetY;
  ctx.drawImage(img, ox, oy, rw, rh);
}

function drawAmbientStars(ctx: CanvasRenderingContext2D, clock: number, density = 26) {
  ctx.save();
  for (let i = 0; i < density; i++) {
    const seed = i * 97.31;
    const x = ((Math.sin(seed) * 0.5 + 0.5) * CANVAS_W + clock * (8 + (i % 4) * 4)) % CANVAS_W;
    const y =
      ((Math.cos(seed * 1.7) * 0.5 + 0.5) * CANVAS_H + Math.sin(clock * 0.7 + i) * 14 + CANVAS_H) %
      CANVAS_H;
    const pulse = 0.22 + 0.52 * (0.5 + 0.5 * Math.sin(clock * 2.2 + i * 1.4));
    const col = NEON_SPEC.particleColors[i % NEON_SPEC.particleColors.length];
    const r = 1.1 + (i % 3) * 0.75;
    ctx.globalAlpha = pulse * 0.6;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawSpriteCentered(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  cx: number,
  cy: number,
  size: number,
  tilt = 0,
  scaleX = 1,
  scaleY = 1,
  alpha = 1
) {
  if (!img || alpha <= 0.01) return;
  const aspect = (img.naturalWidth || 1) / Math.max(1, img.naturalHeight || 1);
  const drawH = size;
  const drawW = size * aspect;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);
  ctx.rotate(tilt);
  ctx.scale(scaleX, scaleY);
  ctx.drawImage(img, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
  ctx.restore();
}

function drawCasualDesktopGemini(
  ctx: CanvasRenderingContext2D,
  pos: Vec2,
  alpha: number,
  clock: number
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;

  const aura = ctx.createRadialGradient(pos.x, pos.y + 40, 4, pos.x, pos.y + 40, 58);
  aura.addColorStop(0, 'rgba(0, 240, 255, 0.34)');
  aura.addColorStop(0.55, 'rgba(255, 42, 133, 0.16)');
  aura.addColorStop(1, 'rgba(0, 240, 255, 0)');
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.ellipse(pos.x, pos.y + 44, 56, 16, 0, 0, Math.PI * 2);
  ctx.fill();

  for (let i = 0; i < 6; i++) {
    const a = clock * 1.4 + (i * Math.PI * 2) / 6;
    const rx = pos.x + Math.cos(a) * 58;
    const ry = pos.y + Math.sin(a) * 20;
    ctx.fillStyle = i % 2 === 0 ? '#00F0FF' : '#FF2A85';
    ctx.globalAlpha = alpha * (0.45 + 0.4 * Math.sin(clock * 3 + i));
    ctx.beginPath();
    ctx.arc(rx, ry, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = alpha;

  const sprite = getGeminiSprite('sideA', 'neon');
  const bob = Math.sin(clock * 2.6) * 4.5;
  const tilt = Math.sin(clock * 1.3) * 0.04;
  drawSpriteCentered(ctx, sprite, pos.x, pos.y + bob, 108, tilt, 1, 1, alpha);

  ctx.font = '600 11px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#7DF9FF';
  ctx.fillText('H01 · Desktop: 1  |  In-App: 0  |  Cursor: 0', pos.x, pos.y - 62 + bob);
  ctx.textAlign = 'left';
  ctx.restore();
}

function drawNekoMorphLeap(
  ctx: CanvasRenderingContext2D,
  from: Vec2,
  to: Vec2,
  progress: number,
  clock: number
) {
  const morph = evaluateNekoMorphTransit(from, to, progress, clock);
  ctx.save();

  // Technical Cubic-Bezier guide curve & endpoint ticks
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.28)';
  ctx.lineWidth = 1.1;
  ctx.setLineDash([5, 5]);
  const midY = Math.min(from.y, to.y) - 110;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.bezierCurveTo(
    from.x + (to.x - from.x) * 0.28,
    midY,
    from.x + (to.x - from.x) * 0.72,
    midY + 12,
    to.x,
    to.y
  );
  ctx.stroke();
  ctx.setLineDash([]);

  // Luminous cyan -> violet -> magenta parabolic aurora trail
  if (morph.trail.length >= 2) {
    for (let i = 1; i < morph.trail.length; i++) {
      const a = morph.trail[i - 1];
      const b = morph.trail[i];
      const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      grad.addColorStop(0, 'rgba(0, 240, 255, 0.08)');
      grad.addColorStop(0.5, 'rgba(168, 85, 247, 0.55)');
      grad.addColorStop(1, 'rgba(255, 42, 133, 0.82)');
      ctx.strokeStyle = grad;
      ctx.lineWidth = Math.max(1.5, b.width * 1.25);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    for (let i = 0; i < morph.trail.length; i += 2) {
      const pt = morph.trail[i];
      ctx.fillStyle = i % 4 === 0 ? '#00F0FF' : '#FF2A85';
      ctx.globalAlpha = pt.ratio * 0.85;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y + Math.sin(clock * 8 + i) * 5, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  if (morph.sourceFade > 0.02) {
    const srcImg = getGeminiSprite('sideA', 'neon');
    drawSpriteCentered(
      ctx,
      srcImg,
      from.x,
      from.y,
      108 * (0.55 + morph.sourceFade * 0.45),
      (1 - morph.sourceFade) * 0.5,
      1,
      1,
      morph.sourceFade
    );
  }

  if (morph.bloomIntensity > 0.03) {
    const r = 24 + (1 - morph.bloomIntensity) * 74;
    ctx.save();
    for (let k = 0; k < 20; k++) {
      const ang = (k / 20) * Math.PI * 2 + clock * 4.5;
      const px = morph.bloomOrigin.x + Math.cos(ang) * r;
      const py = morph.bloomOrigin.y + Math.sin(ang) * r * 0.65;
      ctx.fillStyle = k % 2 === 0 ? '#00F0FF' : '#FF2A85';
      ctx.globalAlpha = morph.bloomIntensity * 0.9;
      ctx.beginPath();
      ctx.arc(px, py, 2.2 + (k % 3) * 0.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  if (morph.catAlpha > 0.02) {
    const catImg = getGeminiSprite('blackcat', 'neon');
    const facing = to.x < from.x ? -1 : 1;
    const tilt = Math.max(-0.42, Math.min(0.42, morph.tangentAngle * 0.35));
    drawSpriteCentered(
      ctx,
      catImg,
      morph.pos.x,
      morph.pos.y,
      82,
      tilt,
      facing * morph.catScaleX,
      morph.catScaleY,
      morph.catAlpha
    );
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#FF6EB4';
    ctx.globalAlpha = morph.catAlpha;
    ctx.fillText(
      `H02 Neko-Morph · p=${progress.toFixed(2)} (Mutex Swap @ 0.48)`,
      morph.pos.x,
      morph.pos.y - 48
    );
    ctx.textAlign = 'left';
    ctx.globalAlpha = 1;
  }

  if (morph.destFade > 0.02) {
    const dstImg = getGeminiSprite('work', 'neon');
    drawSpriteCentered(
      ctx,
      dstImg,
      to.x,
      to.y,
      112 * (0.65 + morph.destFade * 0.35),
      0,
      1,
      1,
      morph.destFade
    );
  }

  ctx.restore();
}

/**
 * Renders Chapter 4's Dedicated H08 Three-Tier Distance Phase-Transition Showcase inside VS Code:
 * - Tier 1 (d = 76px < 115px): Slow Anti-Gravity Float (float-slow)
 * - Tier 2 (115 <= d = 188px < 270px): Morph into Cyber Black Cat & Parabolic Leap (neko-leap)
 * - Tier 3 (d = 352px >= 270px): Twin Celestial Star-Portals Teleportation (portal-warp)
 */
function drawPhaseTransitionDemo(
  ctx: CanvasRenderingContext2D,
  snap: NeonConceptFrameSnapshot,
  clock: number
) {
  const pd = snap.phaseDemo;
  if (!pd.active) return;

  const { ide } = NEON_STAGE_LAYOUT;
  ctx.save();

  const accent =
    pd.tier === 'float-slow'
      ? '#00F0FF'
      : pd.tier === 'neko-leap'
        ? '#FF2A85'
        : '#C084FC';

  // 0. Sleek frosted dark H08 lab stage mat in the lower half of VS Code
  // Keeps code lines 1-6 crisp above while giving the caliper, parabolic cat leap,
  // and Twin Star-Portals zero visual collision with code lines 7-9!
  const matX = ide.x + 14;
  const matY = 332;
  const matW = ide.w - 28;
  const matH = ide.y + ide.h - matY - 12;
  drawRoundedRect(ctx, matX, matY, matW, matH, 10);
  ctx.fillStyle = 'rgba(8, 12, 24, 0.90)';
  ctx.fill();
  ctx.strokeStyle =
    pd.tier === 'float-slow'
      ? 'rgba(0, 240, 255, 0.24)'
      : pd.tier === 'neko-leap'
        ? 'rgba(255, 42, 133, 0.28)'
        : 'rgba(192, 132, 252, 0.30)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Subtle top-left lab header inside the mat
  ctx.font = '500 10.5px "JetBrains Mono", monospace';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.78)';
  ctx.fillText('H08 距离相变实验区 · 实时阈值判定 (115px / 270px)', matX + 14, matY + 18);

  // Vertical coordinate anchor inside the lab mat so boots & portals sit cleanly above the caliper
  const stageY = 424;
  const yOffset = stageY - pd.from.y;
  const fromPt = { x: pd.from.x, y: stageY };
  const toPt = { x: pd.to.x, y: stageY };
  const curPt = { x: pd.currentPos.x, y: pd.currentPos.y + yOffset };

  // 1. Live Distance Caliper Ruler cleanly below boots & portals
  const rulerY = 492;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.4;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(fromPt.x, rulerY);
  ctx.lineTo(toPt.x, rulerY);
  ctx.stroke();
  ctx.setLineDash([]);

  // Endpoint vertical witness ticks
  for (const xPos of [fromPt.x, toPt.x]) {
    ctx.beginPath();
    ctx.moveTo(xPos, rulerY - 7);
    ctx.lineTo(xPos, rulerY + 7);
    ctx.stroke();
  }

  // Distance formula callout centered on caliper
  const midX = (fromPt.x + toPt.x) * 0.5;
  ctx.font = '600 11.5px "JetBrains Mono", monospace';
  const labelW = ctx.measureText(pd.formulaRule).width + 18;
  drawRoundedRect(ctx, midX - labelW * 0.5, rulerY - 11, labelW, 22, 6);
  ctx.fillStyle = '#0B1220';
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.1;
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.textAlign = 'center';
  ctx.fillText(pd.formulaRule, midX, rulerY + 4);
  ctx.textAlign = 'left';

  // 2. Trajectory visuals + Character phase rendering per tier
  if (pd.tier === 'float-slow') {
    // Soft antigravity drift rings
    const driftGlow = ctx.createRadialGradient(
      curPt.x,
      curPt.y + 34,
      4,
      curPt.x,
      curPt.y + 34,
      44
    );
    driftGlow.addColorStop(0, 'rgba(0, 240, 255, 0.36)');
    driftGlow.addColorStop(1, 'rgba(0, 240, 255, 0)');
    ctx.fillStyle = driftGlow;
    ctx.beginPath();
    ctx.ellipse(curPt.x, curPt.y + 36, 42, 12, 0, 0, Math.PI * 2);
    ctx.fill();

    const sideA = getGeminiSprite('sideA', 'neon');
    drawSpriteCentered(ctx, sideA, curPt.x, curPt.y - 6, 94, 0.03, 1, 1, 1);
  } else if (pd.tier === 'neko-leap') {
    // Glowing parabolic trajectory spline
    const arcGrad = ctx.createLinearGradient(fromPt.x, fromPt.y, toPt.x, toPt.y);
    arcGrad.addColorStop(0, 'rgba(0, 240, 255, 0.25)');
    arcGrad.addColorStop(0.5, 'rgba(255, 42, 133, 0.90)');
    arcGrad.addColorStop(1, 'rgba(0, 240, 255, 0.45)');
    ctx.strokeStyle = arcGrad;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    for (let i = 0; i <= 24; i++) {
      const u = i / 24;
      const px = fromPt.x + (toPt.x - fromPt.x) * u;
      const py = fromPt.y - Math.sin(u * Math.PI) * 62;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    const leapY = fromPt.y - Math.sin(Math.min(1, Math.max(0, pd.tierProgress)) * Math.PI) * 62;
    if (pd.catAlpha > 0.5) {
      const catImg = getGeminiSprite('blackcat', 'neon');
      drawSpriteCentered(
        ctx,
        catImg,
        curPt.x,
        leapY,
        74,
        pd.catTilt,
        pd.catStretchX,
        pd.catStretchY,
        1
      );
    } else {
      const sideA = getGeminiSprite('sideA', 'neon');
      drawSpriteCentered(ctx, sideA, curPt.x, leapY - 4, 94, 0, 1, 1, 1);
    }
  } else {
    // Tier 3: Far-range Twin Celestial Star-Portals (d >= 270px)
    // Subspace quantum link arc between entry & exit gates
    ctx.save();
    const linkGrad = ctx.createLinearGradient(fromPt.x, fromPt.y, toPt.x, toPt.y);
    linkGrad.addColorStop(0, 'rgba(255, 42, 133, 0.72)');
    linkGrad.addColorStop(0.5, 'rgba(168, 85, 247, 0.45)');
    linkGrad.addColorStop(1, 'rgba(0, 240, 255, 0.80)');
    ctx.strokeStyle = linkGrad;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(fromPt.x, fromPt.y);
    ctx.quadraticCurveTo(midX, fromPt.y - 48, toPt.x, toPt.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Real Entry & Exit Star-Portals!
    drawGeminiStarPortalGate(ctx, fromPt, pd.portalEntryOpenness, clock, false, false, 'neon');
    drawGeminiStarPortalGate(ctx, toPt, pd.portalExitOpenness, clock, true, false, 'neon');

    // Crisp Dark-Backed Portal Labels (zero collision with code!)
    const drawPortalBadge = (x: number, y: number, text: string, color: string) => {
      ctx.font = '600 10px "JetBrains Mono", monospace';
      const w = ctx.measureText(text).width + 14;
      drawRoundedRect(ctx, x - w * 0.5, y - 10, w, 18, 5);
      ctx.fillStyle = 'rgba(9, 14, 26, 0.96)';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.textAlign = 'center';
      ctx.fillText(text, x, y + 2.5);
      ctx.textAlign = 'left';
    };

    if (pd.portalEntryOpenness > 0.2) {
      drawPortalBadge(fromPt.x, fromPt.y - 54, 'ENTRY PORTAL (p<0.48)', '#FF6EB4');
    }
    if (pd.portalExitOpenness > 0.2) {
      drawPortalBadge(toPt.x, toPt.y - 54, 'EXIT PORTAL (p≥0.48)', '#7DF9FF');
    }

    const workImg = getGeminiSprite('work', 'neon');
    drawSpriteCentered(
      ctx,
      workImg,
      curPt.x,
      curPt.y - 4,
      96 * pd.avatarScale,
      0,
      pd.avatarScale,
      1,
      Math.min(1, pd.avatarScale * 1.35)
    );
  }

  // 3. Clean 3-Tier Phase Selector Bar tucked at bottom of VS Code lab mat
  const barX = matX + 10;
  const barY = ide.y + ide.h - 44;
  const barW = matW - 20;
  const colW = barW / 3;
  const tiers = [
    { idx: 0, text: '① d < 115px · 慢速缓浮', col: '#00F0FF' },
    { idx: 1, text: '② 115–270px · 变猫跳跃', col: '#FF2A85' },
    { idx: 2, text: '③ d ≥ 270px · 星门传送', col: '#C084FC' },
  ] as const;

  tiers.forEach((tr) => {
    const active = pd.tierIndex === tr.idx;
    const rx = barX + tr.idx * colW + 4;
    const rw = colW - 8;
    drawRoundedRect(ctx, rx, barY, rw, 28, 7);
    ctx.fillStyle = active ? 'rgba(15, 23, 42, 0.96)' : 'rgba(15, 23, 42, 0.5)';
    ctx.fill();
    ctx.strokeStyle = active ? tr.col : 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = active ? 1.4 : 1;
    ctx.stroke();

    ctx.font = active
      ? '600 11px "JetBrains Mono", monospace'
      : '400 10.5px "JetBrains Mono", monospace';
    ctx.fillStyle = active ? tr.col : '#64748B';
    ctx.textAlign = 'center';
    ctx.fillText(tr.text, rx + rw * 0.5, barY + 18);
  });
  ctx.textAlign = 'left';

  ctx.restore();
}

function drawInAppBattleMage(
  ctx: CanvasRenderingContext2D,
  snap: NeonConceptFrameSnapshot,
  clock: number
) {
  const { inApp } = snap;
  if (!inApp.visible) return;

  if (inApp.midHopProgress > 0.01 && inApp.midHopProgress < 0.99) {
    const catImg = getGeminiSprite('blackcat', 'neon');
    const stretch = 1 + Math.sin(inApp.midHopProgress * Math.PI) * 0.16;
    drawSpriteCentered(ctx, catImg, inApp.pos.x, inApp.pos.y, 76, -0.18, -stretch, 1 / stretch, 1);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + clock * 6;
      ctx.fillStyle = i % 2 === 0 ? '#00F0FF' : '#FF2A85';
      ctx.globalAlpha = 0.65;
      ctx.beginPath();
      ctx.arc(inApp.pos.x + Math.cos(a) * 32, inApp.pos.y + Math.sin(a) * 18, 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    return;
  }

  const spriteSize = 114;
  const activeHunk =
    inApp.activeHunkIndex >= 0 ? NEON_CONCEPT_HUNKS[inApp.activeHunkIndex] : null;
  const targetText = activeHunk?.span.newChanged ?? '$1 sha256';
  const arr = sampleBattleMageArray({
    center: inApp.pos,
    target: inApp.targetPos,
    targetText,
    phase: inApp.phase,
    time: clock,
    speedMultiplier: 1.15,
    isSideB: false,
    spriteSize,
  });

  // 1. Pure-particle back arcane array (zero hard borders!)
  drawBattleMageBackArray(ctx, inApp.pos.x, inApp.pos.y, arr, clock, false, 'neon');

  // 2. Crisp Battle-Mage Gemini Neon character sprite
  const spriteImg = getGeminiSprite(inApp.spriteKey, 'neon');
  drawSpriteCentered(ctx, spriteImg, inApp.pos.x, inApp.pos.y, spriteSize, 0, 1, 1, 1);

  // 3. Twin flanking side-array curved character cannon (zero forehead laser!)
  drawBattleMageFrontCannon(ctx, arr, clock, false, 'neon');

  // 4. Clean Technical Geometry Overlay (left margin of VS Code — zero overlap with sprite!)
  if (inApp.showGeometryOverlay) {
    const { ide } = NEON_STAGE_LAYOUT;
    const cardX = ide.x + 20;
    const cardY = ide.y + ide.h - 118;
    const cardW = 304;
    const cardH = 100;

    ctx.save();
    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 10);
    ctx.fillStyle = 'rgba(9, 15, 28, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.42)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#00F0FF';
    ctx.fillText('H06 · 零遮挡绕面发射几何约束', cardX + 12, cardY + 20);

    ctx.font = '400 10.5px "JetBrains Mono", monospace';
    ctx.fillStyle = '#CBD5E1';
    const dyPx = Math.round(inApp.pos.y - inApp.targetPos.y);
    ctx.fillText(`• 悬停礼貌：Δy = +${dyPx}px > 80px（不挡代码行）`, cardX + 12, cardY + 41);
    ctx.fillText('• 发射原点：双侧浮游符阵 x ± 0.58·S', cardX + 12, cardY + 59);
    ctx.fillText('• 绕面弧轨：dist(Bezier, Forehead) > 34px', cardX + 12, cardY + 77);
    ctx.fillStyle = '#7DF9FF';
    ctx.fillText('• 符阵材质：100% 纯粒子星云 · 零硬边框', cardX + 12, cardY + 93);
    ctx.restore();
  }
}

function drawNeonTakeoverOverlay(
  ctx: CanvasRenderingContext2D,
  snap: NeonConceptFrameSnapshot,
  clock: number
) {
  const { takeover } = snap;
  if (!takeover.active) return;

  // 1. Full-Screen Breathing Neon Edge Halo
  if (takeover.haloAlpha > 0.01) {
    const pulse = 0.72 + 0.28 * Math.sin(clock * 4.2);
    const a = takeover.haloAlpha * pulse;
    const isApology = takeover.mood === 'apology';
    const cTop = isApology
      ? `rgba(255, 42, 133, ${(0.34 * a).toFixed(3)})`
      : `rgba(0, 240, 255, ${(0.30 * a).toFixed(3)})`;
    const cSide = isApology
      ? `rgba(244, 114, 182, ${(0.28 * a).toFixed(3)})`
      : `rgba(255, 42, 133, ${(0.26 * a).toFixed(3)})`;
    const edgeThick = 42;

    ctx.save();
    const gTop = ctx.createLinearGradient(0, 0, 0, edgeThick);
    gTop.addColorStop(0, cTop);
    gTop.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gTop;
    ctx.fillRect(0, 0, CANVAS_W, edgeThick);

    const gBot = ctx.createLinearGradient(0, CANVAS_H, 0, CANVAS_H - edgeThick);
    gBot.addColorStop(0, cSide);
    gBot.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gBot;
    ctx.fillRect(0, CANVAS_H - edgeThick, CANVAS_W, edgeThick);

    const gLeft = ctx.createLinearGradient(0, 0, edgeThick, 0);
    gLeft.addColorStop(0, cTop);
    gLeft.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gLeft;
    ctx.fillRect(0, 0, edgeThick, CANVAS_H);

    const gRight = ctx.createLinearGradient(CANVAS_W, 0, CANVAS_W - edgeThick, 0);
    gRight.addColorStop(0, cSide);
    gRight.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gRight;
    ctx.fillRect(CANVAS_W - edgeThick, 0, edgeThick, CANVAS_H);

    ctx.strokeStyle = isApology
      ? `rgba(255, 42, 133, ${(0.62 * a).toFixed(3)})`
      : `rgba(0, 240, 255, ${(0.52 * a).toFixed(3)})`;
    ctx.lineWidth = 2;
    ctx.strokeRect(2, 2, CANVAS_W - 4, CANVAS_H - 4);
    ctx.restore();
  }

  // 2. Semi-Transparent Live2D Big-Head Portrait Guardian (Left Backdrop)
  const gaze = computeAimEyeGaze(takeover.cursorPos, CANVAS_W, CANVAS_H);

  if (takeover.portraitAlpha > 0.01) {
    const pX = 36;
    const pY = 122;
    const pW = 438;
    const pH = 438;

    ctx.save();
    drawRoundedRect(ctx, pX, pY, pW, pH, 24);
    ctx.clip();

    ctx.fillStyle = `rgba(9, 13, 22, ${(takeover.portraitAlpha * 0.44).toFixed(3)})`;
    ctx.fillRect(pX, pY, pW, pH);

    if (takeover.mood === 'aim') {
      const sclera = getGeminiOverlayImage('aimSclera', 'neon');
      const iris = getGeminiOverlayImage('aimIris', 'neon');
      const mask = getGeminiOverlayImage('aimSocketMask', 'neon');
      const irisShiftX = (gaze.offsetXPct / 100) * pW * 1.15;
      const irisShiftY = (gaze.offsetYPct / 100) * pH * 1.15;

      const off = getLive2dCompositeCanvas(pW, pH);
      const offCtx = off?.getContext('2d');
      if (off && offCtx) {
        offCtx.clearRect(0, 0, pW, pH);
        if (sclera) drawCoverImage(offCtx, sclera, 0, 0, pW, pH, 0.5, 0.42, 1.12);
        if (iris) {
          drawCoverImage(offCtx, iris, 0, 0, pW, pH, 0.5, 0.42, 1.12, irisShiftX, irisShiftY);
        }
        if (mask) drawCoverImage(offCtx, mask, 0, 0, pW, pH, 0.5, 0.42, 1.12);

        ctx.globalAlpha = takeover.portraitAlpha * 0.78;
        ctx.drawImage(off, pX, pY, pW, pH);
      } else {
        ctx.globalAlpha = takeover.portraitAlpha * 0.78;
        if (sclera) drawCoverImage(ctx, sclera, pX, pY, pW, pH, 0.5, 0.42, 1.12);
        if (iris) {
          drawCoverImage(ctx, iris, pX, pY, pW, pH, 0.5, 0.42, 1.12, irisShiftX, irisShiftY);
        }
        if (mask) drawCoverImage(ctx, mask, pX, pY, pW, pH, 0.5, 0.42, 1.12);
      }
    } else if (takeover.mood === 'hit') {
      ctx.globalAlpha = takeover.portraitAlpha * 0.78;
      const hitImg = getGeminiOverlayImage('hitPortrait', 'neon');
      if (hitImg) drawCoverImage(ctx, hitImg, pX, pY, pW, pH, 0.5, 0.22, 1.12);
    } else {
      ctx.globalAlpha = takeover.portraitAlpha * 0.8;
      const apologyImg = getGeminiOverlayImage('apologyPortrait', 'neon');
      if (apologyImg) drawCoverImage(ctx, apologyImg, pX, pY, pW, pH, 0.5, 0.2, 1.15);
    }

    // Top subtle technical readout inside portrait card (Hook + Live tanh Ocular Telemetry)
    const topScrim = ctx.createLinearGradient(pX, pY, pX, pY + 64);
    topScrim.addColorStop(0, 'rgba(9, 13, 22, 0.85)');
    topScrim.addColorStop(1, 'rgba(9, 13, 22, 0)');
    ctx.globalAlpha = takeover.portraitAlpha;
    ctx.fillStyle = topScrim;
    ctx.fillRect(pX, pY, pW, 64);

    ctx.font = '600 10.5px "JetBrains Mono", monospace';
    ctx.fillStyle = '#7DF9FF';
    ctx.fillText(
      takeover.mood === 'aim'
        ? `L2 LLMHF_INJECTED · tanh(1.15·Δ) dx=${gaze.offsetXPct.toFixed(1)}% dy=${gaze.offsetYPct.toFixed(1)}% (${gaze.gazeAngleDeg}°)`
        : takeover.mood === 'apology'
          ? 'STATE: APOLOGY_1S · triggerAiMissApologyCommand(1.0s)'
          : 'STATE: HIT_LOCK · Line-Art Star × 2.5D Voxel Shockwave',
      pX + 16,
      pY + 26
    );

    const edgeScrim = ctx.createLinearGradient(pX, pY + pH - 110, pX, pY + pH);
    edgeScrim.addColorStop(0, 'rgba(9, 13, 22, 0)');
    edgeScrim.addColorStop(1, 'rgba(9, 13, 22, 0.90)');
    ctx.fillStyle = edgeScrim;
    ctx.fillRect(pX, pY + pH - 110, pW, 110);

    const accentCol =
      takeover.mood === 'apology'
        ? '#FF6EB4'
        : takeover.mood === 'hit'
          ? '#34D399'
          : '#00F0FF';
    const modeLabel =
      takeover.mood === 'apology'
        ? `1.0s 卖萌纠错指令 · 剩余 ${takeover.apologyRemainingSec.toFixed(1)}s`
        : takeover.mood === 'hit'
          ? '双眼睁开 · 精准命中确认'
          : 'Live2D 三层单眼追踪 · Sclera → Iris → SocketMask';

    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillStyle = accentCol;
    ctx.fillText(modeLabel, pX + 18, pY + pH - 42);

    ctx.font = '500 15px "Plus Jakarta Sans", "PingFang SC", sans-serif';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(takeover.speechText, pX + 18, pY + pH - 18);
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = takeover.portraitAlpha * 0.8;
    drawRoundedRect(ctx, pX, pY, pW, pH, 24);
    ctx.strokeStyle =
      takeover.mood === 'apology'
        ? 'rgba(255, 42, 133, 0.65)'
        : takeover.mood === 'hit'
          ? 'rgba(52, 211, 153, 0.6)'
          : 'rgba(0, 240, 255, 0.5)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }

  // 3. Miss-click overshoot reticle
  if (takeover.missFlash > 0.02 && takeover.missMarkerPos) {
    const mp = takeover.missMarkerPos;
    ctx.save();
    ctx.globalAlpha = takeover.missFlash;
    const r = 14 + (1 - takeover.missFlash) * 24;
    ctx.strokeStyle = '#FF2A85';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.arc(mp.x, mp.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#FDA4AF';
    ctx.fillText('MISS +18px · 自检触发 APOLOGY_1S', mp.x - 86, mp.y + 30);
    ctx.restore();
  }

  // 4. Gemini Voxel Star Pointer (Line-Art Star Body × Formulaic 2.5D Isometric Voxels!)
  const voxels = sampleGeminiVoxelField(
    takeover.cursorPos,
    takeover.cursorTrail,
    clock,
    takeover.clickPulse,
    takeover.burst
  );
  const backVoxels = voxels.filter((v) => v.depth < 0).sort((a, b) => a.depth - b.depth);
  const frontVoxels = voxels.filter((v) => v.depth >= 0).sort((a, b) => a.depth - b.depth);

  const haloR = 28 + takeover.burst * 20;
  const halo = ctx.createRadialGradient(
    takeover.cursorPos.x,
    takeover.cursorPos.y,
    2,
    takeover.cursorPos.x,
    takeover.cursorPos.y,
    haloR
  );
  halo.addColorStop(0, 'rgba(0, 240, 255, 0.36)');
  halo.addColorStop(0.5, 'rgba(255, 42, 133, 0.16)');
  halo.addColorStop(1, 'rgba(0, 240, 255, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(takeover.cursorPos.x, takeover.cursorPos.y, haloR, 0, Math.PI * 2);
  ctx.fill();

  for (const v of backVoxels) drawIsoVoxel(ctx, v);

  drawGeminiStarBody(
    ctx,
    takeover.cursorPos.x,
    takeover.cursorPos.y,
    18 + takeover.burst * 5,
    clock,
    takeover.clickPulse,
    false,
    'neon'
  );

  for (const v of frontVoxels) drawIsoVoxel(ctx, v);
}

function drawDesktopEnvironment(
  ctx: CanvasRenderingContext2D,
  snap: NeonConceptFrameSnapshot,
  clock: number
) {
  const { ide, browser, dock } = NEON_STAGE_LAYOUT;

  // --- LEFT WINDOW: VS Code · guardSession.ts ---
  ctx.save();
  drawRoundedRect(ctx, ide.x - 2, ide.y + 6, ide.w + 4, ide.h + 4, 16);
  ctx.fillStyle = 'rgba(2, 6, 23, 0.65)';
  ctx.fill();

  drawRoundedRect(ctx, ide.x, ide.y, ide.w, ide.h, 14);
  ctx.fillStyle = '#0D131F';
  ctx.fill();
  ctx.strokeStyle =
    snap.activeHost === 'in-app' || snap.activeHost === 'phase-demo'
      ? 'rgba(0, 240, 255, 0.48)'
      : 'rgba(148, 163, 184, 0.2)';
  ctx.lineWidth = snap.activeHost === 'in-app' || snap.activeHost === 'phase-demo' ? 1.6 : 1.1;
  ctx.stroke();

  ctx.save();
  drawRoundedRect(ctx, ide.x, ide.y, ide.w, ide.h, 14);
  ctx.clip();

  ctx.fillStyle = '#131C2D';
  ctx.fillRect(ide.x, ide.y, ide.w, ide.headerH);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.fillRect(ide.x, ide.y + ide.headerH, ide.w, 1);

  for (let d = 0; d < 3; d++) {
    ctx.fillStyle = d === 0 ? '#475569' : '#334155';
    ctx.beginPath();
    ctx.arc(ide.x + 20 + d * 15, ide.y + 20, 4.2, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.font = '500 13px "JetBrains Mono", monospace';
  ctx.fillStyle = '#E2E8F0';
  ctx.fillText(
    snap.activeHost === 'phase-demo'
      ? 'VS Code · H08 三阶距离相变演练场'
      : 'VS Code · guardSession.ts',
    ide.x + 70,
    ide.y + 24
  );

  ctx.textAlign = 'right';
  ctx.fillStyle =
    snap.activeHost === 'phase-demo'
      ? '#C084FC'
      : snap.inApp.patchedCount >= 2
        ? '#34D399'
        : '#7DF9FF';
  ctx.fillText(
    snap.activeHost === 'phase-demo'
      ? snap.phaseDemo.behaviorLabel
      : `${snap.inApp.patchedCount} / ${NEON_CONCEPT_HUNKS.length} 已霓织修补`,
    ide.x + ide.w - 18,
    ide.y + 24
  );
  ctx.textAlign = 'left';

  // Render Code Lines with Real Diff Interpolation
  const monoFont = '500 13.5px "JetBrains Mono", monospace';
  ctx.font = monoFont;

  SOURCE_LINES.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    const yBase = ide.codeStartY + idx * ide.lineH;
    const rowTop = yBase - 21;
    const hunkIdx = NEON_CONCEPT_HUNKS.findIndex((h) => h.lineNumber === lineNo);
    const hunk = hunkIdx >= 0 ? NEON_CONCEPT_HUNKS[hunkIdx] : null;

    const isPatched = hunkIdx >= 0 && hunkIdx < snap.inApp.patchedCount;
    const isActive = hunkIdx >= 0 && hunkIdx === snap.inApp.activeHunkIndex;
    const weaveP = isPatched ? 1 : isActive ? snap.inApp.weaveProgress : 0;

    if (hunk) {
      ctx.fillStyle = isActive
        ? 'rgba(0, 240, 255, 0.10)'
        : isPatched
          ? 'rgba(16, 185, 129, 0.08)'
          : 'rgba(244, 63, 94, 0.06)';
      ctx.fillRect(ide.x, rowTop, ide.w, ide.lineH - 2);
    }

    ctx.font = '400 12px "JetBrains Mono", monospace';
    ctx.fillStyle = hunk ? '#94A3B8' : '#475569';
    ctx.textAlign = 'right';
    ctx.fillText(String(lineNo), ide.x + 36, yBase);
    ctx.textAlign = 'left';

    if (hunk) {
      ctx.fillStyle = isPatched ? '#34D399' : isActive ? '#00F0FF' : '#FB7185';
      ctx.fillText(isPatched ? '✓' : isActive ? '▸' : '!', ide.x + 48, yBase);
    }

    ctx.font = monoFont;
    if (!hunk) {
      drawSyntaxRun(ctx, rawLine, ide.codeStartX, yBase);
      return;
    }

    const woven = interpolateLineText(hunk.span, weaveP);
    let cx = drawSyntaxRun(ctx, woven.prefix, ide.codeStartX, yBase);

    const spanText =
      woven.phase === 'dissolving' || woven.phase === 'untouched'
        ? woven.dissolvingOld
        : woven.weavingNew;
    const spanW = Math.max(32, ctx.measureText(spanText || ' ').width + 12);

    drawRoundedRect(ctx, cx - 2, yBase - 17, spanW, 24, 4);
    ctx.fillStyle =
      woven.phase === 'patched'
        ? 'rgba(16, 185, 129, 0.2)'
        : woven.phase === 'weaving'
          ? 'rgba(0, 240, 255, 0.24)'
          : 'rgba(255, 42, 133, 0.18)';
    ctx.fill();
    ctx.strokeStyle =
      woven.phase === 'patched'
        ? 'rgba(52, 211, 153, 0.5)'
        : woven.phase === 'weaving'
          ? 'rgba(0, 240, 255, 0.85)'
          : 'rgba(255, 42, 133, 0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle =
      woven.phase === 'patched'
        ? '#A7F3D0'
        : woven.phase === 'weaving'
          ? '#E0F2FE'
          : '#FECDD3';
    ctx.fillText(spanText, cx + 4, yBase);
    cx += spanW + 2;

    drawSyntaxRun(ctx, woven.suffix, cx, yBase);
  });

  // Render Chapter 4 Three-Tier Distance Phase-Transition Demo OR Chapter 5 Battle-Mage inside VS Code clip!
  drawPhaseTransitionDemo(ctx, snap, clock);
  drawInAppBattleMage(ctx, snap, clock);

  ctx.restore(); // end IDE clip
  ctx.restore();

  // --- RIGHT WINDOW: Browser · E2E Verification & Deploy Console ---
  ctx.save();
  drawRoundedRect(ctx, browser.x - 2, browser.y + 6, browser.w + 4, browser.h + 4, 16);
  ctx.fillStyle = 'rgba(2, 6, 23, 0.65)';
  ctx.fill();

  drawRoundedRect(ctx, browser.x, browser.y, browser.w, browser.h, 14);
  ctx.fillStyle = '#0D131F';
  ctx.fill();
  ctx.strokeStyle =
    snap.activeHost === 'ai-cursor' ? 'rgba(255, 42, 133, 0.46)' : 'rgba(148, 163, 184, 0.2)';
  ctx.lineWidth = snap.activeHost === 'ai-cursor' ? 1.6 : 1.1;
  ctx.stroke();

  ctx.fillStyle = '#131C2D';
  ctx.fillRect(browser.x + 1, browser.y + 1, browser.w - 2, browser.headerH);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.fillRect(browser.x, browser.y + browser.headerH, browser.w, 1);

  ctx.font = '500 13px "JetBrains Mono", monospace';
  ctx.fillStyle = '#E2E8F0';
  ctx.fillText('Browser · E2E 验证台', browser.x + 20, browser.y + 24);
  ctx.textAlign = 'right';
  ctx.fillStyle = snap.takeover.deployPassed
    ? '#34D399'
    : snap.activeHost === 'ai-cursor'
      ? '#FF6EB4'
      : '#64748B';
  ctx.fillText(
    snap.takeover.deployPassed
      ? '发布完成'
      : snap.activeHost === 'ai-cursor'
        ? 'L2 Hook 接管中'
        : '等待回归',
    browser.x + browser.w - 18,
    browser.y + 24
  );
  ctx.textAlign = 'left';

  ctx.font = '500 12px "JetBrains Mono", monospace';
  ctx.fillStyle = '#94A3B8';
  ctx.fillText('PR #408 · guardSession 安全补丁回归清单', browser.x + 24, browser.y + 78);

  drawRoundedRect(ctx, browser.x + 24, browser.y + 98, browser.w - 48, 52, 10);
  ctx.fillStyle = snap.inApp.patchedCount >= 2 ? 'rgba(16, 185, 129, 0.10)' : '#121A2B';
  ctx.fill();
  ctx.strokeStyle =
    snap.inApp.patchedCount >= 2 ? 'rgba(52, 211, 153, 0.4)' : 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.font = '500 14px "Plus Jakarta Sans", "PingFang SC", sans-serif';
  ctx.fillStyle = '#E2E8F0';
  ctx.fillText('静态安全扫描 · SQLi & SHA-256', browser.x + 40, browser.y + 129);
  ctx.textAlign = 'right';
  ctx.font = '600 12px "JetBrains Mono", monospace';
  ctx.fillStyle = snap.inApp.patchedCount >= 2 ? '#34D399' : '#64748B';
  ctx.fillText(
    snap.inApp.patchedCount >= 2 ? 'PASSED' : 'PENDING',
    browser.x + browser.w - 40,
    browser.y + 129
  );
  ctx.textAlign = 'left';

  const e2eBtnRect = { x: browser.x + 24, y: 244, w: browser.w - 48, h: 60 };
  drawRoundedRect(ctx, e2eBtnRect.x, e2eBtnRect.y, e2eBtnRect.w, e2eBtnRect.h, 12);
  ctx.fillStyle = snap.takeover.e2ePassed
    ? 'rgba(16, 185, 129, 0.16)'
    : 'rgba(0, 240, 255, 0.10)';
  ctx.fill();
  ctx.strokeStyle = snap.takeover.e2ePassed
    ? 'rgba(52, 211, 153, 0.65)'
    : 'rgba(0, 240, 255, 0.55)';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.font = '600 15px "Plus Jakarta Sans", "PingFang SC", sans-serif';
  ctx.fillStyle = snap.takeover.e2ePassed ? '#A7F3D0' : '#E0F2FE';
  ctx.fillText(
    snap.takeover.e2ePassed ? '✓  E2E 自动化鉴权测试已通过' : '▸  运行 E2E 自动化测试',
    e2eBtnRect.x + 20,
    e2eBtnRect.y + 35
  );

  const depBtnRect = { x: browser.x + 24, y: 352, w: browser.w - 48, h: 60 };
  drawRoundedRect(ctx, depBtnRect.x, depBtnRect.y, depBtnRect.w, depBtnRect.h, 12);
  ctx.fillStyle = snap.takeover.deployPassed
    ? 'rgba(16, 185, 129, 0.18)'
    : snap.takeover.missFlash > 0.05
      ? 'rgba(255, 42, 133, 0.16)'
      : 'rgba(168, 85, 247, 0.12)';
  ctx.fill();
  ctx.strokeStyle = snap.takeover.deployPassed
    ? 'rgba(52, 211, 153, 0.7)'
    : snap.takeover.missFlash > 0.05
      ? 'rgba(255, 42, 133, 0.7)'
      : 'rgba(192, 132, 252, 0.45)';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.font = '600 15px "Plus Jakarta Sans", "PingFang SC", sans-serif';
  ctx.fillStyle = snap.takeover.deployPassed ? '#A7F3D0' : '#F5F3FF';
  ctx.fillText(
    snap.takeover.deployPassed ? '✓  安全补丁已合并发布生产' : '✦  确认合并发布',
    depBtnRect.x + 20,
    depBtnRect.y + 35
  );

  ctx.font = '400 11.5px "JetBrains Mono", monospace';
  ctx.fillStyle = '#64748B';
  const hostMap: Record<typeof snap.activeHost, string> = {
    none: '初始化',
    desktop: 'Desktop:1 · In-App:0 · Cursor:0',
    portal: 'Neko-Morph 跨窗交接中',
    'phase-demo': 'H08 三阶距离相变演练',
    'in-app': 'Desktop:0 · In-App:1 · Cursor:0',
    'ai-cursor': 'Desktop:0 · In-App:0 · Cursor:1',
  };
  ctx.fillText(`Visibility Mutex · ${hostMap[snap.activeHost]}`, browser.x + 24, browser.y + 440);
  ctx.restore();

  // --- BOTTOM OS DOCK BAR (smoothly fades out during zoom so zero collision with subtitle) ---
  const dockAlpha = Math.max(0, Math.min(1, 1 - (snap.camera.zoom - 1.03) / 0.12));
  if (dockAlpha > 0.02) {
    ctx.save();
    ctx.globalAlpha *= dockAlpha;
    drawRoundedRect(ctx, dock.x, dock.y, dock.w, dock.h, 16);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const dockItems = [
      { id: 'desktop', label: 'H01 桌面常驻' },
      { id: 'portal', label: 'H02 变猫跨窗' },
      { id: 'in-app', label: 'H03/08 战法相变' },
      { id: 'ai-cursor', label: 'H04/05 接管护航' },
    ] as const;

    const slotW = dock.w / dockItems.length;
    dockItems.forEach((item, idx) => {
      const active =
        snap.activeHost === item.id ||
        (item.id === 'in-app' && snap.activeHost === 'phase-demo');
      const cx = dock.x + idx * slotW + slotW * 0.5;
      if (active) {
        drawRoundedRect(ctx, dock.x + idx * slotW + 10, dock.y + 10, slotW - 20, dock.h - 20, 10);
        ctx.fillStyle = 'rgba(0, 240, 255, 0.14)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.55)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      ctx.font = active
        ? '600 13px "JetBrains Mono", monospace'
        : '400 13px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = active ? '#7DF9FF' : '#64748B';
      ctx.fillText(item.label, cx, dock.y + 34);
    });
    ctx.textAlign = 'left';
    ctx.restore();
  }
}

function drawOpeningTitleCard(
  ctx: CanvasRenderingContext2D,
  snap: NeonConceptFrameSnapshot,
  clock: number
) {
  if (snap.titleCardAlpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = snap.titleCardAlpha;
  ctx.fillStyle = '#070B14';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  drawAmbientStars(ctx, clock, 36);

  const heroX = CANVAS_W * 0.5;
  const heroY = 248;
  const bgGlow = ctx.createRadialGradient(heroX, heroY, 18, heroX, heroY, 240);
  bgGlow.addColorStop(0, 'rgba(0, 240, 255, 0.24)');
  bgGlow.addColorStop(0.55, 'rgba(255, 42, 133, 0.14)');
  bgGlow.addColorStop(1, 'rgba(7, 11, 20, 0)');
  ctx.fillStyle = bgGlow;
  ctx.beginPath();
  ctx.arc(heroX, heroY, 240, 0, Math.PI * 2);
  ctx.fill();

  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2 + clock * 0.65;
    const ox = heroX + Math.cos(a) * 145;
    const oy = heroY + 26 + Math.sin(a) * 44;
    ctx.fillStyle = NEON_SPEC.particleColors[i % NEON_SPEC.particleColors.length];
    ctx.globalAlpha = snap.titleCardAlpha * (0.35 + 0.55 * (0.5 + 0.5 * Math.sin(a + clock * 2)));
    ctx.beginPath();
    ctx.arc(ox, oy, 1.8 + (i % 3) * 0.7, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = snap.titleCardAlpha;

  drawGeminiStarBody(ctx, heroX - 172, heroY - 12, 16, clock, 0, false, 'neon');
  drawGeminiStarBody(ctx, heroX + 172, heroY - 18, 14, -clock, 0, false, 'neon');

  const neonImg = getGeminiSprite('sideA', 'neon');
  const bob = Math.sin(clock * 2.4) * 7;
  drawSpriteCentered(
    ctx,
    neonImg,
    heroX,
    heroY + bob,
    212,
    Math.sin(clock * 1.1) * 0.03,
    1,
    1,
    snap.titleCardAlpha
  );

  ctx.textAlign = 'center';
  ctx.font = '600 13.5px "JetBrains Mono", monospace';
  ctx.fillStyle = '#00F0FF';
  ctx.fillText('LEVITY · GEMINI NEON 具身架构技术概念片（32s）', CANVAS_W * 0.5, 428);

  ctx.font = '700 42px "Outfit", "PingFang SC", sans-serif';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText('如果 AI 代理，是活在屏幕里的星穹具身系统？', CANVAS_W * 0.5, 492);

  ctx.font = '400 17px "Plus Jakarta Sans", "PingFang SC", sans-serif';
  ctx.fillStyle = '#94A3B8';
  ctx.fillText(
    '单魂互斥锁  ·  三阶距离相变（缓浮 / 变猫跳 / 双星门）  ·  双侧绕面符阵  ·  单眼追踪与 1s 卖萌纠错',
    CANVAS_W * 0.5,
    544
  );
  ctx.textAlign = 'left';
  ctx.restore();
}

function drawClosingEndCard(
  ctx: CanvasRenderingContext2D,
  snap: NeonConceptFrameSnapshot,
  clock: number
) {
  if (snap.endCardAlpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = snap.endCardAlpha;
  ctx.fillStyle = '#070B14';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  drawAmbientStars(ctx, clock, 34);

  const cx = CANVAS_W * 0.5;
  const stageY = 212;

  const glow = ctx.createRadialGradient(cx, stageY, 16, cx, stageY, 260);
  glow.addColorStop(0, 'rgba(0, 240, 255, 0.22)');
  glow.addColorStop(0.55, 'rgba(255, 42, 133, 0.14)');
  glow.addColorStop(1, 'rgba(7, 11, 20, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, stageY, 260, 0, Math.PI * 2);
  ctx.fill();

  const neonWork = getGeminiSprite('work', 'neon');
  const neonCat = getGeminiSprite('blackcat', 'neon');
  const bob = Math.sin(clock * 2.2) * 5;
  drawSpriteCentered(ctx, neonWork, cx - 54, stageY + bob, 170, -0.02, 1, 1, snap.endCardAlpha);
  drawSpriteCentered(ctx, neonCat, cx + 88, stageY + 32 - bob * 0.5, 94, 0.02, -1, 1, snap.endCardAlpha);

  ctx.textAlign = 'center';
  ctx.font = '600 12.5px "JetBrains Mono", monospace';
  ctx.fillStyle = '#7DF9FF';
  ctx.fillText(
    '显性四载体：H01 桌面常驻  ·  H02 变猫跨窗  ·  H03 双侧符阵  ·  H04 星线体素',
    cx,
    356
  );
  ctx.fillStyle = '#FF6EB4';
  ctx.fillText(
    '隐性五内核：H05 情感护航  ·  H06 绕面发射  ·  H07 栖息锚点  ·  H08 三阶相变  ·  H09 靶面反馈',
    cx,
    382
  );

  ctx.font = '700 52px "Outfit", sans-serif';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText('Levity · Gemini Neon', cx, 456);

  ctx.font = '400 19px "Plus Jakarta Sans", "PingFang SC", sans-serif';
  ctx.fillStyle = '#CBD5E1';
  ctx.fillText('让下一代 AI Agent，拥有可读、可信、可换装的跨媒介具身操作系统层', cx, 506);

  ctx.font = '400 14.5px "Plus Jakarta Sans", "PingFang SC", sans-serif';
  ctx.fillStyle = '#64748B';
  ctx.fillText('下方可展开阅读与下载完整《Gemini Neon 技术白皮书 (.md)》', cx, 558);
  ctx.textAlign = 'left';
  ctx.restore();
}

/**
 * Renders a single 1280x720 frame of the 32-second Gemini Neon Technical Concept Film.
 */
export function renderNeonConceptFrame(
  ctx: CanvasRenderingContext2D,
  bgCanvas: HTMLCanvasElement,
  snap: NeonConceptFrameSnapshot,
  clock: number
) {
  ctx.drawImage(bgCanvas, 0, 0);

  if (snap.desktopSceneAlpha > 0.01) {
    ctx.save();
    ctx.globalAlpha = snap.desktopSceneAlpha;

    const camX = CANVAS_W * snap.camera.focusX;
    const camY = CANVAS_H * snap.camera.focusY;
    ctx.translate(CANVAS_W * 0.5, CANVAS_H * 0.5);
    ctx.scale(snap.camera.zoom, snap.camera.zoom);
    ctx.translate(-camX, -camY);

    drawAmbientStars(ctx, clock, 18);
    drawDesktopEnvironment(ctx, snap, clock);
    drawCasualDesktopGemini(ctx, snap.desktopPetPos, snap.desktopPetAlpha, clock);

    if (snap.activeHost === 'portal') {
      drawNekoMorphLeap(ctx, snap.portalFrom, snap.portalTo, snap.portalProgress, clock);
    }

    ctx.restore();

    ctx.save();
    ctx.globalAlpha = snap.desktopSceneAlpha;
    drawNeonTakeoverOverlay(ctx, snap, clock);
    ctx.restore();
  }

  drawOpeningTitleCard(ctx, snap, clock);
  drawClosingEndCard(ctx, snap, clock);

  // Clean bottom technical subtitle & formula scrim
  if (snap.desktopSceneAlpha > 0.15) {
    ctx.save();
    ctx.globalAlpha = snap.desktopSceneAlpha;
    const barGrad = ctx.createLinearGradient(0, CANVAS_H - 102, 0, CANVAS_H);
    barGrad.addColorStop(0, 'rgba(7, 11, 20, 0)');
    barGrad.addColorStop(0.4, 'rgba(7, 11, 20, 0.88)');
    barGrad.addColorStop(1, 'rgba(7, 11, 20, 0.98)');
    ctx.fillStyle = barGrad;
    ctx.fillRect(0, CANVAS_H - 102, CANVAS_W, 102);

    ctx.textAlign = 'center';
    ctx.font = '600 11.5px "JetBrains Mono", monospace';
    ctx.fillStyle = '#00F0FF';
    ctx.fillText(
      `${snap.chapter.label}  ·  ${snap.chapter.handleTag}`,
      CANVAS_W * 0.5,
      CANVAS_H - 60
    );

    ctx.font = '500 17px "Plus Jakarta Sans", "PingFang SC", sans-serif';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(snap.subtitle, CANVAS_W * 0.5, CANVAS_H - 30);
    ctx.textAlign = 'left';
    ctx.restore();
  }

  // Ultra-thin bottom cinema progress bar
  ctx.fillStyle = 'rgba(148, 163, 184, 0.18)';
  ctx.fillRect(0, CANVAS_H - 3, CANVAS_W, 3);
  const progGrad = ctx.createLinearGradient(0, 0, CANVAS_W, 0);
  progGrad.addColorStop(0, '#00F0FF');
  progGrad.addColorStop(0.55, '#A855F7');
  progGrad.addColorStop(1, '#FF2A85');
  ctx.fillStyle = progGrad;
  ctx.fillRect(0, CANVAS_H - 3, CANVAS_W * snap.progress, 3);
}
