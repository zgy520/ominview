import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { stringifyAst, type JsonAstNode } from '../../utils/jsonAst';

interface JsonArrayTableProps {
  arrayNode: JsonAstNode;
  titlePath: string;
  onBackToTree: () => void;
}

const MAX_TABLE_ROWS = 500;

function formatCellValue(node: JsonAstNode | undefined): string {
  if (!node) return '';
  switch (node.kind) {
    case 'string':
      return node.stringValue ?? '';
    case 'number':
      return node.rawNumber ?? '';
    case 'boolean':
      return node.boolValue ? 'true' : 'false';
    case 'null':
      return 'null';
    case 'array':
    case 'object':
      return stringifyAst(node, { indent: 0 });
  }
}

export function JsonArrayTable({ arrayNode, titlePath, onBackToTree }: JsonArrayTableProps) {
  const { t } = useTranslation('common');
  const [selected, setSelected] = useState<{ row: number; col: string; value: string } | null>(
    null,
  );
  const [copied, setCopied] = useState(false);

  const items = arrayNode.items ?? [];
  const visibleItems = useMemo(() => items.slice(0, MAX_TABLE_ROWS), [items]);

  const columns = useMemo(() => {
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const item of visibleItems.slice(0, 200)) {
      if (item.kind !== 'object' || !item.entries) continue;
      for (const entry of item.entries) {
        if (!seen.has(entry.key)) {
          seen.add(entry.key);
          ordered.push(entry.key);
        }
      }
    }
    return ordered;
  }, [visibleItems]);

  const handleCopyCell = () => {
    if (!selected) return;
    void navigator.clipboard?.writeText(selected.value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div data-testid="json-array-table" className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ov-border)] bg-[var(--ov-chrome)] px-3 py-1.5 text-xs">
        <button
          type="button"
          data-testid="json-table-back-btn"
          onClick={onBackToTree}
          className="ov-btn-ghost h-6 px-2 text-[11px]"
        >
          ← {t('text_viewer.json_back_to_tree')}
        </button>
        <span className="font-mono text-[11px] font-semibold text-[var(--ov-fg)]">
          {titlePath}
        </span>
        <span className="ov-num text-[11px] text-[var(--ov-muted)]">
          {t('text_viewer.json_items_count', { count: items.length })}
        </span>
        {selected && (
          <>
            <span className="ov-divider" />
            <span className="ov-num rounded bg-[var(--ov-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ov-muted)]">
              [{selected.row}].{selected.col}
            </span>
            <span
              data-testid="json-table-cell-value"
              className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--ov-fg)]"
              title={selected.value}
            >
              {selected.value}
            </span>
            <button
              type="button"
              data-testid="json-table-copy-cell-btn"
              onClick={handleCopyCell}
              className="ov-btn-ghost h-5 px-2 text-[10px]"
            >
              {copied ? t('text_viewer.json_copied') : t('text_viewer.csv_copy_cell')}
            </button>
          </>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-start text-xs">
          <thead className="sticky top-0 z-10 bg-[var(--ov-surface)] shadow-[0_1px_0_var(--ov-border)]">
            <tr>
              <th className="w-12 border-e border-[var(--ov-border)] px-2 py-1.5 text-end font-mono text-[10px] text-[var(--ov-muted)]">
                #
              </th>
              {columns.map((col) => (
                <th
                  key={col}
                  className="max-w-72 truncate border-e border-[var(--ov-border)] px-2.5 py-1.5 text-start font-mono text-[11px] font-semibold text-[var(--ov-fg)]"
                  title={col}
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleItems.map((item, rIdx) => {
              const map = new Map<string, JsonAstNode>();
              if (item.kind === 'object' && item.entries) {
                for (const e of item.entries) map.set(e.key, e.value);
              }
              return (
                <tr
                  key={rIdx}
                  className="border-b border-[var(--ov-border-subtle)] hover:bg-[var(--ov-surface)]"
                >
                  <td className="ov-num border-e border-[var(--ov-border)] bg-[var(--ov-surface)]/70 px-2 py-1 text-end font-mono text-[11px] text-[var(--ov-muted)]">
                    {rIdx}
                  </td>
                  {columns.map((col) => {
                    const val = formatCellValue(map.get(col));
                    const isSel = selected?.row === rIdx && selected.col === col;
                    return (
                      <td
                        key={col}
                        data-testid={`json-table-cell-${rIdx}-${col}`}
                        title={val}
                        onClick={() => setSelected({ row: rIdx, col, value: val })}
                        className={`max-w-72 cursor-pointer truncate border-e border-[var(--ov-border-subtle)] px-2.5 py-1 font-mono text-[11px] ${
                          isSel
                            ? 'bg-[var(--ov-accent-soft)] ring-1 ring-inset ring-[var(--ov-fg)]/45'
                            : ''
                        }`}
                      >
                        {val}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
