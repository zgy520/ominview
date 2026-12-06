"""Architecture fitness & i18n guardrails checker for OmniView."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FORBIDDEN_CRATE_DEPS = ("tauri", "tokio", "windows", "objc2", "jni")
ICU_VAR_RE = re.compile(r"\{([a-zA-Z0-9_]+)(?:\s*,|\s*\})")


def flatten_dict(obj: dict, prefix: str = "") -> dict[str, str]:
    out: dict[str, str] = {}
    for k, v in obj.items():
        key = f"{prefix}.{k}" if prefix else k
        if isinstance(v, dict):
            out.update(flatten_dict(v, key))
        else:
            out[key] = str(v)
    return out


def extract_vars(template: str) -> set[str]:
    return set(ICU_VAR_RE.findall(template))


def check_crates() -> list[str]:
    errors: list[str] = []
    crates_dir = ROOT / "crates"
    for cargo in crates_dir.glob("*/Cargo.toml"):
        crate_name = cargo.parent.name
        text = cargo.read_text(encoding="utf-8")
        for dep in FORBIDDEN_CRATE_DEPS:
            if re.search(rf"(?m)^\s*{re.escape(dep)}\s*=", text):
                errors.append(f"{crate_name}/Cargo.toml has forbidden UI/OS dependency: {dep}")
        if crate_name.startswith("omniview-viewer-") and re.search(r"(?m)^\s*omniview-vfs\s*=", text):
            errors.append(f"{crate_name}/Cargo.toml must not depend directly on omniview-vfs")
    return errors


def check_locales() -> list[str]:
    errors: list[str] = []
    manifest_path = ROOT / "locales" / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    default_code = manifest["default_locale"]

    dicts: dict[str, dict[str, str]] = {}
    for entry in manifest["locales"]:
        code = entry["code"]
        dict_path = ROOT / "locales" / code / "common.json"
        if not dict_path.exists():
            errors.append(f"Missing locale dictionary: {dict_path}")
            continue
        dicts[code] = flatten_dict(json.loads(dict_path.read_text(encoding="utf-8")))

    if default_code not in dicts:
        errors.append(f"Default locale {default_code} missing")
        return errors

    baseline = dicts[default_code]
    for code, mapping in dicts.items():
        missing = sorted(set(baseline.keys()) - set(mapping.keys()))
        extra = sorted(set(mapping.keys()) - set(baseline.keys()))
        if missing:
            errors.append(f"Locale {code} missing keys: {missing}")
        if extra:
            errors.append(f"Locale {code} has extra keys: {extra}")
        for key, base_val in baseline.items():
            if key in mapping:
                base_vars = extract_vars(base_val)
                cur_vars = extract_vars(mapping[key])
                if base_vars != cur_vars:
                    errors.append(
                        f"Locale {code} key '{key}' ICU vars mismatch: expected {base_vars}, got {cur_vars}"
                    )
    return errors


def check_frontend_antipatterns() -> list[str]:
    errors: list[str] = []
    src_dir = ROOT / "apps" / "desktop" / "src"
    for file in src_dir.rglob("*"):
        if file.suffix not in {".ts", ".tsx"} or "__tests__" in file.parts:
            continue
        content = file.read_text(encoding="utf-8")
        if "last_known_path" in content:
            errors.append(f"Forbidden raw path field in {file.relative_to(ROOT)}")
        if re.search(r"""(?:locale|lang|language)\s*===\s*['"](?:zh-CN|zh-TW|en|ja|ko|de|fr)['"]""", content):
            errors.append(f"Forbidden hardcoded locale branch in {file.relative_to(ROOT)}")
    return errors


def main() -> int:
    failures = []
    failures.extend(check_crates())
    failures.extend(check_locales())
    failures.extend(check_frontend_antipatterns())
    if failures:
        for f in failures:
            print(f"[FAIL] {f}", file=sys.stderr)
        return 1
    print("Architecture & i18n checks passed: 0 violations.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
