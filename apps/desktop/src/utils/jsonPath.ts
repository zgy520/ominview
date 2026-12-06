import {
  formatJsonPath,
  formatJsonPointer,
  type JsonAstNode,
  type JsonPathSegment,
} from './jsonAst';

export interface JsonPathMatch {
  path: string;
  pointer: string;
  segments: JsonPathSegment[];
  node: JsonAstNode;
}

export interface JsonPathEvalResult {
  matches: JsonPathMatch[];
  truncated: boolean;
  error?: string;
}

type PathStep =
  | { kind: 'prop'; name: string }
  | { kind: 'wildcard' }
  | { kind: 'index'; index: number }
  | { kind: 'slice'; start: number | null; end: number | null }
  | { kind: 'recursive'; name: string | null }
  | { kind: 'filter'; key: string; op: '==' | '!='; expected: string };

const MAX_JSONPATH_MATCHES = 5_000;

function parseSteps(expr: string): { steps: PathStep[]; error?: string } {
  const s = expr.trim();
  if (!s.startsWith('$')) {
    return { steps: [], error: 'JSONPath must start with $' };
  }
  const steps: PathStep[] = [];
  let i = 1;

  while (i < s.length) {
    if (s[i] === ' ') {
      i += 1;
      continue;
    }
    if (s[i] === '.' && s[i + 1] === '.') {
      i += 2;
      if (s[i] === '*') {
        steps.push({ kind: 'recursive', name: null });
        i += 1;
        continue;
      }
      if (s[i] === '[') {
        steps.push({ kind: 'recursive', name: null });
        continue;
      }
      let name = '';
      while (i < s.length && s[i] !== '.' && s[i] !== '[') {
        name += s[i];
        i += 1;
      }
      if (!name) return { steps: [], error: 'Expected property name after ..' };
      steps.push({ kind: 'recursive', name });
      continue;
    }
    if (s[i] === '.') {
      i += 1;
      if (s[i] === '*') {
        steps.push({ kind: 'wildcard' });
        i += 1;
        continue;
      }
      let name = '';
      while (i < s.length && s[i] !== '.' && s[i] !== '[') {
        name += s[i];
        i += 1;
      }
      if (!name) return { steps: [], error: 'Expected property name after .' };
      steps.push({ kind: 'prop', name });
      continue;
    }
    if (s[i] === '[') {
      const close = s.indexOf(']', i + 1);
      if (close < 0) return { steps: [], error: 'Unclosed [ in JSONPath' };
      const inner = s.slice(i + 1, close).trim();
      i = close + 1;

      if (inner === '*') {
        steps.push({ kind: 'wildcard' });
        continue;
      }
      if (
        (inner.startsWith("'") && inner.endsWith("'")) ||
        (inner.startsWith('"') && inner.endsWith('"'))
      ) {
        steps.push({ kind: 'prop', name: inner.slice(1, -1) });
        continue;
      }
      if (inner.startsWith('?(') && inner.endsWith(')')) {
        const cond = inner.slice(2, -1).trim();
        const m = /^@\.([A-Za-z0-9_$-]+)\s*(==|!=)\s*(.+)$/.exec(cond);
        if (!m) {
          return { steps: [], error: `Unsupported filter syntax: ${inner}` };
        }
        let expected = m[3].trim();
        if (
          (expected.startsWith("'") && expected.endsWith("'")) ||
          (expected.startsWith('"') && expected.endsWith('"'))
        ) {
          expected = expected.slice(1, -1);
        }
        steps.push({ kind: 'filter', key: m[1], op: m[2] as '==' | '!=', expected });
        continue;
      }
      if (inner.includes(':')) {
        const [a, b] = inner.split(':');
        const start = a.trim() === '' ? null : Number(a.trim());
        const end = b.trim() === '' ? null : Number(b.trim());
        if ((start !== null && Number.isNaN(start)) || (end !== null && Number.isNaN(end))) {
          return { steps: [], error: `Invalid slice: [${inner}]` };
        }
        steps.push({ kind: 'slice', start, end });
        continue;
      }
      const idx = Number(inner);
      if (!Number.isInteger(idx)) {
        return { steps: [], error: `Invalid index: [${inner}]` };
      }
      steps.push({ kind: 'index', index: idx });
      continue;
    }
    return { steps: [], error: `Unexpected character '${s[i]}' in JSONPath` };
  }

  return { steps };
}

function scalarText(node: JsonAstNode): string {
  switch (node.kind) {
    case 'string':
      return node.stringValue ?? '';
    case 'number':
      return node.rawNumber ?? '';
    case 'boolean':
      return node.boolValue ? 'true' : 'false';
    case 'null':
      return 'null';
    default:
      return '';
  }
}

