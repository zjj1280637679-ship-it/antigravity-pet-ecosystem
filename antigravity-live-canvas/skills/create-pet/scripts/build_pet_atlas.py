#!/usr/bin/env python3
"""Compose, clean, inspect, and validate a Codex-compatible companion sprite atlas.

Supports:
  - v2 extended atlas: 1536x2288 (8 cols x 11 rows, 192x208 cells: 9 states + 16 look directions)
  - v1 standard atlas: 1536x1872 (8 cols x 9 rows, 192x208 cells: 9 states)
"""

from __future__ import annotations

import argparse
import json
import math
import re
import statistics
import sys
from pathlib import Path

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

try:
    from PIL import Image, ImageDraw
except ImportError as exc:
    raise SystemExit("Pillow is required. Install with: python -m pip install pillow") from exc

COLUMNS = 8
STANDARD_ROWS = 9
EXTENDED_ROWS = 11
CELL_WIDTH = 192
CELL_HEIGHT = 208
ATLAS_WIDTH = COLUMNS * CELL_WIDTH
STANDARD_ATLAS_HEIGHT = STANDARD_ROWS * CELL_HEIGHT
EXTENDED_ATLAS_HEIGHT = EXTENDED_ROWS * CELL_HEIGHT

ROW_SPECS = [
    ("idle", 0, 6),
    ("running-right", 1, 8),
    ("running-left", 2, 8),
    ("waving", 3, 4),
    ("jumping", 4, 5),
    ("failed", 5, 8),
    ("waiting", 6, 6),
    ("running", 7, 6),
    ("review", 8, 6),
]

LOOK_LABELS = [
    "000", "022.5", "045", "067.5", "090", "112.5", "135", "157.5",
    "180", "202.5", "225", "247.5", "270", "292.5", "315", "337.5",
]

IMAGE_SUFFIXES = {".png", ".webp", ".jpg", ".jpeg"}


def parse_hex_color(value: str) -> tuple[int, int, int]:
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", value.strip()):
        raise SystemExit(f"Invalid hex chroma key: {value!r} (expected #RRGGBB)")
    s = value.strip()
    return int(s[1:3], 16), int(s[3:5], 16), int(s[5:7], 16)


def remove_chroma_and_despill(
    image: Image.Image,
    key: tuple[int, int, int],
    threshold: float,
    despill: bool,
) -> Image.Image:
    rgba = image.convert("RGBA")
    px = rgba.load()
    kr, kg, kb = key
    soft = max(12.0, threshold * 0.45)
    for y in range(rgba.height):
        for x in range(rgba.width):
            r, g, b, a = px[x, y]
            if a == 0:
                px[x, y] = (0, 0, 0, 0)
                continue
            dist = math.sqrt((r - kr) ** 2 + (g - kg) ** 2 + (b - kb) ** 2)
            if dist <= threshold:
                px[x, y] = (0, 0, 0, 0)
            elif dist < threshold + soft:
                ratio = (dist - threshold) / soft
                new_a = max(0, min(255, int(round(a * ratio))))
                nr, ng, nb = r, g, b
                if despill:
                    if kg > kr and kg > kb:
                        ng = min(ng, max(nr, nb))
                    elif kr > kg and kb > kg:
                        cap = max(ng, min(nr, nb))
                        nr = min(nr, cap + 32)
                        nb = min(nb, cap + 32)
                px[x, y] = (nr, ng, nb, new_a) if new_a > 0 else (0, 0, 0, 0)
    return rgba


def clear_transparent_rgb(image: Image.Image) -> Image.Image:
    rgba = image.convert("RGBA")
    data = bytearray(rgba.tobytes())
    for i in range(0, len(data), 4):
        if data[i + 3] == 0:
            data[i] = 0
            data[i + 1] = 0
            data[i + 2] = 0
    return Image.frombytes("RGBA", rgba.size, bytes(data))


def fit_to_cell(image: Image.Image, baseline_y: int = CELL_HEIGHT - 12) -> Image.Image:
    rgba = image.convert("RGBA")
    bbox = rgba.getchannel("A").point(lambda v: 255 if v > 12 else 0).getbbox()
    cell = Image.new("RGBA", (CELL_WIDTH, CELL_HEIGHT), (0, 0, 0, 0))
    if bbox is None:
        return cell
    sprite = rgba.crop(bbox)
    max_w = CELL_WIDTH - 14
    max_h = CELL_HEIGHT - 16
    scale = min(max_w / sprite.width, max_h / sprite.height, 1.0)
    if scale < 1.0:
        sprite = sprite.resize(
            (max(1, round(sprite.width * scale)), max(1, round(sprite.height * scale))),
            Image.Resampling.LANCZOS,
        )
    left = (CELL_WIDTH - sprite.width) // 2
    top = max(6, min(CELL_HEIGHT - sprite.height - 6, baseline_y - sprite.height))
    cell.alpha_composite(sprite, (left, top))
    return cell


def list_images(folder: Path) -> list[Path]:
    return sorted(p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES)


