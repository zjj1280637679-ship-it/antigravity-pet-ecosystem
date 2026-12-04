/**
 * Offline Chroma-Key (#00FF00), BFS Flood-Fill, 2px Edge Green-Despill,
 * Transparent PNG (384x384), and Smooth Looping Transparent GIF (280x280, 24f) Builder
 * for Levity Gemini Avatar Sprites.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp, { type OverlayOptions } from 'sharp';
import gifenc from 'gifenc';

const { GIFEncoder, quantize, applyPalette } = gifenc as {
  GIFEncoder: () => any;
  quantize: (data: Uint8Array, maxColors: number, opts?: { format?: string }) => number[][];
  applyPalette: (data: Uint8Array, palette: number[][], format?: string) => Uint8Array;
};

interface StateSpec {
  key: 'sideA' | 'work' | 'sideB' | 'blackcat';
  rawPath: string;
  pngName: string;
  gifName: string;
}

const STATE_SPECS: StateSpec[] = [
  {
    key: 'sideA',
    rawPath: 'src/assets/images/gemini_sidea_raw_1795457869785.jpg',
    pngName: 'gemini_sideA_idle.png',
    gifName: 'gemini_sideA_float.gif',
  },
  {
    key: 'work',
    rawPath: 'src/assets/images/gemini_work_raw_1795457940406.jpg',
    pngName: 'gemini_work_cast.png',
    gifName: 'gemini_work_cast.gif',
  },
  {
    key: 'sideB',
    rawPath: 'src/assets/images/gemini_sideb_raw_1795457909079.jpg',
    pngName: 'gemini_sideB_pensive.png',
    gifName: 'gemini_sideB_pensive.gif',
  },
  {
    key: 'blackcat',
    rawPath: 'src/assets/images/gemini_blackcat_raw_1795457862692.jpg',
    pngName: 'gemini_blackcat_idle.png',
    gifName: 'gemini_blackcat_idle.gif',
  },
];

interface RawRGBA {
  data: Uint8Array;
  width: number;
  height: number;
}

async function chromaKeyAndDespill(rawFilePath: string, maxWorkSide = 768): Promise<RawRGBA> {
  const meta = await sharp(rawFilePath).metadata();
  const origW = meta.width ?? 1024;
  const origH = meta.height ?? 1024;
  let pipeline = sharp(rawFilePath).ensureAlpha();
  if (Math.max(origW, origH) > maxWorkSide) {
    const scale = maxWorkSide / Math.max(origW, origH);
    const nw = Math.max(64, Math.round(origW * scale));
    const nh = Math.max(64, Math.round(origH * scale));
    pipeline = pipeline.resize(nw, nh, { kernel: sharp.kernel.lanczos3 });
  }
  const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const buf = new Uint8Array(data);
  const total = w * h;
  const bgMask = new Uint8Array(total); // 1 = transparent background

  const isFloodGreen = (idx: number): boolean => {
    const off = idx * 4;
    const r = buf[off];
    const g = buf[off + 1];
    const b = buf[off + 2];
    const maxRB = r > b ? r : b;
    return g > 88 && g - maxRB > 26;
  };

  // 1. Border-connected BFS flood fill (protects interior cyan/gold details)
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const enqueue = (idx: number) => {
    if (!bgMask[idx] && isFloodGreen(idx)) {
      bgMask[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    enqueue(x);
    enqueue((h - 1) * w + x);
  }
  for (let y = 1; y < h - 1; y++) {
    enqueue(y * w);
    enqueue(y * w + (w - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx / w) | 0;
    if (x > 0) enqueue(idx - 1);
    if (x + 1 < w) enqueue(idx + 1);
    if (y > 0) enqueue(idx - w);
    if (y + 1 < h) enqueue(idx + w);
  }

  // 2. Enclosed strong neon-green holes (e.g. gaps between hair curls / arms / legs)
  for (let idx = 0; idx < total; idx++) {
    if (bgMask[idx]) continue;
    const off = idx * 4;
    const r = buf[off];
    const g = buf[off + 1];
    const b = buf[off + 2];
    const maxRB = r > b ? r : b;
    if (g > 125 && g - maxRB > 56) {
      bgMask[idx] = 1;
    }
  }

  // Expand enclosed holes slightly with BFS using slightly gentler threshold if connected to hole
  head = 0;
  tail = 0;
  for (let idx = 0; idx < total; idx++) {
    if (bgMask[idx]) queue[tail++] = idx;
  }
  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx / w) | 0;
    if (x > 0) enqueue(idx - 1);
    if (x + 1 < w) enqueue(idx + 1);
    if (y > 0) enqueue(idx - w);
    if (y + 1 < h) enqueue(idx + w);
  }

  // 3. Build 2-pixel distance rings from transparent background for edge feather & green-despill
  const ring1 = new Uint8Array(total);
  const ring2 = new Uint8Array(total);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      if (bgMask[idx]) {
        buf[idx * 4 + 3] = 0;
        continue;
      }
      let nearBg = false;
      for (let dy = -1; dy <= 1 && !nearBg; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        const nrow = ny * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx >= 0 && nx < w && bgMask[nrow + nx]) {
            nearBg = true;
            break;
          }
        }
      }
      if (nearBg) ring1[idx] = 1;
    }
  }

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      if (bgMask[idx] || ring1[idx]) continue;
      if (
        (x > 0 && ring1[idx - 1]) ||
        (x + 1 < w && ring1[idx + 1]) ||
        (y > 0 && ring1[idx - w]) ||
        (y + 1 < h && ring1[idx + w])
      ) {
        ring2[idx] = 1;
      }
    }
  }

  // 4. Feather anti-aliased edge & suppress green spill on fringe pixels
  for (let idx = 0; idx < total; idx++) {
    if (bgMask[idx]) continue;
    const off = idx * 4;
    const r = buf[off];
    const g = buf[off + 1];
    const b = buf[off + 2];
    const maxRB = r > b ? r : b;
    const excess = g - maxRB;

    if (ring1[idx]) {
      if (excess > 6) {
        const alphaFactor = Math.max(0, Math.min(1, 1 - (excess - 6) / 24));
        buf[off + 3] = Math.round(buf[off + 3] * alphaFactor);
      }
      if (g > maxRB + 2) {
        buf[off + 1] = Math.min(255, maxRB + 2);
      }
    } else if (ring2[idx]) {
      if (g > maxRB + 8) {
        buf[off + 1] = Math.min(255, maxRB + 8);
      }
    }
  }

  return { data: buf, width: w, height: h };
}

async function frameToSquarePng(rgba: RawRGBA, targetSize = 384, marginRatio = 0.08): Promise<RawRGBA> {
  const { data, width: w, height: h } = rgba;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (data[(row + x) * 4 + 3] >= 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    const { data: out, info } = await sharp(Buffer.from(data), {
      raw: { width: w, height: h, channels: 4 },
    })
      .resize(targetSize, targetSize, { kernel: sharp.kernel.lanczos3 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { data: new Uint8Array(out), width: info.width, height: info.height };
  }

  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const inner = Math.max(32, Math.round(targetSize * (1 - marginRatio * 2)));
  const scale = Math.min(inner / cw, inner / ch);
  const nw = Math.max(16, Math.round(cw * scale));
  const nh = Math.max(16, Math.round(ch * scale));

  const croppedResized = await sharp(Buffer.from(data), {
    raw: { width: w, height: h, channels: 4 },
  })
    .extract({ left: minX, top: minY, width: cw, height: ch })
    .resize(nw, nh, { kernel: sharp.kernel.lanczos3 })
    .png()
    .toBuffer();

  const ox = Math.floor((targetSize - nw) / 2);
  const oy = Math.floor((targetSize - nh) / 2);

  const { data: squareBuf } = await sharp({
    create: {
      width: targetSize,
      height: targetSize,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: croppedResized, left: ox, top: oy }])
    .raw()
    .toBuffer({ resolveWithObject: true });

  return { data: new Uint8Array(squareBuf), width: targetSize, height: targetSize };
}

/**
 * Software bilinear sampler for clean sub-pixel scale + rotation + translation into transparent RGBA canvas.
 */
