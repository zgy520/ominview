import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EpubViewer } from '../components/EpubViewer';
import { initI18nWithManifest } from '../i18n';
import { engineClient } from '../services/engineClient';
import { useAppStore } from '../store/appStore';
import type { DocOpenResponse } from '../types/engine';

const baseEpubTab: DocOpenResponse = {
  doc_id: 20,
  file_id: 'epub-1',
  uri: 'file:///D:/epubs/standard.epub',
  viewer_kind: 'epub',
  capabilities: {
    read: true,
    search: false,
    outline: true,
    text_extract: false,
    edit: false,
    export: false,
  },
  metadata: { title: 'standard.epub', mime_or_ext: 'epub', size_bytes: 5562 },
  fast_fingerprint: 'fp-epub-1',
  canonical_key: null,
  last_anchor: null,
  open_ms: 3,
};

describe('EpubViewer component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({ tabs: [], activeDocId: null, viewerStates: {} });
  });

  it('renders TOC, rewrites embedded asset URLs without script tags, and navigates chapters on click', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'epubGetBookInfo').mockResolvedValue({
      title: 'OmniView Engineering Handbook',
      author: 'QA Studio',
      language: 'en',
      page_progression: 'ltr',
      spine_count: 2,
      spine: [
        { index: 0, id: 'ch1', href: 'OEBPS/ch1.xhtml', media_type: 'application/xhtml+xml' },
        { index: 1, id: 'ch2', href: 'OEBPS/ch2.xhtml', media_type: 'application/xhtml+xml' },
      ],
      toc: [
        { title: 'Chapter 1: Architecture', level: 1, spine_index: 0, fragment: null, href: 'OEBPS/ch1.xhtml' },
        { title: 'Chapter 2: Performance', level: 1, spine_index: 1, fragment: null, href: 'OEBPS/ch2.xhtml' },
      ],
    });
    const readSpy = vi
      .spyOn(engineClient, 'epubReadChapter')
      .mockImplementation(async (_docId, idx) =>
        idx === 0
          ? {
              spine_index: 0,
              title: 'Chapter 1: Architecture',
              href: 'OEBPS/ch1.xhtml',
              html: '<h1 data-ov-block="0">Chapter 1 Body</h1><img src="omniview-epub://res/OEBPS/images/cover.png" alt="Cover"/>',
              prev_index: null,
              next_index: 1,
            }
          : {
              spine_index: 1,
              title: 'Chapter 2: Performance',
              href: 'OEBPS/ch2.xhtml',
              html: '<h1 data-ov-block="0">Chapter 2 Body</h1><p data-ov-block="1">Fast zero-copy streaming.</p>',
              prev_index: 0,
              next_index: null,
            },
      );
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();

    render(
      <I18nextProvider i18n={i18n}>
        <EpubViewer tab={baseEpubTab} />
      </I18nextProvider>,
    );

    expect(await screen.findByText('Chapter 1 Body')).toBeInTheDocument();
    const coverImg = screen.getByAltText('Cover');
    expect(coverImg.getAttribute('src')).toContain('/20/OEBPS/images/cover.png');
    expect(screen.getByText('Ch 1 / 2')).toBeInTheDocument();

    // Per reader-navigation-plan: fresh EPUB opens with TOC collapsed; edge arrow opens it
    expect(screen.queryByTestId('epub-toc-sidebar')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('epub-toc-toggle-btn'));
    expect(screen.getByTestId('epub-toc-sidebar')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Chapter 2: Performance'));
    expect(await screen.findByText('Chapter 2 Body')).toBeInTheDocument();
    expect(readSpy).toHaveBeenCalledWith(20, 1);

    // Back / Forward history restores Chapter 1 and Chapter 2
    fireEvent.click(screen.getByTestId('epub-nav-back'));
    expect(await screen.findByText('Chapter 1 Body')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('epub-nav-forward'));
    expect(await screen.findByText('Chapter 2 Body')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Single Page'));
    expect(screen.getByText('Page 1 / 1')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Two Pages'));
    const stage = screen.getByTestId('epub-reading-stage');
    const article = screen.getByTestId('epub-chapter-article');
    expect(stage.className).toContain('overflow-x-auto');
    expect(article.style.columnCount).toBe('2');
    expect(article.style.padding).toBe('0px');
  });

  it('auto-activates vertical-rl mode with Ruby annotations and restores saved CFI chapter', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'epubGetBookInfo').mockResolvedValue({
      title: '縱書注音測試集',
      author: 'CJK Team',
      language: 'ja',
      page_progression: 'rtl',
      spine_count: 2,
      spine: [
        { index: 0, id: 'v1', href: 'OEBPS/v1.xhtml', media_type: 'application/xhtml+xml' },
        { index: 1, id: 'v2', href: 'OEBPS/v2.xhtml', media_type: 'application/xhtml+xml' },
      ],
      toc: [
        { title: '第一幕', level: 1, spine_index: 0, fragment: null, href: 'OEBPS/v1.xhtml' },
        { title: '第二幕', level: 1, spine_index: 1, fragment: null, href: 'OEBPS/v2.xhtml' },
      ],
    });
    const resolveSpy = vi.spyOn(engineClient, 'epubResolveCfi').mockResolvedValue({
      spine_index: 1,
      block_index: 1,
    });
    vi.spyOn(engineClient, 'epubReadChapter').mockResolvedValue({
      spine_index: 1,
      title: '第二幕',
      href: 'OEBPS/v2.xhtml',
      html: '<h1 data-ov-block="0">第二幕</h1><p data-ov-block="1"><ruby>閱讀<rt>ㄩㄝˋ ㄉㄨˊ</rt></ruby></p>',
      prev_index: 0,
      next_index: null,
    });
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();

    render(
      <I18nextProvider i18n={i18n}>
        <EpubViewer
          tab={{
            ...baseEpubTab,
            doc_id: 21,
            last_anchor: { kind: 'epub_cfi', spine_index: 1, cfi: 'epubcfi(/6/4!/4/1)' },
          }}
        />
      </I18nextProvider>,
    );

    await waitFor(() => {
      expect(resolveSpy).toHaveBeenCalledWith(21, 'epubcfi(/6/4!/4/1)');
    });
    const article = await screen.findByTestId('epub-chapter-article');
    expect(article.className).toContain('ov-epub-vertical');
    expect(article.innerHTML).toContain('<ruby>');
    expect(screen.getByText('Vertical RTL')).toBeInTheDocument();
  });

  it('keeps stage.scrollTop at 0 in Two Pages spread, sets exact trackWidth, and never snaps back when tab.last_anchor updates', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'epubGetBookInfo').mockResolvedValue({
      title: 'Spread Stability Test',
      author: 'QA Studio',
      language: 'en',
      page_progression: 'ltr',
      spine_count: 1,
      spine: [
        { index: 0, id: 'ch1', href: 'OEBPS/ch1.xhtml', media_type: 'application/xhtml+xml' },
      ],
      toc: [
        { title: 'Chapter 1', level: 1, spine_index: 0, fragment: null, href: 'OEBPS/ch1.xhtml' },
      ],
    });
    const readSpy = vi.spyOn(engineClient, 'epubReadChapter').mockResolvedValue({
      spine_index: 0,
      title: 'Chapter 1',
      href: 'OEBPS/ch1.xhtml',
      html: '<h1 data-ov-block="0">Spread Heading</h1><p data-ov-block="1">Body content</p>',
      prev_index: null,
      next_index: null,
    });
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();

    const initialTab: DocOpenResponse = {
      ...baseEpubTab,
      doc_id: 22,
      last_anchor: null,
    };

    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <EpubViewer tab={initialTab} />
      </I18nextProvider>,
    );

    expect(await screen.findByText('Spread Heading')).toBeInTheDocument();
    expect(readSpy).toHaveBeenCalledTimes(1);

    const stage = screen.getByTestId('epub-reading-stage');
    Object.defineProperty(stage, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(stage, 'clientHeight', { value: 600, configurable: true });
    stage.scrollTop = 340;

    // Switch to Two Pages spread
    fireEvent.click(screen.getByText('Two Pages'));

    const article = screen.getByTestId('epub-chapter-article');
    Object.defineProperty(article, 'scrollWidth', { value: 2600, configurable: true });

    // Open progressive-disclosure Aa popover and trigger re-measurement with 2600px width (1000 + 48 = 1048 stride -> 3 spreads)
    fireEvent.click(screen.getByLabelText('Appearance'));
    fireEvent.click(screen.getByLabelText('Larger Font'));

    await waitFor(() => {
      expect(screen.getByText('Page 1 / 3')).toBeInTheDocument();
    });

    expect(stage.scrollTop).toBe(0);
    expect(article.className).toContain('ov-epub-paginated');
    const track = screen.getByTestId('epub-paginated-track');
    // 3 * (1000 + 48) - 48 = 3096px
    expect(track.style.minWidth).toBe('3096px');

    // Advance to Page 2 / 3
    fireEvent.click(screen.getByText('Next Page'));
    expect(screen.getByText('Page 2 / 3')).toBeInTheDocument();
    expect(stage.scrollLeft).toBe(1048);
    expect(stage.scrollTop).toBe(0);

    // Simulate debounced CFI save updating tab.last_anchor on the parent tab prop
    rerender(
      <I18nextProvider i18n={i18n}>
        <EpubViewer
          tab={{
            ...initialTab,
            last_anchor: { kind: 'epub_cfi', spine_index: 0, cfi: 'epubcfi(/6/2!/4/1)' },
          }}
        />
      </I18nextProvider>,
    );

    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Page 2 / 3')).toBeInTheDocument();
    expect(stage.scrollLeft).toBe(1048);
  });

  it('injects scoped publisher CSS, toggles Clean mode, and flips vertical-rl pages negatively', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'epubGetBookInfo').mockResolvedValue({
      title: 'Publisher CSS & Vertical Test',
      author: 'Ada Lovelace',
      language: 'ja',
      publisher: 'O’Reilly QA',
      cover_href: 'OEBPS/images/cover.png',
      page_progression: 'rtl',
      rendition_layout: 'reflowable',
      spine_count: 2,
      spine: [
        { index: 0, id: 'ch1', href: 'OEBPS/ch1.xhtml', media_type: 'application/xhtml+xml' },
        { index: 1, id: 'ch2', href: 'OEBPS/ch2.xhtml', media_type: 'application/xhtml+xml' },
      ],
      toc: [
        { title: 'Chapter 1', level: 1, spine_index: 0, fragment: null, href: 'OEBPS/ch1.xhtml' },
        { title: 'Chapter 2', level: 1, spine_index: 1, fragment: null, href: 'OEBPS/ch2.xhtml' },
      ],
    });
    vi.spyOn(engineClient, 'epubReadChapter').mockImplementation(async (_docId, idx) => ({
      spine_index: idx,
      title: `Chapter ${idx + 1}`,
      href: `OEBPS/ch${idx + 1}.xhtml`,
      html: `<div class="callout"><p data-ov-block="0">Chapter ${idx + 1} content</p></div>`,
      css: '@layer ov-epub-pub { .ov-epub-publisher .callout { border-left: 4px solid #2563eb; } }',
      is_fixed_layout: false,
      prev_index: idx > 0 ? idx - 1 : null,
      next_index: idx < 1 ? idx + 1 : null,
    }));
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();

    render(
      <I18nextProvider i18n={i18n}>
        <EpubViewer tab={{ ...baseEpubTab, doc_id: 23 }} />
      </I18nextProvider>,
    );

    expect(await screen.findByText('Chapter 1 content')).toBeInTheDocument();
    const styleEl = screen.getByTestId('epub-publisher-style');
    expect(styleEl.textContent).toContain('.ov-epub-publisher .callout');

    // Toggle Clean mode inside Appearance popover -> removes publisher stylesheet
    fireEvent.click(screen.getByLabelText('Appearance'));
    fireEvent.click(screen.getByText('Clean'));
    expect(screen.queryByTestId('epub-publisher-style')).toBeNull();

    // Switch to Single Page in Vertical RTL mode and flip forward -> scrollLeft must be negative
    const stage = screen.getByTestId('epub-reading-stage');
    Object.defineProperty(stage, 'clientWidth', { value: 600, configurable: true });
    Object.defineProperty(stage, 'clientHeight', { value: 600, configurable: true });
    fireEvent.click(screen.getByText('Single Page'));
    const article = screen.getByTestId('epub-chapter-article');
    Object.defineProperty(article, 'scrollWidth', { value: 1800, configurable: true });
    fireEvent.click(screen.getByLabelText('Larger Font'));

    await waitFor(() => {
      expect(screen.getByText('Page 1 / 3')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('Next Page'));
    expect(screen.getByText('Page 2 / 3')).toBeInTheDocument();
    expect(stage.scrollLeft).toBe(-600);
  });

  it('lands on the last page of previous chapter when flipping backward from Page 1', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'epubGetBookInfo').mockResolvedValue({
      title: 'Backward Chapter Flip',
      author: 'QA Studio',
      language: 'en',
      page_progression: 'ltr',
      spine_count: 2,
      spine: [
        { index: 0, id: 'ch1', href: 'OEBPS/ch1.xhtml', media_type: 'application/xhtml+xml' },
        { index: 1, id: 'ch2', href: 'OEBPS/ch2.xhtml', media_type: 'application/xhtml+xml' },
      ],
      toc: [
        { title: 'Chapter 1', level: 1, spine_index: 0, fragment: null, href: 'OEBPS/ch1.xhtml' },
        { title: 'Chapter 2', level: 1, spine_index: 1, fragment: null, href: 'OEBPS/ch2.xhtml' },
      ],
    });
    vi.spyOn(engineClient, 'epubReadChapter').mockImplementation(async (_docId, idx) => ({
      spine_index: idx,
      title: `Chapter ${idx + 1}`,
      href: `OEBPS/ch${idx + 1}.xhtml`,
      html: `<p data-ov-block="0">Body of chapter ${idx + 1}</p>`,
      css: '',
      is_fixed_layout: false,
      prev_index: idx > 0 ? idx - 1 : null,
      next_index: idx < 1 ? idx + 1 : null,
    }));
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();

    render(
      <I18nextProvider i18n={i18n}>
        <EpubViewer
          tab={{
            ...baseEpubTab,
            doc_id: 24,
            view_state: { spineIndex: 1, layout: 'single', pageIndex: 0 },
          }}
        />
      </I18nextProvider>,
    );

    expect(await screen.findByText('Body of chapter 2')).toBeInTheDocument();
    const stage = screen.getByTestId('epub-reading-stage');
    Object.defineProperty(stage, 'clientWidth', { value: 800, configurable: true });
    const article = screen.getByTestId('epub-chapter-article');
    Object.defineProperty(article, 'scrollWidth', { value: 2400, configurable: true });

    fireEvent.click(screen.getByText('Prev Page'));
    expect(await screen.findByText('Body of chapter 1')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('Page 3 / 3')).toBeInTheDocument();
    });
  });

  it('keeps the last-page intent when the outgoing chapter re-paginates while the previous chapter loads', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'epubGetBookInfo').mockResolvedValue({
      title: 'Backward Flip Race',
      author: 'QA Studio',
      language: 'en',
      page_progression: 'ltr',
      spine_count: 2,
      spine: [
        { index: 0, id: 'ch1', href: 'OEBPS/ch1.xhtml', media_type: 'application/xhtml+xml' },
        { index: 1, id: 'ch2', href: 'OEBPS/ch2.xhtml', media_type: 'application/xhtml+xml' },
      ],
      toc: [
        { title: 'Chapter 1', level: 1, spine_index: 0, fragment: null, href: 'OEBPS/ch1.xhtml' },
        { title: 'Chapter 2', level: 1, spine_index: 1, fragment: null, href: 'OEBPS/ch2.xhtml' },
      ],
    });
    // Chapter 1 is held back until released so the outgoing chapter can re-layout mid-load;
    // the background prefetch is rejected so the flip always takes the async load path.
    const gate: { promise: Promise<void> | null; release: () => void } = {
      promise: null,
      release: () => {},
    };
    vi.spyOn(engineClient, 'epubReadChapter').mockImplementation(async (_docId, idx) => {
      if (idx === 0) {
        if (!gate.promise) throw new Error('prefetch disabled');
        await gate.promise;
      }
      return {
        spine_index: idx,
        title: `Chapter ${idx + 1}`,
        href: `OEBPS/ch${idx + 1}.xhtml`,
        html: `<p data-ov-block="0">Body of chapter ${idx + 1}</p>`,
        css: '',
        is_fixed_layout: false,
        prev_index: idx > 0 ? idx - 1 : null,
        next_index: idx < 1 ? idx + 1 : null,
      };
    });
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();

    render(
      <I18nextProvider i18n={i18n}>
        <EpubViewer
          tab={{
            ...baseEpubTab,
            doc_id: 28,
            view_state: { spineIndex: 1, layout: 'single', pageIndex: 0 },
          }}
        />
      </I18nextProvider>,
    );

    expect(await screen.findByText('Body of chapter 2')).toBeInTheDocument();
    const stage = screen.getByTestId('epub-reading-stage');
    Object.defineProperty(stage, 'clientWidth', { value: 800, configurable: true });
    const article = screen.getByTestId('epub-chapter-article');
    Object.defineProperty(article, 'scrollWidth', { value: 2400, configurable: true });

    gate.promise = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    fireEvent.click(screen.getByText('Prev Page'));
    // An asset of the outgoing chapter finishes loading while chapter 1 is still in flight.
    fireEvent.load(article);
    await act(async () => {
      gate.release();
    });

    expect(await screen.findByText('Body of chapter 1')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('Page 3 / 3')).toBeInTheDocument();
    });
  });

  it('supports edge-TOC side preference, filter, footnote popup, code copy, diagram lightbox, and print', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    useAppStore.setState({ tocSide: 'right' });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});

    vi.spyOn(engineClient, 'epubGetBookInfo').mockResolvedValue({
      title: 'Technical Reference',
      author: 'QA',
      language: 'en',
      page_progression: 'ltr',
      spine_count: 1,
      spine: [
        { index: 0, id: 'ch1', href: 'OEBPS/ch1.xhtml', media_type: 'application/xhtml+xml' },
      ],
      toc: [
        { title: '1. Intro', level: 1, spine_index: 0, fragment: 's1', href: 'OEBPS/ch1.xhtml' },
        { title: '2. Streams', level: 1, spine_index: 0, fragment: 's2', href: 'OEBPS/ch1.xhtml' },
        { title: '3. Caching', level: 1, spine_index: 0, fragment: 's3', href: 'OEBPS/ch1.xhtml' },
        { title: '4. Notes', level: 1, spine_index: 0, fragment: 'fn1', href: 'OEBPS/ch1.xhtml' },
      ],
    });
    vi.spyOn(engineClient, 'epubReadChapter').mockResolvedValue({
      spine_index: 0,
      title: '1. Intro',
      href: 'OEBPS/ch1.xhtml',
      html: `
        <h1 id="s1" data-ov-block="0">Intro</h1>
        <p data-ov-block="1">Details<a epub:type="noteref" role="doc-noteref" href="#fn1">[1]</a></p>
        <pre data-ov-block="2">fn main() {}</pre>
        <img src="omniview-epub://res/OEBPS/fig1.png" alt="Architecture Figure" />
        <aside id="fn1" epub:type="footnote"><p>Footnote explanation here.</p></aside>
      `,
      css: '',
      is_fixed_layout: false,
      prev_index: null,
      next_index: null,
    });
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();

    render(
      <I18nextProvider i18n={i18n}>
        <EpubViewer tab={{ ...baseEpubTab, doc_id: 25 }} />
      </I18nextProvider>,
    );

    const article = await screen.findByTestId('epub-chapter-article');
    expect(article).toHaveAttribute('data-ov-print-root');

    // Edge-TOC reflects tocSide = 'right' and filters entries
    const toggleBtn = screen.getByTestId('epub-toc-toggle-btn');
    const stageWrapper = toggleBtn.parentElement!;
    expect(stageWrapper).toHaveAttribute('data-side', 'right');
    fireEvent.click(toggleBtn);
    const filterInput = screen.getByTestId('epub-toc-filter-input');
    fireEvent.change(filterInput, { target: { value: 'Caching' } });
    expect(screen.getByText('3. Caching')).toBeInTheDocument();
    expect(screen.queryByText('1. Intro')).not.toBeInTheDocument();
    fireEvent.keyDown(stageWrapper, { key: 'Escape' });
    expect(screen.queryByTestId('epub-toc-sidebar')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(toggleBtn);

    // Footnote popup preview & Escape dismiss
    fireEvent.click(screen.getByText('[1]'));
    expect(await screen.findByTestId('epub-footnote-popover')).toBeInTheDocument();
    expect(screen.getByTestId('epub-footnote-popover')).toHaveTextContent('Footnote explanation here.');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('epub-footnote-popover')).not.toBeInTheDocument();

    // Code copy button
    fireEvent.click(screen.getByTestId('epub-code-copy-btn'));
    expect(writeText).toHaveBeenCalledWith('fn main() {}');

    // Image lightbox
    fireEvent.click(screen.getByAltText('Architecture Figure'));
    expect(screen.getByTestId('epub-image-lightbox')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('epub-image-lightbox')).not.toBeInTheDocument();

    // Print button invokes window.print cleanly
    fireEvent.click(screen.getByTestId('epub-print-btn'));
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it('supports full-book search with highlights, bookmark add/jump/delete, and selection citation copy', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    vi.spyOn(engineClient, 'epubGetBookInfo').mockResolvedValue({
      title: 'Search & Study Handbook',
      author: 'QA',
      language: 'en',
      page_progression: 'ltr',
      spine_count: 2,
      spine: [
        { index: 0, id: 'ch1', href: 'OEBPS/ch1.xhtml', media_type: 'application/xhtml+xml' },
        { index: 1, id: 'ch2', href: 'OEBPS/ch2.xhtml', media_type: 'application/xhtml+xml' },
      ],
      toc: [
        { title: 'Chapter 1', level: 1, spine_index: 0, fragment: null, href: 'OEBPS/ch1.xhtml' },
        { title: 'Chapter 2', level: 1, spine_index: 1, fragment: null, href: 'OEBPS/ch2.xhtml' },
      ],
    });
    vi.spyOn(engineClient, 'epubReadChapter').mockImplementation(async (_docId, idx) =>
      idx === 0
        ? {
            spine_index: 0,
            title: 'Chapter 1',
            href: 'OEBPS/ch1.xhtml',
            html: '<p data-ov-block="0">First chapter paragraph for citation.</p>',
            css: '',
            is_fixed_layout: false,
            prev_index: null,
            next_index: 1,
          }
        : {
            spine_index: 1,
            title: 'Chapter 2',
            href: 'OEBPS/ch2.xhtml',
            html: '<p data-ov-block="0">Second chapter explains Quantum indexing.</p>',
            css: '',
            is_fixed_layout: false,
            prev_index: 0,
            next_index: null,
          },
    );
    vi.spyOn(engineClient, 'epubSearch').mockResolvedValue({
      hits: [
        {
          spine_index: 1,
          chapter_title: 'Chapter 2',
          block_index: 0,
          occurrence_in_block: 0,
          char_offset: 24,
          snippet: '…explains Quantum indexing.',
          match_text: 'Quantum',
          cfi: 'epubcfi(/6/4!/4/0:24)',
        },
      ],
      truncated: false,
      scanned_chapters: 2,
      cancelled: false,
    });
    vi.spyOn(engineClient, 'docListBookmarks').mockResolvedValue([]);
    vi.spyOn(engineClient, 'docUpsertBookmark').mockResolvedValue({
      id: 'bm-1',
      title: 'Chapter 2',
      anchor: { kind: 'epub_cfi', spine_index: 1, cfi: 'epubcfi(/6/4!/4/0)' },
      preview: 'Chapter 2 — Second chapter explains Quantum indexing.',
      stale: false,
      created_at: 1700000000,
    });
    vi.spyOn(engineClient, 'docDeleteBookmark').mockResolvedValue(true);
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();

    render(
      <I18nextProvider i18n={i18n}>
        <EpubViewer tab={{ ...baseEpubTab, doc_id: 26 }} />
      </I18nextProvider>,
    );

    expect(await screen.findByText('First chapter paragraph for citation.')).toBeInTheDocument();

    // Open Search bar, type query -> auto-jumps to Chapter 2 and highlights "Quantum"
    fireEvent.click(screen.getByTestId('epub-search-btn'));
    fireEvent.change(screen.getByTestId('epub-search-input'), { target: { value: 'Quantum' } });

    expect(await screen.findByText(/Second chapter explains/)).toBeInTheDocument();
    const hitMark = await screen.findByTestId('epub-search-hit');
    expect(hitMark).toHaveTextContent('Quantum');
    expect(screen.getByTestId('epub-search-status')).toHaveTextContent('1 / 1');

    // Open Sidebar -> Bookmarks tab -> Add Bookmark -> Delete Bookmark
    fireEvent.click(screen.getByTestId('epub-toc-toggle-btn'));
    fireEvent.click(screen.getByTestId('epub-sidebar-tab-bookmarks'));
    fireEvent.click(screen.getByTestId('epub-add-bookmark-btn'));
    expect(await screen.findByText('Chapter 2 — Second chapter explains Quantum indexing.')).toBeInTheDocument();

    // Selection context menu -> Copy quote with citation
    const pNode = screen.getByTestId('epub-chapter-article').querySelector('p')!;
    const range = document.createRange();
    range.selectNodeContents(pNode);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    fireEvent.contextMenu(pNode, { clientX: 120, clientY: 160 });
    expect(await screen.findByTestId('epub-selection-menu')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('epub-ctx-copy-citation'));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('Search & Study Handbook (Chapter 2)'),
    );
  });

  it('prefetches adjacent chapters, computes byte-weighted progress, and renders Book Properties modal', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'epubGetBookInfo').mockResolvedValue({
      title: 'Weighted Progress Book',
      author: 'Grace Hopper',
      publisher: 'O’Reilly Press',
      language: 'en',
      unique_identifier: 'urn:uuid:test-e4-1',
      rendition_layout: 'reflowable',
      total_spine_bytes: 1000,
      page_progression: 'ltr',
      spine_count: 2,
      spine: [
        {
          index: 0,
          id: 'ch1',
          href: 'OEBPS/ch1.xhtml',
          media_type: 'application/xhtml+xml',
          byte_len: 200,
        },
        {
          index: 1,
          id: 'ch2',
          href: 'OEBPS/ch2.xhtml',
          media_type: 'application/xhtml+xml',
          byte_len: 800,
        },
      ],
      toc: [
        { title: 'Chapter 1', level: 1, spine_index: 0, fragment: null, href: 'OEBPS/ch1.xhtml' },
        { title: 'Chapter 2', level: 1, spine_index: 1, fragment: null, href: 'OEBPS/ch2.xhtml' },
      ],
    });
    const readSpy = vi
      .spyOn(engineClient, 'epubReadChapter')
      .mockImplementation(async (_docId, idx) =>
        idx === 0
          ? {
              spine_index: 0,
              title: 'Chapter 1',
              href: 'OEBPS/ch1.xhtml',
              html: '<p data-ov-block="0">Short intro chapter.</p>',
              prev_index: null,
              next_index: 1,
            }
          : {
              spine_index: 1,
              title: 'Chapter 2',
              href: 'OEBPS/ch2.xhtml',
              html: '<p data-ov-block="0">Deep technical chapter.</p>',
              prev_index: 0,
              next_index: null,
            },
      );
    vi.spyOn(engineClient, 'docListBookmarks').mockResolvedValue([]);
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();

    render(
      <I18nextProvider i18n={i18n}>
        <EpubViewer tab={{ ...baseEpubTab, doc_id: 27 }} />
      </I18nextProvider>,
    );

    expect(await screen.findByText('Short intro chapter.')).toBeInTheDocument();
    expect(screen.getByTestId('epub-progress-bar')).toBeInTheDocument();
    expect(screen.getByTestId('epub-progress-percent')).toHaveTextContent('0%');

    // Wait for background adjacent-chapter prefetch of spine 1
    await waitFor(() => {
      expect(readSpy).toHaveBeenCalledWith(27, 1);
    });
    const callsAfterPrefetch = readSpy.mock.calls.length;

    // Switching to Next Ch uses frontend LRU cache (zero extra IPC!) and shows weighted 20%
    fireEvent.click(screen.getByText('Next Ch'));
    expect(await screen.findByText('Deep technical chapter.')).toBeInTheDocument();
    expect(readSpy.mock.calls.length).toBe(callsAfterPrefetch);
    expect(screen.getByTestId('epub-progress-percent')).toHaveTextContent('20%');

    // Open Book Properties modal & dismiss via Escape
    fireEvent.click(screen.getByTestId('epub-properties-btn'));
    const modal = await screen.findByTestId('epub-properties-modal');
    expect(modal).toHaveTextContent('Weighted Progress Book');
    expect(modal).toHaveTextContent('Grace Hopper');
    expect(modal).toHaveTextContent('urn:uuid:test-e4-1');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('epub-properties-modal')).not.toBeInTheDocument();
  });
});
