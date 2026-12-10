export type SyntaxLanguage =
  | 'js'
  | 'rust'
  | 'python'
  | 'go'
  | 'cfamily'
  | 'json'
  | 'config'
  | 'sql'
  | 'markup'
  | 'css'
  | 'shell'
  | 'markdown'
  | 'ignore'
  | 'diff';

export type SyntaxTokenKind =
  | 'plain'
  | 'keyword'
  | 'string'
  | 'comment'
  | 'number'
  | 'type'
  | 'attr';

export interface SyntaxToken {
  text: string;
  kind: SyntaxTokenKind;
}

const MAX_HIGHLIGHT_LINE_CHARS = 2048;

const EXT_TO_LANG: Record<string, SyntaxLanguage> = {
  js: 'js',
  jsx: 'js',
  ts: 'js',
  tsx: 'js',
  mjs: 'js',
  cjs: 'js',
  rs: 'rust',
  py: 'python',
  pyw: 'python',
  go: 'go',
  java: 'cfamily',
  kt: 'cfamily',
  kts: 'cfamily',
  cs: 'cfamily',
  c: 'cfamily',
  h: 'cfamily',
  cpp: 'cfamily',
  cc: 'cfamily',
  cxx: 'cfamily',
  hpp: 'cfamily',
  hh: 'cfamily',
  swift: 'cfamily',
  scala: 'cfamily',
  dart: 'cfamily',
  zig: 'cfamily',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  yaml: 'config',
  yml: 'config',
  toml: 'config',
  ini: 'config',
  cfg: 'config',
  conf: 'config',
  env: 'config',
  properties: 'config',
  sql: 'sql',
  html: 'markup',
  htm: 'markup',
  xhtml: 'markup',
  xml: 'markup',
  xsl: 'markup',
  xsd: 'markup',
  svg: 'markup',
  plist: 'markup',
  csproj: 'markup',
  xaml: 'markup',
  pom: 'markup',
  vue: 'markup',
  svelte: 'markup',
  astro: 'markup',
  css: 'css',
  scss: 'css',
  sass: 'css',
  less: 'css',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  fish: 'shell',
  ps1: 'shell',
  psm1: 'shell',
  bat: 'shell',
  cmd: 'shell',
  dockerfile: 'shell',
  makefile: 'shell',
  mk: 'shell',
  md: 'markdown',
  markdown: 'markdown',
  gitignore: 'ignore',
  dockerignore: 'ignore',
  npmignore: 'ignore',
  eslintignore: 'ignore',
  prettierignore: 'ignore',
  cursorignore: 'ignore',
  hgignore: 'ignore',
  ignore: 'ignore',
  diff: 'diff',
  patch: 'diff',
};

const KEYWORDS: Record<
  Exclude<SyntaxLanguage, 'json' | 'config' | 'markup' | 'css' | 'markdown' | 'ignore' | 'diff'>,
  Set<string>