export function evaluateJsonPath(root: JsonAstNode, expr: string): JsonPathEvalResult {
  const parsed = parseSteps(expr);
  if (parsed.error) {
    return { matches: [], truncated: false, error: parsed.error };
  }

  let current: Array<{ segments: JsonPathSegment[]; node: JsonAstNode }> = [
    { segments: [], node: root },
  ];
  let truncated = false;

  const pushNext = (
    dst: Array<{ segments: JsonPathSegment[]; node: JsonAstNode }>,
    segments: JsonPathSegment[],
    node: JsonAstNode,
  ): boolean => {
    if (dst.length >= MAX_JSONPATH_MATCHES) {
      truncated = true;
      return false;
    }
    dst.push({ segments, node });
    return true;
  };

  for (const step of parsed.steps) {
    const next: Array<{ segments: JsonPathSegment[]; node: JsonAstNode }> = [];
    for (const item of current) {
      if (next.length >= MAX_JSONPATH_MATCHES) {
        truncated = true;
        break;
      }
      const { node, segments } = item;
      switch (step.kind) {
        case 'prop': {
          if (node.kind === 'object' && node.entries) {
            for (const entry of node.entries) {
              if (entry.key === step.name) {
                pushNext(next, [...segments, entry.key], entry.value);
              }
            }
          }
          break;
        }
        case 'wildcard': {
          if (node.kind === 'object' && node.entries) {
            for (const entry of node.entries) {
              if (!pushNext(next, [...segments, entry.key], entry.value)) break;
            }
          } else if (node.kind === 'array' && node.items) {
            for (let idx = 0; idx < node.items.length; idx += 1) {
              if (!pushNext(next, [...segments, idx], node.items[idx])) break;
            }
          }
          break;
        }
        case 'index': {
          if (node.kind === 'array' && node.items) {
            const len = node.items.length;
            const resolved = step.index < 0 ? len + step.index : step.index;
            if (resolved >= 0 && resolved < len) {
              pushNext(next, [...segments, resolved], node.items[resolved]);
            }
          }
          break;
        }
        case 'slice': {
          if (node.kind === 'array' && node.items) {
            const len = node.items.length;
            const rawStart = step.start ?? 0;
            const rawEnd = step.end ?? len;
            const lo = Math.max(0, rawStart < 0 ? len + rawStart : rawStart);
            const hi = Math.min(len, rawEnd < 0 ? len + rawEnd : rawEnd);
            for (let idx = lo; idx < hi; idx += 1) {
              if (!pushNext(next, [...segments, idx], node.items[idx])) break;
            }
          }
          break;
        }
        case 'filter': {
          if (node.kind === 'array' && node.items) {
            for (let idx = 0; idx < node.items.length; idx += 1) {
              const child = node.items[idx];
              if (child.kind !== 'object' || !child.entries) continue;
              const field = child.entries.find((e) => e.key === step.key);
              if (!field) continue;
              const valStr = scalarText(field.value);
              const matched = step.op === '==' ? valStr === step.expected : valStr !== step.expected;
              if (matched && !pushNext(next, [...segments, idx], child)) break;
            }
          }
          break;
        }
        case 'recursive': {
          const stack: Array<{ segs: JsonPathSegment[]; n: JsonAstNode }> = [
            { segs: segments, n: node },
          ];
          while (stack.length > 0 && next.length < MAX_JSONPATH_MATCHES) {
            const top = stack.pop()!;
            if (top.n.kind === 'object' && top.n.entries) {
              for (let k = top.n.entries.length - 1; k >= 0; k -= 1) {
                const entry = top.n.entries[k];
                const childSegs = [...top.segs, entry.key];
                stack.push({ segs: childSegs, n: entry.value });
              }
              for (const entry of top.n.entries) {
                if (step.name === null || entry.key === step.name) {
                  if (!pushNext(next, [...top.segs, entry.key], entry.value)) break;
                }
              }
            } else if (top.n.kind === 'array' && top.n.items) {
              for (let k = top.n.items.length - 1; k >= 0; k -= 1) {
                stack.push({ segs: [...top.segs, k], n: top.n.items[k] });
              }
              if (step.name === null) {
                for (let k = 0; k < top.n.items.length; k += 1) {
                  if (!pushNext(next, [...top.segs, k], top.n.items[k])) break;
                }
              }
            }
          }
          break;
        }
      }
    }
    current = next;
  }

  return {
    matches: current.map((item) => ({
      path: formatJsonPath(item.segments),
      pointer: formatJsonPointer(item.segments),
      segments: item.segments,
      node: item.node,
    })),
    truncated,
  };
}
