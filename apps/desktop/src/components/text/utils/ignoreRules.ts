export type IgnoreLintCode =
  | 'unreachable_negation'
  | 'shadowed_rule'
  | 'duplicate_rule'
  | 'inline_comment'
  | 'windows_backslash'
  | 'trailing_whitespace';

export type IgnoreLintSeverity = 'error' | 'warning' | 'info';

export interface IgnoreLintDiagnostic {
  code: IgnoreLintCode;
  severity: IgnoreLintSeverity;
  lineNumber: number; // 0-based
  relatedLineNumber?: number; // 0-based
  detail?: string;
}

export type IgnoreDescriptionKey =
  | 'ignore_desc_ignore_root_dir'
  | 'ignore_desc_ignore_any_dir'
  | 'ignore_desc_ignore_root_any'
  | 'ignore_desc_ignore_any_any'
  | 'ignore_desc_negate_root_dir'
  | 'ignore_desc_negate_any_dir'
  | 'ignore_desc_negate_root_any'
  | 'ignore_desc_negate_any_any';

export interface IgnoreRuleItem {
  id: string;
  lineNumber: number; // 0-based
  rawLine: string;
  effectivePattern: string; // trimmed of unescaped trailing spaces, with ! / slashes preserved
  body: string; // stripped of leading !, leading /, trailing /
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
  hasGlob: boolean;
  hasDoubleStar: boolean;
  descKey: IgnoreDescriptionKey;
  descTarget: string;
  sectionIndex: number;
  diagnostics: IgnoreLintDiagnostic[];
  regex: RegExp;
}

export interface IgnoreRuleSection {
  id: string;
  title: string | null; // null => ungrouped / top-level rules without header comment
  commentLines: string[];
  startLine: number; // 0-based
  rules: IgnoreRuleItem[];
}

export interface IgnoreDocumentModel {
  sections: IgnoreRuleSection[];
  rules: IgnoreRuleItem[];
  diagnostics: IgnoreLintDiagnostic[];
  stats: {
    totalLines: number;
    ruleCount: number;
    ignoreCount: number;
    negationCount: number;
    commentCount: number;
    errorCount: number;
    warningCount: number;
  };
}

export interface IgnoreMatchTraceStep {
  rule: IgnoreRuleItem;
  matchedPath: string;
  viaParentDir: boolean;
  effect: 'ignore' | 'negate';
}

export interface IgnorePathTestResult {
  normalizedPath: string;
  isDir: boolean;
  status: 'ignored' | 'negated' | 'tracked';
  winningRule: IgnoreRuleItem | null;
  blockedByParentDir: {
    dirPath: string;
    rule: IgnoreRuleItem;
  } | null;
  trace: IgnoreMatchTraceStep[];
}

const IGNORE_EXT_SET = new Set([
  'gitignore',
  'dockerignore',
  'npmignore',
  'eslintignore',
  'prettierignore',
  'cursorignore',
  'hgignore',
  'ignore',
]);

export function isIgnoreFile(mimeOrExt: string, title?: string): boolean {
  const cleaned = mimeOrExt.trim().toLowerCase().replace(/^\./, '');
  if (cleaned && IGNORE_EXT_SET.has(cleaned)) return true;
  if (title) {
    const lower = title.trim().toLowerCase();
    if (lower === 'exclude') return true;
    const dot = lower.lastIndexOf('.');
    if (dot >= 0 && dot < lower.length - 1) {
      const ext = lower.slice(dot + 1);
      if (IGNORE_EXT_SET.has(ext)) return true;
    }
  }
  return false;
}

/**
 * Strips unescaped trailing spaces per gitignore(5), returning the cleaned string
 * and whether unescaped trailing whitespace was stripped.
 */
function stripTrailingUnescapedSpaces(raw: string): { text: string; strippedSpaces: boolean } {
  let end = raw.length;
  while (end > 0 && raw[end - 1] === ' ') {
    // Count consecutive backslashes immediately before raw[end - 1]
    let bs = 0;
    let j = end - 2;
    while (j >= 0 && raw[j] === '\\') {
      bs += 1;
      j -= 1;
    }
    if (bs % 2 === 1) {
      // Escaped trailing space: stop stripping
      break;
    }
    end -= 1;
  }
  return {
    text: raw.slice(0, end),
    strippedSpaces: end < raw.length,
  };
}

