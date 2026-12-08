import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseJsonLosslessTolerant, stringifyAst, type JsonAstNode } from '../components/text/utils/jsonAst';
import {
  astSerializedByteLength,
  compactAstPreview,
  cutInline,
  DEFAULT_INLINE_LIMIT,
  effectiveInlineLimit,
  formatByteSize,
  INLINE_LIMIT_OPTIONS,
  isInlineLimit,
  jsonStringLiteralByteLength,
  NON_VIRTUALIZED_INLINE_LIMIT_MAX,
  stringLiteralDisplay,
  utf8ByteLength,
} from '../components/text/utils/jsonValueFormat';

const encoder = new TextEncoder();
const bytesOf = (text: string) => encoder.encode(text).length;

function parse(src: string): JsonAstNode {
  const res = parseJsonLosslessTolerant(src);
  if (!res.ok) throw new Error(`fixture did not parse: ${res.error.message}`);
  return res.root;
}

function collectNodes(node: JsonAstNode, out: JsonAstNode[] = []): JsonAstNode[] {
  out.push(node);
  for (const item of node.items ?? []) collectNodes(item, out);
  for (const entry of node.entries ?? []) collectNodes(entry.value, out);
  return out;
}

/** Strings covering every escaping class of JSON.stringify. */
const TRICKY_STRINGS = [
  '',
  'plain ascii',
  'quote " backslash \\ slash /',
  '\b\t\n\f\r',
  Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(i)).join(''),
  '\x7f\x80\u07ff\u0800\uffff',
  '中文字符 mixed with ascii',
  '😀 pair, lone high \ud83d, lone low \ude00, reversed \ude00\ud83d end',
  '\u2028\u2029 separators',
  `${'"'.repeat(40)}${'\u0001'.repeat(40)}${'😀'.repeat(40)}`,
];

const SAMPLE_DOC = JSON.stringify({
  timestamp: '2026-10-08T10:37:08.799Z',
  order_id: 0,
  payload: {
    type: 'function_call_output',
    output: 'Exit code: 0\nWall time: 0.4 seconds\n"quoted" \\ path\tend',
    zh: '中文字符中文字符',
    emoji: '😀😀😀',
    ctl: '\u0001\u001b[31m',
    'key with "quotes"': [1, 2.5, -3e10, true, false, null, [], {}],
  },
  list: [{ a: 1 }, 'two words', [[['deep']]]],
}).replace('"order_id":0', '"order_id":1844674407370955161234');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('inline display limits', () => {
  it('offers three tiers with 2,000 as default and caps non-virtualized views at 2,000', () => {
    expect(INLINE_LIMIT_OPTIONS).toEqual([500, 2000, 8000]);
    expect(DEFAULT_INLINE_LIMIT).toBe(2000);
    expect(NON_VIRTUALIZED_INLINE_LIMIT_MAX).toBe(2000);
    expect(isInlineLimit(500)).toBe(true);
    expect(isInlineLimit(8000)).toBe(true);
    expect(isInlineLimit(1000)).toBe(false);
    expect(isInlineLimit('2000')).toBe(false);
    expect(isInlineLimit(null)).toBe(false);

    expect(effectiveInlineLimit(8000)).toBe(8000);
    expect(effectiveInlineLimit(8000, NON_VIRTUALIZED_INLINE_LIMIT_MAX)).toBe(2000);
    expect(effectiveInlineLimit(500, NON_VIRTUALIZED_INLINE_LIMIT_MAX)).toBe(500);
    // Every effective value is itself one of the selectable tiers.
    for (const chosen of INLINE_LIMIT_OPTIONS) {
      expect(isInlineLimit(effectiveInlineLimit(chosen, NON_VIRTUALIZED_INLINE_LIMIT_MAX))).toBe(true);
    }
  });

  it('renders a cut string without a closing quote', () => {
    expect(stringLiteralDisplay({ text: 'a"b\n', truncated: false })).toBe('"a\\"b\\n"');
    expect(stringLiteralDisplay({ text: 'a"b\n', truncated: true })).toBe('"a\\"b\\n');
    expect(stringLiteralDisplay({ text: '', truncated: true })).toBe('"');
    expect(stringLiteralDisplay(cutInline('x'.repeat(10), 4))).toBe('"xxxx');
  });

  it('cuts only values longer than the limit and never splits a surrogate pair', () => {
    expect(cutInline('abc', 3)).toEqual({ text: 'abc', truncated: false });
    expect(cutInline('abcd', 3)).toEqual({ text: 'abc', truncated: true });
    expect(cutInline('', 0)).toEqual({ text: '', truncated: false });
    expect(cutInline('abc', 0)).toEqual({ text: '', truncated: true });

    const emoji = 'a😀b';
    // limit 2 would end between the two halves of the pair: drop the dangling high surrogate.
    expect(cutInline(emoji, 2)).toEqual({ text: 'a', truncated: true });
    expect(cutInline(emoji, 3)).toEqual({ text: 'a😀', truncated: true });
    expect(cutInline(emoji, 4)).toEqual({ text: emoji, truncated: false });
    // A lone high surrogate at the cut point is ordinary data and is kept.
    expect(cutInline('a\ud83dzz', 2)).toEqual({ text: 'a\ud83d', truncated: true });
  });
});

