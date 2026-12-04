#!/usr/bin/env python3
"""Chroma-key (#00FF00), edge green-despill, transparent PNG exporter,
and smooth looping transparent GIF builder for Levity Gemini sprites.

Pure Pillow + Python standard library (zero numpy dependency).
"""

from __future__ import annotations

import argparse
from collections import deque
import math
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageDraw

STATE_SPECS = [
    ("sideA", "gemini_sideA_raw.png", "gemini_sideA_idle.png", "gemini_sideA_float.gif"),
    ("work", "gemini_work_raw.png", "gemini_work_cast.png", "gemini_work_cast.gif"),
    ("sideB", "gemini_sideB_raw.png", "gemini_sideB_pensive.png", "gemini_sideB_pensive.gif"),
    ("blackcat", "gemini_blackcat_raw.png", "gemini_blackcat_idle.png", "gemini_blackcat_idle.gif"),
]


def _resolve_raw_file(input_dir: Path, filename: str) -> Optional[Path]:
    stem = Path(filename).stem
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        cand = input_dir / f"{stem}{ext}"
        if cand.exists():
            return cand
    direct = input_dir / filename
    return direct if direct.exists() else None


def chroma_key_and_despill(im: Image.Image, max_work_side: int = 768) -> Image.Image:
    """Convert exterior #00FF00 green-screen backdrop to clean alpha transparency
    using border-connected BFS flood-fill (protecting interior cyan/gold details)
    plus 2-pixel anti-aliased edge ramp and green-channel despill.
    """
    rgba = im.convert("RGBA")
    w, h = rgba.size
    if max(w, h) > max_work_side:
        scale = max_work_side / float(max(w, h))
        w = max(64, round(w * scale))
        h = max(64, round(h * scale))
        rgba = rgba.resize((w, h), Image.Resampling.LANCZOS)

    buf = bytearray(rgba.tobytes())
    total = w * h
    bg_mask = bytearray(total)  # 1 = transparent background

    def is_flood_green(idx: int) -> bool:
        off = idx * 4
        r = buf[off]
        g = buf[off + 1]
        b = buf[off + 2]
        max_rb = r if r > b else b
        return g > 88 and (g - max_rb) > 26

    # 1. Border-connected BFS flood fill
    q: deque[int] = deque()
    for x in range(w):
        for y in (0, h - 1):
            idx = y * w + x
            if not bg_mask[idx] and is_flood_green(idx):
                bg_mask[idx] = 1
                q.append(idx)
    for y in range(1, h - 1):
        for x in (0, w - 1):
            idx = y * w + x
            if not bg_mask[idx] and is_flood_green(idx):
                bg_mask[idx] = 1
                q.append(idx)

    while q:
        idx = q.popleft()
        x = idx % w
        y = idx // w
        if x > 0:
            n = idx - 1
            if not bg_mask[n] and is_flood_green(n):
                bg_mask[n] = 1
                q.append(n)
        if x + 1 < w:
            n = idx + 1
            if not bg_mask[n] and is_flood_green(n):
                bg_mask[n] = 1
                q.append(n)
        if y > 0:
            n = idx - w
            if not bg_mask[n] and is_flood_green(n):
                bg_mask[n] = 1
                q.append(n)
        if y + 1 < h:
            n = idx + w
            if not bg_mask[n] and is_flood_green(n):
                bg_mask[n] = 1
                q.append(n)

    # 2. Catch enclosed strong neon-green holes (e.g. gaps between hair curls / arms)
    for idx in range(total):
        if bg_mask[idx]:
            continue
        off = idx * 4
        r = buf[off]
        g = buf[off + 1]
        b = buf[off + 2]
        max_rb = r if r > b else b
        if g > 130 and (g - max_rb) > 64:
            bg_mask[idx] = 1

    # 3. Build 2-pixel distance rings from transparent background for edge feather & despill
    ring1 = bytearray(total)
    ring2 = bytearray(total)

    for y in range(h):
        row = y * w
        for x in range(w):
            idx = row + x
            if bg_mask[idx]:
                buf[idx * 4 + 3] = 0
                continue
            near_bg = False
            for dy in (-1, 0, 1):
                ny = y + dy
                if ny < 0 or ny >= h:
                    continue
                nrow = ny * w
                for dx in (-1, 0, 1):
                    if dx == 0 and dy == 0:
                        continue
                    nx = x + dx
                    if 0 <= nx < w and bg_mask[nrow + nx]:
                        near_bg = True
                        break
                if near_bg:
                    break
            if near_bg:
                ring1[idx] = 1

    for y in range(h):
        row = y * w
        for x in range(w):
            idx = row + x
            if bg_mask[idx] or ring1[idx]:
                continue
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                nx = x + dx
                ny = y + dy
                if 0 <= nx < w and 0 <= ny < h and ring1[ny * w + nx]:
                    ring2[idx] = 1
                    break

    # 4. Feather anti-aliased edge & suppress green spill on fringe pixels
    for idx in range(total):
        if bg_mask[idx]:
            continue
        off = idx * 4
        r = buf[off]
        g = buf[off + 1]
        b = buf[off + 2]
        max_rb = r if r > b else b
        excess = g - max_rb

        if ring1[idx]:
            if excess > 8:
                alpha_factor = max(0.0, min(1.0, 1.0 - (excess - 8) / 26.0))
                buf[off + 3] = round(buf[off + 3] * alpha_factor)
            if g > max_rb + 4:
                buf[off + 1] = min(255, max_rb + 4)
        elif ring2[idx]:
            if g > max_rb + 10:
                buf[off + 1] = min(255, max_rb + 10)

    return Image.frombytes("RGBA", (w, h), bytes(buf))


