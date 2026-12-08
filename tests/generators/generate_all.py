"""Unified CLI entry point to generate deterministic QA datasets for OmniView."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from epub_gen import generate_epub_suite
from image_gen import generate_image_suite
from markdown_gen import generate_markdown_suite
from office_gen import generate_office_suite
from pdf_gen import generate_pdf_suite
from text_gen import generate_text_suite


def main() -> int:
    parser = argparse.ArgumentParser(description="OmniView QA Test Data Generator")
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("tests/.generated"),
        help="Output directory (default: tests/.generated)",
    )
    parser.add_argument(
        "--profile",
        choices=["smoke", "bench"],
        default="smoke",
        help="smoke = lightweight CI fixtures; bench = includes 100MB text, 10MB JSON, 8000x8000 PNG, and 500p PDF",
    )
    parser.add_argument("--seed", type=int, default=42, help="Deterministic RNG seed")
    args = parser.parse_args()

    records = generate_text_suite(args.out, args.profile, args.seed)
    records.extend(generate_image_suite(args.out, args.profile, args.seed))
    records.extend(generate_epub_suite(args.out, args.profile, args.seed))
    records.extend(generate_pdf_suite(args.out, args.profile, args.seed))
    records.extend(generate_office_suite(args.out, args.profile, args.seed))
    records.extend(generate_markdown_suite(args.out, args.profile, args.seed))
    manifest = {
        "profile": args.profile,
        "seed": args.seed,
        "files": records,
    }
    manifest_path = args.out / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Generated {len(records)} QA files ({args.profile}) into {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
