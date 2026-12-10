"""Real-Chromium timings of the Markdown reader's DOM work on a large document (dev tool).

Renders a Markdown file with the Rust renderer (example `render_markdown`), puts the HTML into a
page styled with the built app CSS, and runs it in headless Microsoft Edge, whose engine is the
one WebView2 runs. The page repeats what the reader does to the DOM (insert the document, change
the font size, jump to the end, search with `<mark>` elements or with the CSS Custom Highlight
API) and times each step including the layout it forces. Every variant runs in a fresh browser;
the medians of `--runs` runs are printed.

    python tests/generators/generate_all.py --out tests/.generated --profile bench
    pnpm --dir apps/desktop build
    python tests/bench/md_reader_bench.py

Windows only (Edge path), standard library only; not part of CI. Painting is not measured:
headless timings cover script, style and layout.

Rows: `mark_*` is the reader's search before slice M (`<mark>` elements, filtered walk),
`highlight_*` the CSS Custom Highlight API over the same walk, `native_*` the search as it is
now (native text walk + highlights); `*_clear_ms` removes the hits again.
"""

from __future__ import annotations

import argparse
import html
import json
import re
import shutil
import statistics
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_MD = ROOT / "tests" / ".generated" / "markdown" / "reader_qa" / "docs" / "reader_perf_3_8mb.md"
DEFAULT_OUT = ROOT / "tests" / ".generated" / "bench"
DEFAULT_EDGE = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")

# `baseline`: the reader as it is. `cv`: top-level blocks with `content-visibility: auto`.
# `prewrap`: code block headers added before the document enters the page.
VARIANTS = ("baseline", "cv", "prewrap")