def frame_to_square_png(rgba: Image.Image, target_size: int = 384, margin_ratio: float = 0.08) -> Image.Image:
    """Tightly trim alpha bounding box and composite centered into a square transparent canvas."""
    w, h = rgba.size
    alpha_band = rgba.getchannel("A")
    # Threshold out negligible stray alpha (< 24) before computing bbox
    clean_alpha = alpha_band.point(lambda a: 255 if a >= 24 else 0)
    bbox = clean_alpha.getbbox()
    if bbox is None:
        return rgba.resize((target_size, target_size), Image.Resampling.LANCZOS)

    cropped = rgba.crop(bbox)
    cw, ch = cropped.size
    inner = max(32, round(target_size * (1.0 - margin_ratio * 2)))
    scale = min(inner / float(cw), inner / float(ch))
    nw = max(16, round(cw * scale))
    nh = max(16, round(ch * scale))
    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)

    out = Image.new("RGBA", (target_size, target_size), (0, 0, 0, 0))
    ox = (target_size - nw) // 2
    oy = (target_size - nh) // 2
    out.alpha_composite(resized, (ox, oy))
    return out


def rgba_to_gif_frame(rgba: Image.Image, alpha_cutoff: int = 112) -> Image.Image:
    """Quantize RGBA to crisp 255-color palette + index 255 transparency with zero dither halo."""
    w, h = rgba.size
    src = rgba.convert("RGBA")
    raw = bytearray(src.tobytes())

    # Preserve clean foreground RGB while building hard 1-bit transparency mask
    opaque_mask = bytearray(w * h)
    for idx in range(w * h):
        off = idx * 4
        if raw[off + 3] >= alpha_cutoff:
            opaque_mask[idx] = 1
        else:
            raw[off] = 18
            raw[off + 1] = 22
            raw[off + 2] = 36
        raw[off + 3] = 255

    rgb_img = Image.frombytes("RGB", (w, h), bytes(raw))
    quantized = rgb_img.quantize(colors=255, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)

    pal = quantized.getpalette() or [0] * 768
    if len(pal) < 768:
        pal = pal + [0] * (768 - len(pal))
    pal[255 * 3] = 18
    pal[255 * 3 + 1] = 22
    pal[255 * 3 + 2] = 36

    indices = bytearray(quantized.tobytes())
    for idx in range(w * h):
        if not opaque_mask[idx]:
            indices[idx] = 255

    out = Image.frombytes("P", (w, h), bytes(indices))
    out.putpalette(pal)
    out.info["transparency"] = 255
    return out


def render_animated_state_frames(
    sprite_rgba: Image.Image,
    state_key: str,
    gif_size: int = 280,
    num_frames: int = 24,
) -> List[Image.Image]:
    """Generate mathematically animated transparent RGBA frames for one state."""
    base_fit = round(gif_size * 0.84)
    base_sprite = sprite_rgba.resize((base_fit, base_fit), Image.Resampling.LANCZOS)
    frames: List[Image.Image] = []

    for i in range(num_frames):
        t = i / float(num_frames)
        phase = t * math.tau

        dx = 0.0
        dy = 0.0
        rot = 0.0
        sx = 1.0
        sy = 1.0

        if state_key == "sideA":
            dy = -7.5 * math.sin(phase)
            rot = 2.4 * math.sin(phase)
            breath = 1.0 + 0.018 * math.cos(phase)
            sx, sy = breath, breath
        elif state_key == "work":
            dy = -5.5 * abs(math.sin(phase)) - 2.0 * math.sin(phase)
            rot = -3.2 + 2.4 * math.sin(phase)
            pulse = 1.0 + 0.022 * math.sin(phase * 2.0)
            sx, sy = pulse, pulse
        elif state_key == "sideB":
            dy = 4.0 * math.sin(phase)
            rot = -1.6 + 1.2 * math.cos(phase)
            tremor_env = max(0.0, math.sin(phase))
            dx = 1.4 * math.sin(phase * 8.0) * tremor_env
            sx, sy = 0.985, 0.985
        else:  # blackcat
            breath = math.sin(phase)
            sx = 1.0 + 0.022 * breath
            sy = 1.0 - 0.020 * breath
            rot = 1.4 * math.sin(phase)
            dy = 2.0 * breath  # Anchor paws softly near bottom

        nw = max(16, round(base_fit * sx))
        nh = max(16, round(base_fit * sy))
        scaled = base_sprite.resize((nw, nh), Image.Resampling.BICUBIC)
        rotated = scaled.rotate(rot, resample=Image.Resampling.BICUBIC, expand=True)

        canvas = Image.new("RGBA", (gif_size, gif_size), (0, 0, 0, 0))
        px = round((gif_size - rotated.width) * 0.5 + dx)
        py = round((gif_size - rotated.height) * 0.5 + dy)
        canvas.alpha_composite(rotated, (px, py))
        frames.append(canvas)

    return frames


