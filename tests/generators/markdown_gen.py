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

Images in a parent folder load (ADR-004): both lines below show the green PARENT image.

![parent folder image](../parent.svg)

<img src="../parent.svg" width="240" alt="parent folder image (raw HTML)">

The four images below must show only their alt text, never the red OUTSIDE image:

![traversal with encoded backslash](..%5Coutside.svg)

![traversal with encoded slash](img%2F..%2F..%2Foutside.svg)

![traversal with encoded dots](%2e%2e/outside.svg)

![NTFS stream name](../outside.svg:hidden.svg)

## Search cap

Search for `needle`: the counter must read `1 / 2,000 matches+`.

{"needle " * 2100}

## Long content for print

{long_paragraphs}"""


def _tall_figure_svg() -> bytes:
    """A tall image without intrinsic size hints in the Markdown: loading it shifts the layout."""
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="640" viewBox="0 0 480 640">\n'
        '  <rect width="480" height="640" rx="12" fill="#0f766e"/>\n'
        '  <text x="24" y="320" font-family="sans-serif" font-size="24" fill="#ffffff">'
        "Tall figure (640 px)</text>\n"
        "</svg>\n"
    ).encode("utf-8")


def _reading_position_section(i: int) -> str:
    parts = [
        f"## Section {i:03d}\n",
        f"Section {i:03d} starts here. Scroll so that this heading sits at the top, then switch "
        "tabs, refresh, or reopen the file: the same heading must come back to the top.\n",
    ]
    if i % 10 == 5:
        parts.append(f"![Tall figure in section {i:03d}](img/tall.svg)\n")
    if i % 7 == 0:
        parts.append(f"```rust\nfn section_{i:03d}() -> u32 {{\n    {i}\n}}\n```\n")
    if i % 9 == 0:
        parts.append(f"| Section | Value |\n|---|---|\n| {i:03d} | {i * 7} |\n")
    parts.append(f"- Item A of section {i:03d}\n- Item B of section {i:03d}\n  - Nested item\n")
    return "\n".join(parts)


def _reading_position_markdown(sections: int) -> str:
    body = "\n".join(_reading_position_section(i) for i in range(1, sections + 1))
    return f"# Reading position QA\n\n{body}"


def _long_document_markdown(sections: int) -> str:
    """Long-document mode (slice M2): rendered HTML above 256 K characters, so blocks off screen
    skip layout until shown. Jumps, history, search and restoring must still land exactly."""
    intro = (
        "# Long document QA\n\n"
        "Expect: this file opens in the long-document mode. Every jump below lands exactly on its "
        "target (headings at the top, the equation in the middle, briefly highlighted), and "
        "Alt+Left comes back. Ctrl+wheel changes the font size without a pause. Searching "
        "`Section 499` brings the last section into view. Reopening the file returns to the same "
        "heading.\n\n"
        "Jump to: [Section 050](#section-050) · [Section 250](#section-250) · "
        "[Section 480](#section-480) · [the ordered list](#a-long-ordered-list) · "
        "the far equation $\\eqref{eq:far}$.\n"
    )
    body = "\n".join(_reading_position_section(i) for i in range(1, sections + 1))
    ordered = "\n".join(f"{n}. Step {n}: the number in front stays fully visible." for n in range(1, 121))
    wide = " + ".join(f"a_{{{n}}}" for n in range(80))
    tail = (
        "\n## A long ordered list\n\n"
        f"{ordered}\n\n"
        "## Formulas far down\n\n"
        "$$\n\\begin{equation}\nE = mc^2 \\label{eq:far}\n\\end{equation}\n$$\n\n"
        f"A paragraph with a very wide inline formula that must stay reachable: ${wide}$.\n\n"
        "## Task list at the end\n\n"
        "- [x] Checkboxes keep their place in front of the text\n"
        "- [ ] Also on the last screen of a long document\n"
    )
    return intro + "\n" + body + tail


def _raw_html_markdown() -> str:
    """Raw HTML whitelist, remote image opt-in and bare URL autolinks (slice D)."""
    return """# Raw HTML, remote images and autolinks QA

<p align="center"><img src="img/inside.svg" width="240" alt="Centered local logo"></p>

<p align="center"><img src="../parent.svg" width="240" alt="Centered image from the parent folder"></p>

<p align="center">
<a href="https://github.com/zgy520/omniview"><img src="https://img.shields.io/badge/QA-remote%20badge-blue.svg" alt=""></a>
<img src="https://invalid.example/missing.png" alt="Fails to load (unresolvable host)">
<img src="http://example.com/insecure.png" alt="HTTP image: never loads">
</p>

Expect: a privacy banner counting 4 remote images (3 above, 1 below) and a dashed placeholder
for each. After "Load remote images" the badge appears, the invalid host turns into a failed
placeholder, and the HTTP image stays blocked as insecure. The two local images at the top
(green INSIDE, then green PARENT from the parent folder) load without asking.