# Runs in the page. Mirrors MarkdownViewerPane: the same text walk, skip selector and hit cap.
BENCH_JS = r"""
(() => {
  const variant = location.hash.slice(1) || 'baseline';
  const scroller = document.getElementById('scroller');
  const article = document.getElementById('article');
  const MAX_HITS = 2000;
  const SKIP = '.ov-md-code-header, button, math';
  const QUERIES = [['rare', 'Section 6900'], ['common', 'lorem']];
  const out = { variant };
  const settle = () => { article.getBoundingClientRect(); return scroller.scrollHeight; };
  const time = (fn) => { const t0 = performance.now(); fn(); settle(); return +(performance.now() - t0).toFixed(1); };
  const regex = (q) => new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const texts = (visit) => {
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          return node.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        }
        return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    let node = walker.nextNode();
    while (node) {
      const next = walker.nextNode();
      if (visit(node) === false) break;
      node = next;
    }
  };
  const markSearch = (q) => {
    const re = regex(q);
    const marks = [];
    texts((node) => {
      const text = node.nodeValue;
      re.lastIndex = 0;
      let m; let last = 0; let frag = null;
      while ((m = re.exec(text)) !== null && marks.length < MAX_HITS) {
        frag = frag || document.createDocumentFragment();
        if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
        const mark = document.createElement('mark');
        mark.className = 'ov-md-hit';
        mark.textContent = m[0];
        frag.appendChild(mark);
        marks.push(mark);
        last = m.index + m[0].length;
      }
      if (frag) {
        if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
        node.parentNode.replaceChild(frag, node);
      }
      return marks.length < MAX_HITS;
    });
    return marks;
  };
  const unmark = () => {
    const parents = new Set();
    for (const mark of Array.from(article.querySelectorAll('mark.ov-md-hit'))) {
      parents.add(mark.parentNode);
      mark.parentNode.replaceChild(document.createTextNode(mark.textContent), mark);
    }
    for (const parent of parents) parent.normalize();
  };
  const rangeSearch = (q) => {
    const re = regex(q);
    const ranges = [];
    texts((node) => {
      const text = node.nodeValue;
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null && ranges.length < MAX_HITS) {
        const range = new Range();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        ranges.push(range);
      }
      return ranges.length < MAX_HITS;
    });
    return ranges;
  };
  // Text nodes collected once, skipping by tag and class instead of selector matching.
  const textIndex = () => {
    const nodes = [];
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const tag = node.localName;
          return tag === 'math' || tag === 'button' || node.classList.contains('ov-md-code-header')
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        }
        return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
    return nodes;
  };
  const indexedSearch = (nodes, q) => {
    const re = regex(q);
    const ranges = [];
    for (const node of nodes) {
      const text = node.nodeValue;
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        const range = new Range();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        ranges.push(range);
        if (ranges.length >= MAX_HITS) return ranges;
      }
    }
    return ranges;
  };
  // Text nodes only, no filter callback: skipped subtrees are checked for matches only.
  const nativeSearch = (q) => {
    const re = regex(q);
    const ranges = [];
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue;
      re.lastIndex = 0;
      let m = re.exec(text);
      if (m === null || node.parentElement.closest(SKIP)) continue;
      for (; m !== null; m = re.exec(text)) {
        const range = new Range();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        ranges.push(range);
        if (ranges.length >= MAX_HITS) return ranges;
      }
    }
    return ranges;
  };
  // The whole-article scans of the reader's hydration and remote-image passes.
  const SCANS = ['[data-md-truncated="true"]', 'h1, h2, h3, h4, h5, h6', 'img', 'table', 'pre',
    '[data-md-alert-title]', '.ov-md-footnotes', '[data-md-fn-backref]', '[data-md-math-error]',
    'img[data-md-remote-src]', 'mark.ov-md-hit'];
  // The reader's code block header: wrapper, badge, copy button with its own listener.
  const wrapCodeBlocks = (root = article) => {
    for (const pre of Array.from(root.querySelectorAll('pre'))) {
      const code = pre.querySelector('code');
      if (!code) continue;
      const raw = code.textContent;
      const header = document.createElement('div');
      header.className = 'ov-md-code-header';
      const badge = document.createElement('span');
      badge.textContent = 'rust';
      const btn = document.createElement('button');
      btn.textContent = 'Copy';
      btn.addEventListener('click', () => navigator.clipboard?.writeText(raw));
      header.append(badge, btn);
      const wrap = document.createElement('div');
      wrap.className = 'ov-md-code-wrap';
      pre.parentNode.insertBefore(wrap, pre);
      wrap.append(header, pre);
    }
  };

  if (variant === 'cv') {
    const style = document.createElement('style');
    style.textContent = '.ov-markdown > * { content-visibility: auto; contain-intrinsic-size: auto 3em; }';
    document.head.appendChild(style);
  }
  if (variant === 'prewrap') {
    // Code blocks wrapped while the document is still detached, then inserted once.
    out.open_ms = time(() => {
      const template = document.createElement('template');
      template.innerHTML = window.__DOC__;
      wrapCodeBlocks(template.content);
      article.appendChild(template.content);
    });
    out.elements = article.getElementsByTagName('*').length;
  } else {
    out.open_ms = time(() => { article.innerHTML = window.__DOC__; });
    out.elements = article.getElementsByTagName('*').length;
    out.code_wrap_ms = time(wrapCodeBlocks);
  }
  out.relayout_font_ms = time(() => { article.style.fontSize = '15px'; });
  time(() => { article.style.fontSize = '14px'; });
  out.relayout_width_ms = time(() => { scroller.style.width = '900px'; });
  time(() => { scroller.style.width = ''; });
  out.scroll_end_ms = time(() => { scroller.scrollTop = scroller.scrollHeight; });
  scroller.scrollTop = 0;
  settle();
  for (const [name, query] of QUERIES) {
    let marks = [];
    out[`mark_${name}_ms`] = time(() => { marks = markSearch(query); if (marks[0]) marks[0].getBoundingClientRect(); });
    out[`mark_${name}_hits`] = marks.length;
    out[`mark_${name}_clear_ms`] = time(unmark);
    if (typeof Highlight === 'function' && CSS.highlights) {
      let ranges = [];
      out[`highlight_${name}_ms`] = time(() => {
        ranges = rangeSearch(query);
        CSS.highlights.set('ov-md-hit', new Highlight(...ranges));
        if (ranges[0]) ranges[0].getBoundingClientRect();
      });
      out[`highlight_${name}_hits`] = ranges.length;
      out[`highlight_${name}_clear_ms`] = time(() => CSS.highlights.delete('ov-md-hit'));
    }
  }
  out.walk_matches_ms = time(() => texts(() => true));
  for (const [name, query] of QUERIES) {
    let ranges = [];
    // What the reader does now (readerSearch.ts): native walk, highlight, measure the first hit.
    out[`native_${name}_ms`] = time(() => {
      ranges = nativeSearch(query);
      CSS.highlights.set('ov-md-hit', new Highlight(...ranges));
      if (ranges[0]) ranges[0].getBoundingClientRect();
    });
    out[`native_${name}_hits`] = ranges.length;
    CSS.highlights.delete('ov-md-hit');
  }
  let nodes = [];
  out.text_index_ms = time(() => { nodes = textIndex(); });
  for (const [name, query] of QUERIES) {
    let ranges = [];
    out[`indexed_${name}_ms`] = time(() => { ranges = indexedSearch(nodes, query); });
    out[`indexed_${name}_hits`] = ranges.length;
  }
  out.scans_ms = time(() => { for (const selector of SCANS) article.querySelectorAll(selector).length; });
  // Keep the dumped DOM small.
  article.remove();
  document.getElementById('doc-data').remove();
  window.__DOC__ = null;
  const pre = document.createElement('pre');
  pre.id = 'result';
  pre.textContent = JSON.stringify(out);
  document.body.appendChild(pre);
})();
"""