def save_transparent_gif(rgba_frames: List[Image.Image], out_path: Path, duration_ms: int = 50) -> None:
    pal_frames = [rgba_to_gif_frame(f) for f in rgba_frames]
    pal_frames[0].save(
        out_path,
        format="GIF",
        save_all=True,
        append_images=pal_frames[1:],
        duration=duration_ms,
        loop=0,
        disposal=2,
        transparency=255,
    )


def build_alpha_check_sheet(pngs: Dict[str, Image.Image], out_path: Path) -> None:
    keys = [k for k in ("sideA", "work", "sideB", "blackcat") if k in pngs]
    if not keys:
        return
    tile = 240
    sheet = Image.new("RGBA", (tile * len(keys), tile * 2), (11, 15, 23, 255))
    draw = ImageDraw.Draw(sheet)

    for col, key in enumerate(keys):
        x0 = col * tile
        # Top row: dark checkerboard
        for row_bg, y0, c1, c2 in (
            (0, 0, (14, 19, 30, 255), (22, 29, 45, 255)),
            (1, tile, (226, 232, 240, 255), (248, 250, 252, 255)),
        ):
            for cy in range(y0, y0 + tile, 16):
                for cx in range(x0, x0 + tile, 16):
                    color = c1 if ((cx // 16 + cy // 16) % 2 == 0) else c2
                    draw.rectangle([cx, cy, cx + 15, cy + 15], fill=color)

            sprite = pngs[key].resize((tile - 24, tile - 24), Image.Resampling.LANCZOS)
            sheet.alpha_composite(sprite, (x0 + 12, y0 + 12))

    sheet.save(out_path, format="PNG")


def run_pipeline(
    input_dir: Path,
    output_dir: Path,
    png_size: int = 384,
    gif_size: int = 280,
    check_sheet: Optional[Path] = None,
) -> Tuple[List[Path], List[Path]]:
    output_dir.mkdir(parents=True, exist_ok=True)
    processed_pngs: Dict[str, Image.Image] = {}
    saved_pngs: List[Path] = []
    saved_gifs: List[Path] = []
    showcase_frames: List[Image.Image] = []

    for key, raw_name, png_name, gif_name in STATE_SPECS:
        raw_path = _resolve_raw_file(input_dir, raw_name)
        if raw_path is None:
            raise FileNotFoundError(f"Missing raw green-screen sprite for '{key}': {input_dir / raw_name}")

        raw_img = Image.open(raw_path)
        keyed = chroma_key_and_despill(raw_img)
        square_png = frame_to_square_png(keyed, target_size=png_size)

        png_out = output_dir / png_name
        square_png.save(png_out, format="PNG", optimize=True)
        processed_pngs[key] = square_png
        saved_pngs.append(png_out)

        gif_frames = render_animated_state_frames(square_png, key, gif_size=gif_size, num_frames=24)
        gif_out = output_dir / gif_name
        save_transparent_gif(gif_frames, gif_out, duration_ms=50)
        saved_gifs.append(gif_out)

        # Pick 12 frames (every 2nd frame) per state for the unified 4-state showcase cycle
        showcase_frames.extend(gif_frames[::2])

    if showcase_frames:
        showcase_out = output_dir / "gemini_showcase_cycle.gif"
        save_transparent_gif(showcase_frames, showcase_out, duration_ms=70)
        saved_gifs.append(showcase_out)

    if check_sheet is not None:
        check_sheet.parent.mkdir(parents=True, exist_ok=True)
        build_alpha_check_sheet(processed_pngs, check_sheet)

    return saved_pngs, saved_gifs


def main() -> int:
    parser = argparse.ArgumentParser(description="Build transparent PNG & animated GIF assets for Levity Gemini avatar.")
    parser.add_argument("--input", required=True, help="Directory containing gemini_*_raw.png green-screen sources")
    parser.add_argument("--output", default="src/assets/gemini", help="Output directory for transparent PNGs & GIFs")
    parser.add_argument("--png-size", type=int, default=384, help="Output transparent PNG dimension (square)")
    parser.add_argument("--gif-size", type=int, default=280, help="Output transparent animated GIF dimension (square)")
    parser.add_argument("--check-sheet", default=None, help="Optional PNG path to save dark/light alpha verification sheet")
    args = parser.parse_args()

    saved_pngs, saved_gifs = run_pipeline(
        Path(args.input),
        Path(args.output),
        png_size=args.png_size,
        gif_size=args.gif_size,
        check_sheet=Path(args.check_sheet) if args.check_sheet else None,
    )
    print("Generated transparent PNGs:", [str(p) for p in saved_pngs])
    print("Generated transparent GIFs:", [str(g) for g in saved_gifs])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
