"""Phase 1 Release Size & Bundle Fitness Check Script for OmniView."""

from __future__ import annotations

import argparse
import lzma
import sys
from pathlib import Path

LIMIT_BYTES = 15 * 1024 * 1024


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify OmniView Phase 1 release size budgets")
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent.parent,
        help="Repository root",
    )
    parser.add_argument(
        "--target-dir",
        type=Path,
        default=None,
        help="Cargo target directory holding the Release build (default: <root>/target)",
    )
    args = parser.parse_args()
    root = args.root
    release = (args.target_dir or root / "target") / "release"

    exe = release / "omniview-desktop.exe"
    # Tauri copies bundled resources into `resources/` next to the EXE.
    dll_candidates = [release / "resources" / "pdfium.dll", release / "pdfium.dll"]
    dll = next((p for p in dll_candidates if p.is_file()), dll_candidates[0])
    if not exe.is_file():
        print(f"ERROR: missing Release EXE: {exe}", file=sys.stderr)
        return 1
    if not dll.is_file():
        print(f"ERROR: missing bundled PDFium DLL: {dll}", file=sys.stderr)
        return 1

    exe_bytes = exe.stat().st_size
    dll_bytes = dll.stat().st_size
    lzma_exe = len(lzma.compress(exe.read_bytes()))
    lzma_dll = len(lzma.compress(dll.read_bytes()))
    lzma_total = lzma_exe + lzma_dll

    print(
        f"Release EXE: {exe_bytes} B ({exe_bytes / 1048576:.2f} MB), "
        f"LZMA={lzma_exe / 1048576:.2f} MB"
    )
    print(
        f"Bundled PDFium: {dll_bytes} B ({dll_bytes / 1048576:.2f} MB), "
        f"LZMA={lzma_dll / 1048576:.2f} MB"
    )
    print(f"Combined LZMA Payload: {lzma_total} B ({lzma_total / 1048576:.2f} MB)")

    if lzma_total >= LIMIT_BYTES:
        print("FITNESS FAIL: Combined LZMA payload exceeds 15 MB", file=sys.stderr)
        return 1

    nsis_dir = release / "bundle" / "nsis"
    if nsis_dir.is_dir():
        installers = sorted(nsis_dir.glob("*-setup.exe"))
        for inst in installers:
            sz = inst.stat().st_size
            print(f"NSIS Installer: {inst.name} = {sz} B ({sz / 1048576:.2f} MB)")
            if sz >= LIMIT_BYTES:
                print(f"FITNESS FAIL: {inst.name} exceeds 15 MB", file=sys.stderr)
                return 1

    print("Phase 1 size fitness gate PASSED (< 15 MB).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
