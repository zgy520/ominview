"""Deterministic pure-stdlib Markdown QA fixtures for the rendered (reader) view."""

from __future__ import annotations

import hashlib
from pathlib import Path


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _label_svg(label: str, fill: str) -> bytes:
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="72" viewBox="0 0 360 72">\n'
        f'  <rect width="360" height="72" rx="10" fill="{fill}"/>\n'
        f'  <text x="16" y="44" font-family="sans-serif" font-size="20" fill="#ffffff">{label}</text>\n'
        "</svg>\n"
    ).encode("utf-8")


def _reader_defects_markdown() -> str:
    alerts = "\n".join(
        f"> [!{kind}]\n> {kind.title()} alert body: the title above follows the UI language.\n"
        for kind in ("NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION")
    )
    long_paragraphs = "\n".join(
        f"Paragraph {i:03d}. The printed copy must contain every paragraph from 001 to 150, "
        "split across pages, without the title bar, tabs, outline or progress bar.\n"
        for i in range(1, 151)
    )
    return f"""---
title: OmniView Markdown reader QA
tags:
  - markdown
  - qa
---

# Markdown reader QA

Anchor links:
[underscore heading](#my_section) ·
[second "Usage" heading](#usage-1) ·
[GitHub prefixed id](#user-content-usage) ·
[CJK heading](#配置-说明) ·
[blocked script link](javascript:alert(1)) ·
[missing target](#does-not-exist) ·
[malformed escape](#100%)

## Alerts

{alerts}
## my_section

Reached through the underscore link.

## Usage

The first heading named Usage.

## Usage

The second heading named Usage (`#usage-1`).

## 配置 说明

Reached through the CJK link.

## Footnotes

First reference[^first], second footnote[^second], the first one again[^FIRST],
and an undefined label that stays literal: [^missing].

[^second]: The second note cites a nested note[^nested].
[^first]: The first note. It has two back-links because it is cited twice.
[^nested]: The nested note, numbered after the second one.
[^orphan]: Defined but never cited: listed last, without a back-link.

## Task list

- [ ] Open task: a checkbox in place of the bullet
- [x] Done task
- Plain bullet for comparison

## Code

```
Code block without a language: the badge shows the localized "plain text" label.
```

```rust
fn main() {{
    println!("highlighted");
}}
```

## Images

![inside image](img/inside.svg)

![escaped percent file name](img/100%25%20done.svg)

![literal percent file name](img/100%.svg)

Both links below must show only their alt text, never the red OUTSIDE image:

![traversal with encoded backslash](..%5Coutside.svg)

![traversal with encoded slash](img%2F..%2F..%2Foutside.svg)

## Search cap

Search for `needle`: the counter must read `1 / 2,000 matches+`.

{"needle " * 2100}

## Long content for print

{long_paragraphs}"""


def generate_markdown_suite(out_dir: Path, profile: str, seed: int) -> list[dict]:
    """Writes the reader QA document, its images, and an image just outside the document folder."""
    del profile, seed  # Fixed content: nothing scales or randomizes.
    root = out_dir / "markdown" / "reader_qa"
    docs = root / "docs"
    img = docs / "img"
    img.mkdir(parents=True, exist_ok=True)
    records: list[dict] = []

    def record(path: Path, data: bytes, fmt: str) -> None:
        path.write_bytes(data)
        records.append(
            {
                "file": path.relative_to(out_dir).as_posix(),
                "format": fmt,
                "bytes": path.stat().st_size,
                "sha256": _sha256_file(path),
            }
        )

    record(docs / "reader_defects.md", _reader_defects_markdown().encode("utf-8"), "markdown")
    record(img / "inside.svg", _label_svg("INSIDE: loads normally", "#15803d"), "svg")
    record(img / "100% done.svg", _label_svg("100% done.svg loads", "#1d4ed8"), "svg")
    record(img / "100%.svg", _label_svg("100%.svg loads", "#7c3aed"), "svg")
    record(root / "outside.svg", _label_svg("OUTSIDE: must never show", "#b91c1c"), "svg")
    return records