> = {
  js: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
    'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally',
    'for', 'from', 'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
    'let', 'new', 'null', 'of', 'package', 'private', 'protected', 'public', 'readonly',
    'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof',
    'undefined', 'var', 'void', 'while', 'yield', 'as', 'satisfies', 'keyof', 'infer',
  ]),
  rust: new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
    'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod',
    'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super',
    'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while', 'macro_rules', 'Some', 'None',
    'Ok', 'Err',
  ]),
  python: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
    'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import',
    'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
    'True', 'try', 'while', 'with', 'yield', 'match', 'case', 'self',
  ]),
  go: new Set([
    'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough',
    'false', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'iota', 'map', 'nil',
    'package', 'range', 'return', 'select', 'struct', 'switch', 'true', 'type', 'var',
  ]),
  cfamily: new Set([
    'abstract', 'auto', 'bool', 'break', 'case', 'catch', 'char', 'class', 'const', 'constexpr',
    'continue', 'default', 'delete', 'do', 'double', 'else', 'enum', 'explicit', 'export',
    'extends', 'extern', 'false', 'final', 'finally', 'float', 'for', 'fun', 'goto', 'if',
    'implements', 'import', 'in', 'inline', 'int', 'interface', 'internal', 'is', 'let', 'long',
    'namespace', 'new', 'null', 'nullptr', 'object', 'override', 'package', 'private', 'protected',
    'public', 'readonly', 'return', 'sealed', 'short', 'signed', 'sizeof', 'static', 'struct',
    'super', 'switch', 'template', 'this', 'throw', 'throws', 'true', 'try', 'typedef', 'typename',
    'unsigned', 'using', 'val', 'var', 'virtual', 'void', 'volatile', 'when', 'while',
  ]),
  sql: new Set([
    'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE',
    'ALTER', 'DROP', 'TABLE', 'INDEX', 'VIEW', 'TRIGGER', 'PRIMARY', 'KEY', 'FOREIGN',
    'REFERENCES', 'NOT', 'NULL', 'AND', 'OR', 'IN', 'IS', 'AS', 'ON', 'JOIN', 'LEFT', 'RIGHT',
    'INNER', 'OUTER', 'FULL', 'CROSS', 'GROUP', 'BY', 'ORDER', 'ASC', 'DESC', 'LIMIT', 'OFFSET',
    'HAVING', 'DISTINCT', 'UNION', 'ALL', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'EXISTS',
    'BETWEEN', 'LIKE', 'WITH', 'BEGIN', 'COMMIT', 'ROLLBACK', 'PRAGMA', 'TRUE', 'FALSE',
  ]),
  shell: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case',
    'esac', 'function', 'return', 'export', 'local', 'readonly', 'exit', 'true', 'false',
    'echo', 'set', 'unset', 'shift', 'param', 'foreach', 'try', 'catch', 'finally', 'throw',
    'FROM', 'RUN', 'CMD', 'COPY', 'ADD', 'ENV', 'WORKDIR', 'EXPOSE', 'ENTRYPOINT', 'ARG', 'LABEL',
  ]),
};

export function resolveSyntaxLanguage(
  mimeOrExt: string,
  title?: string,
): SyntaxLanguage | null {
  const cleaned = mimeOrExt.trim().toLowerCase().replace(/^\./, '');
  if (cleaned && EXT_TO_LANG[cleaned]) {
    return EXT_TO_LANG[cleaned];
  }
  if (title) {
    const lower = title.trim().toLowerCase();
    if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'shell';
    if (lower === 'makefile' || lower === 'gnumakefile') return 'shell';
    const dot = lower.lastIndexOf('.');
    if (dot >= 0 && dot < lower.length - 1) {
      const ext = lower.slice(dot + 1);
      if (EXT_TO_LANG[ext]) return EXT_TO_LANG[ext];
    }
  }
  return null;
}

/**
 * Language names written on Markdown code fences (```` ```rust ````) that are not file
 * extensions. Only languages with a tokenizer here are listed.
 */
const FENCE_ALIASES: Record<string, SyntaxLanguage> = {
  javascript: 'js',
  node: 'js',
  nodejs: 'js',
  ecmascript: 'js',
  typescript: 'js',
  rust: 'rust',
  python: 'python',
  python3: 'python',
  py3: 'python',
  golang: 'go',
  'c++': 'cfamily',
  'c#': 'cfamily',
  csharp: 'cfamily',
  'objective-c': 'cfamily',
  objc: 'cfamily',
  kotlin: 'cfamily',
  shell: 'shell',
  console: 'shell',
  shellsession: 'shell',
  powershell: 'shell',
  pwsh: 'shell',
  ps: 'shell',
  batch: 'shell',
  docker: 'shell',
  make: 'shell',
  html5: 'markup',
  xhtml: 'markup',
  jsonl: 'json',
  ndjson: 'json',
  yaml: 'config',
  dotenv: 'config',
  postgresql: 'sql',
  postgres: 'sql',
  mysql: 'sql',
  sqlite: 'sql',
  plsql: 'sql',
};

/**
 * Language of a Markdown code fence from its info word (`rust`, `c++`, `TypeScript`, `{.py}`),
 * or `null` when nothing here can highlight it.
 */