function hasUnescapedInlineComment(pattern: string): boolean {
  // Look for whitespace followed by unescaped `#` after index 0
  for (let i = 1; i < pattern.length; i += 1) {
    if (pattern[i] === '#' && (pattern[i - 1] === ' ' || pattern[i - 1] === '\t')) {
      return true;
    }
  }
  return false;
}

function hasSuspiciousWindowsBackslash(pattern: string): boolean {
  for (let i = 0; i < pattern.length - 1; i += 1) {
    if (pattern[i] === '\\') {
      const next = pattern[i + 1];
      // Valid gitignore escapes: \#, \!, \ , \*, \?, \[, \], \\
      if (
        next !== '#' &&
        next !== '!' &&
        next !== ' ' &&
        next !== '*' &&
        next !== '?' &&
        next !== '[' &&
        next !== ']' &&
        next !== '\\'
      ) {
        return true;
      }
      i += 1;
    }
  }
  return false;
}

function unescapeChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compiles a gitignore(5) pattern body into a RegExp tested against normalized
 * relative paths (no leading or trailing `/`).
 */
function compileGitignoreRegex(body: string, anchored: boolean): RegExp {
  let src = '';
  let i = 0;
  const n = body.length;

  while (i < n) {
    const ch = body[i];
    if (ch === '\\' && i + 1 < n) {
      src += unescapeChar(body[i + 1]);
      i += 2;
      continue;
    }
    if (ch === '*' && body[i + 1] === '*') {
      const prevIsStartOrSlash = i === 0 || body[i - 1] === '/';
      const nextIsEndOrSlash = i + 2 === n || body[i + 2] === '/';
      if (prevIsStartOrSlash && nextIsEndOrSlash) {
        if (i === 0 && body[i + 2] === '/') {
          // Leading `**/`: zero or more directory prefixes
          src += '(?:.+/)?';
          i += 3;
          continue;
        }
        if (i > 0 && body[i - 1] === '/' && i + 2 === n) {
          // Trailing `/**`: everything inside
          src += '.*';
          i += 2;
          continue;
        }
        if (i > 0 && body[i - 1] === '/' && body[i + 2] === '/') {
          // Middle `/**/`: zero or more intermediate directories (note previous `/` already appended)
          src += '(?:.+/)?';
          i += 3;
          continue;
        }
        // Bare `**`
        src += '.*';
        i += 2;
        continue;
      }
      // Fallback: consecutive `*` inside a segment behaves like `*`
      src += '[^/]*';
      i += 2;
      continue;
    }
    if (ch === '*') {
      src += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      src += '[^/]';
      i += 1;
      continue;
    }
    if (ch === '[') {
      let end = i + 1;
      let cls = '[';
      if (end < n && (body[end] === '!' || body[end] === '^')) {
        cls += '^';
        end += 1;
      }
      if (end < n && body[end] === ']') {
        cls += '\\]';
        end += 1;
      }
      while (end < n && body[end] !== ']') {
        if (body[end] === '\\' && end + 1 < n) {
          cls += '\\' + body[end + 1];
          end += 2;
        } else if (body[end] === '/') {
          end += 1;
        } else {
          cls += body[end];
          end += 1;
        }
      }
      if (end < n && body[end] === ']') {
        cls += ']';
        src += cls;
        i = end + 1;
        continue;
      }
      src += '\\[';
      i += 1;
      continue;
    }
    src += unescapeChar(ch);
    i += 1;
  }

  const full = anchored ? `^${src}$` : `(?:^|/)${src}$`;
  return new RegExp(full);
}

function matchesSingleRule(rule: IgnoreRuleItem, path: string, isDir: boolean): boolean {
  if (rule.dirOnly && !isDir) return false;
  return rule.regex.test(path);
}

