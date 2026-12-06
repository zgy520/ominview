export type JsonAstKind = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';

export interface JsonAstEntry {
  key: string;
  value: JsonAstNode;
  line: number;
}

export interface JsonAstNode {
  kind: JsonAstKind;
  line: number;
  col: number;
  rawNumber?: string;
  stringValue?: string;
  boolValue?: boolean;
  entries?: JsonAstEntry[];
  items?: JsonAstNode[];
}

export type JsonRepairKind =
  | 'comment'
  | 'trailing_comma'
  | 'single_quote'
  | 'unquoted_key'
  | 'missing_comma'
  | 'unclosed_container'
  | 'unclosed_string'
  | 'python_literal'
  | 'non_finite_number'
  | 'jsonp'
  | 'jsonl';

export interface JsonRepairRecord {
  kind: JsonRepairKind;
  line: number;
  col: number;
  detail: string;
}

export interface JsonParseError {
  message: string;
  line: number;
  col: number;
}

export type JsonParseResult =
  | {
      ok: true;
      root: JsonAstNode;
      repairs: JsonRepairRecord[];
      isJsonl: boolean;
      recordCount: number;
    }
  | {
      ok: false;
      error: JsonParseError;
    };

export type JsonPathSegment = string | number;

export type JsonSemanticHint =
  | { kind: 'color'; value: string }
  | { kind: 'url'; value: string }
  | { kind: 'timestamp'; iso: string };

const MAX_PARSE_DEPTH = 128;
const MAX_REPAIR_LOG = 50;

class TolerantJsonParser {
  private readonly src: string;
  private pos = 0;
  private line = 1;
  private col = 1;
  public readonly repairs: JsonRepairRecord[] = [];
  private repairCount = 0;

  constructor(src: string) {
    this.src = src;
  }

  private recordRepair(kind: JsonRepairKind, line: number, col: number, detail: string) {
    this.repairCount += 1;
    if (this.repairs.length < MAX_REPAIR_LOG) {
      this.repairs.push({ kind, line, col, detail });
    }
  }

  public get totalRepairs(): number {
    return this.repairCount;
  }

  private eof(): boolean {
    return this.pos >= this.src.length;
  }

  private peek(offset = 0): string {
    return this.src[this.pos + offset] ?? '';
  }

  private advance(): string {
    const ch = this.src[this.pos] ?? '';
    this.pos += 1;
    if (ch === '\n') {
      this.line += 1;
      this.col = 1;
    } else {
      this.col += 1;
    }
    return ch;
  }