function transformSpriteFrame(
  src: RawRGBA,
  outSize: number,
  dx: number,
  dy: number,
  rotDeg: number,
  sx: number,
  sy: number,
  baseFitRatio = 0.84,
): Uint8Array {
  const out = new Uint8Array(outSize * outSize * 4);
  const sw = src.width;
  const sh = src.height;
  const sd = src.data;

  const baseScale = (outSize * baseFitRatio) / sw;
  const totalSx = baseScale * sx;
  const totalSy = baseScale * sy;
  const rad = (-rotDeg * Math.PI) / 180; // match PIL positive-CCW rotation
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);

  const ocx = outSize * 0.5 + dx;
  const ocy = outSize * 0.5 + dy;
  const scx = sw * 0.5;
  const scy = sh * 0.5;

  for (let y = 0; y < outSize; y++) {
    const py = y + 0.5 - ocy;
    for (let x = 0; x < outSize; x++) {
      const px = x + 0.5 - ocx;
      // Inverse rotate then inverse scale
      const rx = px * cosR + py * sinR;
      const ry = -px * sinR + py * cosR;
      const u = rx / totalSx + scx - 0.5;
      const v = ry / totalSy + scy - 0.5;

      if (u < 0 || v < 0 || u >= sw - 1 || v >= sh - 1) continue;

      const x0 = u | 0;
      const y0 = v | 0;
      const fx = u - x0;
      const fy = v - y0;
      const fx1 = 1 - fx;
      const fy1 = 1 - fy;

      const i00 = (y0 * sw + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + sw * 4;
      const i11 = i01 + 4;

      const w00 = fx1 * fy1;
      const w10 = fx * fy1;
      const w01 = fx1 * fy;
      const w11 = fx * fy;

      const a00 = sd[i00 + 3];
      const a10 = sd[i10 + 3];
      const a01 = sd[i01 + 3];
      const a11 = sd[i11 + 3];

      const a = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
      if (a < 1) continue;

      // Premultiplied interpolation prevents dark/green edge fringes
      const wa00 = w00 * a00;
      const wa10 = w10 * a10;
      const wa01 = w01 * a01;
      const wa11 = w11 * a11;
      const invA = 1 / (wa00 + wa10 + wa01 + wa11);

      const r = (sd[i00] * wa00 + sd[i10] * wa10 + sd[i01] * wa01 + sd[i11] * wa11) * invA;
      const g = (sd[i00 + 1] * wa00 + sd[i10 + 1] * wa10 + sd[i01 + 1] * wa01 + sd[i11 + 1] * wa11) * invA;
      const b = (sd[i00 + 2] * wa00 + sd[i10 + 2] * wa10 + sd[i01 + 2] * wa01 + sd[i11 + 2] * wa11) * invA;

      const o = (y * outSize + x) * 4;
      out[o] = Math.min(255, Math.max(0, Math.round(r)));
      out[o + 1] = Math.min(255, Math.max(0, Math.round(g)));
      out[o + 2] = Math.min(255, Math.max(0, Math.round(b)));
      out[o + 3] = Math.min(255, Math.max(0, Math.round(a)));
    }
  }

  return out;
}