describe('compact AST preview', () => {
  it('equals the minified serialization when it fits and keeps 64-bit integers verbatim', () => {
    const root = parse(SAMPLE_DOC);
    const full = stringifyAst(root, { indent: 0 });
    expect(compactAstPreview(root, full.length)).toEqual({ text: full, truncated: false });
    expect(compactAstPreview(root, 1_000_000)).toEqual({ text: full, truncated: false });
    expect(full).toContain('"order_id":1844674407370955161234');
    for (const node of collectNodes(root)) {
      const text = stringifyAst(node, { indent: 0 });
      expect(compactAstPreview(node, text.length + 5)).toEqual({ text, truncated: false });
    }
  });

  it('is a maximal prefix of the minified serialization at every limit, never ending mid-escape', () => {
    const root = parse(SAMPLE_DOC);
    const full = stringifyAst(root, { indent: 0 });
    for (let limit = 0; limit < full.length; limit += 1) {
      const { text, truncated } = compactAstPreview(root, limit);
      expect(truncated).toBe(true);
      expect(text.length).toBeLessThanOrEqual(limit);
      // Only a string cut may stop short of the limit (the next unit needs up to 6 chars).
      expect(text.length).toBeGreaterThanOrEqual(limit - 5);
      expect(full.startsWith(text)).toBe(true);
      // No dangling backslash and no half surrogate pair at the cut.
      const trailingBackslashes = /\\*$/.exec(text)![0].length;
      expect(trailingBackslashes % 2).toBe(0);
      const last = text.charCodeAt(text.length - 1);
      const next = full.charCodeAt(text.length);
      expect(last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff).toBe(false);
    }
  });

  it('costs O(limit): never serializes more of a huge value than it shows', () => {
    const huge: JsonAstNode = {
      kind: 'object',
      line: 1,
      col: 1,
      entries: [
        { key: 'head', line: 1, value: { kind: 'string', line: 1, col: 1, stringValue: 'x'.repeat(2_000_000) } },
        { key: 'tail', line: 1, value: { kind: 'string', line: 1, col: 1, stringValue: 'never reached' } },
      ],
    };
    const stringify = vi.spyOn(JSON, 'stringify');
    const { text, truncated } = compactAstPreview(huge, 500);
    const longestInput = Math.max(
      ...stringify.mock.calls.map((call) => (typeof call[0] === 'string' ? call[0].length : 0)),
    );
    stringify.mockRestore();
    expect(truncated).toBe(true);
    expect(text).toBe(`{"head":"${'x'.repeat(491)}`);
    expect(text.length).toBe(500);
    expect(longestInput).toBeLessThanOrEqual(500);
  });
});

describe('byte sizes', () => {
  it('matches TextEncoder for raw text and for JSON string literals across every escape class', () => {
    for (const s of TRICKY_STRINGS) {
      expect(utf8ByteLength(s)).toBe(bytesOf(s));
      expect(jsonStringLiteralByteLength(s)).toBe(bytesOf(JSON.stringify(s)));
    }
    // Every single UTF-16 unit, alone and as the low half after a high surrogate.
    for (let code = 0; code <= 0xffff; code += code < 0x100 ? 1 : 257) {
      const single = String.fromCharCode(code);
      const afterHigh = `\ud83d${single}`;
      expect(jsonStringLiteralByteLength(single)).toBe(bytesOf(JSON.stringify(single)));
      expect(jsonStringLiteralByteLength(afterHigh)).toBe(bytesOf(JSON.stringify(afterHigh)));
      expect(utf8ByteLength(afterHigh)).toBe(bytesOf(afterHigh));
    }
  });

  it('reports the minified serialized size of every AST node', () => {
    const root = parse(SAMPLE_DOC);
    for (const node of collectNodes(root)) {
      expect(astSerializedByteLength(node)).toBe(bytesOf(stringifyAst(node, { indent: 0 })));
    }
    // Cached second lookup returns the same value.
    expect(astSerializedByteLength(root)).toBe(bytesOf(stringifyAst(root, { indent: 0 })));
    for (const s of TRICKY_STRINGS) {
      const node = parse(JSON.stringify({ [s]: [s] }));
      expect(astSerializedByteLength(node)).toBe(bytesOf(stringifyAst(node, { indent: 0 })));
    }
  });

  it('formats sizes with locale digits', () => {
    expect(formatByteSize(0, 'en')).toBe('0 B');
    expect(formatByteSize(1023, 'en')).toBe('1,023 B');
    expect(formatByteSize(1024, 'en')).toBe('1 KB');
    expect(formatByteSize(18_842, 'en')).toBe('18.4 KB');
    expect(formatByteSize(268_435, 'en')).toBe('262 KB');
    expect(formatByteSize(3_355_443, 'en')).toBe('3.2 MB');
    expect(formatByteSize(18_842, 'de')).toBe('18,4 KB');
    expect(formatByteSize(Number.NaN, 'en')).toBe('0 B');
    expect(formatByteSize(-5, 'en')).toBe('0 B');
  });
});
