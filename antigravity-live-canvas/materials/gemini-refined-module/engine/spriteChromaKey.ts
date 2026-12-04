export const ODM_SPRITE_URLS = {
  hover: '/src/assets/images/odm_muscle_hover_1795434457155.jpg',
  zip: '/src/assets/images/odm_muscle_zip_1795434457223.jpg',
  slash: '/src/assets/images/odm_muscle_slash_1795434456812.jpg',
} as const;

export type OdmPoseKey = keyof typeof ODM_SPRITE_URLS;

export interface KeyedSpriteFrame {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

export type OdmSpriteSet = Partial<Record<OdmPoseKey, KeyedSpriteFrame>>;

/**
 * Pure RGBA pixel chroma-key processor that converts solid neon-green (#00FF00)
 * studio backdrops into true alpha transparency with smooth edge feathering and
 * green-spill suppression, while preserving warm skin, leather, steel, red headband,
 * white slash arcs, and dark ink outlines.
 */
export function keyOutChromaGreen(
  data: Uint8ClampedArray,
  width: number,
  height: number
): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const maxRB = Math.max(r, b);
      const greenExcess = g - maxRB;

      if (g > 115 && greenExcess > 46) {
        // Solid chroma green -> fully transparent
        data[idx + 3] = 0;
      } else if (g > 95 && greenExcess > 22) {
        // Anti-aliased fringe -> smooth alpha ramp + green spill suppression
        const t = (greenExcess - 22) / (46 - 22);
        data[idx + 3] = Math.round(data[idx + 3] * (1 - t));
        data[idx + 1] = Math.min(g, maxRB + 10);
      } else if (greenExcess > 14 && g > 90) {
        // Subtle reflected green bounce on dark ink edge -> despill without losing opacity
        data[idx + 1] = Math.min(g, maxRB + 12);
      }

      if (data[idx + 3] > 28) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (minX > maxX || minY > maxY) {
    return { minX: 0, minY: 0, maxX: width - 1, maxY: height - 1 };
  }
  return { minX, minY, maxX, maxY };
}

const spriteCache = new Map<string, Promise<KeyedSpriteFrame | null>>();

/**
 * Loads an image URL, removes its chroma-green studio backdrop into true alpha
 * transparency, and trims transparent margins into a crisp desktop-pet sprite canvas.
 */
export function loadTransparentSprite(url: string): Promise<KeyedSpriteFrame | null> {
  const cached = spriteCache.get(url);
  if (cached) return cached;

  const promise = new Promise<KeyedSpriteFrame | null>((resolve) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      resolve(null);
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    img.onload = () => {
      try {
        // Downsample to 256px max side for ultra-fast chroma-keying & crisp retina rendering
        const maxSide = 256;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const w = Math.max(32, Math.round((img.naturalWidth || 256) * scale));
        const h = Math.max(32, Math.round((img.naturalHeight || 256) * scale));

        const srcCanvas = document.createElement('canvas');
        srcCanvas.width = w;
        srcCanvas.height = h;
        const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
        if (!srcCtx) {
          resolve(null);
          return;
        }
        srcCtx.drawImage(img, 0, 0, w, h);

        const imgData = srcCtx.getImageData(0, 0, w, h);
        const bounds = keyOutChromaGreen(imgData.data, w, h);
        srcCtx.putImageData(imgData, 0, 0);

        const pad = 4;
        const cx = Math.max(0, bounds.minX - pad);
        const cy = Math.max(0, bounds.minY - pad);
        const cw = Math.min(w - cx, bounds.maxX - bounds.minX + 1 + pad * 2);
        const ch = Math.min(h - cy, bounds.maxY - bounds.minY + 1 + pad * 2);

        const outCanvas = document.createElement('canvas');
        outCanvas.width = Math.max(16, cw);
        outCanvas.height = Math.max(16, ch);
        const outCtx = outCanvas.getContext('2d');
        if (!outCtx) {
          resolve(null);
          return;
        }
        outCtx.drawImage(srcCanvas, cx, cy, cw, ch, 0, 0, cw, ch);

        resolve({
          canvas: outCanvas,
          width: outCanvas.width,
          height: outCanvas.height,
        });
      } catch {
        resolve(null);
      }
    };

    img.onerror = () => resolve(null);
    img.src = url;
  });

  spriteCache.set(url, promise);
  return promise;
}
