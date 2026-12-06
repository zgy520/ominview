export type ConfigFormat = 'toml' | 'yaml' | 'ini' | 'env' | 'properties';

export type ConfigValueKind = 'string' | 'number' | 'boolean' | 'null' | 'list' | 'object' | 'empty';

export type ConfigLintCode =
  | 'duplicate_key'
  | 'duplicate_section'
  | 'yaml_tab_indent'
  | 'unclosed_quote';

export interface ConfigLintDiagnostic {
  code: ConfigLintCode;
  severity: 'error' | 'warning';
  lineNumber: number; // 0-based
  relatedLineNumber?: number; // 0-based
  detail?: string;
}

export interface ConfigEntry {
  id: string;
  lineNumber: number; // 0-based
  key: string;
  fullPath: string;
  value: string;
  valueKind: ConfigValueKind;
  depth: number;
  isSecret: boolean;
  diagnostics: ConfigLintDiagnostic[];
}

export interface ConfigSection {
  id: string;
  title: string | null;
  lineNumber: number; // 0-based
  entries: ConfigEntry[];
  diagnostics: ConfigLintDiagnostic[];
}

export interface ConfigDocumentModel {
  format: ConfigFormat;
  sections: ConfigSection[];
  entries: ConfigEntry[];
  diagnostics: ConfigLintDiagnostic[];
  stats: {
    sectionCount: number;
    entryCount: number;
    secretCount: number;
    issueCount: number;
  };
}

const SECRET_KEY_RE =
  /(?:^|[_.-])(secret|token|password|passwd|pwd|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|client[_-]?secret|credential|dsn|connection[_-]?string|webhook[_-]?url|bearer)(?:$|[_.-])/i;

export function detectConfigFormat(mimeOrExt: string, title?: string): ConfigFormat | null {
  const cleaned = mimeOrExt.trim().toLowerCase().replace(/^\./, '');
  const titleLower = (title ?? '').trim().toLowerCase();

  if (cleaned === 'toml' || titleLower.endsWith('.toml')) return 'toml';
  if (cleaned === 'yaml' || cleaned === 'yml' || titleLower.endsWith('.yaml') || titleLower.endsWith('.yml')) {
    return 'yaml';
  }
  if (
    cleaned === 'env' ||
    titleLower === '.env' ||
    titleLower.startsWith('.env.') ||
    titleLower.endsWith('.env')
  ) {
    return 'env';
  }
  if (cleaned === 'properties' || titleLower.endsWith('.properties')) return 'properties';
  if (
    cleaned === 'ini' ||
    cleaned === 'cfg' ||
    cleaned === 'conf' ||
    titleLower.endsWith('.ini') ||
    titleLower.endsWith('.cfg') ||
    titleLower.endsWith('.conf')
  ) {
    return 'ini';
  }
  return null;
}

function stripInlineComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function hasUnclosedQuote(val: string): boolean {
  const t = val.trim();
  if (t.length < 1) return false;
  // Ignore TOML triple quotes
  if (t.startsWith('"""') || t.startsWith("'''")) return false;
  if (t[0] === '"') {
    let escaped = false;
    for (let i = 1; i < t.length; i += 1) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (t[i] === '\\') {
        escaped = true;
        continue;
      }
      if (t[i] === '"') return false;
    }
    return true;
  }
  if (t[0] === "'") {
    return !t.slice(1).includes("'");
  }
  return false;
}

function classifyValue(rawVal: string): { display: string; kind: ConfigValueKind } {
  const cleaned = stripInlineComment(rawVal);
  if (!cleaned) return { display: '', kind: 'empty' };
  const lower = cleaned.toLowerCase();
  if (lower === 'true' || lower === 'false') return { display: cleaned, kind: 'boolean' };
  if (lower === 'null' || lower === '~') return { display: cleaned, kind: 'null' };
  if (/^-?(?:0x[0-9a-f_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)$/.test(cleaned)) {
    return { display: cleaned, kind: 'number' };
  }
  if (cleaned.startsWith('[')) return { display: cleaned, kind: 'list' };
  if (cleaned.startsWith('{')) return { display: cleaned, kind: 'object' };
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2)
  ) {
    return { display: cleaned.slice(1, -1), kind: 'string' };
  }
  return { display: cleaned, kind: 'string' };
}

function isSensitiveKey(key: string, fullPath: string, value: string): boolean {
  if (!value || value === '""' || value === "''") return false;
  return SECRET_KEY_RE.test(key) || SECRET_KEY_RE.test(fullPath);
}

