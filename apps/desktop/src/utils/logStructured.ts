export type LogStructureFormat = 'json' | 'logfmt' | 'plain';

export interface ParsedLogField {
  key: string;
  path: string;
  value: string;
  valueType: 'string' | 'number' | 'boolean' | 'null' | 'object';
}

export interface ParsedLogLine {
  format: LogStructureFormat;
  fields: ParsedLogField[];
  raw: string;
}

function flattenJsonFields(
  value: Record<string, unknown>,
  prefix: string,
  out: ParsedLogField[],
  depth = 0,
): void {
  if (depth > 4 || out.length >= 120) return;
  for (const [k, v] of Object.entries(value)) {
    if (out.length >= 120) break;
    const path = prefix ? `${prefix}.${k}` : k;
    if (v === null) {
      out.push({ key: k, path, value: 'null', valueType: 'null' });
    } else if (typeof v === 'string') {
      out.push({ key: k, path, value: v, valueType: 'string' });
    } else if (typeof v === 'number') {
      out.push({ key: k, path, value: String(v), valueType: 'number' });
    } else if (typeof v === 'boolean') {
      out.push({ key: k, path, value: String(v), valueType: 'boolean' });
    } else if (Array.isArray(v)) {
      out.push({ key: k, path, value: JSON.stringify(v), valueType: 'object' });
    } else if (typeof v === 'object') {
      flattenJsonFields(v as Record<string, unknown>, path, out, depth + 1);
    }
  }
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  const braceStart = trimmed.indexOf('{');
  const braceEnd = trimmed.lastIndexOf('}');
  if (braceStart > 0 && braceEnd > braceStart + 2) {
    const candidate = trimmed.slice(braceStart, braceEnd + 1);
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

const LOGFMT_PAIR_RE = /([A-Za-z_][A-Za-z0-9_.-]*)=(?:"((?:\\.|[^"\\])*)"|([^\s]+))/g;

function inferPrimitiveType(val: string): ParsedLogField['valueType'] {
  if (val === 'null' || val === 'nil') return 'null';
  if (val === 'true' || val === 'false') return 'boolean';
  if (/^-?\d+(?:\.\d+)?$/.test(val)) return 'number';
  return 'string';
}

export function parseStructuredLogLine(line: string): ParsedLogLine {
  const jsonObj = tryParseJsonObject(line);
  if (jsonObj) {
    const fields: ParsedLogField[] = [];
    flattenJsonFields(jsonObj, '', fields);
    if (fields.length > 0) {
      return { format: 'json', fields, raw: line };
    }
  }

  const logfmtFields: ParsedLogField[] = [];
  LOGFMT_PAIR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LOGFMT_PAIR_RE.exec(line)) !== null && logfmtFields.length < 120) {
    const key = match[1];
    const quotedVal = match[2];
    const bareVal = match[3];
    const rawVal = quotedVal !== undefined ? quotedVal.replace(/\\"/g, '"') : bareVal;
    logfmtFields.push({
      key,
      path: key,
      value: rawVal,
      valueType: quotedVal !== undefined ? 'string' : inferPrimitiveType(rawVal),
    });
  }
  if (logfmtFields.length >= 2) {
    return { format: 'logfmt', fields: logfmtFields, raw: line };
  }

  const tsMatch = /^(\[?\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}:\d{2}[^\s\]]*\]?)/.exec(line);
  const plainFields: ParsedLogField[] = [];
  let rest = line;
  if (tsMatch) {
    plainFields.push({
      key: 'timestamp',
      path: 'timestamp',
      value: tsMatch[1],
      valueType: 'string',
    });
    rest = line.slice(tsMatch[1].length).trimStart();
  }
  const lvlMatch = /^(FATAL|CRITICAL|CRIT|PANIC|ERROR|ERR|WARN|WARNING|INFO|NOTICE|DEBUG|TRACE)\b/i.exec(
    rest,
  );
  if (lvlMatch) {
    plainFields.push({
      key: 'level',
      path: 'level',
      value: lvlMatch[1],
      valueType: 'string',
    });
    rest = rest.slice(lvlMatch[1].length).trimStart();
  }
  plainFields.push({
    key: 'message',
    path: 'message',
    value: rest || line,
    valueType: 'string',
  });
  return { format: 'plain', fields: plainFields, raw: line };
}

export function buildFieldFilterToken(
  format: LogStructureFormat,
  field: ParsedLogField,
): string {
  if (format === 'json') {
    if (field.valueType === 'string') {
      return `"${field.key}":"${field.value}"`;
    }
    return `"${field.key}":${field.value}`;
  }
  if (format === 'logfmt') {
    if (/\s/.test(field.value)) {
      return `${field.key}="${field.value}"`;
    }
    return `${field.key}=${field.value}`;
  }
  return field.value;
}