export function resolveFenceLanguage(info: string): SyntaxLanguage | null {
  const word = info
    .trim()
    .toLowerCase()
    .replace(/^\{\s*\.?/, '')
    .replace(/\}$/, '')
    .trim();
  if (!word) return null;
  return FENCE_ALIASES[word] ?? resolveSyntaxLanguage(word);
}

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    ch === '_' ||
    ch === '$'
  );
}

function isIdentPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return isIdentStart(ch) || (code >= 48 && code <= 57);
}

function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function pushToken(out: SyntaxToken[], text: string, kind: SyntaxTokenKind) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    out.push({ text, kind });
  }
}

function scanQuoted(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\' && quote !== '`') {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    i += 1;
  }
  return line.length;
}

function scanNumber(line: string, start: number): number {
  let i = start;
  if (line[i] === '0' && (line[i + 1] === 'x' || line[i + 1] === 'X' || line[i + 1] === 'b' || line[i + 1] === 'B')) {
    i += 2;
    while (i < line.length && /[0-9a-fA-F_]/.test(line[i])) i += 1;
    return i;
  }
  while (i < line.length && (isDigit(line[i]) || line[i] === '_')) i += 1;
  if (i < line.length && line[i] === '.' && i + 1 < line.length && isDigit(line[i + 1])) {
    i += 1;
    while (i < line.length && (isDigit(line[i]) || line[i] === '_')) i += 1;
  }
  if (i < line.length && (line[i] === 'e' || line[i] === 'E')) {
    let j = i + 1;
    if (line[j] === '+' || line[j] === '-') j += 1;
    if (j < line.length && isDigit(line[j])) {
      i = j + 1;
      while (i < line.length && isDigit(line[i])) i += 1;
    }
  }
  return i;
}

function tokenizeJsonLine(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '/' && line[i + 1] === '/') {
      pushToken(out, line.slice(i), 'comment');
      break;
    }
    if (ch === '"') {
      const end = scanQuoted(line, i, '"');
      let look = end;
      while (look < line.length && (line[look] === ' ' || line[look] === '\t')) look += 1;
      const isKey = line[look] === ':';
      pushToken(out, line.slice(i, end), isKey ? 'type' : 'string');
      i = end;
      continue;
    }
    if ((ch === '-' && isDigit(line[i + 1] ?? '')) || isDigit(ch)) {
      const end = scanNumber(line, ch === '-' ? i + 1 : i);
      pushToken(out, line.slice(i, end), 'number');
      i = end;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < line.length && isIdentPart(line[end])) end += 1;
      const word = line.slice(i, end);
      if (word === 'true' || word === 'false' || word === 'null') {
        pushToken(out, word, 'number');
      } else {
        pushToken(out, word, 'plain');
      }
      i = end;
      continue;
    }
    pushToken(out, ch, 'plain');
    i += 1;
  }
  return out;
}

function tokenizeConfigLine(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const trimmed = line.trimStart();
  const indentLen = line.length - trimmed.length;
  if (trimmed.startsWith('#') || trimmed.startsWith(';')) {
    pushToken(out, line, 'comment');
    return out;
  }
  if (trimmed.startsWith('[') && trimmed.includes(']')) {
    pushToken(out, line.slice(0, indentLen), 'plain');
    const closeIdx = line.indexOf(']', indentLen);
    pushToken(out, line.slice(indentLen, closeIdx + 1), 'keyword');
    if (closeIdx + 1 < line.length) {
      pushToken(out, line.slice(closeIdx + 1), 'comment');
    }
    return out;
  }
  const keyMatch = /^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(\s*[:=])/.exec(line);
  let i = 0;
  if (keyMatch) {
    pushToken(out, keyMatch[1], 'plain');
    pushToken(out, keyMatch[2], 'type');
    pushToken(out, keyMatch[3], 'plain');
    i = keyMatch[0].length;
  }
  while (i < line.length) {
    const ch = line[i];
    if (ch === '#' && (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')) {
      pushToken(out, line.slice(i), 'comment');
      break;
    }
    if (ch === '"' || ch === "'") {
      const end = scanQuoted(line, i, ch);
      pushToken(out, line.slice(i, end), 'string');
      i = end;
      continue;
    }
    if ((ch === '-' && isDigit(line[i + 1] ?? '')) || isDigit(ch)) {
      const prev = i > 0 ? line[i - 1] : ' ';
      if (!isIdentPart(prev)) {
        const end = scanNumber(line, ch === '-' ? i + 1 : i);
        pushToken(out, line.slice(i, end), 'number');
        i = end;
        continue;
      }
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < line.length && isIdentPart(line[end])) end += 1;
      const word = line.slice(i, end);
      const low = word.toLowerCase();
      if (low === 'true' || low === 'false' || low === 'null' || low === 'yes' || low === 'no') {
        pushToken(out, word, 'number');
      } else {
        pushToken(out, word, 'plain');
      }
      i = end;
      continue;
    }
    pushToken(out, ch, 'plain');
    i += 1;
  }
  return out;
}

function tokenizeMarkupLine(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    if (line.startsWith('<!--', i)) {
      const close = line.indexOf('-->', i + 4);
      const end = close >= 0 ? close + 3 : line.length;
      pushToken(out, line.slice(i, end), 'comment');
      i = end;
      continue;
    }
    if (line[i] === '<') {
      const tagMatch = /^<\/?[A-Za-z][A-Za-z0-9:_-]*/.exec(line.slice(i));
      if (tagMatch) {
        pushToken(out, tagMatch[0], 'keyword');
        i += tagMatch[0].length;
        while (i < line.length && line[i] !== '>') {
          const ch = line[i];
          if (ch === '"' || ch === "'") {
            const end = scanQuoted(line, i, ch);
            pushToken(out, line.slice(i, end), 'string');
            i = end;
          } else if (isIdentStart(ch) || ch === '@' || ch === ':') {
            let end = i + 1;
            while (end < line.length && (isIdentPart(line[end]) || line[end] === '-' || line[end] === ':')) {
              end += 1;
            }
            pushToken(out, line.slice(i, end), 'attr');
            i = end;
          } else {
            pushToken(out, ch, 'plain');
            i += 1;
          }
        }
        if (i < line.length && line[i] === '>') {
          pushToken(out, '>', 'keyword');
          i += 1;
        }
        continue;
      }
    }
    pushToken(out, line[i], 'plain');
    i += 1;
  }
  return out;
}

function tokenizeCssLine(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '/' && line[i + 1] === '*') {
      const close = line.indexOf('*/', i + 2);
      const end = close >= 0 ? close + 2 : line.length;
      pushToken(out, line.slice(i, end), 'comment');
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = scanQuoted(line, i, ch);
      pushToken(out, line.slice(i, end), 'string');
      i = end;
      continue;
    }
    if (ch === '@' && isIdentStart(line[i + 1] ?? '')) {
      let end = i + 2;
      while (end < line.length && (isIdentPart(line[end]) || line[end] === '-')) end += 1;
      pushToken(out, line.slice(i, end), 'keyword');
      i = end;
      continue;
    }
    if (ch === '#' && /[0-9a-fA-F]{3,8}/.test(line.slice(i + 1, i + 9))) {
      let end = i + 1;
      while (end < line.length && /[0-9a-fA-F]/.test(line[end])) end += 1;
      pushToken(out, line.slice(i, end), 'number');
      i = end;
      continue;
    }
    if (isDigit(ch)) {
      let end = scanNumber(line, i);
      while (end < line.length && /[a-zA-Z%]/.test(line[end])) end += 1;
      pushToken(out, line.slice(i, end), 'number');
      i = end;
      continue;
    }
    if (ch === '-' && line[i + 1] === '-') {
      let end = i + 2;
      while (end < line.length && (isIdentPart(line[end]) || line[end] === '-')) end += 1;
      pushToken(out, line.slice(i, end), 'attr');
      i = end;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < line.length && (isIdentPart(line[end]) || line[end] === '-')) end += 1;
      let look = end;
      while (look < line.length && line[look] === ' ') look += 1;
      pushToken(out, line.slice(i, end), line[look] === ':' ? 'type' : 'plain');
      i = end;
      continue;
    }
    pushToken(out, ch, 'plain');
    i += 1;
  }
  return out;
}

function tokenizeMarkdownSourceLine(line: string): SyntaxToken[] {
  const trimmed = line.trimStart();
  if (/^#{1,6}\s/.test(trimmed)) {
    return [{ text: line, kind: 'keyword' }];
  }
  if (trimmed.startsWith('```')) {
    return [{ text: line, kind: 'comment' }];
  }
  if (trimmed.startsWith('>')) {
    return [{ text: line, kind: 'comment' }];
  }
  const out: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === '`') {
      const end = scanQuoted(line, i, '`');
      pushToken(out, line.slice(i, end), 'string');
      i = end;
      continue;
    }
    if (line[i] === '[') {
      const close = line.indexOf('](', i + 1);
      if (close > i) {
        const endParen = line.indexOf(')', close + 2);
        if (endParen > close) {
          pushToken(out, line.slice(i, close + 1), 'type');
          pushToken(out, line.slice(close + 1, endParen + 1), 'string');
          i = endParen + 1;
          continue;
        }
      }
    }
    pushToken(out, line[i], 'plain');
    i += 1;
  }
  return out;
}

