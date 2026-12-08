import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { engineClient } from '../../services/engineClient';
import { useAppStore } from '../../store/appStore';
import type {
  MarkdownWidthMode,
  TextDocumentInfo,
  TextLineSlice,
  TextViewMode,
} from '../../types/text';
import { detectConfigFormat } from './utils/configParser';
import { FullTextStaleError, loadFullDocumentText } from './utils/fullTextLoader';
import { isIgnoreFile as detectIgnoreFile } from './utils/ignoreRules';
import { isXmlDocument } from './utils/xmlParser';

export const MAX_JSON_TREE_BYTES = 4 * 1024 * 1024;
export const MAX_IGNORE_VIEW_BYTES = 256 * 1024;
export const MAX_RICH_TEXT_BYTES = 2 * 1024 * 1024;
// Line budgets for whole-document views; exceeding them shows the "too large" state, never a partial text.
export const MAX_JSON_TREE_LINES = 100_000;
export const MAX_IGNORE_VIEW_LINES = 20_000;
export const MAX_RICH_TEXT_LINES = 50_000;

interface TextBudgetLoadConfig {
  maxBytes: number;
  maxLines: number;
  maxCols: number;
  setRawText: Dispatch<SetStateAction<string | null>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  setTooLarge: Dispatch<SetStateAction<boolean>>;
}

export interface UseTextRichViewsParams {
  docId: number;
  mimeOrExt: string;
  title: string;
  maxCols: number;
  initialMdTocOpen?: boolean;
  initialMdWidthMode?: MarkdownWidthMode;
  viewMode: TextViewMode;
  setViewMode: Dispatch<SetStateAction<TextViewMode>>;
  info: TextDocumentInfo | null;
  lines: TextLineSlice[];
  startLine: number;
  activeDocIdRef: MutableRefObject<number>;
  needsScrollSyncRef: MutableRefObject<boolean>;
}

