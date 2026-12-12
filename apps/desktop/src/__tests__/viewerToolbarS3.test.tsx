import { fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { ShellSlotsProvider } from '../components/ShellSlots';
import { ViewerMoreMenu } from '../components/ViewerMoreMenu';
import { ViewerZoomCapsule } from '../components/ViewerZoomCapsule';
import { PdfViewerControls } from '../components/pdf/PdfViewerControls';
import { initI18nWithManifest } from '../i18n';

describe('S3 shared ViewerZoomCapsule, ViewerMoreMenu, and PDF pilot', () => {
  it('ViewerZoomCapsule passes labelRef, triggers zoom steps, and renders fitOptions + presets inside .ov-popover', () => {
    const labelRef = createRef<HTMLSpanElement>();
    const onToggle = vi.fn();
    const onClose = vi.fn();
    const onZoomIn = vi.fn();
    const onZoomOut = vi.fn();
    const onFitWidth = vi.fn();
    const onPreset150 = vi.fn();

    const { rerender } = render(
      <ViewerZoomCapsule
        open={false}
        onToggle={onToggle}
        onClose={onClose}
        zoomLabel="100%"
        zoomLabelRef={labelRef}
        zoomInLabel="Zoom In"
        zoomOutLabel="Zoom Out"
        zoomPresetsLabel="Zoom Presets"
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        triggerTestId="test-zoom-trigger"
        menuTestId="test-zoom-menu"
        fitOptions={[
          {
            id: 'fit_width',
            label: 'Fit Width',
            active: true,
            testId: 'fit-w',
            onSelect: onFitWidth,
          },
        ]}
        presets={[
          { key: 1.5, label: '150%', active: false, testId: 'preset-150', onSelect: onPreset150 },
        ]}
      />,
    );

    expect(labelRef.current).toBeInstanceOf(HTMLSpanElement);
    expect(labelRef.current?.textContent).toBe('100%');
    expect(screen.getByTestId('test-zoom-trigger')).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(screen.getByLabelText('Zoom In'));
    fireEvent.click(screen.getByLabelText('Zoom Out'));
    expect(onZoomIn).toHaveBeenCalledTimes(1);
    expect(onZoomOut).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('test-zoom-trigger'));
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(
      <ViewerZoomCapsule
        open
        onToggle={onToggle}
        onClose={onClose}
        zoomLabel="100%"
        zoomLabelRef={labelRef}
        zoomInLabel="Zoom In"
        zoomOutLabel="Zoom Out"
        zoomPresetsLabel="Zoom Presets"
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        triggerTestId="test-zoom-trigger"
        menuTestId="test-zoom-menu"
        fitOptions={[
          {
            id: 'fit_width',
            label: 'Fit Width',
            active: true,
            testId: 'fit-w',
            onSelect: onFitWidth,
          },
        ]}
        presets={[
          { key: 1.5, label: '150%', active: false, testId: 'preset-150', onSelect: onPreset150 },
        ]}
      />,
    );

    const menu = screen.getByTestId('test-zoom-menu');
    expect(menu.className).toContain('ov-popover');
    expect(within(menu).getByTestId('fit-w')).toHaveTextContent('✓');

    fireEvent.click(within(menu).getByTestId('preset-150'));
    expect(onPreset150).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ViewerMoreMenu uses .ov-md-tool without native title, renders IconMore, and switches active styling', () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <ViewerMoreMenu
        open={false}
        active={false}
        label="More"
        onToggle={onToggle}
        buttonTestId="more-btn"
        menuTestId="more-menu"
      >
        <button type="button" role="menuitem">
          Item
        </button>
      </ViewerMoreMenu>,
    );

    const btn = screen.getByTestId('more-btn');
    expect(btn.className).toContain('ov-md-tool');
    expect(btn.className).not.toContain('ov-btn-ghost-active');
    expect(btn).not.toHaveAttribute('title');
    expect(btn).toHaveAttribute('aria-label', 'More');
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(btn.querySelector('svg')).not.toBeNull();
    expect(screen.queryByTestId('more-menu')).not.toBeInTheDocument();

    fireEvent.click(btn);
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(
      <ViewerMoreMenu
        open
        active={false}
        label="More"
        onToggle={onToggle}
        buttonTestId="more-btn"
        menuTestId="more-menu"
      >
        <button type="button" role="menuitem">
          Item
        </button>
      </ViewerMoreMenu>,
    );

    expect(screen.getByTestId('more-btn').className).toContain('ov-btn-ghost-active');
    const popover = screen.getByTestId('more-menu');
    expect(popover.className).toContain('ov-popover');
    expect(within(popover).getByText('Item')).toBeInTheDocument();
  });

  it('PdfViewerControls pilots shared components with .ov-md-tool tooltips, IconMore, .ov-popover, and clean Actual Size label', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const slotMenu = document.createElement('div');
    document.body.appendChild(slotMenu);

    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <ShellSlotsProvider menuSlot={slotMenu} statusSlot={null}>
          <PdfViewerControls
            sidebar="none"
            onToggleSidebar={vi.fn()}
            interactionMode="select"
            onSetInteractionMode={vi.fn()}
            zoom={1}
            fitMode="custom"
            onApplyZoom={vi.fn()}
            onFitWidth={vi.fn()}
            onFitPage={vi.fn()}
            layout="continuous"
            isSpreadLayout={false}
            onSetLayout={vi.fn()}
            coverPage={false}
            onToggleCoverPage={vi.fn()}
            paperTone="original"
            onSetPaperTone={vi.fn()}
            trimMargins={false}
            onToggleTrimMargins={vi.fn()}
            searchOpen={false}
            onToggleSearch={vi.fn()}
            canGoBack={false}
            canGoForward={false}
            onGoBack={vi.fn()}
            onGoForward={vi.fn()}
            onRotateBy={vi.fn()}
            splitOpen={false}
            onToggleSplit={vi.fn()}
            readingGuideOpen={false}
            onToggleReadingGuide={vi.fn()}
            readingGuideBandPx={96}
            onCycleReadingGuideBand={vi.fn()}
            onOpenPresentation={vi.fn()}
            zenMode={false}
            onToggleZenMode={vi.fn()}
            printing={false}
            onPrintPdf={vi.fn()}
            onOpenProperties={vi.fn()}
            currentPage={0}
            pageCount={5}
            currentPageLabel="1"
            hasDistinctLabel={false}
            canStepPrev={false}
            canStepNext
            onStepPage={vi.fn()}
            onToggleGoto={vi.fn()}
            onOpenOutline={vi.fn()}
            onResetRotation={vi.fn()}
            activeChapterTitle={null}
            rotation={0}
          />
        </ShellSlotsProvider>
      </I18nextProvider>,
    );

    for (const tid of ['pdf-sidebar-toggle', 'pdf-search-toggle', 'pdf-more-tools-btn']) {
      const el = screen.getByTestId(tid);
      expect(el.className).toContain('ov-md-tool');
      expect(el).not.toHaveAttribute('title');
      expect(el.querySelector('svg')).not.toBeNull();
    }

    fireEvent.click(screen.getByTestId('pdf-zoom-trigger'));
    const zoomMenu = screen.getByTestId('pdf-zoom-menu');
    expect(zoomMenu.className).toContain('ov-popover');
    expect(within(zoomMenu).getByTestId('pdf-actual-size-btn')).not.toHaveTextContent('Ctrl+0');

    fireEvent.click(screen.getByTestId('pdf-view-menu-btn'));
    expect(screen.getByTestId('pdf-view-menu').className).toContain('ov-popover');

    fireEvent.click(screen.getByTestId('pdf-more-tools-btn'));
    expect(screen.getByTestId('pdf-more-tools-menu').className).toContain('ov-popover');

    unmount();
    document.body.removeChild(slotMenu);
  });
});