function tokenizeIgnoreLine(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  if (line.startsWith('#')) {
    return [{ text: line, kind: 'comment' }];
  }
  let i = 0;
  let negated = false;
  if (line[0] === '!') {
    pushToken(out, '!', 'keyword');
    i = 1;
    negated = true;
  }
  const literalKind: SyntaxTokenKind = negated ? 'string' : 'plain';
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      pushToken(out, line.slice(i, i + 2), 'number');
      i += 2;
      continue;
    }
    if (ch === '*' && line[i + 1] === '*') {
      pushToken(out, '**', 'attr');
      i += 2;
      continue;
    }
    if (ch === '*' || ch === '?') {
      pushToken(out, ch, 'attr');
      i += 1;
      continue;
    }
    if (ch === '[') {
      let end = i + 1;
      if (line[end] === '!' || line[end] === '^') end += 1;
      if (line[end] === ']') end += 1;
      while (end < line.length && line[end] !== ']') {
        if (line[end] === '\\' && end + 1 < line.length) end += 2;
        else end += 1;
      }
      if (end < line.length && line[end] === ']') {
        pushToken(out, line.slice(i, end + 1), 'attr');
        i = end + 1;
        continue;
      }
    }
    if (ch === '/') {
      pushToken(out, '/', 'type');
      i += 1;
      continue;
    }
    pushToken(out, ch, literalKind);
    i += 1;
  }
  return out;
}

