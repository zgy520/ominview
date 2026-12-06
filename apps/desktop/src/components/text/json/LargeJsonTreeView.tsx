import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engineClient } from '../../../services/engineClient';
import type { JsonLazyChild, TextJsonChildrenResponse } from '../../../types/engine';
import { formatJsonPath, formatJsonPointer, type JsonPathSegment } from '../utils/jsonAst';

interface LargeJsonTreeViewProps {
  docId: number;
  fileSize: number;
  fontSize: number;
  onSwitchToSource: () => void;
}

interface LazyBranchState {
  loading: boolean;
  children: JsonLazyChild[];
  hasMore: boolean;
  nextOffset: number;
  error: string | null;
}

const PAGE_SIZE = 200;

export function LargeJsonTreeView({
  docId,
  fileSize,
  fontSize,
  onSwitchToSource,
}: LargeJsonTreeViewProps) {
  const { t, i18n } = useTranslation('common');
  const [rootMeta, setRootMeta] = useState<TextJsonChildrenResponse | null>(null);
  const [rootLoading, setRootLoading] = useState(true);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set(['$']));
  const [branches, setBranches] = useState<Record<string, LazyBranchState>>({});
  const [selectedPath, setSelectedPath] = useState<JsonPathSegment[]>([]);
  const [hoveredContainerPath, setHoveredContainerPath] = useState<string | null>(null);
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);

  const flashCopied = (label: string) => {
    setCopiedMsg(label);
    window.setTimeout(() => setCopiedMsg((cur) => (cur === label ? null : cur)), 1400);
  };

  useEffect(() => {
    let cancelled = false;
    setRootLoading(true);
    setBranches({});
    setExpandedKeys(new Set(['$']));
    setSelectedPath([]);
    void engineClient
      .textJsonInspectChildren(docId, 0, 0, 0, PAGE_SIZE)
      .then((res) => {
        if (cancelled) return;
        setRootMeta(res);
        setBranches({
          $: {
            loading: false,
            children: res.children,
            hasMore: res.has_more,
            nextOffset: res.children.length,
            error: res.error,
          },
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setRootMeta({
          container_kind: 'null',
          start_byte: 0,
          end_byte: 0,
          offset: 0,
          children: [],
          has_more: false,
          is_jsonl: false,
          error: String(err),
        });
      })
      .finally(() => {
        if (!cancelled) setRootLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [docId]);

  const loadMoreBranch = useCallback(
    async (branchKey: string, startByte: number, endByte: number, offset: number) => {
      setBranches((prev) => ({
        ...prev,
        [branchKey]: {
          loading: true,
          children: prev[branchKey]?.children ?? [],
          hasMore: prev[branchKey]?.hasMore ?? false,
          nextOffset: offset,
          error: null,
        },
      }));
      try {
        const res = await engineClient.textJsonInspectChildren(
          docId,
          startByte,
          endByte,
          offset,
          PAGE_SIZE,
        );
        setBranches((prev) => {
          const existing = offset === 0 ? [] : (prev[branchKey]?.children ?? []);
          const merged = [...existing, ...res.children];
          return {
            ...prev,
            [branchKey]: {
              loading: false,
              children: merged,
              hasMore: res.has_more,
              nextOffset: merged.length,
              error: res.error,
            },
          };
        });
      } catch (err) {
        setBranches((prev) => ({
          ...prev,
          [branchKey]: {
            loading: false,
            children: prev[branchKey]?.children ?? [],
            hasMore: false,
            nextOffset: offset,
            error: String(err),
          },
        }));
      }
    },
    [docId],
  );

  const toggleNode = (branchKey: string, node: JsonLazyChild) => {
    const next = new Set(expandedKeys);
    if (next.has(branchKey)) {
      next.delete(branchKey);
      setExpandedKeys(next);
      return;
    }
    next.add(branchKey);
    setExpandedKeys(next);
    if (!branches[branchKey]) {
      void loadMoreBranch(branchKey, node.start_byte, node.end_byte, 0);
    }
  };

  const handleCopyLazyNode = async (node: JsonLazyChild, pretty: boolean) => {
    const slice = await engineClient.textJsonReadNode(
      docId,
      node.start_byte,
      node.end_byte,
      4 * 1024 * 1024,
    );
    let out = slice.content;
    if (pretty && !slice.truncated && (node.kind === 'object' || node.kind === 'array')) {
      try {
        // Keep raw slice if 64-bit ints might lose precision; otherwise pretty-print
        if (!/\b\d{16,}\b/.test(out)) {
          out = JSON.stringify(JSON.parse(out), null, 2);
        }
      } catch {
        // Keep exact raw slice
      }
    }
    await navigator.clipboard?.writeText(out);
    flashCopied(pretty ? 'pretty' : 'raw');
  };

  const renderChildren = (
    branchKey: string,
    parentSegments: JsonPathSegment[],
    startByte: number,
    endByte: number,
    depth: number,
  ): React.ReactNode => {
    const branch = branches[branchKey];
    if (!branch) return null;
    if (branch.loading && branch.children.length === 0) {
      return (
        <div
          style={{ paddingInlineStart: `${depth * 16 + 20}px` }}
          className="py-1 text-[11px] text-[var(--ov-muted)]"
        >
          {t('text_viewer.inspector_loading_full')}
        </div>
      );
    }
    return (
      <div>
        {branch.children.map((child) => {
          const seg: JsonPathSegment = child.key !== null ? child.key : child.index;
          const childSegments = [...parentSegments, seg];
          const childPath = formatJsonPath(childSegments);
          const childPointer = formatJsonPointer(childSegments);
          const isContainer = child.kind === 'object' || child.kind === 'array';
          const isOpen = expandedKeys.has(childPath);
          const isBracketActive = isContainer && isOpen && hoveredContainerPath === childPath;

          return (
            <div key={`${childPath}-${child.start_byte}`}>
              <div
                data-testid={`lazy-json-node-${childPath}`}
                onClick={() => {
                  setSelectedPath(childSegments);
                  if (isContainer) toggleNode(childPath, child);
                }}
                onMouseEnter={() => {
                  if (isContainer && isOpen) setHoveredContainerPath(childPath);
                }}
                onMouseLeave={() => {
                  if (isContainer) {
                    setHoveredContainerPath((cur) => (cur === childPath ? null : cur));
                  }
                }}
                style={{ paddingInlineStart: `${depth * 16 + 8}px` }}
                className="group flex cursor-pointer items-baseline rounded px-1 py-0.5 hover:bg-[var(--ov-surface)]"
              >
                <span className="me-1 inline-block w-3 text-center text-[10px] text-[var(--ov-muted)]">
                  {isContainer ? (isOpen ? '▾' : '▸') : '·'}
                </span>
                <span
                  className="me-1 font-medium"
                  style={{
                    color: child.key !== null ? 'var(--ov-syn-type)' : 'var(--ov-muted)',
                  }}
                >
                  {child.key !== null ? JSON.stringify(child.key) : `[${child.index}]`}
                  <span className="text-[var(--ov-muted)]">:</span>
                </span>
                {isContainer ? (
                  <span className="text-[var(--ov-muted)]">
                    <span className={isBracketActive ? 'ov-bracket-match px-0.5' : undefined}>
                      {isOpen ? (child.kind === 'array' ? '[' : '{') : child.preview}
                    </span>
                  </span>
                ) : child.kind === 'string' ? (
                  <span className="break-all" style={{ color: 'var(--ov-syn-string)' }}>
                    {JSON.stringify(child.preview)}
                  </span>
                ) : (
                  <span style={{ color: 'var(--ov-syn-number)' }}>{child.preview}</span>
                )}

                <span className="ms-2 inline-flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                  <button
                    type="button"
                    data-testid={`lazy-copy-path-${childPath}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void navigator.clipboard?.writeText(childPath);
                      flashCopied(childPath);
                    }}
                    className="rounded border border-[var(--ov-border-subtle)] bg-[var(--ov-surface)] px-1 text-[10px] text-[var(--ov-muted)] hover:text-[var(--ov-fg)]"
                  >
                    {t('text_viewer.json_copy_path')}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void navigator.clipboard?.writeText(childPointer);
                      flashCopied(childPointer);
                    }}
                    className="rounded border border-[var(--ov-border-subtle)] bg-[var(--ov-surface)] px-1 text-[10px] text-[var(--ov-muted)] hover:text-[var(--ov-fg)]"
                  >
                    {t('text_viewer.json_copy_pointer')}
                  </button>
                  <button
                    type="button"
                    data-testid={`lazy-copy-val-${childPath}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCopyLazyNode(child, true);
                    }}
                    className="rounded border border-[var(--ov-border-subtle)] bg-[var(--ov-surface)] px-1 text-[10px] text-[var(--ov-muted)] hover:text-[var(--ov-fg)]"
                  >
                    {t('text_viewer.json_copy_value')}
                  </button>
                </span>
              </div>
              {isContainer && isOpen && (
                <>
                  {renderChildren(
                    childPath,
                    childSegments,
                    child.start_byte,
                    child.end_byte,
                    depth + 1,
                  )}
                  <div
                    data-testid={`lazy-json-close-${childPath}`}
                    onMouseEnter={() => setHoveredContainerPath(childPath)}
                    onMouseLeave={() =>
                      setHoveredContainerPath((cur) => (cur === childPath ? null : cur))
                    }
                    style={{ paddingInlineStart: `${depth * 16 + 22}px` }}
                    className="cursor-pointer px-1 py-0.5 text-[var(--ov-muted)] hover:bg-[var(--ov-surface)]"
                  >
                    <span className={isBracketActive ? 'ov-bracket-match px-0.5' : undefined}>
                      {child.kind === 'array' ? ']' : '}'}
                    </span>
                  </div>
                </>
              )}
            </div>
          );
        })}

        {branch.hasMore && (
          <div style={{ paddingInlineStart: `${depth * 16 + 24}px` }} className="py-1">
            <button
              type="button"
              data-testid={`lazy-load-more-${branchKey}`}
              disabled={branch.loading}
              onClick={() =>
                void loadMoreBranch(branchKey, startByte, endByte, branch.nextOffset)
              }
              className="ov-btn-ghost border border-[var(--ov-border)] px-2 text-[11px]"
            >
              {branch.loading
                ? t('text_viewer.inspector_loading_full')
                : t('text_viewer.json_load_more_lazy')}
            </button>
          </div>
        )}
      </div>
    );
  };

  if (rootLoading) {
    return (
      <div className="flex flex-1 items-center justify-center text-xs text-[var(--ov-muted)]">
        {t('text_viewer.inspector_loading_full')}
      </div>
    );
  }

  if (rootMeta?.error) {
    return (
      <div
        data-testid="json-large-error"
        className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-xs text-[var(--ov-muted)]"
      >
        <span className="text-[var(--ov-log-error)]">{rootMeta.error}</span>
        <button
          type="button"
          onClick={onSwitchToSource}
          className="ov-btn-ghost border border-[var(--ov-border)] px-3 text-[var(--ov-fg)]"
        >
          {t('text_viewer.mode_source')}
        </button>
      </div>
    );
  }

  const sizeMb = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }).format(
    fileSize / (1024 * 1024),
  );

  return (
    <div data-testid="large-json-tree-view" className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ov-border-subtle)] bg-[var(--ov-chrome)] px-3 py-1.5 text-xs">
        <span className="rounded bg-[var(--ov-accent-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--ov-fg)]">
          {t('text_viewer.json_streaming_badge', { sizeMb })}
        </span>
        {rootMeta?.is_jsonl && (
          <span className="rounded border border-[var(--ov-border)] bg-[var(--ov-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ov-fg)]">
            JSONL
          </span>
        )}
        <span className="font-mono text-[11px] text-[var(--ov-muted)]">
          {formatJsonPath(selectedPath)}
        </span>
        {copiedMsg && (
          <span className="ms-auto rounded bg-[var(--ov-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--ov-fg)]">
            {t('text_viewer.json_copied')}
          </span>
        )}
      </div>

      <div
        className="ov-text-mono min-h-0 flex-1 overflow-auto p-3"
        style={{ fontSize: `${fontSize}px`, lineHeight: 1.55 }}
      >
        {rootMeta && !rootMeta.is_jsonl && (rootMeta.container_kind === 'object' || rootMeta.container_kind === 'array') && (
          <div
            onMouseEnter={() => setHoveredContainerPath('$')}
            onMouseLeave={() => setHoveredContainerPath((cur) => (cur === '$' ? null : cur))}
            className="cursor-pointer px-1 py-0.5 text-[var(--ov-muted)]"
          >
            <span className={hoveredContainerPath === '$' ? 'ov-bracket-match px-0.5' : undefined}>
              {rootMeta.container_kind === 'array' ? '[' : '{'}
            </span>
          </div>
        )}
        {renderChildren('$', [], 0, 0, rootMeta && !rootMeta.is_jsonl ? 1 : 0)}
        {rootMeta && !rootMeta.is_jsonl && (rootMeta.container_kind === 'object' || rootMeta.container_kind === 'array') && (
          <div
            data-testid="lazy-json-close-$"
            onMouseEnter={() => setHoveredContainerPath('$')}
            onMouseLeave={() => setHoveredContainerPath((cur) => (cur === '$' ? null : cur))}
            className="cursor-pointer px-1 py-0.5 text-[var(--ov-muted)]"
          >
            <span className={hoveredContainerPath === '$' ? 'ov-bracket-match px-0.5' : undefined}>
              {rootMeta.container_kind === 'array' ? ']' : '}'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