export function useTextRichViews({
  docId,
  mimeOrExt,
  title,
  maxCols,
  initialMdTocOpen,
  initialMdWidthMode,
  viewMode,
  setViewMode,
  info,
  lines,
  startLine,
  activeDocIdRef,
  needsScrollSyncRef,
}: UseTextRichViewsParams) {
  const [markdownHtml, setMarkdownHtml] = useState<string>('');
  const [mdTocOpen, setMdTocOpen] = useState<boolean>(initialMdTocOpen ?? false);
  const [mdWidthMode, setMdWidthMode] = useState<MarkdownWidthMode>(() => {
    if (initialMdWidthMode) {
      return initialMdWidthMode === 'full' || initialMdWidthMode === 'wide' ? 'full' : 'standard';
    }
    return useAppStore.getState().defaultFitMode === 'fit_width' ? 'full' : 'standard';
  });
  const [mdReaderHitCount, setMdReaderHitCount] = useState<number>(0);
  const [mdReaderHitIdx, setMdReaderHitIdx] = useState<number>(0);

  const [jsonRawText, setJsonRawText] = useState<string | null>(null);
  const [jsonLoading, setJsonLoading] = useState<boolean>(false);
  const [jsonTooLarge, setJsonTooLarge] = useState<boolean>(false);
  const [ignoreRawText, setIgnoreRawText] = useState<string | null>(null);
  const [ignoreLoading, setIgnoreLoading] = useState<boolean>(false);
  const [ignoreTooLarge, setIgnoreTooLarge] = useState<boolean>(false);
  const [richRawText, setRichRawText] = useState<string | null>(null);
  const [richLoading, setRichLoading] = useState<boolean>(false);
  const [richTooLarge, setRichTooLarge] = useState<boolean>(false);
  const [codeOutlineOpen, setCodeOutlineOpen] = useState<boolean>(false);

  const isJsonFile = useMemo(() => {
    const ext = mimeOrExt.trim().toLowerCase().replace(/^\./, '');
    const titleLower = title.trim().toLowerCase();
    return (
      ext === 'json' ||
      ext === 'jsonc' ||
      ext === 'json5' ||
      ext === 'jsonl' ||
      ext === 'ndjson' ||
      /\.(?:json|jsonc|json5|jsonl|ndjson)$/.test(titleLower)
    );
  }, [mimeOrExt, title]);

  const isIgnoreDoc = useMemo(
    () => detectIgnoreFile(mimeOrExt ?? '', title),
    [mimeOrExt, title],
  );

  const configFormat = useMemo(
    () => detectConfigFormat(mimeOrExt ?? '', title),
    [mimeOrExt, title],
  );

  const isXmlDoc = useMemo(
    () => isXmlDocument(mimeOrExt ?? '', title),
    [mimeOrExt, title],
  );

  // Loads requested before the document info has arrived, keyed by the view they feed. The
  // toolbar renders from the tab metadata alone, so a view can be toggled that early (every
  // tab switch remounts the viewer, and the info of a large file takes a moment).
  const pendingLoadsRef = useRef(
    new Map<TextBudgetLoadConfig['setRawText'], { docId: number; cfg: TextBudgetLoadConfig }>(),
  );

  const loadFullTextWithBudget = useCallback(
    async (
      targetDocId: number,
      docInfo: TextDocumentInfo | null,
      cfg: TextBudgetLoadConfig,
    ) => {
      if (!docInfo) {
        // Nothing can be read without the info. Keep the request and show the view's loading
        // state instead of dropping it; the effect below runs it once the info is available.
        pendingLoadsRef.current.set(cfg.setRawText, { docId: targetDocId, cfg });
        cfg.setLoading(true);
        return;
      }
      if (docInfo.file_size > cfg.maxBytes) {
        cfg.setTooLarge(true);
        cfg.setRawText(null);
        cfg.setLoading(false);
        return;
      }
      cfg.setTooLarge(false);
      cfg.setLoading(true);
      try {
        const result = await loadFullDocumentText(targetDocId, docInfo.total_lines, {
          maxLines: cfg.maxLines,
          maxLineBytes: cfg.maxBytes,
          maxCols: cfg.maxCols,
          isStale: () => activeDocIdRef.current !== targetDocId,
        });
        if (result.status === 'too_large') {
          cfg.setTooLarge(true);
          cfg.setRawText(null);
          return;
        }
        cfg.setRawText(result.text);
      } catch (err) {
        if (err instanceof FullTextStaleError) return;
        if (activeDocIdRef.current === targetDocId) {
          cfg.setRawText(null);
        }
      } finally {
        if (activeDocIdRef.current === targetDocId) {
          cfg.setLoading(false);
        }
      }
    },
    [activeDocIdRef],
  );

  // Runs the loads that were requested before the document info was available.
  useEffect(() => {
    if (!info || pendingLoadsRef.current.size === 0) return;
    const pending = Array.from(pendingLoadsRef.current.values());
    pendingLoadsRef.current.clear();
    for (const { docId: requestedDocId, cfg } of pending) {
      // Requests of a previous document are dropped: its views were reset on the switch.
      if (requestedDocId === docId) void loadFullTextWithBudget(docId, info, cfg);
    }
  }, [docId, info, loadFullTextWithBudget]);

  const loadFullJsonText = useCallback(
    (targetDocId: number, docInfo: TextDocumentInfo | null) =>
      loadFullTextWithBudget(targetDocId, docInfo, {
        maxBytes: MAX_JSON_TREE_BYTES,
        maxLines: MAX_JSON_TREE_LINES,
        maxCols,
        setRawText: setJsonRawText,
        setLoading: setJsonLoading,
        setTooLarge: setJsonTooLarge,
      }),
    [loadFullTextWithBudget, maxCols],
  );

  const loadFullIgnoreText = useCallback(
    (targetDocId: number, docInfo: TextDocumentInfo | null) =>
      loadFullTextWithBudget(targetDocId, docInfo, {
        maxBytes: MAX_IGNORE_VIEW_BYTES,
        maxLines: MAX_IGNORE_VIEW_LINES,
        maxCols,
        setRawText: setIgnoreRawText,
        setLoading: setIgnoreLoading,
        setTooLarge: setIgnoreTooLarge,
      }),
    [loadFullTextWithBudget, maxCols],
  );

  const loadFullRichText = useCallback(
    (targetDocId: number, docInfo: TextDocumentInfo | null) =>
      loadFullTextWithBudget(targetDocId, docInfo, {
        maxBytes: MAX_RICH_TEXT_BYTES,
        maxLines: MAX_RICH_TEXT_LINES,
        maxCols,
        setRawText: setRichRawText,
        setLoading: setRichLoading,
        setTooLarge: setRichTooLarge,
      }),
    [loadFullTextWithBudget, maxCols],
  );

  const ensureRichTextLoaded = useCallback(async () => {
    if (richRawText !== null || richTooLarge) return;
    if (
      info &&
      info.file_size <= MAX_RICH_TEXT_BYTES &&
      info.indexing_complete &&
      startLine === 0 &&
      lines.length >= info.total_lines &&
      !lines.some((l) => l.truncated)
    ) {
      setRichTooLarge(false);
      setRichLoading(false);
      setRichRawText(lines.map((l) => l.text).join('\n'));
      return;
    }
    await loadFullRichText(docId, info);
  }, [docId, info, lines, loadFullRichText, richRawText, richTooLarge, startLine]);

  const resetRichViewsForDocSwitch = useCallback(
    (restoredMdTocOpen: boolean, restoredMdWidthMode: MarkdownWidthMode) => {
      pendingLoadsRef.current.clear();
      setMarkdownHtml('');
      setMdTocOpen(restoredMdTocOpen);
      setMdWidthMode(restoredMdWidthMode);
      setMdReaderHitCount(0);
      setMdReaderHitIdx(0);
      setJsonRawText(null);
      setJsonLoading(false);
      setJsonTooLarge(false);
      setIgnoreRawText(null);
      setIgnoreLoading(false);
      setIgnoreTooLarge(false);
      setRichRawText(null);
      setRichLoading(false);
      setRichTooLarge(false);
      setCodeOutlineOpen(false);
    },
    [],
  );

  const hydrateRichViewsOnInit = useCallback(
    async (opts: {
      docId: number;
      docInfo: TextDocumentInfo;
      effectiveMode: TextViewMode;
      restoredMode: TextViewMode;
      isIgnoreTab: boolean;
      targetStart: number;
      respLines: TextLineSlice[];
      respTotalLines: number;
      respIndexingComplete: boolean;
      isCancelled: () => boolean;
    }) => {
      const {
        docId: initDocId,
        docInfo,
        effectiveMode,
        restoredMode,
        isIgnoreTab,
        targetStart,
        respLines,
        respTotalLines,
        respIndexingComplete,
        isCancelled,
      } = opts;
      if (effectiveMode === 'markdown' && docInfo.is_markdown) {
        const html = await engineClient.textRenderMarkdown(initDocId).catch(() => '');
        if (isCancelled()) return;
        setMarkdownHtml(html);
        setViewMode('markdown');
      }
      if (effectiveMode === 'ignore_rules' && isIgnoreTab) {
        setViewMode('ignore_rules');
        if (
          docInfo.file_size <= MAX_IGNORE_VIEW_BYTES &&
          respIndexingComplete &&
          targetStart === 0 &&
          respLines.length >= respTotalLines &&
          !respLines.some((l) => l.truncated)
        ) {
          setIgnoreTooLarge(false);
          setIgnoreLoading(false);
          setIgnoreRawText(respLines.map((l) => l.text).join('\n'));
        } else {
          void loadFullIgnoreText(initDocId, docInfo);
        }
      }
      if (
        effectiveMode === 'config_view' ||
        effectiveMode === 'xml_tree' ||
        effectiveMode === 'prose_reader'
      ) {
        if (
          docInfo.file_size <= MAX_RICH_TEXT_BYTES &&
          respIndexingComplete &&
          targetStart === 0 &&
          respLines.length >= respTotalLines &&
          !respLines.some((l) => l.truncated)
        ) {
          setRichTooLarge(false);
          setRichLoading(false);
          setRichRawText(respLines.map((l) => l.text).join('\n'));
        } else {
          void loadFullRichText(initDocId, docInfo);
        }
      }
      if (restoredMode === 'json_tree') {
        void loadFullJsonText(initDocId, docInfo);
      }
    },
    [loadFullIgnoreText, loadFullJsonText, loadFullRichText, setViewMode],
  );

  const reloadRichViewsOnEncodingChange = useCallback(
    async (targetDocId: number, updated: TextDocumentInfo): Promise<boolean> => {
      setJsonRawText(null);
      setIgnoreRawText(null);
      setRichRawText(null);
      if (viewMode === 'markdown' && updated.is_markdown) {
        const html = await engineClient.textRenderMarkdown(targetDocId);
        setMarkdownHtml(html);
        return true;
      }
      if (viewMode === 'json_tree') {
        await loadFullJsonText(targetDocId, updated);
        return true;
      }
      if (viewMode === 'ignore_rules') {
        await loadFullIgnoreText(targetDocId, updated);
        return true;
      }
      if (
        viewMode === 'config_view' ||
        viewMode === 'xml_tree' ||
        viewMode === 'prose_reader'
      ) {
        await loadFullRichText(targetDocId, updated);
        return true;
      }
      if (codeOutlineOpen) {
        void loadFullRichText(targetDocId, updated);
      }
      return false;
    },
    [codeOutlineOpen, loadFullIgnoreText, loadFullJsonText, loadFullRichText, viewMode],
  );

  const handleToggleMarkdown = useCallback(async () => {
    if (viewMode === 'markdown') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
      return;
    }
    const html = await engineClient.textRenderMarkdown(docId);
    setMarkdownHtml(html);
    setViewMode('markdown');
  }, [docId, needsScrollSyncRef, setViewMode, viewMode]);

  const handleToggleJsonTree = useCallback(async () => {
    if (viewMode === 'json_tree') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
      return;
    }
    setViewMode('json_tree');
    await loadFullJsonText(docId, info);
  }, [docId, info, loadFullJsonText, needsScrollSyncRef, setViewMode, viewMode]);

  const handleToggleIgnoreRules = useCallback(async () => {
    if (viewMode === 'ignore_rules') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
      return;
    }
    setViewMode('ignore_rules');
    await loadFullIgnoreText(docId, info);
  }, [docId, info, loadFullIgnoreText, needsScrollSyncRef, setViewMode, viewMode]);

  const handleToggleRichMode = useCallback(
    async (target: 'config_view' | 'xml_tree' | 'prose_reader') => {
      if (viewMode === target) {
        needsScrollSyncRef.current = true;
        setViewMode('source');
        return;
      }
      setViewMode(target);
      await ensureRichTextLoaded();
    },
    [ensureRichTextLoaded, needsScrollSyncRef, setViewMode, viewMode],
  );

  const handleToggleCodeOutline = useCallback(async () => {
    if (codeOutlineOpen) {
      setCodeOutlineOpen(false);
      return;
    }
    setCodeOutlineOpen(true);
    await ensureRichTextLoaded();
  }, [codeOutlineOpen, ensureRichTextLoaded]);

  return {
    markdownHtml,
    mdTocOpen,
    setMdTocOpen,
    mdWidthMode,
    setMdWidthMode,
    mdReaderHitCount,
    setMdReaderHitCount,
    mdReaderHitIdx,
    setMdReaderHitIdx,
    jsonRawText,
    jsonLoading,
    jsonTooLarge,
    ignoreRawText,
    ignoreLoading,
    ignoreTooLarge,
    richRawText,
    richLoading,
    richTooLarge,
    codeOutlineOpen,
    setCodeOutlineOpen,
    isJsonFile,
    isIgnoreDoc,
    configFormat,
    isXmlDoc,
    resetRichViewsForDocSwitch,
    hydrateRichViewsOnInit,
    reloadRichViewsOnEncodingChange,
    handleToggleMarkdown,
    handleToggleJsonTree,
    handleToggleIgnoreRules,
    handleToggleRichMode,
    handleToggleCodeOutline,
  };
}
