/** DOM helpers for nodes of any document: the app's own or an EPUB book frame's (ADR-006). */

/** `true` for element nodes of any realm (`instanceof` only matches this window's classes). */
export function isElementNode(value: unknown): value is Element {
  return typeof value === 'object' && value !== null && (value as Node).nodeType === 1;
}

/** The document `node` belongs to. */
export function ownerDocumentOf(node: Node): Document {
  return node.ownerDocument ?? document;
}

/** The window of the document `node` belongs to. */
export function ownerWindowOf(node: Node): Window {
  return node.ownerDocument?.defaultView ?? window;
}