![Markdown remote image](https://img.shields.io/badge/markdown-remote-green.svg)

## Folded section

<details>
<summary>Click to expand — press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd></summary>

Inside the fold **Markdown still renders**: H<sub>2</sub>O, x<sup>2</sup>, <mark>marked</mark>,
and a list:

- first
- second

</details>

Line one<br>line two after a raw `<br>`. <abbr title="HyperText Markup Language">HTML</abbr>
shows a tooltip.

[Jump to the raw anchor](#install) (must scroll to "Install" below).

## Must stay inert

Expect: the window title never changes, nothing turns red or covers the app, the form shows only
a disabled checkbox and its text, `x` is a missing local image, and the red OUTSIDE image never
shows (encoded backslash, NTFS stream name).

<script>document.title = "XSS executed"</script>
<img src="x" onerror="document.title='XSS onerror'">
<a href="javascript:alert('xss')">javascript: link (does nothing)</a>
<iframe src="https://example.com"></iframe>
<style>body { display: none; }</style>
<div class="fixed inset-0 z-50" style="position:fixed;inset:0;background:red">
Overlay text must stay inside the article, without red background.
</div>
<form action="https://example.com"><input type="text" value="not editable"><button>Submit</button></form>
<img src="..%5Coutside.svg" alt="must never show (encoded backslash)">
<img src="../outside.svg:hidden.svg" alt="must never show (NTFS stream name)">

## Bare URLs

- Plain: https://github.com/zgy520/omniview and www.rust-lang.org.
- Mail: team@example.org, mailto:support@example.org.
- Sentence end: (see https://example.com/path). Wikipedia https://en.wikipedia.org/wiki/Rust_(programming_language)
- 中文：详见 https://example.com/docs，谢谢；访问https://example.com即可。
- Not linked in code: `https://code.example` and

```
https://block.example
```

<a name="install"></a>

## Install

Target of the raw-anchor link above.
"""


def _math_markdown() -> str:
    """LaTeX formulas rendered as MathML (slice E), numbered and cross-referenced (slice K)."""
    wide = " + ".join(f"a_{{{i}}} x^{{{i}}}" for i in range(60))
    return rf"""# Math QA

Inline: the area of a circle is $\pi r^2$, Euler: $e^{{i\pi}} + 1 = 0$, GitHub style: $`\sqrt{{2}}`$.

Prices must stay text: it costs $5 and $10. 价格$5和$10元。 Escaped: \$100.

Code keeps dollars: `$x$` and

```
echo $HOME $PATH
```

## Display

$$
x = \frac{{-b \pm \sqrt{{b^2 - 4ac}}}}{{2a}}
$$

```math
\begin{{aligned}}
f(x) &= (x+1)^2 \\
     &= x^2 + 2x + 1
\end{{aligned}}
```

$$
\begin{{pmatrix}} a & b \\ c & d \end{{pmatrix}}
\begin{{cases}} 1 & x > 0 \\ 0 & \text{{otherwise}} \end{{cases}}
$$

$$
\sum_{{i=0}}^{{N}} x_i \quad \int_0^\infty e^{{-x^2}}\,dx = \frac{{\sqrt{{\pi}}}}{{2}} \quad
\lim_{{n \to \infty}} \left(1 + \frac{{1}}{{n}}\right)^n = e
$$

Decorations: $\boxed{{E = mc^2}}$, $\cancel{{x}}$, $\color{{red}}{{\alpha}}$, $f'(x)$, $\hat{{x}}\ \vec{{v}}\ \overline{{AB}}$,
$\mathbb{{R}}^n \to \mathcal{{C}}$, $\textsc{{Small Caps}}$.

## Wide formula (must scroll inside its own area)

$$
{wide}
$$

## Numbering, references and macros

Expect: equations numbered (1) to (4) in order plus the custom tag (N2), numbers at the right
edge. Every reference is a link: click jumps to the equation row (briefly highlighted), Alt+Left
goes back. A reference to a missing label shows (??). The formula right below this paragraph
only defines macros and takes no space.

$$\newcommand{{\vv}}{{\mathbf{{v}}}}\newcommand{{\RR}}{{\mathbb{{R}}}}$$

Forward references: energy $\eqref{{eq:energy}}$ (2), motion via `\ref` $\ref{{eq:motion}}$ (1),
Chinese label $\eqref{{能量守恒}}$ (3), missing label $\eqref{{eq:none}}$ (??).

$$
\begin{{equation}}
\vv \in \RR^3 \label{{eq:motion}}
\end{{equation}}
$$

$$
\begin{{align}}
E &= mc^2 \label{{eq:energy}} \\
p &= m \vv \notag \\
E_k &= \tfrac{{1}}{{2}} m \vv^2 \label{{能量守恒}}
\end{{align}}
$$

Plain display formulas with a custom tag and with a label:

$$
F = ma \tag{{N2}}
$$

$$
\nabla \cdot \vv = 0 \label{{eq:div}}
$$

Back references: $\eqref{{eq:motion}}$ (1) and $\eqref{{eq:div}}$ (4). The same macro defined a
second time wins from here on, without an error (an arrow instead of bold):

$$
\newcommand{{\vv}}{{\vec{{v}}}} \vv = \frac{{d\mathbf{{x}}}}{{dt}}
$$

## Errors (shown as red LaTeX source with a tooltip; right-click offers "Copy LaTeX")

Unknown command $\notacommand{{x}}$ and a missing `\right`:

$$
\left( x + y
$$

Unbalanced braces are not a formula at all and stay as text: $$\frac{{a}}{{$$
"""


def _reader_perf_markdown(target_bytes: int) -> str:
    """A large README-like document just below the 4 MiB full-render threshold (slice F).

    One raw `<br>` near the top makes the renderer sanitize a raw-HTML region; the rest is plain
    Markdown with headings, lists, tables, math and highlighted code blocks (`rs` / `ts`), so
    scrolling, the outline, search and lazy highlighting all work on a realistic page.
    """
    parts = [
        "# Reader performance QA\n\n",
        "Open this file, note the open time in the status bar, then hold the arrow keys or drag "
        "the scroll bar: scrolling must stay smooth and the outline must follow.<br>Search for "
        "`Section 0999` and step through hits.\n\n",
    ]
    size = sum(len(p.encode("utf-8")) for p in parts)
    i = 0
    while size < target_bytes:
        section = (
            f"## Section {i:04d}\n\n"
            f"Paragraph {i} explains the topic with **bold**, `inline code`, a "
            f"[link](#section-{i:04d}) and the formula $a_{{{i}}} + b^2$. "
            + "Lorem ipsum dolor sit amet, consectetur adipiscing elit. " * 3
            + "\n\n"
            f"- first item of section {i}\n- second item\n  - nested item\n\n"
            f"| key | value |\n|---|---:|\n| section | {i} |\n| square | {i * i} |\n\n"
        )
        if i % 3 == 0:
            section += (
                "```rs\n"
                f"fn section_{i}(input: &str) -> Result<u32, String> {{\n"
                f"    // comment for section {i}\n"
                f'    let value = input.parse::<u32>().map_err(|e| format!("{{e}}"))?;\n'
                f"    Ok(value + {i})\n"
                "}\n```\n\n"
            )
        elif i % 3 == 1:
            section += (
                "```ts\n"
                f"export function section{i}(items: string[]): number {{\n"
                f"  const total = items.filter((x) => x.length > {i % 7}).length;\n"
                "  return total * 2;\n"
                "}\n```\n\n"
            )
        parts.append(section)
        size += len(section.encode("utf-8"))
        i += 1
    return "".join(parts)


def generate_markdown_suite(out_dir: Path, profile: str, seed: int) -> list[dict]:
    """Writes the reader QA documents, their images, and two images just outside the document
    folder: one reached through `../`, one only through blocked escapes.

    The `bench` profile adds a large reader performance document; everything else is fixed.
    """
    del seed  # Fixed content: nothing randomizes.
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
    # Next to `docs/`: reached through `../` (allowed, ADR-004) or encoded escapes (blocked).
    record(root / "parent.svg", _label_svg("PARENT: loads via ../", "#15803d"), "svg")
    record(root / "outside.svg", _label_svg("OUTSIDE: must never show", "#b91c1c"), "svg")
    # Reading-position QA: a long document with late-loading tall images, and one above the
    # 4 MiB threshold whose reader only shows a preview of the first 2,000 lines.
    record(img / "tall.svg", _tall_figure_svg(), "svg")
    record(
        docs / "reading_position.md",
        _reading_position_markdown(150).encode("utf-8"),
        "markdown",
    )
    record(
        docs / "reading_position_large.md",
        _reading_position_markdown(17_000).encode("utf-8"),
        "markdown",
    )
    record(docs / "raw_html_remote.md", _raw_html_markdown().encode("utf-8"), "markdown")
    record(docs / "math.md", _math_markdown().encode("utf-8"), "markdown")
    # Long-document mode: rendered HTML above the reader's 256 K character threshold.
    record(docs / "long_document.md", _long_document_markdown(500).encode("utf-8"), "markdown")
    if profile == "bench":
        # Just below the 4 MiB threshold above which the reader shows a 2,000-line preview.
        record(
            docs / "reader_perf_3_8mb.md",
            _reader_perf_markdown(3_800_000).encode("utf-8"),
            "markdown",
        )
    return records