function renderAnimatedStateFrames(
  sprite: RawRGBA,
  stateKey: StateSpec['key'],
  gifSize = 280,
  numFrames = 24,
): Uint8Array[] {
  const frames: Uint8Array[] = [];
  const TAU = Math.PI * 2;

  for (let i = 0; i < numFrames; i++) {
    const t = i / numFrames;
    const phase = t * TAU;

    let dx = 0;
    let dy = 0;
    let rot = 0;
    let sx = 1;
    let sy = 1;

    if (stateKey === 'sideA') {
      dy = -7.5 * Math.sin(phase);
      rot = 2.4 * Math.sin(phase);
      const breath = 1.0 + 0.018 * Math.cos(phase);
      sx = breath;
      sy = breath;
    } else if (stateKey === 'work') {
      dy = -5.5 * Math.abs(Math.sin(phase)) - 2.0 * Math.sin(phase);
      rot = -3.2 + 2.4 * Math.sin(phase);
      const pulse = 1.0 + 0.022 * Math.sin(phase * 2.0);
      sx = pulse;
      sy = pulse;
    } else if (stateKey === 'sideB') {
      dy = 4.0 * Math.sin(phase);
      rot = -1.6 + 1.2 * Math.cos(phase);
      const tremorEnv = Math.max(0, Math.sin(phase));
      dx = 1.4 * Math.sin(phase * 8.0) * tremorEnv;
      sx = 0.985;
      sy = 0.985;
    } else {
      // blackcat
      const breath = Math.sin(phase);
      sx = 1.0 + 0.022 * breath;
      sy = 1.0 - 0.020 * breath;
      rot = 1.4 * Math.sin(phase);
      dy = 2.0 * breath;
    }

    frames.push(transformSpriteFrame(sprite, gifSize, dx, dy, rot, sx, sy));
  }

  return frames;
}

