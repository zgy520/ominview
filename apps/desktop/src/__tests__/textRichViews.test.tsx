import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { initI18nWithManifest } from '../i18n';
import { engineClient } from '../services/engineClient';
import { useAppStore } from '../store/appStore';
import type { DocOpenResponse } from '../types/engine';
import { TextViewer } from '../components/TextViewer';
import { MarkdownViewerPane } from '../components/text/MarkdownViewerPane';
import { resolveSyntaxLanguage, tokenizeSyntaxLine } from '../components/text/utils/syntaxHighlight';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAppStore.setState({
    tabs: [],
    activeDocId: null,
    viewerStates: {},
  });
});

function makeTab(docId: number, title: string, ext: string): DocOpenResponse {
  return {
    doc_id: docId,
    file_id: `rich-${docId}`,
    uri: `file:///D:/samples/${title}`,
    viewer_kind: 'text',
    capabilities: {
      read: true,
      search: true,
      outline: false,
      text_extract: true,
      edit: false,
      export: false,
    },
    metadata: { title, mime_or_ext: ext, size_bytes: 1024 },
    fast_fingerprint: `fp-rich-${docId}`,
    canonical_key: null,
    last_anchor: null,
    open_ms: 1,
  };
}

function mockClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  return writeText;
}

describe('TextViewer Rich Views: Syntax Highlight, JSON Tree, CSV Sticky Header, Markdown TOC', () => {
  it('does not show an empty outline for Markdown without headings, even with saved open state', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    render(<I18nextProvider i18n={i18n}>
      <MarkdownViewerPane docId={810} html="<p>Just a paragraph.</p>" fontSize={14}
        widthMode="standard" tocOpen onTocChange={vi.fn()} onAdjustFontSize={vi.fn()} />
    </I18nextProvider>);
    expect(screen.getByText('Just a paragraph.')).toBeVisible();
    expect(screen.queryByTestId('md-toc-toggle-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('markdown-toc-panel')).not.toBeInTheDocument();
  });
  it('tokenizes code languages cleanly and highlights Rust viewport lines in TextViewer', async () => {
    expect(resolveSyntaxLanguage('rs', 'main.rs')).toBe('rust');
    expect(resolveSyntaxLanguage('json', 'pkg.json')).toBe('json');
    expect(resolveSyntaxLanguage('sql', 'query.sql')).toBe('sql');

    const jsonTokens = tokenizeSyntaxLine('  "count": 42, // items', 'json');
    expect(jsonTokens.some((t) => t.kind === 'type' && t.text === '"count"')).toBe(true);
    expect(jsonTokens.some((t) => t.kind === 'number' && t.text === '42')).toBe(true);
    expect(jsonTokens.some((t) => t.kind === 'comment')).toBe(true);

    const sqlTokens = tokenizeSyntaxLine("select id from users where id = 7 -- ok", 'sql');
    expect(sqlTokens.some((t) => t.kind === 'keyword' && t.text === 'select')).toBe(true);
    expect(sqlTokens.some((t) => t.kind === 'number' && t.text === '7')).toBe(true);
    expect(sqlTokens.some((t) => t.kind === 'comment')).toBe(true);

    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    vi.spyOn(engineClient, 'onEngineEvent').mockResolvedValue(() => {});
    vi.spyOn(engineClient, 'docListBookmarks').mockResolvedValue([]);
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();
    vi.spyOn(engineClient, 'requestCancel').mockResolvedValue();
    vi.spyOn(engineClient, 'textGetInfo').mockResolvedValue({
      encoding: 'UTF-8',
      detected_encoding: 'UTF-8',
      total_lines: 2,
      file_size: 96,
      indexing_complete: true,
      is_markdown: false,
      is_csv: false,
      supported_encodings: ['UTF-8'],
    });
    vi.spyOn(engineClient, 'textReadViewport').mockResolvedValue({
      start_line: 0,
      total_lines: 2,
      indexing_complete: true,
      lines: [
        {
          line_number: 0,
          byte_offset: 0,
          text: 'pub fn hello() -> usize { 42 } // answer',
          truncated: false,
          total_line_bytes: 40,
        },
        {
          line_number: 1,
          byte_offset: 41,
          text: 'const MSG: &str = "OmniView";',
          truncated: false,
          total_line_bytes: 29,
        },
      ],
    });
    vi.spyOn(engineClient, 'textGetMinimap').mockResolvedValue({
      total_lines: 2,
      buckets: [{ start_line: 0, error_count: 0, warn_count: 0, match_count: 0 }],
      sampled: false,
      level_counts: { error: 0, warn: 0, info: 0, debug: 0, other: 2 },
      has_timestamps: false,
      has_stack_traces: false,
    });

    render(
      <I18nextProvider i18n={i18n}>
        <TextViewer tab={makeTab(801, 'lib.rs', 'rs')} />
      </I18nextProvider>,
    );

    const row0 = await screen.findByTestId('log-line-0');
    expect(row0.querySelector('[data-syn="keyword"]')).toHaveTextContent('pub');
    expect(row0.querySelector('[data-syn="number"]')).toHaveTextContent('42');
    expect(row0.querySelector('[data-syn="comment"]')).toHaveTextContent('// answer');

    const row1 = screen.getByTestId('log-line-1');
    expect(row1.querySelector('[data-syn="string"]')).toHaveTextContent('"OmniView"');
  });

  it('toggles JSON Tree view, hydrates truncated single-line JSON, filters nodes, and copies path & formatted JSON', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const writeText = mockClipboard();
    vi.spyOn(engineClient, 'onEngineEvent').mockResolvedValue(() => {});
    vi.spyOn(engineClient, 'docListBookmarks').mockResolvedValue([]);
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();
    vi.spyOn(engineClient, 'requestCancel').mockResolvedValue();

    const fullJson = JSON.stringify({
      service: 'billing',
      retries: 3,
      endpoints: [{ host: 'api.internal', active: true }],
    });

    vi.spyOn(engineClient, 'textGetInfo').mockResolvedValue({
      encoding: 'UTF-8',
      detected_encoding: 'UTF-8',
      total_lines: 1,
      file_size: fullJson.length,
      indexing_complete: true,
      is_markdown: false,
      is_csv: false,
      supported_encodings: ['UTF-8'],
    });
    vi.spyOn(engineClient, 'textReadViewport').mockResolvedValue({
      start_line: 0,
      total_lines: 1,
      indexing_complete: true,
      lines: [
        {
          line_number: 0,
          byte_offset: 0,
          text: fullJson.slice(0, 24),
          truncated: true,
          total_line_bytes: fullJson.length,
        },
      ],
    });
    const fullLineSpy = vi.spyOn(engineClient, 'textReadFullLine').mockResolvedValue({
      line_number: 0,
      byte_offset: 0,
      text: fullJson,
      truncated: false,
      total_line_bytes: fullJson.length,
    });
    vi.spyOn(engineClient, 'textGetMinimap').mockResolvedValue({
      total_lines: 1,
      buckets: [{ start_line: 0, error_count: 0, warn_count: 0, match_count: 0 }],
      sampled: false,
      level_counts: { error: 0, warn: 0, info: 0, debug: 0, other: 1 },
      has_timestamps: false,
      has_stack_traces: false,
    });

    render(
      <I18nextProvider i18n={i18n}>
        <TextViewer tab={makeTab(802, 'config.json', 'json')} />
      </I18nextProvider>,
    );

    const toggleBtn = await screen.findByTestId('json-tree-toggle-btn');
    fireEvent.click(toggleBtn);

    expect(await screen.findByTestId('json-tree-view')).toBeInTheDocument();
    expect(fullLineSpy).toHaveBeenCalled();
    expect(screen.getByText('"billing"')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('json-copy-path-$.service'));
    expect(writeText).toHaveBeenCalledWith('$.service');

    fireEvent.click(screen.getByTestId('json-pretty-copy-btn'));
    expect(writeText).toHaveBeenCalledWith(JSON.stringify(JSON.parse(fullJson), null, 2));

    fireEvent.change(screen.getByTestId('json-tree-filter-input'), {
      target: { value: 'api.internal' },
    });
    expect(screen.getByText('"api.internal"')).toBeInTheDocument();
    expect(screen.queryByText('"billing"')).not.toBeInTheDocument();
  });

  it('renders sticky CSV header without duplicating row 0 and inspects & copies clicked cells', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const writeText = mockClipboard();
    vi.spyOn(engineClient, 'onEngineEvent').mockResolvedValue(() => {});
    vi.spyOn(engineClient, 'docListBookmarks').mockResolvedValue([]);
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();
    vi.spyOn(engineClient, 'requestCancel').mockResolvedValue();
    vi.spyOn(engineClient, 'textGetInfo').mockResolvedValue({
      encoding: 'UTF-8',
      detected_encoding: 'UTF-8',
      total_lines: 3,
      file_size: 120,
      indexing_complete: true,
      is_markdown: false,
      is_csv: true,
      supported_encodings: ['UTF-8'],
    });
    vi.spyOn(engineClient, 'textReadViewport').mockResolvedValue({
      start_line: 0,
      total_lines: 3,
      indexing_complete: true,
      lines: [
        { line_number: 0, byte_offset: 0, text: 'Name,City,Note', truncated: false, total_line_bytes: 14 },
        { line_number: 1, byte_offset: 15, text: 'Alice,"Tokyo, JP",VIP customer', truncated: false, total_line_bytes: 30 },
        { line_number: 2, byte_offset: 46, text: 'Bob,Berlin,Standard', truncated: false, total_line_bytes: 19 },
      ],
    });
    vi.spyOn(engineClient, 'textGetMinimap').mockResolvedValue({
      total_lines: 3,
      buckets: [{ start_line: 0, error_count: 0, warn_count: 0, match_count: 0 }],
      sampled: false,
      level_counts: { error: 0, warn: 0, info: 0, debug: 0, other: 3 },
      has_timestamps: false,
      has_stack_traces: false,
    });

    render(
      <I18nextProvider i18n={i18n}>
        <TextViewer tab={makeTab(803, 'users.csv', 'csv')} />
      </I18nextProvider>,
    );

    expect(await screen.findByText(/Alice/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Table View' }));

    expect(await screen.findByTestId('csv-sticky-thead')).toBeInTheDocument();
    expect(screen.getByTestId('csv-th-0')).toHaveTextContent('Name');
    expect(screen.getByTestId('csv-th-1')).toHaveTextContent('City');
    expect(screen.queryByTestId('csv-cell-0-0')).not.toBeInTheDocument();

    // Click cell (row 1, col 1) -> shows full value in formula bar and copies
    fireEvent.click(screen.getByTestId('csv-cell-1-1'));
    expect(screen.getByTestId('csv-cell-full-value')).toHaveTextContent('Tokyo, JP');
    fireEvent.click(screen.getByTestId('csv-cell-copy-btn'));
    expect(writeText).toHaveBeenCalledWith('Tokyo, JP');

    // Uncheck "First row as header" -> falls back to Col 1/Col 2 and renders row 0 as data
    fireEvent.click(screen.getByTestId('csv-header-toggle'));
    expect(screen.getByTestId('csv-th-0')).toHaveTextContent('Col 1');
    expect(screen.getByTestId('csv-cell-0-0')).toHaveTextContent('Name');
  });

  it('renders Markdown TOC sidebar, jumps to headings, and copies fenced code blocks', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const writeText = mockClipboard();
    vi.spyOn(engineClient, 'onEngineEvent').mockResolvedValue(() => {});
    vi.spyOn(engineClient, 'docListBookmarks').mockResolvedValue([]);
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();
    vi.spyOn(engineClient, 'requestCancel').mockResolvedValue();
    vi.spyOn(engineClient, 'textGetInfo').mockResolvedValue({
      encoding: 'UTF-8',
      detected_encoding: 'UTF-8',
      total_lines: 4,
      file_size: 160,
      indexing_complete: true,
      is_markdown: true,
      is_csv: false,
      supported_encodings: ['UTF-8'],
    });
    vi.spyOn(engineClient, 'textReadViewport').mockResolvedValue({
      start_line: 0,
      total_lines: 4,
      indexing_complete: true,
      lines: [
        { line_number: 0, byte_offset: 0, text: '# Architecture', truncated: false, total_line_bytes: 14 },
        { line_number: 1, byte_offset: 15, text: '## Storage', truncated: false, total_line_bytes: 10 },
      ],
    });
    vi.spyOn(engineClient, 'textRenderMarkdown').mockResolvedValue(
      '<h1 id="ov-md-h-0">Architecture</h1><h2 id="ov-md-h-1">Storage</h2><pre><code class="language-ts">const x = 1;\n</code></pre>',
    );
    vi.spyOn(engineClient, 'textGetMinimap').mockResolvedValue({
      total_lines: 4,
      buckets: [{ start_line: 0, error_count: 0, warn_count: 0, match_count: 0 }],
      sampled: false,
      level_counts: { error: 0, warn: 0, info: 0, debug: 0, other: 4 },
      has_timestamps: false,
      has_stack_traces: false,
    });

    render(
      <I18nextProvider i18n={i18n}>
        <TextViewer tab={makeTab(804, 'README.md', 'md')} />
      </I18nextProvider>,
    );

    const toggle = await screen.findByRole('button', { name: 'Show table of contents' });
    fireEvent.mouseOver(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('markdown-toc-panel')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(await screen.findByTestId('markdown-toc-panel')).toBeInTheDocument();
    expect(screen.getByTestId('md-toc-item-ov-md-h-0')).toHaveTextContent('Architecture');
    expect(screen.getByTestId('md-toc-item-ov-md-h-1')).toHaveTextContent('Storage');
    const heading = screen.getByRole('heading', { name: 'Storage' });
    heading.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByTestId('md-toc-item-ov-md-h-1'));
    expect(heading.scrollIntoView).toHaveBeenCalledOnce();
    expect(toggle).toHaveAccessibleName('Hide table of contents');

    // Toggle TOC closed and back open
    fireEvent.click(screen.getByTestId('md-toc-toggle-btn'));
    expect(screen.queryByTestId('markdown-toc-panel')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('md-toc-toggle-btn'));
    expect(await screen.findByTestId('markdown-toc-panel')).toBeInTheDocument();

    fireEvent.keyDown(screen.getByTestId('md-toc-item-ov-md-h-1'), { key: 'Escape' });
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    // Code block header shows language badge and copy button copies raw fenced code
    await waitFor(() => {
      expect(screen.getByTestId('md-code-copy-btn')).toBeInTheDocument();
    });
    expect(screen.getByTestId('md-code-lang-badge')).toHaveTextContent('ts');
    fireEvent.click(screen.getByTestId('md-code-copy-btn'));
    expect(writeText).toHaveBeenCalledWith('const x = 1;\n');
  });

  it('supports Markdown P0+P1 reader features: frontmatter, alerts, local image lightbox, width modes, TOC filter, in-reader search, print, and truncation banner', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    vi.spyOn(engineClient, 'onEngineEvent').mockResolvedValue(() => {});
    vi.spyOn(engineClient, 'docListBookmarks').mockResolvedValue([]);
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();
    vi.spyOn(engineClient, 'requestCancel').mockResolvedValue();
    vi.spyOn(engineClient, 'textSearch').mockResolvedValue();
    vi.spyOn(engineClient, 'textGetInfo').mockResolvedValue({
      encoding: 'UTF-8',
      detected_encoding: 'UTF-8',
      total_lines: 2500,
      file_size: 120_000,
      indexing_complete: true,
      is_markdown: true,
      is_csv: false,
      supported_encodings: ['UTF-8'],
    });
    vi.spyOn(engineClient, 'textReadViewport').mockResolvedValue({
      start_line: 0,
      total_lines: 2500,
      indexing_complete: true,
      lines: [
        { line_number: 0, byte_offset: 0, text: '---', truncated: false, total_line_bytes: 3 },
      ],
    });
    vi.spyOn(engineClient, 'textRenderMarkdown').mockResolvedValue(
      [
        '<div class="ov-md-frontmatter"><dl><div class="ov-md-fm-row"><dt>title</dt><dd>Design Spec</dd></div></dl></div>',
        '<h1 id="ov-md-h-0">Overview</h1>',
        '<p>OmniView supports fast Markdown search and OmniView reader mode.</p>',
        '<div class="ov-md-alert ov-md-alert-tip"><div class="ov-md-alert-title">TIP</div><p>Use Ctrl+F in reader view.</p></div>',
        '<h2 id="ov-md-h-1">Architecture</h2>',
        '<p><img src="omniview-md-rel://images/arch.png" alt="Architecture Diagram" /></p>',
        '<h2 id="ov-md-h-2">Performance</h2>',
        '<table><thead><tr><th>Metric</th><th>Target</th></tr></thead><tbody><tr><td>Cold start</td><td>&lt;300ms</td></tr></tbody></table>',
        '<h2 id="ov-md-h-3">Security</h2>',
        '<div data-testid="md-large-truncated-marker" data-md-truncated="true"></div>',
      ].join(''),
    );
    vi.spyOn(engineClient, 'textGetMinimap').mockResolvedValue({
      total_lines: 2500,
      buckets: [{ start_line: 0, error_count: 0, warn_count: 0, match_count: 0 }],
      sampled: false,
      level_counts: { error: 0, warn: 0, info: 0, debug: 0, other: 2500 },
      has_timestamps: false,
      has_stack_traces: false,
    });

    render(
      <I18nextProvider i18n={i18n}>
        <TextViewer tab={makeTab(805, 'spec.md', 'md')} />
      </I18nextProvider>,
    );

    // Opens directly in Reader View with reading progress bar, frontmatter card, alert, and truncation banner
    const article = await screen.findByTestId('md-article');
    expect(screen.getByTestId('md-progress-bar')).toBeInTheDocument();
    expect(screen.getByText('Design Spec')).toBeInTheDocument();
    expect(screen.getByText('Use Ctrl+F in reader view.')).toBeInTheDocument();
    expect(await screen.findByTestId('md-truncated-banner')).toBeInTheDocument();

    // Local relative image hydrated to omniview-asset:// and opens/closes click-to-zoom lightbox
    await waitFor(() => {
      const img = article.querySelector('img');
      expect(img).not.toBeNull();
      expect(img?.getAttribute('src')).toContain('/md-img/805/images/arch.png');
    });
    const imgEl = article.querySelector('img') as HTMLImageElement;
    fireEvent.click(imgEl);
    const lightbox = await screen.findByTestId('md-image-lightbox');
    expect(lightbox).toBeInTheDocument();
    fireEvent.click(lightbox);
    expect(screen.queryByTestId('md-image-lightbox')).not.toBeInTheDocument();

    // Reading width mode toggles cleanly between Standard (768px centered) and Full (100%) with distinct state icons
    const widthBtn = screen.getByTestId('md-width-toggle-btn');
    expect(widthBtn).toHaveAccessibleName('Reading width: Standard (switch to Full)');
    expect(widthBtn).toHaveAttribute('data-width-mode', 'standard');
    expect(widthBtn).toHaveAttribute('aria-pressed', 'false');
    const standardSvgHtml = widthBtn.innerHTML;
    expect(article).toHaveClass('max-w-3xl');

    fireEvent.click(widthBtn);
    expect(article).toHaveClass('max-w-none');
    expect(widthBtn).toHaveAccessibleName('Reading width: Full (switch to Standard)');
    expect(widthBtn).toHaveAttribute('data-width-mode', 'full');
    expect(widthBtn).toHaveAttribute('aria-pressed', 'true');
    expect(widthBtn.innerHTML).not.toBe(standardSvgHtml);

    fireEvent.click(widthBtn);
    expect(article).toHaveClass('max-w-3xl');
    expect(widthBtn).toHaveAttribute('data-width-mode', 'standard');
    expect(widthBtn).toHaveAttribute('aria-pressed', 'false');
    expect(widthBtn.innerHTML).toBe(standardSvgHtml);

    // Print / PDF button invokes window.print()
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByTestId('md-print-btn'));
    expect(printSpy).toHaveBeenCalledTimes(1);

    // TOC filter appears for >= 4 headings and filters items live
    fireEvent.click(screen.getByRole('button', { name: 'Show table of contents' }));
    const tocFilter = screen.getByTestId('md-toc-filter-input');
    fireEvent.change(tocFilter, { target: { value: 'Secur' } });
    expect(screen.getByTestId('md-toc-item-ov-md-h-3')).toBeInTheDocument();
    expect(screen.queryByTestId('md-toc-item-ov-md-h-1')).not.toBeInTheDocument();
    fireEvent.change(tocFilter, { target: { value: '' } });

    // In-reader search highlights matches without leaving Reader View and steps hits on Enter
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    const searchInput = await screen.findByPlaceholderText('Find in document...');
    fireEvent.change(searchInput, { target: { value: 'OmniView' } });
    await waitFor(() => {
      const marks = screen.getAllByTestId('md-search-hit');
      expect(marks.length).toBe(2);
      expect(marks[0].className).toContain('ov-md-hit-active');
    });
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    await waitFor(() => {
      const marks = screen.getAllByTestId('md-search-hit');
      expect(marks[1].className).toContain('ov-md-hit-active');
    });
    // Still in Reader View!
    expect(screen.getByTestId('md-article')).toBeInTheDocument();

    // Clicking "Source" inside the large-file truncation banner switches cleanly to Source view
    fireEvent.click(screen.getByTestId('md-truncated-switch-source-btn'));
    expect(await screen.findByText('---')).toBeInTheDocument();
  });
});
