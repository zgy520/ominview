export interface XmlAttr {
  name: string;
  value: string;
}

export interface XmlTreeNode {
  id: string;
  kind: 'element' | 'text' | 'comment' | 'cdata';
  name: string;
  xpath: string;
  attrs: XmlAttr[];
  text: string;
  children: XmlTreeNode[];
  inlineText: string | null;
}

export interface XmlParseResult {
  root: XmlTreeNode | null;
  /** Raw parser diagnostic for logs/tests only; never render it (it is browser-locale text). */
  error: string | null;
  errorLine: number | null; // 0-based if detected
  errorColumn: number | null; // 1-based if detected
  nodeCount: number;
  /** True when the tree stopped at `MAX_XML_NODES` and later nodes are not shown. */
  truncated: boolean;
  prettyXml: string;
}

export const MAX_XML_NODES = 15_000;

const XML_EXT_SET = new Set(['xml', 'xsl', 'xsd', 'plist', 'csproj', 'xaml', 'pom']);

export function isXmlDocument(mimeOrExt: string, title?: string): boolean {
  const cleaned = mimeOrExt.trim().toLowerCase().replace(/^\./, '');
  if (cleaned && XML_EXT_SET.has(cleaned)) return true;
  if (title) {
    const lower = title.trim().toLowerCase();
    const dot = lower.lastIndexOf('.');
    if (dot >= 0 && dot < lower.length - 1) {
      return XML_EXT_SET.has(lower.slice(dot + 1));
    }
  }
  return false;
}

function escapeXmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeXmlAttr(s: string): string {
  return escapeXmlText(s).replace(/"/g, '&quot;');
}

function serializePretty(node: XmlTreeNode, depth: number, out: string[]): void {
  const pad = '  '.repeat(depth);
  if (node.kind === 'comment') {
    out.push(`${pad}<!-- ${node.text.trim()} -->`);
    return;
  }
  if (node.kind === 'cdata') {
    out.push(`${pad}<![CDATA[${node.text}]]>`);
    return;
  }
  if (node.kind === 'text') {
    out.push(`${pad}${escapeXmlText(node.text)}`);
    return;
  }

  const attrStr = node.attrs
    .map((a) => ` ${a.name}="${escapeXmlAttr(a.value)}"`)
    .join('');

  if (node.children.length === 0) {
    if (node.inlineText !== null) {
      out.push(`${pad}<${node.name}${attrStr}>${escapeXmlText(node.inlineText)}</${node.name}>`);
    } else {
      out.push(`${pad}<${node.name}${attrStr} />`);
    }
    return;
  }

  out.push(`${pad}<${node.name}${attrStr}>`);
  for (const child of node.children) {
    serializePretty(child, depth + 1, out);
  }
  out.push(`${pad}</${node.name}>`);
}

function emptyResult(): XmlParseResult {
  return {
    root: null,
    error: null,
    errorLine: null,
    errorColumn: null,
    nodeCount: 0,
    truncated: false,
    prettyXml: '',
  };
}

/** Extracts line/column from WebView2 ("line 5 at column 3"), Firefox ("Line Number 5, Column 3") or "5:3:" diagnostics. */
function locateParserError(errText: string): { line: number | null; column: number | null } {
  const lineMatch = /line\s*(?:number\s*)?(\d+)/i.exec(errText);
  const colMatch = /column\s*(?:number\s*)?(\d+)/i.exec(errText);
  if (lineMatch) {
    return {
      line: Math.max(0, Number(lineMatch[1]) - 1),
      column: colMatch ? Number(colMatch[1]) : null,
    };
  }
  const pairMatch = /(\d+):(\d+)/.exec(errText);
  if (pairMatch) {
    return { line: Math.max(0, Number(pairMatch[1]) - 1), column: Number(pairMatch[2]) };
  }
  return { line: null, column: null };
}

export function parseXmlDocument(rawText: string): XmlParseResult {
  if (!rawText.trim()) {
    return emptyResult();
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(rawText, 'application/xml');
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    const errText = (parseErr.textContent ?? '').replace(/\s+/g, ' ').trim();
    const loc = locateParserError(errText);
    return {
      ...emptyResult(),
      error: errText.slice(0, 260) || 'parsererror',
      errorLine: loc.line,
      errorColumn: loc.column,
    };
  }

  const rootEl = doc.documentElement;
  if (!rootEl) {
    return emptyResult();
  }

  let seq = 0;
  let truncated = false;
  const MAX_NODES = MAX_XML_NODES;

  const convertElement = (el: Element, xpath: string): XmlTreeNode => {
    const id = `xml-${seq++}`;
    const attrs: XmlAttr[] = [];
    for (let i = 0; i < el.attributes.length; i += 1) {
      const a = el.attributes[i];
      attrs.push({ name: a.name, value: a.value });
    }

    const rawChildren = Array.from(el.childNodes);
    // Count sibling element names for XPath indexing (e.g. dependency[2])
    const tagTotals = new Map<string, number>();
    for (const child of rawChildren) {
      if (child.nodeType === 1) {
        const tag = (child as Element).tagName;
        tagTotals.set(tag, (tagTotals.get(tag) ?? 0) + 1);
      }
    }

    const children: XmlTreeNode[] = [];
    const tagSeen = new Map<string, number>();
    let nonEmptyTextParts: string[] = [];

    for (const child of rawChildren) {
      if (seq >= MAX_NODES) {
        truncated = true;
        break;
      }
      if (child.nodeType === 1) {
        const childEl = child as Element;
        const tag = childEl.tagName;
        const idx = (tagSeen.get(tag) ?? 0) + 1;
        tagSeen.set(tag, idx);
        const seg = (tagTotals.get(tag) ?? 0) > 1 ? `${tag}[${idx}]` : tag;
        children.push(convertElement(childEl, `${xpath}/${seg}`));
      } else if (child.nodeType === 3) {
        const t = (child.nodeValue ?? '').trim();
        if (t) {
          nonEmptyTextParts.push(t);
        }
      } else if (child.nodeType === 8) {
        const c = (child.nodeValue ?? '').trim();
        if (c) {
          children.push({
            id: `xml-${seq++}`,
            kind: 'comment',
            name: '#comment',
            xpath: `${xpath}/comment()`,
            attrs: [],
            text: c,
            children: [],
            inlineText: null,
          });
        }
      } else if (child.nodeType === 4) {
        const cd = child.nodeValue ?? '';
        children.push({
          id: `xml-${seq++}`,
          kind: 'cdata',
          name: '#cdata',
          xpath: `${xpath}/text()`,
          attrs: [],
          text: cd,
          children: [],
          inlineText: null,
        });
      }
    }

    let inlineText: string | null = null;
    if (children.length === 0 && nonEmptyTextParts.length > 0) {
      inlineText = nonEmptyTextParts.join(' ');
    } else if (children.length > 0 && nonEmptyTextParts.length > 0) {
      for (const txt of nonEmptyTextParts) {
        children.push({
          id: `xml-${seq++}`,
          kind: 'text',
          name: '#text',
          xpath: `${xpath}/text()`,
          attrs: [],
          text: txt,
          children: [],
          inlineText: null,
        });
      }
    }

    return {
      id,
      kind: 'element',
      name: el.tagName,
      xpath,
      attrs,
      text: inlineText ?? '',
      children,
      inlineText,
    };
  };

  const root = convertElement(rootEl, `/${rootEl.tagName}`);
  const prettyLines: string[] = [];
  const xmlDeclMatch = /^\s*(<\?xml[^?]*\?>)/.exec(rawText);
  if (xmlDeclMatch) {
    prettyLines.push(xmlDeclMatch[1]);
  }
  serializePretty(root, 0, prettyLines);

  return {
    root,
    error: null,
    errorLine: null,
    errorColumn: null,
    nodeCount: seq,
    truncated,
    prettyXml: prettyLines.join('\n'),
  };
}
