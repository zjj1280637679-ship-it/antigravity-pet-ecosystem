import type { GeminiEditionId } from '../engine/geminiEditions';

import geminiSideAIdlePng from '../assets/gemini/gemini_sideA_idle.png';
import geminiWorkCastPng from '../assets/gemini/gemini_work_cast.png';
import geminiSideBPensivePng from '../assets/gemini/gemini_sideB_pensive.png';
import geminiBlackcatIdlePng from '../assets/gemini/gemini_blackcat_idle.png';

import geminiSideAFloatGif from '../assets/gemini/gemini_sideA_float.gif';
import geminiWorkCastGif from '../assets/gemini/gemini_work_cast.gif';
import geminiSideBPensiveGif from '../assets/gemini/gemini_sideB_pensive.gif';
import geminiBlackcatIdleGif from '../assets/gemini/gemini_blackcat_idle.gif';
import geminiShowcaseCycleGif from '../assets/gemini/gemini_showcase_cycle.gif';

import classicAimScleraBgUrl from '../assets/gemini/gemini_aim_sclera_bg.png';
import classicAimIrisLayerUrl from '../assets/gemini/gemini_aim_iris.png';
import classicAimSocketMaskUrl from '../assets/gemini/gemini_aim_socket_mask.png';

// Gemini Neon Special Edition transparent sprites & 3-layer Live2D eye-rig + portraits
import neonSideAIdlePng from '../assets/gemini/neon/neon_sideA_idle.png';
import neonWorkCastPng from '../assets/gemini/neon/neon_work_cast.png';
import neonSideBPensivePng from '../assets/gemini/neon/neon_sideB_pensive.png';
import neonBlackcatIdlePng from '../assets/gemini/neon/neon_blackcat_idle.png';

import neonAimScleraBgUrl from '../assets/gemini/neon/neon_aim_sclera_bg.png';
import neonAimIrisLayerUrl from '../assets/gemini/neon/neon_aim_iris.png';
import neonAimSocketMaskUrl from '../assets/gemini/neon/neon_aim_socket_mask.png';

import neonPortraitHitUrl from '../assets/images/gemini_neon_portrait_hit_1795520659903.jpg';
import neonPortraitApologyUrl from '../assets/images/gemini_neon_portrait_apology_1795520660860.jpg';

export type GeminiSpriteKey = 'sideA' | 'work' | 'sideB' | 'blackcat';

export const GEMINI_PNG_URLS: Record<GeminiSpriteKey, string> = {
  sideA: geminiSideAIdlePng,
  work: geminiWorkCastPng,
  sideB: geminiSideBPensivePng,
  blackcat: geminiBlackcatIdlePng,
};

export const GEMINI_EDITION_PNG_URLS: Record<GeminiEditionId, Record<GeminiSpriteKey, string>> = {
  classic: GEMINI_PNG_URLS,
  neon: {
    sideA: neonSideAIdlePng,
    work: neonWorkCastPng,
    sideB: neonSideBPensivePng,
    blackcat: neonBlackcatIdlePng,
  },
};

export interface GeminiOverlayAssetBundle {
  aimSclera: string;
  aimIris: string;
  aimSocketMask: string;
  hitPortrait: string;
  apologyPortrait: string;
  hitObjectPosition: string;
  apologyObjectPosition: string;
  aimScaleClass: string;
  aimScaleNumeric: number;
}

export const GEMINI_OVERLAY_ASSETS: Record<GeminiEditionId, GeminiOverlayAssetBundle> = {
  classic: {
    aimSclera: classicAimScleraBgUrl,
    aimIris: classicAimIrisLayerUrl,
    aimSocketMask: classicAimSocketMaskUrl,
    hitPortrait: '/assets/aistudio/06_ref_gemini_sideA_portrait_cb00cfb5.png',
    apologyPortrait: '/assets/aistudio/05_ref_gemini_sideB_portrait_25f355ce.png',
    hitObjectPosition: 'scale-[1.42] object-[56%_15%]',
    apologyObjectPosition: 'scale-[1.42] object-[55%_16%]',
    aimScaleClass: 'scale-[1.24]',
    aimScaleNumeric: 1.24,
  },
  neon: {
    aimSclera: neonAimScleraBgUrl,
    aimIris: neonAimIrisLayerUrl,
    aimSocketMask: neonAimSocketMaskUrl,
    hitPortrait: neonPortraitHitUrl,
    apologyPortrait: neonPortraitApologyUrl,
    hitObjectPosition: 'scale-[1.16] object-[50%_22%]',
    apologyObjectPosition: 'scale-[1.18] object-[50%_20%]',
    aimScaleClass: 'scale-[1.14]',
    aimScaleNumeric: 1.14,
  },
};

export function getGeminiOverlayAssets(edition: GeminiEditionId): GeminiOverlayAssetBundle {
  return GEMINI_OVERLAY_ASSETS[edition] ?? GEMINI_OVERLAY_ASSETS.neon;
}

export interface GeminiGifAssetItem {
  key: GeminiSpriteKey;
  title: string;
  subtitle: string;
  gifUrl: string;
  fileName: string;
}