def render_html(md: Path, out_html: Path) -> dict:
    proc = subprocess.run(
        ["cargo", "run", "-q", "-p", "omniview-viewer-text", "--example", "render_markdown", "--", str(md), str(out_html)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if proc.returncode != 0:
        sys.exit(f"render_markdown failed:\n{proc.stderr}")
    return json.loads(proc.stdout.strip().splitlines()[-1])


def built_css() -> str:
    assets = ROOT / "apps" / "desktop" / "dist" / "assets"
    sheets = sorted(assets.glob("*.css"), key=lambda p: p.stat().st_size, reverse=True)
    if not sheets:
        sys.exit("No built CSS: run `pnpm --dir apps/desktop build` first.")
    return sheets[0].read_text(encoding="utf-8")


def write_page(doc_html: str, css: str, page: Path) -> None:
    # `</` inside the script would end it early.
    doc_json = json.dumps(doc_html).replace("</", "<\\/")
    page.write_text(
        "<!doctype html>\n"
        '<html lang="en" data-theme="paper"><head><meta charset="utf-8">\n'
        f"<style>{css}</style>\n"
        "<style>html, body { margin: 0; height: 100%; }</style>\n"
        "</head><body>\n"
        '<div id="scroller" style="height: 860px; width: 1100px; overflow: auto; '
        'padding: 24px 36px; box-sizing: border-box">\n'
        '<article id="article" class="ov-markdown mx-auto max-w-3xl" style="font-size: 14px"></article>\n'
        "</div>\n"
        f'<script id="doc-data">window.__DOC__ = {doc_json};</script>\n'
        f"<script>{BENCH_JS}</script>\n"
        "</body></html>\n",
        encoding="utf-8",
    )


def run_variant(edge: Path, page: Path, variant: str, profile: Path) -> dict:
    proc = subprocess.run(
        [
            str(edge),
            "--headless=new",
            "--disable-gpu",
            "--disable-extensions",
            "--no-first-run",
            "--no-default-browser-check",
            f"--user-data-dir={profile}",
            "--window-size=1280,960",
            "--dump-dom",
            f"{page.as_uri()}#{variant}",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=300,
    )
    found = re.search(r'<pre id="result">(.*?)</pre>', proc.stdout, re.S)
    if not found:
        sys.exit(f"No result from Edge ({variant}); exit {proc.returncode}\n{proc.stderr[-2000:]}")
    return json.loads(html.unescape(found.group(1)))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--md", type=Path, default=DEFAULT_MD, help="Markdown file to render")
    parser.add_argument("--runs", type=int, default=3, help="runs per variant (median printed)")
    parser.add_argument("--edge", type=Path, default=DEFAULT_EDGE, help="msedge.exe")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="work directory")
    args = parser.parse_args()

    if not args.md.is_file():
        sys.exit(f"{args.md} not found: generate it with --profile bench first.")
    if not args.edge.is_file():
        sys.exit(f"{args.edge} not found: pass --edge.")
    args.out.mkdir(parents=True, exist_ok=True)
    doc_html = args.out / "reader_doc.html"
    page = args.out / "md_reader_bench.html"
    profile = args.out / "edge-profile"

    rendered = render_html(args.md, doc_html)
    write_page(doc_html.read_text(encoding="utf-8"), built_css(), page)
    print(f"document: {args.md.name}, {rendered['html_bytes']:,} bytes of HTML, Rust render {rendered['render_ms']} ms (debug build)")

    runs: dict[str, list[dict]] = {variant: [] for variant in VARIANTS}
    try:
        for _ in range(args.runs):
            for variant in VARIANTS:
                runs[variant].append(run_variant(args.edge, page, variant, profile))
    finally:
        shutil.rmtree(profile, ignore_errors=True)

    summary: dict[str, dict[str, float]] = {}
    for variant, results in runs.items():
        keys = [key for key, value in results[0].items() if isinstance(value, (int, float))]
        summary[variant] = {key: statistics.median(r[key] for r in results) for key in keys}
    (args.out / "md_reader_bench.json").write_text(json.dumps({"runs": runs, "median": summary}, indent=2), encoding="utf-8")

    keys = list(summary["baseline"])
    print(f"\nmedian of {args.runs} runs (ms unless noted)")
    print(f"{'measurement':<28}" + "".join(f"{variant:>12}" for variant in VARIANTS))
    for key in keys:
        cells = "".join(f"{summary[v][key]:>12,.1f}" if key in summary[v] else f"{'-':>12}" for v in VARIANTS)
        print(f"{key:<28}{cells}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