  public skipBomAndJsonpPrefix(): { hadJsonp: boolean } {
    if (this.peek() === '\uFEFF') {
      this.advance();
    }
    this.skipWsAndComments();
    // Detect optional JSONP wrapper like `callback({...});`
    const slice = this.src.slice(this.pos, this.pos + 96);
    const jsonpMatch = /^([A-Za-z_$][A-Za-z0-9_$.]*)\s*\(\s*(?=[{["'\-\d])/.exec(slice);
    if (jsonpMatch) {
      const startLine = this.line;
      const startCol = this.col;
      for (let i = 0; i < jsonpMatch[0].length; i += 1) {
        this.advance();
      }
      this.recordRepair('jsonp', startLine, startCol, `Stripped JSONP wrapper ${jsonpMatch[1]}(...)`);
      return { hadJsonp: true };
    }
    return { hadJsonp: false };
  }

  public skipWsAndComments() {
    while (!this.eof()) {
      const ch = this.peek();
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
        this.advance();
        continue;
      }
      if (ch === '/' && this.peek(1) === '/') {
        const l = this.line;
        const c = this.col;
        this.advance();
        this.advance();
        while (!this.eof() && this.peek() !== '\n') {
          this.advance();
        }
        this.recordRepair('comment', l, c, 'Stripped // line comment');
        continue;
      }
      if (ch === '/' && this.peek(1) === '*') {
        const l = this.line;
        const c = this.col;
        this.advance();
        this.advance();
        while (!this.eof()) {
          if (this.peek() === '*' && this.peek(1) === '/') {
            this.advance();
            this.advance();
            break;
          }
          this.advance();
        }
        this.recordRepair('comment', l, c, 'Stripped /* */ block comment');
        continue;
      }
      break;
    }
  }

  public parseValue(depth = 0): JsonAstNode {
    if (depth > MAX_PARSE_DEPTH) {
      throw this.makeError(`Maximum nesting depth (${MAX_PARSE_DEPTH}) exceeded`);
    }
    this.skipWsAndComments();
    if (this.eof()) {
      throw this.makeError('Unexpected end of JSON input');
    }
    const ch = this.peek();
    if (ch === '{') return this.parseObject(depth + 1);
    if (ch === '[') return this.parseArray(depth + 1);
    if (ch === '"' || ch === "'") return this.parseString();
    if (ch === '-' || ch === '+' || (ch >= '0' && ch <= '9')) return this.parseNumber();
    return this.parseWord();
  }

  private parseObject(depth: number): JsonAstNode {
    const startLine = this.line;
    const startCol = this.col;
    this.advance(); // '{'
    const entries: JsonAstEntry[] = [];

    while (true) {
      this.skipWsAndComments();
      if (this.eof()) {
        this.recordRepair('unclosed_container', this.line, this.col, "Auto-closed missing '}'");
        break;
      }
      if (this.peek() === '}') {
        this.advance();
        break;
      }
      if (this.peek() === ',') {
        const l = this.line;
        const c = this.col;
        this.advance();
        this.recordRepair('trailing_comma', l, c, 'Removed extra comma in object');
        continue;
      }

      const keyLine = this.line;
      let key: string;
      const ch = this.peek();
      if (ch === '"' || ch === "'") {
        key = this.parseString().stringValue ?? '';
      } else if (this.isIdentStart(ch)) {
        key = this.parseUnquotedKey();
      } else {
        throw this.makeError(`Expected object property name, found '${ch}'`);
      }

      this.skipWsAndComments();
      if (this.peek() === ':') {
        this.advance();
      } else {
        throw this.makeError(`Expected ':' after key "${key}"`);
      }

      const value = this.parseValue(depth);
      entries.push({ key, value, line: keyLine });

      this.skipWsAndComments();
      if (this.peek() === ',') {
        const commaLine = this.line;
        const commaCol = this.col;
        this.advance();
        this.skipWsAndComments();
        if (this.peek() === '}') {
          this.recordRepair('trailing_comma', commaLine, commaCol, 'Removed trailing comma before }');
          this.advance();
          break;
        }
      } else if (this.peek() === '}') {
        this.advance();
        break;
      } else if (this.eof()) {
        this.recordRepair('unclosed_container', this.line, this.col, "Auto-closed missing '}'");
        break;
      } else if (this.peek() === '"' || this.peek() === "'" || this.isIdentStart(this.peek())) {
        this.recordRepair('missing_comma', this.line, this.col, 'Inserted missing comma in object');
      } else {
        throw this.makeError(`Expected ',' or '}' in object, found '${this.peek()}'`);
      }
    }

    return { kind: 'object', line: startLine, col: startCol, entries };
  }

  private parseArray(depth: number): JsonAstNode {
    const startLine = this.line;
    const startCol = this.col;
    this.advance(); // '['
    const items: JsonAstNode[] = [];

    while (true) {
      this.skipWsAndComments();
      if (this.eof()) {
        this.recordRepair('unclosed_container', this.line, this.col, "Auto-closed missing ']'");
        break;
      }
      if (this.peek() === ']') {
        this.advance();
        break;
      }
      if (this.peek() === ',') {
        const l = this.line;
        const c = this.col;
        this.advance();
        this.recordRepair('trailing_comma', l, c, 'Removed extra comma in array');
        continue;
      }

      const val = this.parseValue(depth);
      items.push(val);

      this.skipWsAndComments();
      if (this.peek() === ',') {
        const commaLine = this.line;
        const commaCol = this.col;
        this.advance();
        this.skipWsAndComments();
        if (this.peek() === ']') {
          this.recordRepair('trailing_comma', commaLine, commaCol, 'Removed trailing comma before ]');
          this.advance();
          break;
        }
      } else if (this.peek() === ']') {
        this.advance();
        break;
      } else if (this.eof()) {
        this.recordRepair('unclosed_container', this.line, this.col, "Auto-closed missing ']'");
        break;
      } else if (this.canStartValue(this.peek())) {
        this.recordRepair('missing_comma', this.line, this.col, 'Inserted missing comma in array');
      } else {
        throw this.makeError(`Expected ',' or ']' in array, found '${this.peek()}'`);
      }
    }

    return { kind: 'array', line: startLine, col: startCol, items };
  }

  private parseString(): JsonAstNode {
    const startLine = this.line;
    const startCol = this.col;
    const quote = this.advance();
    if (quote === "'") {
      this.recordRepair('single_quote', startLine, startCol, 'Converted single-quoted string');
    }
    let out = '';
    let closed = false;
    while (!this.eof()) {
      const ch = this.advance();
      if (ch === quote) {
        closed = true;
        break;
      }
      if (ch === '\\') {
        if (this.eof()) break;
        const esc = this.advance();
        switch (esc) {
          case '"':
            out += '"';
            break;
          case "'":
            out += "'";
            break;
          case '\\':
            out += '\\';
            break;
          case '/':
            out += '/';
            break;
          case 'b':
            out += '\b';
            break;
          case 'f':
            out += '\f';
            break;
          case 'n':
            out += '\n';
            break;
          case 'r':
            out += '\r';
            break;
          case 't':
            out += '\t';
            break;
          case 'u': {
            const hex = this.src.slice(this.pos, this.pos + 4);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              for (let k = 0; k < 4; k += 1) this.advance();
              out += String.fromCharCode(parseInt(hex, 16));
            } else {
              out += '\\u';
            }
            break;
          }
          case '\n':
            // JSON5 multiline string continuation
            break;
          case '\r':
            if (this.peek() === '\n') this.advance();
            break;
          default:
            out += esc;
            break;
        }
      } else {
        out += ch;
      }
    }
    if (!closed) {
      this.recordRepair('unclosed_string', this.line, this.col, 'Auto-closed unterminated string');
    }
    return { kind: 'string', line: startLine, col: startCol, stringValue: out };
  }

  private parseUnquotedKey(): string {
    const startLine = this.line;
    const startCol = this.col;
    let key = '';
    while (!this.eof()) {
      const ch = this.peek();
      if (this.isIdentPart(ch) || ch === '-') {
        key += this.advance();
      } else {
        break;
      }
    }
    this.recordRepair('unquoted_key', startLine, startCol, `Quoted unquoted key "${key}"`);
    return key;
  }

  private parseNumber(): JsonAstNode {
    const startLine = this.line;
    const startCol = this.col;
    let raw = '';
    if (this.peek() === '+') {
      this.advance();
      this.recordRepair('non_finite_number', startLine, startCol, 'Removed leading + on number');
    } else if (this.peek() === '-') {
      raw += this.advance();
    }
    if (this.src.slice(this.pos, this.pos + 8) === 'Infinity') {
      for (let i = 0; i < 8; i += 1) this.advance();
      this.recordRepair('non_finite_number', startLine, startCol, `Normalized ${raw}Infinity to null`);
      return { kind: 'null', line: startLine, col: startCol };
    }
    while (!this.eof()) {
      const ch = this.peek();
      if (
        (ch >= '0' && ch <= '9') ||
        ch === '.' ||
        ch === 'e' ||
        ch === 'E' ||
        ((ch === '+' || ch === '-') && (raw.endsWith('e') || raw.endsWith('E')))
      ) {
        raw += this.advance();
      } else {
        break;
      }
    }
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) {
      throw this.makeError(`Invalid number literal '${raw}'`, startLine, startCol);
    }
    return { kind: 'number', line: startLine, col: startCol, rawNumber: raw };
  }

  private parseWord(): JsonAstNode {
    const startLine = this.line;
    const startCol = this.col;
    let word = '';
    while (!this.eof() && this.isIdentPart(this.peek())) {
      word += this.advance();
    }
    if (!word) {
      throw this.makeError(`Unexpected character '${this.peek()}'`);
    }
    if (word === 'true') return { kind: 'boolean', line: startLine, col: startCol, boolValue: true };
    if (word === 'false') return { kind: 'boolean', line: startLine, col: startCol, boolValue: false };
    if (word === 'null') return { kind: 'null', line: startLine, col: startCol };
    if (word === 'True') {
      this.recordRepair('python_literal', startLine, startCol, 'Normalized True -> true');
      return { kind: 'boolean', line: startLine, col: startCol, boolValue: true };
    }
    if (word === 'False') {
      this.recordRepair('python_literal', startLine, startCol, 'Normalized False -> false');
      return { kind: 'boolean', line: startLine, col: startCol, boolValue: false };
    }
    if (word === 'None' || word === 'undefined') {
      this.recordRepair('python_literal', startLine, startCol, `Normalized ${word} -> null`);
      return { kind: 'null', line: startLine, col: startCol };
    }
    if (word === 'NaN' || word === 'Infinity') {
      this.recordRepair('non_finite_number', startLine, startCol, `Normalized ${word} -> null`);
      return { kind: 'null', line: startLine, col: startCol };
    }
    throw this.makeError(`Unexpected token '${word}'`, startLine, startCol);
  }

  public hasMoreContent(hadJsonp: boolean): boolean {
    this.skipWsAndComments();
    if (hadJsonp && this.peek() === ')') {
      this.advance();
      this.skipWsAndComments();
      if (this.peek() === ';') this.advance();
      this.skipWsAndComments();
    }
    return !this.eof();
  }

  public currentPosition(): { line: number; col: number } {
    return { line: this.line, col: this.col };
  }

  private isIdentStart(ch: string): boolean {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    return (
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      ch === '_' ||
      ch === '$'
    );
  }

  private isIdentPart(ch: string): boolean {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    return this.isIdentStart(ch) || (code >= 48 && code <= 57);
  }

  private canStartValue(ch: string): boolean {
    return (
      ch === '{' ||
      ch === '[' ||
      ch === '"' ||
      ch === "'" ||
      ch === '-' ||
      ch === '+' ||
      (ch >= '0' && ch <= '9') ||
      this.isIdentStart(ch)
    );
  }

  private makeError(message: string, line = this.line, col = this.col): JsonParseError {
    return { message, line, col };
  }
}

export function parseJsonLosslessTolerant(raw: string): JsonParseResult {
  const parser = new TolerantJsonParser(raw);
  try {
    const { hadJsonp } = parser.skipBomAndJsonpPrefix();
    const first = parser.parseValue(0);

    if (!parser.hasMoreContent(hadJsonp)) {
      return {
        ok: true,
        root: first,
        repairs: parser.repairs,
        isJsonl: false,
        recordCount: 1,
      };
    }

    // Check if trailing content is additional newline-delimited JSON records (JSONL / NDJSON)
    const records: JsonAstNode[] = [first];
    while (parser.hasMoreContent(false)) {
      const before = parser.currentPosition();
      const nextRec = parser.parseValue(0);
      records.push(nextRec);
      const after = parser.currentPosition();
      if (before.line === after.line && before.col === after.col) {
        break;
      }
    }

    return {
      ok: true,
      root: {
        kind: 'array',
        line: 1,
        col: 1,
        items: records,
      },
      repairs: [
        ...parser.repairs,
        {
          kind: 'jsonl',
          line: 1,
          col: 1,
          detail: `Parsed as JSONL (${records.length} records)`,
        },
      ],
      isJsonl: true,
      recordCount: records.length,
    };
  } catch (err) {
    const e = err as Partial<JsonParseError>;
    return {
      ok: false,
      error: {
        message: typeof e.message === 'string' ? e.message : String(err),
        line: typeof e.line === 'number' ? e.line : 1,
        col: typeof e.col === 'number' ? e.col : 1,
      },
    };
  }
}

export interface StringifyAstOptions {
  indent?: number;
  sortKeys?: boolean;
}

export function stringifyAst(node: JsonAstNode, opts: StringifyAstOptions = {}): string {
  const indent = opts.indent ?? 2;
  const sortKeys = opts.sortKeys ?? false;
  const padUnit = indent > 0 ? ' '.repeat(indent) : '';

  const visit = (n: JsonAstNode, depth: number): string => {
    switch (n.kind) {
      case 'null':
        return 'null';
      case 'boolean':
        return n.boolValue ? 'true' : 'false';
      case 'number':
        return n.rawNumber ?? '0';
      case 'string':
        return JSON.stringify(n.stringValue ?? '');
      case 'array': {
        const items = n.items ?? [];
        if (items.length === 0) return '[]';
        if (indent === 0) {
          return `[${items.map((item) => visit(item, depth + 1)).join(',')}]`;
        }
        const childPad = padUnit.repeat(depth + 1);
        const closePad = padUnit.repeat(depth);
        const body = items.map((item) => `${childPad}${visit(item, depth + 1)}`).join(',\n');
        return `[\n${body}\n${closePad}]`;
      }
      case 'object': {
        const rawEntries = n.entries ?? [];
        if (rawEntries.length === 0) return '{}';
        const entries = sortKeys
          ? [...rawEntries].sort((a, b) => a.key.localeCompare(b.key))
          : rawEntries;
        if (indent === 0) {
          return `{${entries
            .map((e) => `${JSON.stringify(e.key)}:${visit(e.value, depth + 1)}`)
            .join(',')}}`;
        }
        const childPad = padUnit.repeat(depth + 1);
        const closePad = padUnit.repeat(depth);
        const body = entries
          .map((e) => `${childPad}${JSON.stringify(e.key)}: ${visit(e.value, depth + 1)}`)
          .join(',\n');
        return `{\n${body}\n${closePad}}`;
      }
    }
  };

  return visit(node, 0);
}

export function formatJsonPath(segments: JsonPathSegment[]): string {
  let out = '$';
  for (const seg of segments) {
    if (typeof seg === 'number') {
      out += `[${seg}]`;
    } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(seg)) {
      out += `.${seg}`;
    } else {
      out += `[${JSON.stringify(seg)}]`;
    }
  }
  return out;
}

export function formatJsonPointer(segments: JsonPathSegment[]): string {
  if (segments.length === 0) return '';
  return segments
    .map((seg) => `/${String(seg).replace(/~/g, '~0').replace(/\//g, '~1')}`)
    .join('');
}

export function tryParseEmbeddedJson(raw: string): JsonAstNode | null {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return null;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (!((first === '{' && last === '}') || (first === '[' && last === ']'))) {
    return null;
  }
  const res = parseJsonLosslessTolerant(trimmed);
  if (!res.ok) return null;
  return res.root;
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const HTTP_URL_RE = /^https?:\/\/\S{3,}$/i;

export function detectSemanticHint(node: JsonAstNode): JsonSemanticHint | null {
  if (node.kind === 'string') {
    const val = (node.stringValue ?? '').trim();
    if (!val) return null;
    if (HEX_COLOR_RE.test(val)) {
      return { kind: 'color', value: val };
    }
    if (HTTP_URL_RE.test(val)) {
      return { kind: 'url', value: val };
    }
    if (/^\d{10}$/.test(val)) {
      const sec = Number(val);
      if (sec >= 946_684_800 && sec <= 4_102_444_800) {
        return { kind: 'timestamp', iso: new Date(sec * 1000).toISOString() };
      }
    } else if (/^\d{13}$/.test(val)) {
      const ms = Number(val);
      if (ms >= 946_684_800_000 && ms <= 4_102_444_800_000) {
        return { kind: 'timestamp', iso: new Date(ms).toISOString() };
      }
    }
    return null;
  }
  if (node.kind === 'number' && node.rawNumber) {
    if (/^\d{10}$/.test(node.rawNumber)) {
      const sec = Number(node.rawNumber);
      if (sec >= 946_684_800 && sec <= 4_102_444_800) {
        return { kind: 'timestamp', iso: new Date(sec * 1000).toISOString() };
      }
    } else if (/^\d{13}$/.test(node.rawNumber)) {
      const ms = Number(node.rawNumber);
      if (ms >= 946_684_800_000 && ms <= 4_102_444_800_000) {
        return { kind: 'timestamp', iso: new Date(ms).toISOString() };
      }
    }
  }
  return null;
}

export function isObjectArrayNode(node: JsonAstNode): boolean {
  if (node.kind !== 'array') return false;
  const items = node.items ?? [];
  if (items.length === 0) return false;
  const sample = items.slice(0, 50);
  return sample.some((item) => item.kind === 'object') &&
    sample.every((item) => item.kind === 'object' || item.kind === 'null');
}