function pickDescriptionKey(
  negated: boolean,
  anchored: boolean,
  dirOnly: boolean,
): IgnoreDescriptionKey {
  if (negated) {
    if (anchored && dirOnly) return 'ignore_desc_negate_root_dir';
    if (!anchored && dirOnly) return 'ignore_desc_negate_any_dir';
    if (anchored && !dirOnly) return 'ignore_desc_negate_root_any';
    return 'ignore_desc_negate_any_any';
  }
  if (anchored && dirOnly) return 'ignore_desc_ignore_root_dir';
  if (!anchored && dirOnly) return 'ignore_desc_ignore_any_dir';
  if (anchored && !dirOnly) return 'ignore_desc_ignore_root_any';
  return 'ignore_desc_ignore_any_any';
}

function cleanCommentText(line: string): string {
  return line.replace(/^#+\s*/, '').trim();
}

function isDecorativeComment(text: string): boolean {
  return text.length === 0 || /^[-=_*#~+.\s]+$/.test(text);
}

/**
 * Generates a representative concrete probe path for a rule body so we can
 * accurately detect parent-directory short-circuiting and later shadowing rules.
 */
function synthesizeSamplePath(body: string): string {
  return body
    .replace(/\\(.)/g, '$1')
    .replace(/^\*\*\//g, 'sub/')
    .replace(/\/\*\*\//g, '/sub/')
    .replace(/\/\*\*$/g, '/sample')
    .replace(/\*\*/g, 'sample')
    .replace(/\*/g, 'sample')
    .replace(/\?/g, 'x')
    .replace(/\[[^\]]+\]/g, 'a');
}

function getParentDirPrefixes(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  const parents: string[] = [];
  for (let i = 1; i < parts.length; i += 1) {
    parents.push(parts.slice(0, i).join('/'));
  }
  return parents;
}

/**
 * Evaluates whether a specific directory prefix is ignored by rules[0..upToExclusive].
 */
function findIgnoringRuleForDir(
  rules: IgnoreRuleItem[],
  upToExclusive: number,
  dirPath: string,
): IgnoreRuleItem | null {
  let ignoredBy: IgnoreRuleItem | null = null;
  for (let i = 0; i < upToExclusive; i += 1) {
    const r = rules[i];
    if (matchesSingleRule(r, dirPath, true)) {
      ignoredBy = r.negated ? null : r;
    }
  }
  return ignoredBy;
}

export function parseIgnoreDocument(rawText: string): IgnoreDocumentModel {
  const rawLines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  // Avoid counting a single trailing empty split from final newline
  if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const sections: IgnoreRuleSection[] = [];
  const rules: IgnoreRuleItem[] = [];
  let commentCount = 0;

  let pendingComments: string[] = [];
  let pendingCommentStartLine = -1;
  let currentSection: IgnoreRuleSection | null = null;

  const ensureSectionForRule = (lineNumber: number): IgnoreRuleSection => {
    if (pendingComments.length > 0) {
      const meaningful = pendingComments.filter((c) => !isDecorativeComment(c));
      const title = meaningful.length > 0 ? meaningful[0] : null;
      const sec: IgnoreRuleSection = {
        id: `sec-${sections.length}`,
        title,
        commentLines: meaningful,
        startLine: pendingCommentStartLine >= 0 ? pendingCommentStartLine : lineNumber,
        rules: [],
      };
      sections.push(sec);
      currentSection = sec;
      pendingComments = [];
      pendingCommentStartLine = -1;
      return sec;
    }
    if (!currentSection) {
      const sec: IgnoreRuleSection = {
        id: `sec-${sections.length}`,
        title: null,
        commentLines: [],
        startLine: lineNumber,
        rules: [],
      };
      sections.push(sec);
      currentSection = sec;
    }
    return currentSection;
  };

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx += 1) {
    const rawLine = rawLines[lineIdx];
    const { text: stripped, strippedSpaces } = stripTrailingUnescapedSpaces(rawLine);

    if (stripped.length === 0) {
      // Blank line closes pending comment header block if no rules followed it yet
      if (pendingComments.length > 0) {
        pendingComments = [];
        pendingCommentStartLine = -1;
      }
      continue;
    }

    if (stripped.startsWith('#')) {
      commentCount += 1;
      if (pendingComments.length === 0) {
        pendingCommentStartLine = lineIdx;
      }
      pendingComments.push(cleanCommentText(stripped));
      continue;
    }

    const section = ensureSectionForRule(lineIdx);
    const sectionIndex = sections.length - 1;
    const diags: IgnoreLintDiagnostic[] = [];

    if (strippedSpaces) {
      diags.push({
        code: 'trailing_whitespace',
        severity: 'info',
        lineNumber: lineIdx,
      });
    }
    if (hasUnescapedInlineComment(stripped)) {
      diags.push({
        code: 'inline_comment',
        severity: 'warning',
        lineNumber: lineIdx,
      });
    }
    if (hasSuspiciousWindowsBackslash(stripped)) {
      diags.push({
        code: 'windows_backslash',
        severity: 'warning',
        lineNumber: lineIdx,
      });
    }

    let negated = false;
    let pat = stripped;
    if (pat.startsWith('!')) {
      negated = true;
      pat = pat.slice(1);
    }

    // Empty pattern after `!` (e.g. lone `!`) — skip as non-rule
    if (pat.length === 0) continue;

    let dirOnly = false;
    if (pat.endsWith('/') && !pat.endsWith('\\/')) {
      dirOnly = true;
      pat = pat.slice(0, -1);
    }

    if (pat.length === 0) continue;

    // Per gitignore(5): a slash at start or middle anchors relative to .gitignore directory
    const hasSlashInBody = pat.includes('/');
    const anchored = hasSlashInBody;
    const body = pat.startsWith('/') ? pat.slice(1) : pat;
    if (body.length === 0) continue;

    const hasDoubleStar = body.includes('**');
    const hasGlob = /[*?[]/.test(body.replace(/\\./g, ''));
    const regex = compileGitignoreRegex(body, anchored);
    const descTarget = body.replace(/\\(.)/g, '$1') + (dirOnly ? '/' : '');

    const rule: IgnoreRuleItem = {
      id: `rule-${lineIdx}`,
      lineNumber: lineIdx,
      rawLine,
      effectivePattern: stripped,
      body,
      negated,
      dirOnly,
      anchored,
      hasGlob,
      hasDoubleStar,
      descKey: pickDescriptionKey(negated, anchored, dirOnly),
      descTarget,
      sectionIndex,
      diagnostics: diags,
      regex,
    };

    section.rules.push(rule);
    rules.push(rule);
  }

  // Second pass: cross-rule static lint diagnostics
  const seenKeys = new Map<string, IgnoreRuleItem>();
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i];
    const normKey = `${rule.negated ? '!' : ''}${rule.anchored ? '/' : ''}${rule.body}${rule.dirOnly ? '/' : ''}`;

    // 1. Duplicate exact rule
    const prev = seenKeys.get(normKey);
    if (prev) {
      rule.diagnostics.push({
        code: 'duplicate_rule',
        severity: 'info',
        lineNumber: rule.lineNumber,
        relatedLineNumber: prev.lineNumber,
      });
    } else {
      seenKeys.set(normKey, rule);
    }

    // 2. Unreachable negation: parent directory ignored and not re-included
    if (rule.negated) {
      const sample = synthesizeSamplePath(rule.body);
      const parents = getParentDirPrefixes(sample);
      for (const parentDir of parents) {
        // Check if parentDir is ignored across the entire rule set (Git never enters ignored dirs)
        const blocker = findIgnoringRuleForDir(rules, rules.length, parentDir);
        if (blocker) {
          rule.diagnostics.push({
            code: 'unreachable_negation',
            severity: 'error',
            lineNumber: rule.lineNumber,
            relatedLineNumber: blocker.lineNumber,
            detail: `${parentDir}/`,
          });
          break;
        }
      }
    }

    // 3. Shadowed rule: a later rule with opposite polarity overrides this rule's sample target
    const samplePath = synthesizeSamplePath(rule.body);
    const sampleIsDir = rule.dirOnly;
    for (let j = i + 1; j < rules.length; j += 1) {
      const later = rules[j];
      if (later.negated === rule.negated) continue;
      if (matchesSingleRule(later, samplePath, sampleIsDir)) {
        // Only warn when an earlier negation is re-ignored later, OR exact pattern flipped
        const isExactFlip =
          later.body === rule.body &&
          later.anchored === rule.anchored &&
          later.dirOnly === rule.dirOnly;
        if (rule.negated || isExactFlip) {
          rule.diagnostics.push({
            code: 'shadowed_rule',
            severity: 'warning',
            lineNumber: rule.lineNumber,
            relatedLineNumber: later.lineNumber,
            detail: later.effectivePattern,
          });
          break;
        }
      }
    }
  }

  const allDiagnostics: IgnoreLintDiagnostic[] = [];
  let errorCount = 0;
  let warningCount = 0;
  let ignoreCount = 0;
  let negationCount = 0;

  for (const r of rules) {
    if (r.negated) negationCount += 1;
    else ignoreCount += 1;
    for (const d of r.diagnostics) {
      allDiagnostics.push(d);
      if (d.severity === 'error') errorCount += 1;
      else if (d.severity === 'warning') warningCount += 1;
    }
  }

  return {
    sections,
    rules,
    diagnostics: allDiagnostics,
    stats: {
      totalLines: rawLines.length,
      ruleCount: rules.length,
      ignoreCount,
      negationCount,
      commentCount,
      errorCount,
      warningCount,
    },
  };
}

/**
 * Simulates `git check-ignore -v` on a single `.gitignore` file with exact
 * gitignore(5) semantics, including parent-directory short-circuiting.
 */
export function testIgnorePath(
  model: IgnoreDocumentModel,
  rawInput: string,
  forceIsDir?: boolean,
): IgnorePathTestResult | null {
  let normalized = rawInput.trim().replace(/\\/g, '/');
  if (!normalized) return null;

  const hadTrailingSlash = normalized.endsWith('/');
  normalized = normalized.replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!normalized) return null;

  const isDir = forceIsDir ?? hadTrailingSlash;
  const trace: IgnoreMatchTraceStep[] = [];

  // 1. Check each parent directory from shallowest to deepest:
  // If Git ignores a parent directory, it will NOT descend into it (even if a child `!` exists).
  const parents = getParentDirPrefixes(normalized);
  for (const parentDir of parents) {
    let parentWinner: IgnoreRuleItem | null = null;
    const parentSteps: IgnoreMatchTraceStep[] = [];
    for (const rule of model.rules) {
      if (matchesSingleRule(rule, parentDir, true)) {
        parentWinner = rule.negated ? null : rule;
        parentSteps.push({
          rule,
          matchedPath: `${parentDir}/`,
          viaParentDir: true,
          effect: rule.negated ? 'negate' : 'ignore',
        });
      }
    }
    if (parentWinner) {
      trace.push(...parentSteps);
      return {
        normalizedPath: normalized,
        isDir,
        status: 'ignored',
        winningRule: parentWinner,
        blockedByParentDir: {
          dirPath: `${parentDir}/`,
          rule: parentWinner,
        },
        trace,
      };
    }
  }

  // 2. Evaluate all rules against the target path itself (last matching rule wins)
  let winner: IgnoreRuleItem | null = null;
  for (const rule of model.rules) {
    if (matchesSingleRule(rule, normalized, isDir)) {
      winner = rule;
      trace.push({
        rule,
        matchedPath: isDir ? `${normalized}/` : normalized,
        viaParentDir: false,
        effect: rule.negated ? 'negate' : 'ignore',
      });
    }
  }

  if (!winner) {
    return {
      normalizedPath: normalized,
      isDir,
      status: 'tracked',
      winningRule: null,
      blockedByParentDir: null,
      trace,
    };
  }

  return {
    normalizedPath: normalized,
    isDir,
    status: winner.negated ? 'negated' : 'ignored',
    winningRule: winner,
    blockedByParentDir: null,
    trace,
  };
}
