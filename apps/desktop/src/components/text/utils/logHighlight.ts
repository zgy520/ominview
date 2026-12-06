export type LogLineLevel = 'error' | 'warn' | 'info' | 'debug' | 'other';

const ERROR_TOKEN_RE = /\b(?:FATAL|CRITICAL|CRIT|PANIC|ERROR|ERR)\b/i;
const WARN_TOKEN_RE = /\b(?:WARN|WARNING)\b/i;
const INFO_TOKEN_RE = /\b(?:INFO|NOTICE)\b/i;
const DEBUG_TOKEN_RE = /\b(?:DEBUG|TRACE)\b/i;
const TS_PREFIX_RE =
  /^(\[?\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?\]?|\d{2}:\d{2}:\d{2}(?:[.,]\d{1,6})?)/;

export function detectUiLogLevel(line: string): LogLineLevel {
  const head = line.length > 512 ? line.slice(0, 512) : line;
  if (ERROR_TOKEN_RE.test(head)) return 'error';
  if (WARN_TOKEN_RE.test(head)) return 'warn';
  if (INFO_TOKEN_RE.test(head)) return 'info';
  if (DEBUG_TOKEN_RE.test(head)) return 'debug';
  return 'other';
}

export function splitTimestampPrefix(line: string): { timestamp: string; rest: string } {
  const m = TS_PREFIX_RE.exec(line);
  if (!m) {
    return { timestamp: '', rest: line };
  }
  const ts = m[1];
  return { timestamp: ts, rest: line.slice(ts.length) };
}

export interface HighlightSegment {
  text: string;
  hit: boolean;
}

export type HighlightSlot = 0 | 1 | 2 | 3 | 4;

export interface HighlightRule {
  id: string;
  pattern: string;
  slot: HighlightSlot;
  enabled: boolean;
  caseSensitive: boolean;
}

export interface MultiHighlightSegment {
  text: string;
  kind: 'none' | 'search' | 'rule';
  slot?: HighlightSlot;
}

interface MatchSpan {
  start: number;
  end: number;
  kind: 'search' | 'rule';
  slot?: HighlightSlot;
  priority: number;
}

function collectLiteralMatches(
  text: string,
  pattern: string,
  caseSensitive: boolean,
  kind: 'search' | 'rule',
  priority: number,
  slot?: HighlightSlot,
): MatchSpan[] {
  if (!pattern || !text) return [];
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? pattern : pattern.toLowerCase();
  if (!needle) return [];
  const spans: MatchSpan[] = [];
  let cursor = 0;
  let hits = 0;
  while (cursor < text.length && hits < 48) {
    const idx = hay.indexOf(needle, cursor);
    if (idx < 0) break;
    spans.push({ start: idx, end: idx + needle.length, kind, slot, priority });
    cursor = idx + needle.length;
    hits += 1;
  }
  return spans;
}

function collectRegexMatches(
  text: string,
  pattern: string,
  caseSensitive: boolean,
  priority: number,
): MatchSpan[] {
  if (!pattern || !text) return [];
  try {
    const re = new RegExp(pattern, caseSensitive ? 'g' : 'gi');
    const spans: MatchSpan[] = [];
    let count = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null && count < 48) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      spans.push({
        start: m.index,
        end: m.index + m[0].length,
        kind: 'search',
        priority,
      });
      count += 1;
    }
    return spans;
  } catch {
    return [];
  }
}

export function highlightTextSegmentsMulti(
  text: string,
  searchQuery: string | string[],
  caseSensitive: boolean,
  useRegex: boolean,
  rules: HighlightRule[],
): MultiHighlightSegment[] | null {
  if (!text) return null;
  const searchQueries = (Array.isArray(searchQuery) ? searchQuery : [searchQuery]).filter(
    (q) => q.length > 0,
  );
  const activeRules = rules.filter((r) => r.enabled && r.pattern.length > 0);
  if (searchQueries.length === 0 && activeRules.length === 0) return null;

  const candidates: MatchSpan[] = [];
  for (const query of searchQueries) {
    const searchSpans = useRegex
      ? collectRegexMatches(text, query, caseSensitive, 0)
      : collectLiteralMatches(text, query, caseSensitive, 'search', 0);
    candidates.push(...searchSpans);
  }
  for (let i = 0; i < activeRules.length; i++) {
    const rule = activeRules[i];
    candidates.push(
      ...collectLiteralMatches(
        text,
        rule.pattern,
        rule.caseSensitive,
        'rule',
        i + 1,
        rule.slot,
      ),
    );
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => a.start - b.start || a.priority - b.priority || b.end - a.end);

  const chosen: MatchSpan[] = [];
  let tail = 0;
  for (const span of candidates) {
    if (span.start < tail || span.end <= span.start) continue;
    chosen.push(span);
    tail = span.end;
    if (chosen.length >= 96) break;
  }
  if (chosen.length === 0) return null;

  const out: MultiHighlightSegment[] = [];
  let cursor = 0;
  for (const span of chosen) {
    if (span.start > cursor) {
      out.push({ text: text.slice(cursor, span.start), kind: 'none' });
    }
    out.push({
      text: text.slice(span.start, span.end),
      kind: span.kind,
      slot: span.slot,
    });
    cursor = span.end;
  }
  if (cursor < text.length) {
    out.push({ text: text.slice(cursor), kind: 'none' });
  }
  return out;
}

export function highlightTextSegments(
  text: string,
  query: string,
  caseSensitive: boolean,
  useRegex: boolean,
): HighlightSegment[] {
  if (!query || !text) {
    return [{ text, hit: false }];
  }

  if (useRegex) {
    try {
      const re = new RegExp(query, caseSensitive ? 'g' : 'gi');
      const out: HighlightSegment[] = [];
      let last = 0;
      let count = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null && count < 64) {
        if (m[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        if (m.index > last) {
          out.push({ text: text.slice(last, m.index), hit: false });
        }
        out.push({ text: m[0], hit: true });
        last = m.index + m[0].length;
        count += 1;
      }
      if (last === 0) return [{ text, hit: false }];
      if (last < text.length) {
        out.push({ text: text.slice(last), hit: false });
      }
      return out;
    } catch {
      return [{ text, hit: false }];
    }
  }

  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [{ text, hit: false }];

  const out: HighlightSegment[] = [];
  let cursor = 0;
  let hits = 0;
  while (cursor < text.length && hits < 64) {
    const idx = hay.indexOf(needle, cursor);
    if (idx < 0) break;
    if (idx > cursor) {
      out.push({ text: text.slice(cursor, idx), hit: false });
    }
    out.push({ text: text.slice(idx, idx + needle.length), hit: true });
    cursor = idx + needle.length;
    hits += 1;
  }
  if (cursor === 0) return [{ text, hit: false }];
  if (cursor < text.length) {
    out.push({ text: text.slice(cursor), hit: false });
  }
  return out;
}
