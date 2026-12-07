import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { IconFitWidth, IconMore, IconPreview, IconReset, IconSearch, IconSource, IconWidthCentered, IconWrap } from '../Icons';
import { ViewerMenuControls, ViewerStatusItems } from '../ShellSlots';
import type { MarkdownWidthMode, TextViewMode } from '../../types/text';
import type { TextDocumentInfo } from '../../types/engine';
import type { TextAdaptiveCapabilities } from './utils/textDocumentProfile';
import type { EncodingGroup } from './utils/textViewerHelpers';

export interface TextViewerControlsProps {
  info: TextDocumentInfo | null;
  wrap: boolean;
  fontSize: number;
  viewMode: TextViewMode;
  mdWidthMode: MarkdownWidthMode;
  isJsonFile: boolean;
  isIgnoreFile: boolean;
  isConfigFile: boolean;
  isXmlFile: boolean;
  isProseEligible: boolean;
  showCodeOutlineBtn: boolean;
  codeOutlineOpen: boolean;
  searchOpen: boolean;
  bookmarksOpen: boolean;
  bookmarkCount: number;
  tailEnabled: boolean;
  toolsMenuOpen: boolean;
  toolsMenuWrapRef: RefObject<HTMLDivElement | null>;
  foldAllStacks: boolean;
  histogramOpen: boolean;
  hasSelectedTimeRange: boolean;
  forceLogMode: boolean;
  gotoOpen: boolean;
  exportOpen: boolean;
  adaptiveCaps: TextAdaptiveCapabilities;
  totalLines: number;
  formattedLineCount: string;
  startLine: number;
  displayLineNumber?: number;
  encodingGroups: EncodingGroup[];
  encodingModified: boolean;
  detectedEncoding: string | null;
  onToggleWrap: () => void;
  onDecreaseFont: () => void;
  onIncreaseFont: () => void;
  onResetFont: () => void;
  onToggleMarkdown: () => void;
  onMdWidthChange: (mode: MarkdownWidthMode) => void;
  onPrintMarkdown: () => void;
  onToggleCsvTable: () => void;
  onToggleJsonTree: () => void;
  onToggleIgnoreRules: () => void;
  onToggleConfigView: () => void;
  onToggleXmlTree: () => void;
  onToggleProseReader: () => void;
  onToggleCodeOutline: () => void;
  onToggleSearch: () => void;
  onToggleBookmarks: () => void;
  onToggleTail: () => void;
  onToggleToolsMenu: () => void;
  onOpenGoTo: () => void;
  onToggleFoldAllStacks: () => void;
  onToggleHistogram: () => void;
  onOpenExport: () => void;
  onToggleForceLogMode: () => void;
  onEncodingChange: (encoding: string) => void;
}

interface FontSizeStepperProps {
  fontSize: number;
  onDecrease: () => void;
  onIncrease: () => void;
  onReset: () => void;
}

function FontSizeStepper({ fontSize, onDecrease, onIncrease, onReset }: FontSizeStepperProps) {
  const { t } = useTranslation('common');
  const isDefault = fontSize === 14;
  return (
    <div className="ov-segmented shrink-0" role="group" aria-label={t('text_viewer.font_size')}>
      <button
        type="button"
        aria-label={t('text_viewer.font_smaller')}
        title={`${t('text_viewer.font_smaller')} (Ctrl+-)`}
        onClick={onDecrease}
        disabled={fontSize <= 11}
        className="ov-seg-item"
      >
        A-
      </button>
      <button
        type="button"
        data-testid="font-size-reset-btn"
        aria-label={t('text_viewer.font_reset')}
        title={t('text_viewer.font_reset')}
        onClick={onReset}
        disabled={isDefault}
        className={`ov-seg-item ov-num px-1.5 font-mono text-[11px] ${
          isDefault
            ? 'cursor-default text-[var(--ov-muted)]'
            : 'ov-seg-item-active text-[var(--ov-fg)]'
        }`}
      >
        {fontSize}
      </button>
      <button
        type="button"
        aria-label={t('text_viewer.font_larger')}
        title={`${t('text_viewer.font_larger')} (Ctrl++)`}
        onClick={onIncrease}
        disabled={fontSize >= 26}
        className="ov-seg-item"
      >
        A+
      </button>
    </div>
  );
}

