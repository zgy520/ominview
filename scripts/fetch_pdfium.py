"""Fetch and verify pinned Windows x64 PDFium binary into desktop bundled resources."""

from __future__ import annotations

import argparse
import hashlib
import shutil
import tarfile
import tempfile
import urllib.request
from pathlib import Path

PDFIUM_VERSION = "chromium/8193"
PDFIUM_URL = (
    "https://github.com/bblanchon/pdfium-binaries/releases/download/"
    f"{PDFIUM_VERSION}/pdfium-win-x64.tgz"
)
EXPECTED_TGZ_SHA256: str | None = (
    "7af887b8d1644395b5b2f536c67e58c8901e6cd5d3ae78b6d1aa94e6cb92017f"
)
EXPECTED_DLL_SHA256: str | None = (
    "c77f05e64e9f096bf2f1259cb0223510463c895232e4aa4eca210a4f5c972341"
)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def ensure_pdfium(repo_root: Path, force: bool = False) -> Path:
    resources_dir = repo_root / "apps" / "desktop" / "src-tauri" / "resources"
    resources_dir.mkdir(parents=True, exist_ok=True)
    dest_dll = resources_dir / "pdfium.dll"

    if (
        not force
        and dest_dll.is_file()
        and EXPECTED_DLL_SHA256 is not None
        and sha256_file(dest_dll).lower() == EXPECTED_DLL_SHA256.lower()
    ):
        sync_target_dirs(repo_root, dest_dll)
        return dest_dll

    with tempfile.TemporaryDirectory(prefix="omniview_pdfium_") as tmp:
        tgz_path = Path(tmp) / "pdfium-win-x64.tgz"
        print(f"Downloading {PDFIUM_URL} ...")
        req = urllib.request.Request(
            PDFIUM_URL,
            headers={"User-Agent": "OmniView-BuildScript/0.1"},
        )
        with urllib.request.urlopen(req, timeout=120) as resp, tgz_path.open("wb") as out:
            shutil.copyfileobj(resp, out)

        tgz_sha = sha256_file(tgz_path)
        print(f"TGZ bytes={tgz_path.stat().st_size} sha256={tgz_sha}")
        if EXPECTED_TGZ_SHA256 is not None and tgz_sha.lower() != EXPECTED_TGZ_SHA256.lower():
            raise RuntimeError(
                f"TGZ SHA-256 mismatch: expected {EXPECTED_TGZ_SHA256}, got {tgz_sha}"
            )

        extracted = False
        with tarfile.open(tgz_path, mode="r:gz") as tf:
            for member in tf.getmembers():
                normalized = member.name.lstrip("./")
                if member.isfile() and (normalized == "bin/pdfium.dll" or normalized.endswith("/pdfium.dll") or normalized == "pdfium.dll"):
                    src = tf.extractfile(member)
                    if src is None:
                        continue
                    tmp_dll = Path(tmp) / "pdfium.dll"
                    with src, tmp_dll.open("wb") as out_dll:
                        shutil.copyfileobj(src, out_dll)
                    dll_sha = sha256_file(tmp_dll)
                    print(f"DLL bytes={tmp_dll.stat().st_size} sha256={dll_sha}")
                    if EXPECTED_DLL_SHA256 is not None and dll_sha.lower() != EXPECTED_DLL_SHA256.lower():
                        raise RuntimeError(
                            f"DLL SHA-256 mismatch: expected {EXPECTED_DLL_SHA256}, got {dll_sha}"
                        )
                    shutil.copy2(tmp_dll, dest_dll)
                    extracted = True
                    break

        if not extracted:
            raise RuntimeError("pdfium.dll not found inside downloaded .tgz archive")

    sync_target_dirs(repo_root, dest_dll)
    return dest_dll


def sync_target_dirs(repo_root: Path, src_dll: Path) -> None:
    for profile in ("release", "debug"):
        target_dir = repo_root / "target" / profile
        if target_dir.is_dir():
            shutil.copy2(src_dll, target_dir / "pdfium.dll")
            print(f"Synced {target_dir / 'pdfium.dll'}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch pinned PDFium binary for OmniView")
    parser.add_argument("--force", action="store_true", help="Re-download even if cached")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    dll_path = ensure_pdfium(repo_root, force=args.force)
    print(f"Ready: {dll_path} ({dll_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
