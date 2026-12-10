import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { initI18nWithManifest } from '../i18n';
import { MarkdownViewerPane } from '../components/text/MarkdownViewerPane';
import {
  buildHeadingIndex,
  buildSourceBlockIndex,
  isInClosedDetails,
} from '../components/text/utils/blockIndex';
import { sameReaderAnchor } from '../components/text/utils/markdownPosition';

/**
 * Work per reader interaction must not grow with the document: these tests count layout reads
 * (`getBoundingClientRect`) and search passes on large documents.
 */

const PX_PER_LINE = 20;
/** Large enough that a full scan (the old behaviour) reads ~1000 rects; small enough for the
 *  global layout audit that runs after every test, even on a busy runner. */
const BLOCKS = 1000;

/** Fake layout: block `line` sits at `line * 20` px; counts every measured element. */
function installCountingLayout() {
  const original = Element.prototype.getBoundingClientRect;
  const counter = { calls: 0 };
  Element.prototype.getBoundingClientRect = function fakeRect(this: Element) {
    counter.calls += 1;
    const el = this as HTMLElement;
    const article = el.closest('[data-testid="md-article"]');
    const rect = (top: number, height: number) =>
      ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top }) as DOMRect;
    if (article && el.dataset.sourceLine !== undefined) {
      const scroller = article.parentElement as HTMLElement;
      const shift = Number(article.getAttribute('data-test-shift') ?? 0);
      return rect(Number(el.dataset.sourceLine) * PX_PER_LINE + shift - scroller.scrollTop, PX_PER_LINE);
    }
    if (Array.from(el.children).some((c) => c.getAttribute('data-testid') === 'md-article')) {
      return rect(0, 600);
    }
    return original.call(this);
  };
  return {
    counter,
    uninstall: () => {
      Element.prototype.getBoundingClientRect = original;
    },
  };
}

/** One block per line; every 10th block is a heading. */
function largeDocument(blocks = BLOCKS): string {
  const parts: string[] = [];
  for (let line = 0; line < blocks; line++) {
    parts.push(
      line % 10 === 0
        ? `<h2 id="ov-md-h-${line / 10}" data-md-slug="s${line}" data-source-line="${line}">Section ${line}</h2>`
        : `<p data-source-line="${line}">Block ${line}</p>`,
    );
  }
  return parts.join('');
}

const nextFrame = () =>
  act(
    () =>
      new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => resolve());
      }),
  );

async function renderPane(props: Partial<Parameters<typeof MarkdownViewerPane>[0]> = {}) {
  const i18n = await initI18nWithManifest(undefined, undefined, 'en');
  const ui = (extra: Partial<Parameters<typeof MarkdownViewerPane>[0]>) => (
    <I18nextProvider i18n={i18n}>
      <MarkdownViewerPane
        docId={980}
        html={largeDocument()}
        fontSize={14}
        widthMode="standard"
        tocOpen
        onTocChange={vi.fn()}
        onAdjustFontSize={vi.fn()}
        {...props}
        {...extra}
      />
    </I18nextProvider>
  );
  const view = render(ui({}));
  await act(async () => {});
  return { ...view, rerenderWith: (extra: Partial<Parameters<typeof MarkdownViewerPane>[0]>) => view.rerender(ui(extra)) };
}

const scrollerOf = () => screen.getByTestId('md-article').parentElement as HTMLElement;