def find_row_frames(root: Path, state: str, row_index: int) -> list[Path]:
    for cand in (root / state, root / f"row-{row_index}", root / f"row{row_index}", root / f"{row_index}-{state}"):
        if cand.is_dir():
            files = list_images(cand)
            if files:
                return files
    matched: list[Path] = []
    for pat in (f"{state}_*", f"{state}-*", f"row{row_index}_*", f"row-{row_index}-*"):
        matched.extend(p for p in root.glob(pat) if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES)
    return sorted(set(matched))


def find_look_frames(root: Path) -> list[Path]:
    for cand in (root / "look", root / "directions", root / "gaze"):
        if cand.is_dir():
            files = list_images(cand)
            if len(files) >= 16:
                return files[:16]
    matched = sorted(
        p for p in root.glob("look*") if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES
    )
    return matched[:16] if len(matched) >= 16 else []


def compose_from_frames(
    root: Path,
    chroma_key: tuple[int, int, int] | None,
    threshold: float,
    despill: bool,
    derive_left: bool,
) -> Image.Image:
    look_files = find_look_frames(root)
    total_rows = EXTENDED_ROWS if len(look_files) == 16 else STANDARD_ROWS
    atlas = Image.new("RGBA", (ATLAS_WIDTH, total_rows * CELL_HEIGHT), (0, 0, 0, 0))

    def prep(img: Image.Image) -> Image.Image:
        out = img.convert("RGBA")
        if chroma_key is not None:
            out = remove_chroma_and_despill(out, chroma_key, threshold, despill)
        return fit_to_cell(out)

    right_cache: list[Image.Image] = []
    for state, row, count in ROW_SPECS:
        files = find_row_frames(root, state, row)
        if state == "running-left" and len(files) < count and derive_left and len(right_cache) == count:
            for col, frame in enumerate(right_cache):
                atlas.alpha_composite(frame.transpose(Image.Transpose.FLIP_LEFT_RIGHT), (col * CELL_WIDTH, row * CELL_HEIGHT))
            continue
        if len(files) < count:
            raise SystemExit(f"Row '{state}' (row {row}) requires {count} frames, found {len(files)} under {root}")
        for col, fp in enumerate(files[:count]):
            with Image.open(fp) as raw:
                cell = prep(raw)
            if state == "running-right":
                right_cache.append(cell)
            atlas.alpha_composite(cell, (col * CELL_WIDTH, row * CELL_HEIGHT))

    if total_rows == EXTENDED_ROWS:
        for idx, fp in enumerate(look_files):
            row = 9 + (idx // COLUMNS)
            col = idx % COLUMNS
            with Image.open(fp) as raw:
                cell = prep(raw)
            atlas.alpha_composite(cell, (col * CELL_WIDTH, row * CELL_HEIGHT))

    return clear_transparent_rgb(atlas)


def validate_atlas_image(atlas: Image.Image) -> dict[str, object]:
    errors: list[str] = []
    warnings: list[str] = []
    rgba = atlas.convert("RGBA")
    w, h = rgba.size

    if w != ATLAS_WIDTH or h not in (STANDARD_ATLAS_HEIGHT, EXTENDED_ATLAS_HEIGHT):
        errors.append(
            f"Invalid atlas dimensions {w}x{h}; expected {ATLAS_WIDTH}x{STANDARD_ATLAS_HEIGHT} (8x9) "
            f"or {ATLAS_WIDTH}x{EXTENDED_ATLAS_HEIGHT} (8x11)"
        )
        return {
            "valid": False,
            "width": w,
            "height": h,
            "rows": 0,
            "format": "invalid",
            "errors": errors,
            "warnings": warnings,
        }

    rows = h // CELL_HEIGHT
    fmt = "atlas-v2" if rows == EXTENDED_ROWS else "atlas-v1"
    idle_heights: list[int] = []
    idle_bottoms: list[int] = []

    def inspect_cell(row: int, col: int) -> tuple[tuple[int, int, int, int] | None, int]:
        box = (col * CELL_WIDTH, row * CELL_HEIGHT, (col + 1) * CELL_WIDTH, (row + 1) * CELL_HEIGHT)
        alpha = rgba.crop(box).getchannel("A")
        bbox = alpha.point(lambda v: 255 if v > 16 else 0).getbbox()
        edge_pixels = 0
        for edge in (
            (0, 0, CELL_WIDTH, 2),
            (0, CELL_HEIGHT - 2, CELL_WIDTH, CELL_HEIGHT),
            (0, 0, 2, CELL_HEIGHT),
            (CELL_WIDTH - 2, 0, CELL_WIDTH, CELL_HEIGHT),
        ):
            edge_pixels += sum(alpha.crop(edge).histogram()[17:])
        return bbox, edge_pixels

    for state, row, count in ROW_SPECS:
        for col in range(count):
            bbox, edge_px = inspect_cell(row, col)
            if bbox is None:
                errors.append(f"Empty required frame: row {row} ({state}), col {col}")
                continue
            ch = bbox[3] - bbox[1]
            if row == 0:
                idle_heights.append(ch)
                idle_bottoms.append(bbox[3])
            if edge_px > 48:
                warnings.append(f"Edge bleed ({edge_px}px) at row {row} ({state}), col {col}")

    if rows == EXTENDED_ROWS:
        for idx, label in enumerate(LOOK_LABELS):
            row = 9 + (idx // COLUMNS)
            col = idx % COLUMNS
            bbox, edge_px = inspect_cell(row, col)
            if bbox is None:
                errors.append(f"Empty look-direction frame: {label}° (row {row}, col {col})")
            elif edge_px > 48:
                warnings.append(f"Edge bleed ({edge_px}px) at look {label}°")

    median_h = statistics.median(idle_heights) if idle_heights else 0
    median_bottom = statistics.median(idle_bottoms) if idle_bottoms else 0

    return {
        "valid": len(errors) == 0,
        "width": w,
        "height": h,
        "cols": COLUMNS,
        "rows": rows,
        "cellWidth": CELL_WIDTH,
        "cellHeight": CELL_HEIGHT,
        "format": fmt,
        "hasLookDirections": rows == EXTENDED_ROWS,
        "medianIdleHeight": median_h,
        "medianIdleBaseline": median_bottom,
        "errors": errors,
        "warnings": warnings,
    }


def render_contact_sheet(atlas: Image.Image, out_path: Path) -> None:
    rgba = atlas.convert("RGBA")
    rows = rgba.height // CELL_HEIGHT
    sheet = Image.new("RGBA", (rgba.width, rgba.height), (18, 24, 38, 255))
    draw = ImageDraw.Draw(sheet)

    # Subtle checkerboard + cell borders + baseline guide
    for r in range(rows):
        for c in range(COLUMNS):
            x0, y0 = c * CELL_WIDTH, r * CELL_HEIGHT
            bg = (24, 32, 48, 255) if (r + c) % 2 == 0 else (30, 40, 58, 255)
            draw.rectangle((x0, y0, x0 + CELL_WIDTH - 1, y0 + CELL_HEIGHT - 1), fill=bg, outline=(56, 70, 96, 255))
            draw.line((x0 + 4, y0 + CELL_HEIGHT - 12, x0 + CELL_WIDTH - 4, y0 + CELL_HEIGHT - 12), fill=(56, 189, 248, 90))

    sheet.alpha_composite(rgba, (0, 0))

    for state, row, count in ROW_SPECS:
        if row >= rows:
            continue
        for c in range(count):
            draw.text((c * CELL_WIDTH + 6, row * CELL_HEIGHT + 4), f"{state}[{c}]", fill=(148, 163, 184, 255))

    if rows == EXTENDED_ROWS:
        for idx, label in enumerate(LOOK_LABELS):
            r = 9 + (idx // COLUMNS)
            c = idx % COLUMNS
            draw.text((c * CELL_WIDTH + 6, r * CELL_HEIGHT + 4), f"look {label}deg", fill=(125, 211, 252, 255))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--frames-root", help="Folder containing per-state frame subfolders or prefixed images")
    src.add_argument("--source-atlas", help="Existing 1536x2288 or 1536x1872 atlas to clean/validate")
    parser.add_argument("--output", help="Output PNG atlas path")
    parser.add_argument("--webp-output", help="Optional lossless WebP atlas path")
    parser.add_argument("--contact-sheet", help="Optional QA contact sheet PNG path")
    parser.add_argument("--chroma-key", help="Optional hex background color to key out (e.g. #00FF00)")
    parser.add_argument("--threshold", type=float, default=68.0, help="Chroma key color distance threshold")
    parser.add_argument("--despill", action="store_true", help="Suppress edge chroma spill on soft borders")
    parser.add_argument("--derive-left", action="store_true", help="Auto-mirror running-right into running-left if missing")
    parser.add_argument("--validate-only", action="store_true", help="Only validate and print JSON report")
    args = parser.parse_args()

    key = parse_hex_color(args.chroma_key) if args.chroma_key else None

    if args.frames_root:
        atlas = compose_from_frames(Path(args.frames_root), key, args.threshold, args.despill, args.derive_left)
    else:
        with Image.open(Path(args.source_atlas)) as opened:
            atlas = opened.convert("RGBA")
        if key is not None:
            atlas = remove_chroma_and_despill(atlas, key, args.threshold, args.despill)
        atlas = clear_transparent_rgb(atlas)

    report = validate_atlas_image(atlas)

    if not args.validate_only:
        if args.output:
            out = Path(args.output)
            out.parent.mkdir(parents=True, exist_ok=True)
            atlas.save(out, format="PNG")
        if args.webp_output:
            webp = Path(args.webp_output)
            webp.parent.mkdir(parents=True, exist_ok=True)
            atlas.save(webp, format="WEBP", lossless=True, quality=100, method=6, exact=True)
        if args.contact_sheet:
            render_contact_sheet(atlas, Path(args.contact_sheet))

    print(json.dumps(report, ensure_ascii=False, indent=2))
    if not report["valid"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
