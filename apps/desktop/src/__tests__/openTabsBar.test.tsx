import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { OpenTabsBar } from '../components/OpenTabsBar';
import { initI18nWithManifest } from '../i18n';
import type { DocOpenResponse } from '../types/engine';

function makeTab(id: number, title: string, dir = 'D:/docs'): DocOpenResponse {
  const ext = title.includes('.') ? title.slice(title.lastIndexOf('.') + 1) : 'txt';
  return {
    doc_id: id,
    file_id: `tab-${id}`,
    uri: `file:///${dir}/${title}`,
    viewer_kind: 'text',
    capabilities: {
      read: true,
      search: true,
      outline: false,
      text_extract: true,
      edit: false,
      export: false,
    },
    metadata: {
      title,
      mime_or_ext: ext,
      size_bytes: 256,
    },
    last_anchor: null,
    zoom_scale: 1,
    view_state: null,
    fast_fingerprint: `fp-${id}`,
    canonical_key: `key-${id}`,
    open_ms: 1,
  };
}

describe('OpenTabsBar overflow scrolling, wheel support, and searchable All-Tabs switcher', () => {
  it('shows overflow scroll controls on wide tab strips, converts vertical wheel to horizontal scroll, and reveals active tab', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const tabs = Array.from({ length: 12 }, (_, idx) =>
      makeTab(idx + 1, `document-${idx + 1}.toml`, idx % 2 === 0 ? 'D:/repo/a' : 'D:/repo/b'),
    );
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    const onSelectTab = vi.fn();
    const onCloseTab = vi.fn();
    const onToggleTabMenu = vi.fn();
    const onCloseTabMenu = vi.fn();

    render(
      <I18nextProvider i18n={i18n}>
        <OpenTabsBar
          tabs={tabs}
          activeDocId={12}
          tabMenuOpen={false}
          tabMenuWrapRef={createRef<HTMLDivElement>()}
          onSelectTab={onSelectTab}
          onCloseTab={onCloseTab}
          onCloseOtherTabs={vi.fn()}
          onCloseAllTabs={vi.fn()}
          onToggleTabMenu={onToggleTabMenu}
          onCloseTabMenu={onCloseTabMenu}
          onOpenContextMenu={vi.fn()}
        />
      </I18nextProvider>,
    );

    // Active tab automatically called scrollIntoView
    expect(scrollIntoViewMock).toHaveBeenCalled();

    // Simulate horizontal overflow on the tab strip
    const strip = screen.getByTestId('tab-bar');
    Object.defineProperty(strip, 'clientWidth', { value: 400, configurable: true });
    Object.defineProperty(strip, 'scrollWidth', { value: 1600, configurable: true });
    strip.scrollLeft = 100;
    fireEvent.scroll(strip);

    // Both left & right scroll arrows and top-edge hover scroll indicator appear
    expect(screen.getByTestId('tab-scroll-left-btn')).toBeInTheDocument();
    expect(screen.getByTestId('tab-scroll-right-btn')).toBeInTheDocument();
    const scrollIndicator = screen.getByTestId('tab-scroll-indicator');
    expect(scrollIndicator).toBeInTheDocument();
    expect(scrollIndicator.className).toContain('top-0');
    expect(scrollIndicator.className).not.toContain('bottom-0');

    // Active tab has clear active attributes and directory-aware tooltip
    const activeTabEl = screen.getByTestId('open-tab-12');
    const inactiveTabEl = screen.getByTestId('open-tab-1');
    expect(activeTabEl).toHaveAttribute('data-active', 'true');
    expect(activeTabEl.className).toContain('ov-tab-active');
    expect(inactiveTabEl).toHaveAttribute('data-active', 'false');
    expect(inactiveTabEl.className).not.toContain('ov-tab-active');
    const activeTabBtn = activeTabEl.querySelector('button');
    expect(activeTabBtn).toHaveAttribute('aria-current', 'page');
    expect(activeTabBtn?.getAttribute('title')).toContain('document-12.toml');
    expect(activeTabBtn?.getAttribute('title')).toMatch(/D:[\\/]repo[\\/]b/);

    // Vertical mouse wheel over tab bar scrolls horizontally
    fireEvent.wheel(strip, { deltaY: 120, deltaX: 0 });
    expect(strip.scrollLeft).toBe(220);

    // Count trigger shows total open tabs count
    expect(screen.getByTestId('tab-list-menu-btn')).toHaveTextContent('12');

    // Full-height hitbox & edge click fallback: clicking inner button or outer tab edge switches tab; close button does not trigger switch
    expect(activeTabBtn).toHaveClass('h-full', 'ps-2.5');
    fireEvent.click(inactiveTabEl);
    expect(onSelectTab).toHaveBeenCalledWith(1);
    onSelectTab.mockClear();
    const closeBtn = inactiveTabEl.querySelectorAll('button')[1];
    fireEvent.click(closeBtn);
    expect(onCloseTab).toHaveBeenCalledWith(1);
    expect(onSelectTab).not.toHaveBeenCalled();
  });

  it('provides searchable All-Tabs popover with directory subtitles, instant selection, and per-tab close', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const tabs = [
      makeTab(1, 'Cargo.toml', 'D:/repo/core'),
      makeTab(2, 'pom.xml', 'D:/repo/java'),
      makeTab(3, '.gitignore', 'D:/repo/core'),
      makeTab(4, 'README.md', 'D:/repo/docs'),
      makeTab(5, 'config.yaml', 'D:/repo/deploy'),
      makeTab(6, 'notes.txt', 'D:/repo/notes'),
    ];
    const onSelectTab = vi.fn();
    const onCloseTab = vi.fn();
    const onCloseTabMenu = vi.fn();

    render(
      <I18nextProvider i18n={i18n}>
        <OpenTabsBar
          tabs={tabs}
          activeDocId={1}
          tabMenuOpen={true}
          tabMenuWrapRef={createRef<HTMLDivElement>()}
          onSelectTab={onSelectTab}
          onCloseTab={onCloseTab}
          onCloseOtherTabs={vi.fn()}
          onCloseAllTabs={vi.fn()}
          onToggleTabMenu={vi.fn()}
          onCloseTabMenu={onCloseTabMenu}
          onOpenContextMenu={vi.fn()}
        />
      </I18nextProvider>,
    );

    expect(screen.getByTestId('tab-overflow-popover')).toBeInTheDocument();
    const filterInput = screen.getByTestId('tab-list-filter-input');

    // Filter by directory name (`deploy`) -> narrows to config.yaml
    fireEvent.change(filterInput, { target: { value: 'deploy' } });
    expect(screen.getByTestId('tab-list-item-5')).toBeInTheDocument();
    expect(screen.queryByTestId('tab-list-item-1')).not.toBeInTheDocument();

    // Pressing Enter selects first matching tab and closes popover
    fireEvent.keyDown(filterInput, { key: 'Enter' });
    expect(onSelectTab).toHaveBeenCalledWith(5);
    expect(onCloseTabMenu).toHaveBeenCalled();

    // Clear filter and close a specific tab directly from the list
    fireEvent.change(filterInput, { target: { value: '' } });
    fireEvent.click(screen.getByTestId('tab-list-close-2'));
    expect(onCloseTab).toHaveBeenCalledWith(2);
  });

  it('re-aligns active tab scrollLeft when right-edge clipping occurs after overflow buttons resize strip', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const tabs = Array.from({ length: 12 }, (_, idx) =>
      makeTab(idx + 1, idx === 11 ? 'media_av_sample.epub' : `doc-${idx + 1}.epub`),
    );

    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <OpenTabsBar
          tabs={tabs.slice(0, 11)}
          activeDocId={11}
          tabMenuOpen={false}
          tabMenuWrapRef={createRef<HTMLDivElement>()}
          onSelectTab={vi.fn()}
          onCloseTab={vi.fn()}
          onCloseOtherTabs={vi.fn()}
          onCloseAllTabs={vi.fn()}
          onToggleTabMenu={vi.fn()}
          onCloseTabMenu={vi.fn()}
          onOpenContextMenu={vi.fn()}
        />
      </I18nextProvider>,
    );

    const strip = screen.getByTestId('tab-bar');
    Object.defineProperty(strip, 'clientWidth', { value: 900, configurable: true });
    Object.defineProperty(strip, 'scrollWidth', { value: 1600, configurable: true });
    strip.scrollLeft = 670; // 30px short of max scroll (700)

    rerender(
      <I18nextProvider i18n={i18n}>
        <OpenTabsBar
          tabs={tabs}
          activeDocId={12}
          tabMenuOpen={false}
          tabMenuWrapRef={createRef<HTMLDivElement>()}
          onSelectTab={vi.fn()}
          onCloseTab={vi.fn()}
          onCloseOtherTabs={vi.fn()}
          onCloseAllTabs={vi.fn()}
          onToggleTabMenu={vi.fn()}
          onCloseTabMenu={vi.fn()}
          onOpenContextMenu={vi.fn()}
        />
      </I18nextProvider>,
    );

    const activeTabEl = screen.getByTestId('open-tab-12');
    vi.spyOn(strip, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 900,
      top: 0,
      bottom: 36,
      width: 900,
      height: 36,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(activeTabEl, 'getBoundingClientRect').mockImplementation(() => {
      const shift = 700 - strip.scrollLeft;
      return {
        left: 720 + shift,
        right: 900 + shift,
        top: 0,
        bottom: 36,
        width: 180,
        height: 36,
        x: 720 + shift,
        y: 0,
        toJSON: () => ({}),
      };
    });

    fireEvent.scroll(strip);
    await new Promise((r) => setTimeout(r, 30));
    expect(strip.scrollLeft).toBe(700);
  });
});