describe('Markdown reader work per interaction stays logarithmic', () => {
  let layout: ReturnType<typeof installCountingLayout>;

  beforeEach(() => {
    layout = installCountingLayout();
  });

  afterEach(() => {
    layout.uninstall();
    vi.restoreAllMocks();
  });

  it('updates progress and the current outline entry with a handful of layout reads per frame', async () => {
    await renderPane();
    const scroller = scrollerOf();
    await nextFrame();

    layout.counter.calls = 0;
    fireEvent.wheel(scroller, { deltaY: 100 });
    scroller.scrollTop = 756 * PX_PER_LINE;
    // Many scroll events in one frame are handled once.
    for (let i = 0; i < 10; i++) fireEvent.scroll(scroller);
    await nextFrame();

    expect(layout.counter.calls).toBeLessThanOrEqual(30);
    // The heading at line 750 is 6 lines (120 px) above the top: it is the current section.
    // (Walking the outline from the top, as before, would read ~75 headings per event.)
    expect(screen.getByTestId('md-toc-item-ov-md-h-75')).toHaveAttribute('aria-current', 'location');
    expect(screen.getByTestId('md-progress-bar').getAttribute('title')).toMatch(/^\d+%$/);
  });

  it('captures the reading position after scrolling with O(log n) measurements', async () => {
    const onAnchor = vi.fn();
    await renderPane({ onReaderAnchorChange: onAnchor, tocOpen: false });
    const scroller = scrollerOf();
    await nextFrame();

    fireEvent.wheel(scroller, { deltaY: 100 });
    scroller.scrollTop = 821 * PX_PER_LINE + 10;
    fireEvent.scroll(scroller);
    await nextFrame();
    layout.counter.calls = 0;
    await waitFor(() => expect(onAnchor).toHaveBeenCalledTimes(1));

    expect(onAnchor).toHaveBeenCalledWith({ line: 821, nth: 0, ratio: 0.5, topLine: 821 });
    expect(layout.counter.calls).toBeLessThanOrEqual(20);
  });

  it('restores and re-applies a position with O(log n) measurements, once per frame for bursts', async () => {
    layout.counter.calls = 0;
    await renderPane({
      html: `<p data-source-line="0"><img src="omniview-md-rel://a.png" alt="" /></p>${largeDocument().slice(
        largeDocument().indexOf('<p data-source-line="1">'),
      )}`,
      restoreTarget: { kind: 'line', line: 600 },
      restoreKey: 1,
      tocOpen: false,
    });
    const scroller = scrollerOf();
    expect(scroller.scrollTop).toBe(600 * PX_PER_LINE);

    // A burst of image loads moves the content: one immediate re-apply, one more at the frame.
    const article = screen.getByTestId('md-article');
    article.setAttribute('data-test-shift', '300');
    layout.counter.calls = 0;
    act(() => {
      for (let i = 0; i < 50; i++) article.querySelector('img')!.dispatchEvent(new Event('load'));
    });
    expect(scroller.scrollTop).toBe(600 * PX_PER_LINE + 300);
    await nextFrame();
    expect(layout.counter.calls).toBeLessThanOrEqual(40);
  });

  it('runs one search pass for a burst of keystrokes', async () => {
    const onCount = vi.fn();
    const { rerenderWith } = await renderPane({ onReaderSearchCountChange: onCount, tocOpen: false });
    const walkers = vi.spyOn(document, 'createTreeWalker');
    for (const query of ['B', 'Bl', 'Blo', 'Bloc', 'Block 999']) rerenderWith({ searchQuery: query });
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(1));
    expect(walkers).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('md-search-hit')).toHaveTextContent('Block 999');
  });
});