export const GEMINI_GIF_GALLERY: readonly GeminiGifAssetItem[] = [
  {
    key: 'sideA',
    title: 'Side A · 星浮待命',
    subtitle: '正面异色瞳 · 反重力漂浮',
    gifUrl: geminiSideAFloatGif,
    fileName: 'gemini_sideA_float.gif',
  },
  {
    key: 'work',
    title: 'Active · 棱镜施法',
    subtitle: '双手星芒织码态',
    gifUrl: geminiWorkCastGif,
    fileName: 'gemini_work_cast.gif',
  },
  {
    key: 'sideB',
    title: 'Side B · 纠结沉思',
    subtitle: '受阻/慢思 · 反面情绪态',
    gifUrl: geminiSideBPensiveGif,
    fileName: 'gemini_sideB_pensive.gif',
  },
  {
    key: 'blackcat',
    title: 'Desktop · 赛博黑猫',
    subtitle: '桌面常驻 · 异色猫瞳',
    gifUrl: geminiBlackcatIdleGif,
    fileName: 'gemini_blackcat_idle.gif',
  },
];

export const GEMINI_NEON_GALLERY: readonly GeminiGifAssetItem[] = [
  {
    key: 'sideA',
    title: 'Neon A · 霓光星浮',
    subtitle: '铂银发丝 · 电光青/品红异色瞳',
    gifUrl: neonSideAIdlePng,
    fileName: 'gemini_neon_sideA_idle.png',
  },
  {
    key: 'work',
    title: 'Neon Cast · 战法施咒',
    subtitle: '双手霓虹符阵织码态',
    gifUrl: neonWorkCastPng,
    fileName: 'gemini_neon_work_cast.png',
  },
  {
    key: 'sideB',
    title: 'Neon B · 委屈卖萌',
    subtitle: '垂耳泛红 · 点歪/受阻态',
    gifUrl: neonSideBPensivePng,
    fileName: 'gemini_neon_sideB_pensive.png',
  },
  {
    key: 'blackcat',
    title: 'Neon Cat · 星环黑猫',
    subtitle: '黑曜石机能项圈 · 跃迁形态',
    gifUrl: neonBlackcatIdlePng,
    fileName: 'gemini_neon_blackcat_idle.png',
  },
];

export function getGeminiGalleryForEdition(edition: GeminiEditionId): readonly GeminiGifAssetItem[] {
  return edition === 'neon' ? GEMINI_NEON_GALLERY : GEMINI_GIF_GALLERY;
}

export const GEMINI_SHOWCASE_GIF = {
  title: '四态完整循环合集 GIF',
  gifUrl: geminiShowcaseCycleGif,
  fileName: 'gemini_showcase_cycle.gif',
} as const;

export const GEMINI_ATTRIBUTION =
  '二创设定参考：ZipZipPipe 等（THE STAR / THE TWIN / THE CAT）· Neon 特供版为本工作台定制视觉变体';

const spriteCache: Record<GeminiEditionId, Partial<Record<GeminiSpriteKey, HTMLImageElement>>> = {
  classic: {},
  neon: {},
};
let preloadTriggered = false;

export type GeminiOverlayImageKey =
  | 'aimSclera'
  | 'aimIris'
  | 'aimSocketMask'
  | 'hitPortrait'
  | 'apologyPortrait';

const overlayImageCache: Record<
  GeminiEditionId,
  Partial<Record<GeminiOverlayImageKey, HTMLImageElement>>
> = {
  classic: {},
  neon: {},
};
let overlayPreloadTriggered = false;

export function preloadGeminiSprites(): void {
  if (preloadTriggered || typeof window === 'undefined' || typeof Image === 'undefined') {
    return;
  }
  preloadTriggered = true;
  (['classic', 'neon'] as GeminiEditionId[]).forEach((edition) => {
    const urls = GEMINI_EDITION_PNG_URLS[edition];
    (Object.keys(urls) as GeminiSpriteKey[]).forEach((key) => {
      const img = new Image();
      img.decoding = 'async';
      img.src = urls[key];
      spriteCache[edition][key] = img;
    });
  });
}

export function preloadGeminiOverlayImages(): void {
  if (overlayPreloadTriggered || typeof window === 'undefined' || typeof Image === 'undefined') {
    return;
  }
  overlayPreloadTriggered = true;
  (['classic', 'neon'] as GeminiEditionId[]).forEach((edition) => {
    const bundle = GEMINI_OVERLAY_ASSETS[edition];
    const entries: Array<[GeminiOverlayImageKey, string]> = [
      ['aimSclera', bundle.aimSclera],
      ['aimIris', bundle.aimIris],
      ['aimSocketMask', bundle.aimSocketMask],
      ['hitPortrait', bundle.hitPortrait],
      ['apologyPortrait', bundle.apologyPortrait],
    ];
    for (const [key, url] of entries) {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      overlayImageCache[edition][key] = img;
    }
  });
}

export function getGeminiSprite(
  key: GeminiSpriteKey,
  edition: GeminiEditionId = 'classic'
): HTMLImageElement | null {
  if (!preloadTriggered) {
    preloadGeminiSprites();
  }
  const img = spriteCache[edition]?.[key] ?? spriteCache.classic[key];
  if (img && img.complete && img.naturalWidth > 0) {
    return img;
  }
  return null;
}

export function getGeminiOverlayImage(
  key: GeminiOverlayImageKey,
  edition: GeminiEditionId = 'neon'
): HTMLImageElement | null {
  if (!overlayPreloadTriggered) {
    preloadGeminiOverlayImages();
  }
  const img = overlayImageCache[edition]?.[key] ?? overlayImageCache.neon[key];
  if (img && img.complete && img.naturalWidth > 0) {
    return img;
  }
  return null;
}