export function parseConfigDocument(rawText: string, format: ConfigFormat): ConfigDocumentModel {
  const rawLines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const sections: ConfigSection[] = [];
  const entries: ConfigEntry[] = [];
  const diagnostics: ConfigLintDiagnostic[] = [];

  let currentSection: ConfigSection | null = null;
  const ensureSection = (title: string | null, lineNumber: number): ConfigSection => {
    if (!currentSection) {
      currentSection = {
        id: `cfg-sec-${sections.length}`,
        title,
        lineNumber,
        entries: [],
        diagnostics: [],
      };
      sections.push(currentSection);
    }
    return currentSection;
  };

  if (format === 'yaml') {
    const stack: Array<{ indent: number; key: string }> = [];
    const seenPerDoc = new Map<string, number>();
    let docIndex = 0;

    for (let i = 0; i < rawLines.length; i += 1) {
      const line = rawLines[i];
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      if (trimmed === '---' || trimmed.startsWith('--- ')) {
        docIndex += 1;
        stack.length = 0;
        seenPerDoc.clear();
        currentSection = {
          id: `cfg-sec-${sections.length}`,
          title: `Document #${docIndex}`,
          lineNumber: i,
          entries: [],
          diagnostics: [],
        };
        sections.push(currentSection);
        continue;
      }

      const lineDiags: ConfigLintDiagnostic[] = [];
      if (/^\s*\t/.test(line)) {
        lineDiags.push({ code: 'yaml_tab_indent', severity: 'error', lineNumber: i });
      }

      const indent = line.length - line.trimStart().length;
      const isListItem = trimmed.startsWith('- ');
      const body = isListItem ? trimmed.slice(2).trim() : trimmed;

      const kvMatch = /^([A-Za-z0-9_."'-]+)\s*:(?:\s+(.*))?$/.exec(body);
      if (kvMatch) {
        const key = kvMatch[1].replace(/^["']|["']$/g, '');
        const rawVal = kvMatch[2] ?? '';
        while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
          stack.pop();
        }
        const depth = stack.length;
        if (depth === 0) {
          currentSection = {
            id: `cfg-sec-${sections.length}`,
            title: key,
            lineNumber: i,
            entries: [],
            diagnostics: [],
          };
          sections.push(currentSection);
        }
        const fullPath = [...stack.map((s) => s.key), key].join('.');
        const { display, kind } = classifyValue(rawVal);

        if (rawVal && hasUnclosedQuote(rawVal)) {
          lineDiags.push({ code: 'unclosed_quote', severity: 'warning', lineNumber: i });
        }

        if (!isListItem) {
          const prevLine = seenPerDoc.get(fullPath);
          if (prevLine !== undefined) {
            lineDiags.push({
              code: 'duplicate_key',
              severity: 'warning',
              lineNumber: i,
              relatedLineNumber: prevLine,
              detail: fullPath,
            });
          } else {
            seenPerDoc.set(fullPath, i);
          }
        }

        const sec = ensureSection(null, i);
        const entry: ConfigEntry = {
          id: `cfg-e-${i}-${entries.length}`,
          lineNumber: i,
          key: isListItem ? `- ${key}` : key,
          fullPath,
          value: display,
          valueKind: kind === 'empty' ? 'object' : kind,
          depth,
          isSecret: isSensitiveKey(key, fullPath, display),
          diagnostics: lineDiags,
        };
        sec.entries.push(entry);
        entries.push(entry);
        for (const d of lineDiags) diagnostics.push(d);

        if (!rawVal.trim()) {
          stack.push({ indent, key });
        }
      } else if (isListItem && body) {
        const sec = ensureSection(null, i);
        const parentPath = stack.map((s) => s.key).join('.');
        const { display, kind } = classifyValue(body);
        const entry: ConfigEntry = {
          id: `cfg-e-${i}-${entries.length}`,
          lineNumber: i,
          key: '-',
          fullPath: parentPath ? `${parentPath}[]` : '[]',
          value: display,
          valueKind: kind,
          depth: stack.length,
          isSecret: false,
          diagnostics: lineDiags,
        };
        sec.entries.push(entry);
        entries.push(entry);
        for (const d of lineDiags) diagnostics.push(d);
      }
    }
  } else {
    // TOML / INI / .env / .properties
    let activeSectionName = '';
    const seenSections = new Map<string, number>();
    const seenKeys = new Map<string, number>();
    let pendingCommentTitle: string | null = null;
    let pendingCommentLine = -1;

    for (let i = 0; i < rawLines.length; i += 1) {
      const line = rawLines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        pendingCommentTitle = null;
        pendingCommentLine = -1;
        continue;
      }
      if (trimmed.startsWith('#') || ((format === 'ini' || format === 'properties') && trimmed.startsWith(';'))) {
        if (format === 'env' || format === 'properties') {
          const text = trimmed.replace(/^[#;]+\s*/, '').trim();
          if (text && !/^[-=_*#.\s]+$/.test(text) && !pendingCommentTitle) {
            pendingCommentTitle = text;
            pendingCommentLine = i;
          }
        }
        continue;
      }

      if ((format === 'toml' || format === 'ini') && trimmed.startsWith('[') && trimmed.includes(']')) {
        const isArrayTable = trimmed.startsWith('[[') && trimmed.includes(']]');
        const closeIdx = isArrayTable ? trimmed.indexOf(']]') : trimmed.indexOf(']');
        const secTitle = trimmed.slice(isArrayTable ? 2 : 1, closeIdx).trim();
        const secDiags: ConfigLintDiagnostic[] = [];
        if (!isArrayTable) {
          const prevSecLine = seenSections.get(secTitle);
          if (prevSecLine !== undefined) {
            secDiags.push({
              code: 'duplicate_section',
              severity: 'warning',
              lineNumber: i,
              relatedLineNumber: prevSecLine,
              detail: secTitle,
            });
            diagnostics.push(secDiags[0]);
          } else {
            seenSections.set(secTitle, i);
          }
        }
        activeSectionName = secTitle;
        currentSection = {
          id: `cfg-sec-${sections.length}`,
          title: isArrayTable ? `[[${secTitle}]]` : `[${secTitle}]`,
          lineNumber: i,
          entries: [],
          diagnostics: secDiags,
        };
        sections.push(currentSection);
        continue;
      }

      const eqMatch =
        format === 'env'
          ? /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(trimmed)
          : format === 'properties'
            ? /^([A-Za-z0-9_.-]+)\s*[:=]\s*(.*)$/.exec(trimmed)
            : /^([A-Za-z0-9_."'-]+)\s*=\s*(.*)$/.exec(trimmed);

      if (!eqMatch) continue;

      if ((format === 'env' || format === 'properties') && pendingCommentTitle) {
        currentSection = {
          id: `cfg-sec-${sections.length}`,
          title: pendingCommentTitle,
          lineNumber: pendingCommentLine >= 0 ? pendingCommentLine : i,
          entries: [],
          diagnostics: [],
        };
        sections.push(currentSection);
        pendingCommentTitle = null;
        pendingCommentLine = -1;
      }

      const key = eqMatch[1].replace(/^["']|["']$/g, '');
      const rawVal = eqMatch[2] ?? '';
      const fullPath = activeSectionName ? `${activeSectionName}.${key}` : key;
      const { display, kind } = classifyValue(rawVal);
      const lineDiags: ConfigLintDiagnostic[] = [];

      if (rawVal && hasUnclosedQuote(rawVal)) {
        lineDiags.push({ code: 'unclosed_quote', severity: 'warning', lineNumber: i });
      }

      const dupScopeKey = `${sections.length}:${fullPath}`;
      const prevKeyLine = seenKeys.get(dupScopeKey);
      if (prevKeyLine !== undefined) {
        lineDiags.push({
          code: 'duplicate_key',
          severity: 'warning',
          lineNumber: i,
          relatedLineNumber: prevKeyLine,
          detail: fullPath,
        });
      } else {
        seenKeys.set(dupScopeKey, i);
      }

      const sec = ensureSection(null, i);
      const entry: ConfigEntry = {
        id: `cfg-e-${i}-${entries.length}`,
        lineNumber: i,
        key,
        fullPath,
        value: display,
        valueKind: kind,
        depth: 0,
        isSecret: isSensitiveKey(key, fullPath, display),
        diagnostics: lineDiags,
      };
      sec.entries.push(entry);
      entries.push(entry);
      for (const d of lineDiags) diagnostics.push(d);
    }
  }

  let secretCount = 0;
  for (const e of entries) {
    if (e.isSecret) secretCount += 1;
  }

  return {
    format,
    sections,
    entries,
    diagnostics,
    stats: {
      sectionCount: sections.length,
      entryCount: entries.length,
      secretCount,
      issueCount: diagnostics.length,
    },
  };
}