describe('lazy code highlighting', () => {
  const observers: Array<{ callback: IntersectionObserverCallback; targets: Set<Element> }> = [];

  beforeEach(() => {
    observers.length = 0;
    class FakeIntersectionObserver {
      private readonly entry: { callback: IntersectionObserverCallback; targets: Set<Element> };
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback, targets: new Set() };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.add(target);
      }
      unobserve(target: Element) {
        this.entry.targets.delete(target);
      }
      disconnect() {
        this.entry.targets.clear();
      }
    }
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const CODE_HTML = [0, 1, 2]
    .map(
      (i) =>
        `<pre data-source-line="${i * 10}"><code class="language-rs">fn f${i}() { let x = "s"; }</code></pre>`,
    )
    .join('');

  /** Reports `pre` as scrolled into reach. */
  function intersect(pre: Element) {
    const observer = observers.find((o) => o.targets.has(pre))!;
    act(() => {
      observer.callback(
        [{ target: pre, isIntersecting: true } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
  }

  it('highlights a code block only when it comes into view, and every block before printing', async () => {
    await renderPane({ html: CODE_HTML, tocOpen: false });
    const blocks = Array.from(screen.getByTestId('md-article').querySelectorAll('pre'));
    // Headers (language badge, copy) are there right away; tokens are not.
    expect(screen.getAllByTestId('md-code-copy-btn')).toHaveLength(3);
    expect(document.querySelectorAll('.ov-syn-keyword')).toHaveLength(0);

    intersect(blocks[1]);
    expect(blocks[1].querySelector('code')).toHaveAttribute('data-md-highlighted');
    expect(blocks[1].querySelector('.ov-syn-keyword')).toHaveTextContent('fn');
    expect(blocks[1].querySelector('.ov-syn-string')).toHaveTextContent('"s"');
    // Shared classes, no inline style per token.
    expect(blocks[1].querySelector('code span[style]')).toBeNull();
    expect(blocks[0].querySelector('code')).not.toHaveAttribute('data-md-highlighted');

    act(() => {
      window.dispatchEvent(new Event('beforeprint'));
    });
    for (const pre of blocks) expect(pre.querySelector('code')).toHaveAttribute('data-md-highlighted');
    expect(blocks[2].textContent).toContain('fn f2() { let x = "s"; }');
  });

  it('keeps search highlights: a block holding them is highlighted once the search is cleared', async () => {
    const { rerenderWith } = await renderPane({ html: CODE_HTML, tocOpen: false });
    const pre = screen.getByTestId('md-article').querySelectorAll('pre')[0];
    rerenderWith({ searchQuery: 'f0' });
    await waitFor(() => expect(pre.querySelector('mark.ov-md-hit')).not.toBeNull());

    intersect(pre);
    expect(pre.querySelector('code')).not.toHaveAttribute('data-md-highlighted');
    expect(pre.querySelector('mark.ov-md-hit')).toHaveTextContent('f0');

    rerenderWith({ searchQuery: '' });
    await waitFor(() => expect(pre.querySelector('mark.ov-md-hit')).toBeNull());
    intersect(pre);
    expect(pre.querySelector('code')).toHaveAttribute('data-md-highlighted');
  });
});

describe('block index', () => {
  it('leaves out blocks hidden in closed <details> and out-of-order lines', () => {
    const article = document.createElement('article');
    article.innerHTML = [
      '<p data-source-line="0">a</p>',
      '<details><summary data-source-line="2">More</summary>',
      '<p data-source-line="4">hidden</p><h2 id="ov-md-h-0">Hidden heading</h2></details>',
      '<p data-source-line="1">forged earlier line</p>',
      '<details open><summary>Open</summary><p data-source-line="6">shown</p></details>',
      '<h2 id="ov-md-h-1" data-source-line="8">Shown heading</h2>',
    ].join('');
    expect(buildSourceBlockIndex(article).lines).toEqual([0, 2, 6, 8]);
    expect(buildHeadingIndex(article).map((h) => h.id)).toEqual(['ov-md-h-1']);
    const hidden = article.querySelector('[data-source-line="4"]')!;
    expect(isInClosedDetails(hidden, article)).toBe(true);
    article.querySelector('details')!.setAttribute('open', '');
    expect(isInClosedDetails(hidden, article)).toBe(false);
    expect(buildSourceBlockIndex(article).lines).toEqual([0, 2, 4, 6, 8]);
  });

  it('compares anchors by position', () => {
    const anchor = { line: 3, nth: 0, ratio: 0.25, topLine: 4 };
    expect(sameReaderAnchor(anchor, { ...anchor })).toBe(true);
    expect(sameReaderAnchor(anchor, { ...anchor, ratio: 0.26 })).toBe(false);
    expect(sameReaderAnchor(anchor, null)).toBe(false);
    expect(sameReaderAnchor(null, null)).toBe(true);
  });
});
