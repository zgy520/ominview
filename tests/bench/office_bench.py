"""Office viewer latency benchmark across generated rich & 100k fixtures (dev tool).

Generates `bench` fixtures if missing, then runs an `#[ignore]`d release benchmark
inside `omniview-wiring` to time `doc_open`, `office.get_info`, `docx-html`,
`office.sheet_range` (including 100k tail window), `office.get_slide`, and searches.

    python tests/bench/office_bench.py --runs 3

Pure Python stdlib; not part of CI.
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GEN_DIR = ROOT / "tests" / ".generated"
OFFICE_DIR = GEN_DIR / "offices"


def ensure_bench_fixtures() -> None:
    required = [
        OFFICE_DIR / "workbook_rich.xlsx",
        OFFICE_DIR / "document_rich.docx",
        OFFICE_DIR / "slides_rich.pptx",
        OFFICE_DIR / "large_100k.xlsx",
    ]
    if all(p.is_file() for p in required):
        return
    print("Generating bench fixtures in tests/.generated ...")
    subprocess.run(
        [
            sys.executable,
            str(ROOT / "tests" / "generators" / "generate_all.py"),
            "--out",
            str(GEN_DIR),
            "--profile",
            "bench",
        ],
        cwd=ROOT,
        check=True,
    )


def run_once(release: bool) -> dict[str, float]:
    cmd = ["cargo", "test", "-p", "omniview-wiring"]
    if release:
        cmd.append("--release")
    cmd.extend(
        [
            "--test",
            "engine_integration",
            "bench_office_rich_and_100k_latency",
            "--",
            "--ignored",
            "--nocapture",
        ]
    )
    proc = subprocess.run(
        cmd,
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if proc.returncode != 0:
        sys.exit(f"Benchmark run failed ({proc.returncode}):\n{proc.stdout}\n{proc.stderr}")
    match = re.search(r"OV_OFFICE_BENCH_JSON=(\{.*\})", proc.stdout)
    if not match:
        sys.exit(f"Benchmark JSON marker not found in output:\n{proc.stdout}")
    return json.loads(match.group(1))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--runs", type=int, default=3, help="Number of measurement runs (median printed)")
    parser.add_argument("--debug", action="store_true", help="Run debug build instead of --release")
    args = parser.parse_args()

    ensure_bench_fixtures()
    runs = [run_once(release=not args.debug) for _ in range(max(1, args.runs))]
    keys = list(runs[0].keys())
    summary = {k: round(statistics.median(r[k] for r in runs), 2) for k in keys}

    out_dir = GEN_DIR / "bench"
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "office_bench.json").write_text(
        json.dumps({"runs": runs, "median_ms": summary}, indent=2),
        encoding="utf-8",
    )

    print(f"median of {len(runs)} run(s) ({'debug' if args.debug else 'release'} build):")
    for k, val in summary.items():
        print(f"  {k:<32} {val:>8.2f} ms")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