function saveTransparentGif(
  rgbaFrames: Uint8Array[],
  size: number,
  outPath: string,
  delayMs = 50,
  alphaCutoff = 112,
): void {
  const gif = GIFEncoder();
  const totalPixels = size * size;

  for (let f = 0; f < rgbaFrames.length; f++) {
    const rgba = rgbaFrames[f];
    // Collect only opaque pixels for palette quantization so transparent matte doesn't waste slots
    let opaqueCount = 0;
    for (let i = 0; i < totalPixels; i++) {
      if (rgba[i * 4 + 3] >= alphaCutoff) opaqueCount++;
    }

    const opaqueSample = new Uint8Array(Math.max(1, opaqueCount) * 4);
    let ptr = 0;
    for (let i = 0; i < totalPixels; i++) {
      const off = i * 4;
      if (rgba[off + 3] >= alphaCutoff) {
        opaqueSample[ptr++] = rgba[off];
        opaqueSample[ptr++] = rgba[off + 1];
        opaqueSample[ptr++] = rgba[off + 2];
        opaqueSample[ptr++] = 255;
      }
    }

    const rawPalette = quantize(opaqueSample, 255, { format: 'rgb565' });
    const palette: number[][] = [];
    for (let c = 0; c < 255; c++) {
      const entry = rawPalette[c] ?? [18, 22, 36];
      palette.push([entry[0], entry[1], entry[2]]);
    }
    palette.push([18, 22, 36]); // Index 255 reserved for transparency

    const indices = applyPalette(rgba, palette, 'rgb565');
    for (let i = 0; i < totalPixels; i++) {
      if (rgba[i * 4 + 3] < alphaCutoff) {
        indices[i] = 255;
      } else if (indices[i] === 255) {
        indices[i] = 254;
      }
    }

    gif.writeFrame(indices, size, size, {
      palette,
      delay: delayMs,
      transparent: true,
      transparentIndex: 255,
      dispose: 2,
      repeat: 0,
    });
  }

  gif.finish();
  fs.writeFileSync(outPath, Buffer.from(gif.bytes()));
}

async function buildAlphaCheckSheet(pngs: Record<string, Buffer>, outPath: string): Promise<void> {
  const keys = ['sideA', 'work', 'sideB', 'blackcat'];
  const tile = 240;
  const width = tile * keys.length;
  const height = tile * 2;
  const bg = new Uint8Array(width * height * 4);

  for (let y = 0; y < height; y++) {
    const isLightRow = y >= tile;
    for (let x = 0; x < width; x++) {
      const even = (((x / 16) | 0) + ((y / 16) | 0)) % 2 === 0;
      const off = (y * width + x) * 4;
      if (!isLightRow) {
        bg[off] = even ? 14 : 22;
        bg[off + 1] = even ? 19 : 29;
        bg[off + 2] = even ? 30 : 45;
      } else {
        bg[off] = even ? 226 : 248;
        bg[off + 1] = even ? 232 : 250;
        bg[off + 2] = even ? 240 : 252;
      }
      bg[off + 3] = 255;
    }
  }

  const composites: OverlayOptions[] = [];
  for (let col = 0; col < keys.length; col++) {
    const resized = await sharp(pngs[keys[col]])
      .resize(tile - 24, tile - 24, { kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer();
    composites.push({ input: resized, left: col * tile + 12, top: 12 });
    composites.push({ input: resized, left: col * tile + 12, top: tile + 12 });
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await sharp(Buffer.from(bg), { raw: { width, height, channels: 4 } })
    .composite(composites)
    .png()
    .toFile(outPath);
}

async function main() {
  const outDir = 'src/assets/gemini';
  fs.mkdirSync(outDir, { recursive: true });

  const pngBuffers: Record<string, Buffer> = {};
  const showcaseFrames: Uint8Array[] = [];

  for (const spec of STATE_SPECS) {
    console.log(`[gemini-pipeline] Processing ${spec.key} from ${spec.rawPath}...`);
    const keyed = await chromaKeyAndDespill(spec.rawPath, 768);
    const square = await frameToSquarePng(keyed, 384, 0.08);

    const pngBuf = await sharp(Buffer.from(square.data), {
      raw: { width: square.width, height: square.height, channels: 4 },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();

    const pngOut = path.join(outDir, spec.pngName);
    fs.writeFileSync(pngOut, pngBuf);
    pngBuffers[spec.key] = pngBuf;

    const gifFrames = renderAnimatedStateFrames(square, spec.key, 280, 24);
    const gifOut = path.join(outDir, spec.gifName);
    saveTransparentGif(gifFrames, 280, gifOut, 50);

    for (let i = 0; i < gifFrames.length; i += 2) {
      showcaseFrames.push(gifFrames[i]);
    }

    const pngKb = (pngBuf.length / 1024).toFixed(1);
    const gifKb = (fs.statSync(gifOut).size / 1024).toFixed(1);
    console.log(`  -> ${pngOut} (${pngKb} KB), ${gifOut} (${gifKb} KB)`);
  }

  const showcaseOut = path.join(outDir, 'gemini_showcase_cycle.gif');
  saveTransparentGif(showcaseFrames, 280, showcaseOut, 70);
  console.log(`  -> ${showcaseOut} (${(fs.statSync(showcaseOut).size / 1024).toFixed(1)} KB)`);

  await buildAlphaCheckSheet(pngBuffers, '.playwright-cli/gemini-alpha-check.png');
  console.log('[gemini-pipeline] Alpha check sheet written to .playwright-cli/gemini-alpha-check.png');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
