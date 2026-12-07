import type { MarkdownWidthMode, TextViewMode } from '../../types/text';
import type { ConfigFormat } from './utils/configParser';
import { ConfigStructuredView } from './ConfigStructuredView';
import { IgnoreRulesView } from './IgnoreRulesView';
import { JsonTreeView } from './JsonTreeView';
import { MarkdownViewerPane } from './MarkdownViewerPane';
import { ProseReaderView } from './ProseReaderView';
import { XmlTreeView } from './XmlTreeView';

export interface TextRichViewStageProps {
  viewMode: TextViewMode;
  docId: number;
  fileSize: number;
  fontSize: number;
  markdownHtml: string;
  mdWidthMode: MarkdownWidthMode;
  mdTocOpen: boolean;
  mdReaderHitIdx: number;
  findSearchQuery: string;
  caseSensitive: boolean;
  useRegex: boolean;
  jsonRawText: string | null;
  jsonLoading: boolean;
  jsonTooLarge: boolean;
  ignoreRawText: string | null;
  ignoreLoading: boolean;
  ignoreTooLarge: boolean;
  configFormat: ConfigFormat | null;
  richRawText: string | null;
  richLoading: boolean;
  richTooLarge: boolean;
  onMdTocChange: (open: boolean) => void;
  onAdjustFontSize: (step: -1 | 1) => void;
  onMdReaderSearchCountChange: (count: number) => void;
  onSwitchToSource: () => void;
  onJumpToSourceLine: (lineNum: number) => void;
}

export function isRichTextViewMode(
  viewMode: TextViewMode,
  configFormat: ConfigFormat | null,
): boolean {
  return (
    viewMode === 'markdown' ||
    viewMode === 'json_tree' ||
    viewMode === 'ignore_rules' ||
    (viewMode === 'config_view' && configFormat !== null) ||
    viewMode === 'xml_tree' ||
    viewMode === 'prose_reader'
  );
}

/**
 * Renders document-level structured/rich text views (Markdown, JSON Tree, Ignore Rules,
 * Config, XML Tree, Prose Reader) via a unified dispatch stage.
 */
export function TextRichViewStage({
  viewMode,
  docId,
  fileSize,
  fontSize,
  markdownHtml,
  mdWidthMode,
  mdTocOpen,
  mdReaderHitIdx,
  findSearchQuery,
  caseSensitive,
  useRegex,
  jsonRawText,
  jsonLoading,
  jsonTooLarge,
  ignoreRawText,
  ignoreLoading,
  ignoreTooLarge,
  configFormat,
  richRawText,
  richLoading,
  richTooLarge,
  onMdTocChange,
  onAdjustFontSize,
  onMdReaderSearchCountChange,
  onSwitchToSource,
  onJumpToSourceLine,
}: TextRichViewStageProps) {
  switch (viewMode) {
    case 'markdown':
      return (
        <MarkdownViewerPane
          docId={docId}
          html={markdownHtml}
          fontSize={fontSize}
          widthMode={mdWidthMode}
          tocOpen={mdTocOpen}
          searchQuery={findSearchQuery}
          caseSensitive={caseSensitive}
          useRegex={useRegex}
          readerHitIndex={mdReaderHitIdx}
          onTocChange={onMdTocChange}
          onAdjustFontSize={onAdjustFontSize}
          onSwitchToSource={onSwitchToSource}
          onReaderSearchCountChange={onMdReaderSearchCountChange}
        />
      );
    case 'json_tree':
      return (
        <JsonTreeView
          docId={docId}
          fileSize={fileSize}
          rawJson={jsonRawText}
          loading={jsonLoading}
          tooLarge={jsonTooLarge}
          fontSize={fontSize}
          onSwitchToSource={onSwitchToSource}
          onJumpToSourceLine={onJumpToSourceLine}
        />
      );
    case 'ignore_rules':
      return (
        <IgnoreRulesView
          rawText={ignoreRawText}
          loading={ignoreLoading}
          tooLarge={ignoreTooLarge}
          fontSize={fontSize}
          onSwitchToSource={onSwitchToSource}
          onJumpToSourceLine={onJumpToSourceLine}
        />
      );
    case 'config_view':
      if (!configFormat) return null;
      return (
        <ConfigStructuredView
          format={configFormat}
          rawText={richRawText}
          loading={richLoading}
          tooLarge={richTooLarge}
          fontSize={fontSize}
          onSwitchToSource={onSwitchToSource}
          onJumpToSourceLine={onJumpToSourceLine}
        />
      );
    case 'xml_tree':
      return (
        <XmlTreeView
          rawText={richRawText}
          loading={richLoading}
          tooLarge={richTooLarge}
          fontSize={fontSize}
          onSwitchToSource={onSwitchToSource}
          onJumpToSourceLine={onJumpToSourceLine}
        />
      );
    case 'prose_reader':
      return (
        <ProseReaderView
          rawText={richRawText}
          loading={richLoading}
          tooLarge={richTooLarge}
          fontSize={fontSize}
          searchQuery={findSearchQuery}
          caseSensitive={caseSensitive}
          useRegex={useRegex}
          onSwitchToSource={onSwitchToSource}
          onJumpToSourceLine={onJumpToSourceLine}
        />
      );
    default:
      return null;
  }
}