function tokenizeDiffLine(line: string): SyntaxToken[] {
  if (line.startsWith('diff --git ') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) {
    return [{ text: line, kind: 'keyword' }];
  }
  if (line.startsWith('@@')) {
    const end = line.indexOf('@@', 2);
    if (end > 2) {
      return [
        { text: line.slice(0, end + 2), kind: 'type' },
        { text: line.slice(end + 2), kind: 'comment' },
      ];
    }
    return [{ text: line, kind: 'type' }];
  }
  if (line.startsWith('+')) {
    return [{ text: line, kind: 'string' }];
  }
  if (line.startsWith('-')) {
    return [{ text: line, kind: 'attr' }];
  }
  return [{ text: line, kind: 'plain' }];
}

export function tokenizeSyntaxLine(line: string, lang: SyntaxLanguage): SyntaxToken[] {
  if (!line || line.length > MAX_HIGHLIGHT_LINE_CHARS) {
    return line ? [{ text: line, kind: 'plain' }] : [];
  }
  if (lang === 'json') return tokenizeJsonLine(line);
  if (lang === 'config') return tokenizeConfigLine(line);
  if (lang === 'markup') return tokenizeMarkupLine(line);
  if (lang === 'css') return tokenizeCssLine(line);
  if (lang === 'markdown') return tokenizeMarkdownSourceLine(line);
  if (lang === 'ignore') return tokenizeIgnoreLine(line);
  if (lang === 'diff') return tokenizeDiffLine(line);

  const kwSet = KEYWORDS[lang];
  const hashComment = lang === 'python' || lang === 'shell';
  const dashComment = lang === 'sql';
  const slashComment = lang === 'js' || lang === 'rust' || lang === 'go' || lang === 'cfamily';
  const allowBacktick = lang === 'js' || lang === 'go' || lang === 'shell';
  const caseInsensitiveKw = lang === 'sql';

  const out: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (slashComment && ch === '/' && line[i + 1] === '/') {
      pushToken(out, line.slice(i), 'comment');
      break;
    }
    if (slashComment && ch === '/' && line[i + 1] === '*') {
      const close = line.indexOf('*/', i + 2);
      const end = close >= 0 ? close + 2 : line.length;
      pushToken(out, line.slice(i, end), 'comment');
      i = end;
      continue;
    }
    if (hashComment && ch === '#') {
      pushToken(out, line.slice(i), 'comment');
      break;
    }
    if (dashComment && ch === '-' && line[i + 1] === '-') {
      pushToken(out, line.slice(i), 'comment');
      break;
    }
    if (lang === 'rust' && ch === '#' && (line[i + 1] === '[' || (line[i + 1] === '!' && line[i + 2] === '['))) {
      const close = line.indexOf(']', i + 2);
      const end = close >= 0 ? close + 1 : line.length;
      pushToken(out, line.slice(i, end), 'attr');
      i = end;
      continue;
    }
    if ((lang === 'python' || lang === 'js' || lang === 'cfamily') && ch === '@' && isIdentStart(line[i + 1] ?? '')) {
      let end = i + 2;
      while (end < line.length && (isIdentPart(line[end]) || line[end] === '.')) end += 1;
      pushToken(out, line.slice(i, end), 'attr');
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'" || (allowBacktick && ch === '`')) {
      // Avoid mis-tokenizing Rust lifetimes like `'a` or `'static` as unterminated strings.
      if (lang === 'rust' && ch === "'" && isIdentStart(line[i + 1] ?? '') && line[i + 2] !== "'") {
        let end = i + 2;
        while (end < line.length && isIdentPart(line[end])) end += 1;
        pushToken(out, line.slice(i, end), 'attr');
        i = end;
        continue;
      }
      const end = scanQuoted(line, i, ch);
      pushToken(out, line.slice(i, end), 'string');
      i = end;
      continue;
    }
    if (isDigit(ch)) {
      const end = scanNumber(line, i);
      pushToken(out, line.slice(i, end), 'number');
      i = end;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < line.length && isIdentPart(line[end])) end += 1;
      const word = line.slice(i, end);
      const lookup = caseInsensitiveKw ? word.toUpperCase() : word;
      if (kwSet.has(lookup)) {
        pushToken(out, word, 'keyword');
      } else if (
        lang !== 'sql' &&
        lang !== 'shell' &&
        word.length > 1 &&
        word[0] >= 'A' &&
        word[0] <= 'Z' &&
        /[a-z]/.test(word)
      ) {
        pushToken(out, word, 'type');
      } else {
        pushToken(out, word, 'plain');
      }
      i = end;
      continue;
    }
    pushToken(out, ch, 'plain');
    i += 1;
  }
  return out;
}

export function syntaxTokenStyle(kind: SyntaxTokenKind): { color?: string; fontStyle?: 'italic' } | undefined {
  switch (kind) {
    case 'keyword':
      return { color: 'var(--ov-syn-keyword)' };
    case 'string':
      return { color: 'var(--ov-syn-string)' };
    case 'comment':
      return { color: 'var(--ov-syn-comment)', fontStyle: 'italic' };
    case 'number':
      return { color: 'var(--ov-syn-number)' };
    case 'type':
      return { color: 'var(--ov-syn-type)' };
    case 'attr':
      return { color: 'var(--ov-syn-attr)' };
    default:
      return undefined;
  }
}

/**
 * CSS class of a token kind (`index.css`), or `null` for plain text. Used where many tokens are
 * created as DOM nodes: a shared class is cheaper than an inline style per token.
 */
export function syntaxTokenClass(kind: SyntaxTokenKind): string | null {
  return kind === 'plain' ? null : `ov-syn-${kind}`;
}
