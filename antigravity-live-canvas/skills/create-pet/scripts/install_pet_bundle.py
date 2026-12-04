#!/usr/bin/env python3
"""Validate and install a Codex-compatible companion sprite atlas into Live Canvas custom-bundles."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import time
from pathlib import Path

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_pet_atlas import Image, clear_transparent_rgb, validate_atlas_image

SAFE_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$", re.IGNORECASE)


def resolve_bundles_root(explicit_data_dir: str | None) -> Path:
    if explicit_data_dir:
        return Path(explicit_data_dir).expanduser().resolve() / "custom-bundles"
    env_data = os.environ.get("PLUGIN_DATA")
    if env_data:
        return Path(env_data).expanduser().resolve() / "custom-bundles"
    return Path.home() / ".gemini" / "antigravity" / "plugin_data" / "live-canvas" / "custom-bundles"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--atlas", required=True, help="Path to 1536x2288 or 1536x1872 transparent PNG/WebP atlas")
    parser.add_argument("--id", required=True, help="Safe bundle slug (letters, digits, hyphens, underscores)")
    parser.add_argument("--name", required=True, help="Display name shown in character picker")
    parser.add_argument("--short-name", help="Compact pill label (defaults to --name)")
    parser.add_argument("--description", default="", help="Short tagline shown under name")
    parser.add_argument("--accent", default="#60a5fa", help="Accent hex color (e.g. #38bdf8)")
    parser.add_argument("--data-dir", help="Override Live Canvas plugin_data directory")
    parser.add_argument("--force", action="store_true", help="Overwrite an existing bundle with the same id")
    args = parser.parse_args()

    slug = args.id.strip()
    if not SAFE_SLUG_RE.fullmatch(slug):
        raise SystemExit(f"Invalid --id {slug!r}: use letters, digits, '-' or '_' (max 64 chars)")

    atlas_path = Path(args.atlas).expanduser().resolve()
    if not atlas_path.is_file():
        raise SystemExit(f"Atlas file not found: {atlas_path}")

    with Image.open(atlas_path) as opened:
        atlas = clear_transparent_rgb(opened.convert("RGBA"))
    report = validate_atlas_image(atlas)
    if not report["valid"]:
        print(json.dumps(report, ensure_ascii=False, indent=2), file=sys.stderr)
        raise SystemExit("Atlas failed validation; fix errors before installing.")

    bundles_root = resolve_bundles_root(args.data_dir)
    target_dir = bundles_root / slug
    if target_dir.exists() and not args.force:
        raise SystemExit(f"Bundle '{slug}' already exists at {target_dir}. Pass --force to overwrite.")

    target_dir.mkdir(parents=True, exist_ok=True)
    ext = atlas_path.suffix.lower()
    if ext not in (".webp", ".png"):
        ext = ".webp"
    dest_atlas_name = f"atlas{ext}"
    dest_atlas = target_dir / dest_atlas_name
    if ext == ".webp":
        atlas.save(dest_atlas, format="WEBP", lossless=True, quality=100, method=6, exact=True)
    else:
        atlas.save(dest_atlas, format="PNG")

    manifest = {
        "id": slug,
        "name": args.name.strip(),
        "shortName": (args.short_name or args.name).strip(),
        "description": args.description.strip()
        or ("Codex 9态 + 16向凝视精灵图集" if report["hasLookDirections"] else "Codex 9态精灵图集"),
        "accent": args.accent.strip() or "#60a5fa",
        "atlas": dest_atlas_name,
        "format": report["format"],
        "cols": report["cols"],
        "rows": report["rows"],
        "cellWidth": report["cellWidth"],
        "cellHeight": report["cellHeight"],
        "createdAt": int(time.time() * 1000),
    }
    manifest_tmp = target_dir / "manifest.json.tmp"
    manifest_tmp.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    shutil.move(str(manifest_tmp), str(target_dir / "manifest.json"))

    print(
        json.dumps(
            {
                "ok": True,
                "installedDir": str(target_dir),
                "manifest": manifest,
                "validation": report,
            },
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