export function TextViewerControls({
  info,
  wrap,
  fontSize,
  viewMode,
  mdWidthMode,
  isJsonFile,
  isIgnoreFile,
  isConfigFile,
  isXmlFile,
  isProseEligible,
  showCodeOutlineBtn,
  codeOutlineOpen,
  searchOpen,
  bookmarksOpen,
  bookmarkCount,
  tailEnabled,
  toolsMenuOpen,
  toolsMenuWrapRef,
  foldAllStacks,
  histogramOpen,
  hasSelectedTimeRange,
  forceLogMode,
  gotoOpen,
  exportOpen,
  adaptiveCaps,
  totalLines,
  formattedLineCount,
  startLine,
  displayLineNumber,
  encodingGroups,
  encodingModified,
  detectedEncoding,
  onToggleWrap,
  onDecreaseFont,
  onIncreaseFont,
  onResetFont,
  onToggleMarkdown,
  onMdWidthChange,
  onPrintMarkdown,
  onToggleCsvTable,
  onToggleJsonTree,
  onToggleIgnoreRules,
  onToggleConfigView,
  onToggleXmlTree,
  onToggleProseReader,
  onToggleCodeOutline,
  onToggleSearch,
  onToggleBookmarks,
  onToggleTail,
  onToggleToolsMenu,
  onOpenGoTo,
  onToggleFoldAllStacks,
  onToggleHistogram,
  onOpenExport,
  onToggleForceLogMode,
  onEncodingChange,
}: TextViewerControlsProps) {
  const { t } = useTranslation('common');
  const markdown = info?.is_markdown ?? (adaptiveCaps.profile === 'markdown');
  const reader = viewMode === 'markdown';
  const isFullWidth = mdWidthMode === 'full';
  const nextWidth: MarkdownWidthMode = isFullWidth ? 'standard' : 'full';

  const runMenuAction = (action: () => void) => {
    onToggleToolsMenu();
    toolsMenuWrapRef.current?.querySelector('button')?.focus();
    action();
  };

  return (
    <>
      <ViewerMenuControls>
        {markdown ? (
          <>
            <button type="button" className="ov-btn-ghost ov-md-tool" onClick={onToggleMarkdown}
              aria-label={t(reader ? 'text_viewer.md_show_source' : 'text_viewer.md_show_reader')}>
              {reader ? <IconSource /> : <IconPreview />}
            </button>
            {reader && (
              <button
                type="button"
                data-testid="md-width-toggle-btn"
                data-width-mode={isFullWidth ? 'full' : 'standard'}
                aria-pressed={isFullWidth}
                className={`ov-btn-ghost ov-md-tool ${isFullWidth ? 'ov-btn-ghost-active' : ''}`}
                aria-label={t('text_viewer.md_width_hint', {
                  current: t(`text_viewer.md_width_${isFullWidth ? 'full' : 'standard'}`),
                  next: t(`text_viewer.md_width_${nextWidth}`),
                })}
                onClick={() => onMdWidthChange(nextWidth)}
              >
                {isFullWidth ? <IconFitWidth /> : <IconWidthCentered />}
              </button>
            )}
            <button type="button" className={`ov-btn-ghost ov-md-tool ${searchOpen ? 'ov-btn-ghost-active' : ''}`}
              aria-label={t('text_viewer.search_toggle')} aria-pressed={searchOpen} onClick={onToggleSearch}>
              <IconSearch />
            </button>
          </>
        ) : (<>
        <button
          type="button"
          onClick={onToggleWrap}
          className={`ov-btn-ghost ${wrap ? 'ov-btn-ghost-active' : ''}`}
        >
          <IconWrap size={13} />
          <span>{wrap ? t('text_viewer.wrap_on') : t('text_viewer.wrap_off')}</span>
        </button>

        <FontSizeStepper
          fontSize={fontSize}
          onDecrease={onDecreaseFont}
          onIncrease={onIncreaseFont}
          onReset={onResetFont}
        />

        {info?.is_csv && (
          <button
            type="button"
            onClick={onToggleCsvTable}
            className={`ov-btn-ghost ${viewMode === 'csv_table' ? 'ov-btn-ghost-active' : ''}`}
          >
            {viewMode === 'csv_table'
              ? t('text_viewer.mode_source')
              : t('text_viewer.mode_csv_table')}
          </button>
        )}

        {isJsonFile && (
          <button
            type="button"
            data-testid="json-tree-toggle-btn"
            onClick={onToggleJsonTree}
            className={`ov-btn-ghost ${viewMode === 'json_tree' ? 'ov-btn-ghost-active' : ''}`}
          >
            {viewMode === 'json_tree'
              ? t('text_viewer.mode_source')
              : t('text_viewer.mode_json_tree')}
          </button>
        )}

        {isIgnoreFile && (
          <button
            type="button"
            data-testid="ignore-rules-toggle-btn"
            onClick={onToggleIgnoreRules}
            className={`ov-btn-ghost ${viewMode === 'ignore_rules' ? 'ov-btn-ghost-active' : ''}`}
          >
            {viewMode === 'ignore_rules'
              ? t('text_viewer.mode_source')
              : t('text_viewer.mode_ignore_rules')}
          </button>
        )}

        {isConfigFile && (
          <button
            type="button"
            data-testid="config-view-toggle-btn"
            onClick={onToggleConfigView}
            className={`ov-btn-ghost ${viewMode === 'config_view' ? 'ov-btn-ghost-active' : ''}`}
          >
            {viewMode === 'config_view'
              ? t('text_viewer.mode_source')
              : t('text_viewer.mode_config_view')}
          </button>
        )}

        {isXmlFile && (
          <button
            type="button"
            data-testid="xml-tree-toggle-btn"
            onClick={onToggleXmlTree}
            className={`ov-btn-ghost ${viewMode === 'xml_tree' ? 'ov-btn-ghost-active' : ''}`}
          >
            {viewMode === 'xml_tree'
              ? t('text_viewer.mode_source')
              : t('text_viewer.mode_xml_tree')}
          </button>
        )}

        {isProseEligible && (
          <button
            type="button"
            data-testid="prose-reader-toggle-btn"
            onClick={onToggleProseReader}
            className={`ov-btn-ghost ${viewMode === 'prose_reader' ? 'ov-btn-ghost-active' : ''}`}
          >
            {viewMode === 'prose_reader'
              ? t('text_viewer.mode_source')
              : t('text_viewer.mode_prose_reader')}
          </button>
        )}

        {showCodeOutlineBtn && viewMode === 'source' && (
          <button
            type="button"
            data-testid="code-outline-toggle-btn"
            onClick={onToggleCodeOutline}
            className={`ov-btn-ghost ${codeOutlineOpen ? 'ov-btn-ghost-active' : ''}`}
          >
            {t('text_viewer.code_outline_toggle')}
          </button>
        )}

        <button
          type="button"
          onClick={onToggleSearch}
          className={`ov-btn-ghost ${searchOpen ? 'ov-btn-ghost-active' : ''}`}
        >
          <IconSearch size={13} />
          <span>{t('text_viewer.search_toggle')}</span>
        </button>

        <button
          type="button"
          data-testid="bookmarks-toggle-btn"
          onClick={onToggleBookmarks}
          className={`ov-btn-ghost ${bookmarksOpen || bookmarkCount > 0 ? 'ov-btn-ghost-active' : ''}`}
        >
          <span>
            {t('text_viewer.bookmarks_toggle')}
            {bookmarkCount > 0 ? ` (${bookmarkCount})` : ''}
          </span>
        </button>

        {adaptiveCaps.showTail && (
          <button
            type="button"
            data-testid="tail-toggle-btn"
            title={tailEnabled ? t('text_viewer.tail_following') : t('text_viewer.tail_toggle')}
            onClick={onToggleTail}
            className={`ov-btn-ghost ${tailEnabled ? 'ov-btn-ghost-active' : ''}`}
          >
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                tailEnabled ? 'bg-emerald-500' : 'bg-[var(--ov-muted)]/50'
              }`}
            />
            <span>{t('text_viewer.tail_toggle')}</span>
          </button>
        )}

        </>)}
        <div ref={toolsMenuWrapRef} className="relative">
          <button
            type="button"
            data-testid="log-tools-menu-btn"
            aria-haspopup="menu"
            aria-expanded={toolsMenuOpen}
            aria-label={markdown ? t('text_viewer.md_more') : undefined}
            onClick={onToggleToolsMenu}
            className={`ov-btn-ghost ${markdown ? 'ov-md-tool' : ''} ${
              toolsMenuOpen ||
              foldAllStacks ||
              histogramOpen ||
              hasSelectedTimeRange ||
              forceLogMode ||
              gotoOpen ||
              exportOpen
                ? 'ov-btn-ghost-active'
                : ''
            }`}
          >
            {markdown ? <IconMore /> : <span>{t('text_viewer.tools_menu')}</span>}
            {(foldAllStacks || histogramOpen || hasSelectedTimeRange || forceLogMode) && (
              <span
                data-testid="log-tools-active-dot"
                className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--ov-log-info)]"
              />
            )}
            {!markdown && <span className="text-[10px] opacity-70">▾</span>}
          </button>

          {toolsMenuOpen && (
            <div
              data-testid="log-tools-popover"
              role="menu"
              className="ov-popover absolute end-0 top-full z-40 mt-1 flex min-w-48 flex-col gap-0.5 rounded-lg p-1 text-xs"
            >
              {markdown && (
                <>
                  <div
                    data-testid="md-font-stepper-row"
                    className="flex items-center justify-between gap-3 px-2.5 py-1 text-[var(--ov-popover-fg)]"
                  >
                    <span>{t('text_viewer.font_size')}</span>
                    <FontSizeStepper
                      fontSize={fontSize}
                      onDecrease={onDecreaseFont}
                      onIncrease={onIncreaseFont}
                      onReset={onResetFont}
                    />
                  </div>
                  {!reader && <button type="button" role="menuitemcheckbox" aria-checked={wrap} className="ov-menu-item" onClick={onToggleWrap}>
                    {t(wrap ? 'text_viewer.wrap_on' : 'text_viewer.wrap_off')}
                  </button>}
                  <button type="button" role="menuitemcheckbox" aria-checked={bookmarksOpen} className="ov-menu-item" onClick={() => runMenuAction(onToggleBookmarks)}>
                    {t('text_viewer.bookmarks_toggle')}{bookmarkCount > 0 && ` (${bookmarkCount})`}
                  </button>
                  {reader && <button type="button" role="menuitem" data-testid="md-print-btn" className="ov-menu-item" onClick={() => runMenuAction(onPrintMarkdown)}>
                    {t('text_viewer.md_print')}
                  </button>}
                  {adaptiveCaps.showTail && <button type="button" role="menuitemcheckbox" aria-checked={tailEnabled} className="ov-menu-item" onClick={() => runMenuAction(onToggleTail)}>
                    {t('text_viewer.tail_toggle')}
                  </button>}
                  <div className="my-0.5 border-t border-[var(--ov-border-subtle)]" />
                </>
              )}
              <button
                type="button"
                role="menuitem"
                data-testid="goto-toggle-btn"
                onClick={onOpenGoTo}
                className="ov-menu-item flex items-center justify-between gap-3 text-start"
              >
                <span>{t('text_viewer.goto_toggle')}</span>
                <span className="font-mono text-[10px] text-[var(--ov-muted)]">Ctrl+G</span>
              </button>
              {adaptiveCaps.showFoldStacks && (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="fold-stacks-toggle-btn"
                  onClick={onToggleFoldAllStacks}
                  className="ov-menu-item flex items-center justify-between gap-3 text-start"
                >
                  <span>{t('text_viewer.fold_stacks')}</span>
                  {foldAllStacks && <span className="text-[11px] font-semibold">✓</span>}
                </button>
              )}
              {adaptiveCaps.showTimeline && (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="histogram-toggle-btn"
                  onClick={onToggleHistogram}
                  className="ov-menu-item flex items-center justify-between gap-3 text-start"
                >
                  <span>{t('text_viewer.histogram_toggle')}</span>
                  {(histogramOpen || hasSelectedTimeRange) && (
                    <span className="text-[11px] font-semibold">✓</span>
                  )}
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                data-testid="export-toggle-btn"
                onClick={onOpenExport}
                className="ov-menu-item flex items-center justify-between gap-3 text-start"
              >
                <span>{t('text_viewer.export_toggle')}</span>
              </button>
              {adaptiveCaps.showLogModeToggleInTools && (
                <>
                  <div className="my-0.5 border-t border-[var(--ov-border-subtle)]" />
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="log-mode-toggle-btn"
                    onClick={onToggleForceLogMode}
                    className="ov-menu-item flex items-center justify-between gap-3 text-start"
                  >
                    <span>{t('text_viewer.log_mode_toggle')}</span>
                    {forceLogMode && <span className="text-[11px] font-semibold">✓</span>}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </ViewerMenuControls>

      <ViewerStatusItems>
        <span className="ov-num font-mono text-[11px]">
          {info && !info.indexing_complete
            ? t('text_viewer.indexing_badge')
            : t('text_viewer.line_count', { count: totalLines, formatted: formattedLineCount })}
        </span>
        {(viewMode === 'source' || viewMode === 'csv_table') && (
          <span className="ov-num font-mono text-[11px]">
            {t('status.line_pos', { line: displayLineNumber ?? startLine + 1 })}
          </span>
        )}
        {info && (
          <>
            <span className="ov-divider" />
            <select
              data-testid="status-encoding-select"
              aria-label={t('text_viewer.encoding')}
              title={t('text_viewer.encoding')}
              value={info.encoding}
              onChange={(e) => onEncodingChange(e.target.value)}
              className="ov-select-compact cursor-pointer rounded bg-transparent px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--ov-fg)] outline-none transition-colors hover:bg-[var(--ov-accent-soft)]"
            >
              {encodingGroups.map((group) => (
                <optgroup
                  key={group.labelKey}
                  label={t(`text_viewer.${group.labelKey}`)}
                  className="bg-[var(--ov-popover-bg)] text-[var(--ov-muted)]"
                >
                  {group.options.map((enc) => (
                    <option
                      key={enc}
                      value={enc}
                      className="bg-[var(--ov-popover-bg)] text-[var(--ov-popover-fg)]"
                    >
                      {enc}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {encodingModified && detectedEncoding && (
              <button
                type="button"
                data-testid="status-encoding-reset"
                aria-label={t('text_viewer.encoding_reset', { encoding: detectedEncoding })}
                title={t('text_viewer.encoding_reset', { encoding: detectedEncoding })}
                onClick={() => onEncodingChange(detectedEncoding)}
                className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ov-muted)] transition-colors hover:bg-[var(--ov-accent-soft)] hover:text-[var(--ov-fg)]"
              >
                <IconReset size={12} />
              </button>
            )}
          </>
        )}
      </ViewerStatusItems>
    </>
  );
}
