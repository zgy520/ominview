/**
 * Test helpers for content rendered in same-origin iframes (EPUB book frames, ADR-006).
 *
 * `screen` only searches `document.body`. `frameScreen` offers the same queries over the app
 * document and every same-origin frame document (including its `<head>`, where publisher styles
 * live), with the same semantics: `getBy*` / `findBy*` require exactly one match across all of
 * them, `queryBy*` returns null for none, `*AllBy*` return every match.
 *
 * `frameWindows()` lists the app window and the windows of those frames, for mocks that have to
 * reach elements of every realm (each frame has its own `HTMLElement.prototype`).
 */
import {
  waitFor,
  within,
  type ByRoleMatcher,
  type ByRoleOptions,
  type Matcher,
  type SelectorMatcherOptions,
  type waitForOptions,
} from '@testing-library/react';

function collectFrameDocuments(doc: Document, out: Document[]): void {
  for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
    let inner: Document | null = null;
    try {
      inner = frame.contentDocument;
    } catch {
      inner = null;
    }
    if (inner?.documentElement) {
      out.push(inner);
      collectFrameDocuments(inner, out);
    }
  }
}

/** Documents of all same-origin frames under the app document, outermost first. */
export function frameDocuments(): Document[] {
  const out: Document[] = [];
  collectFrameDocuments(document, out);
  return out;
}

/** The app window followed by the windows of all same-origin frames. */
export function frameWindows(): Window[] {
  return [window, ...frameDocuments().flatMap((doc) => (doc.defaultView ? [doc.defaultView] : []))];
}

function searchRoots(): HTMLElement[] {
  return [document.body, ...frameDocuments().map((doc) => doc.documentElement as HTMLElement)];
}

type QueryArgs = unknown[];
type AllQuery = (container: HTMLElement, ...args: QueryArgs) => HTMLElement[];

function describeQuery(name: string, args: QueryArgs): string {
  const shown = args.length > 0 ? String(args[0]) : '';
  return `${name}(${shown})`;
}

function buildQueries(name: string, queryAll: AllQuery) {
  const all = (...args: QueryArgs) => searchRoots().flatMap((root) => queryAll(root, ...args));
  const getAll = (...args: QueryArgs) => {
    const found = all(...args);
    if (found.length === 0) {
      throw new Error(`frameScreen: no element found for ${describeQuery(`getAllBy${name}`, args)}`);
    }
    return found;
  };
  const get = (...args: QueryArgs) => {
    const found = all(...args);
    if (found.length === 0) {
      throw new Error(`frameScreen: no element found for ${describeQuery(`getBy${name}`, args)}`);
    }
    if (found.length > 1) {
      throw new Error(
        `frameScreen: found ${found.length} elements for ${describeQuery(`getBy${name}`, args)}`,
      );
    }
    return found[0];
  };
  const query = (...args: QueryArgs) => {
    const found = all(...args);
    if (found.length > 1) {
      throw new Error(
        `frameScreen: found ${found.length} elements for ${describeQuery(`queryBy${name}`, args)}`,
      );
    }
    return found[0] ?? null;
  };
  // `findBy*(matcher, options?, waitForOptions?)`, as in Testing Library.
  const waitOptionsOf = (args: QueryArgs): waitForOptions | undefined =>
    args.length >= 3 ? (args[2] as waitForOptions | undefined) : undefined;
  const queryArgsOf = (args: QueryArgs): QueryArgs => args.slice(0, 2);
  const find = (...args: QueryArgs) => waitFor(() => get(...queryArgsOf(args)), waitOptionsOf(args));
  const findAll = (...args: QueryArgs) =>
    waitFor(() => getAll(...queryArgsOf(args)), waitOptionsOf(args));
  return { all, getAll, get, query, find, findAll };
}

type TextOptions = SelectorMatcherOptions;
type RoleOptions = ByRoleOptions;
type Role = ByRoleMatcher;

const text = buildQueries('Text', (c, m, o) => within(c).queryAllByText(m as Matcher, o as TextOptions));
const testId = buildQueries('TestId', (c, m, o) =>
  within(c).queryAllByTestId(m as Matcher, o as TextOptions),
);
const altText = buildQueries('AltText', (c, m, o) =>
  within(c).queryAllByAltText(m as Matcher, o as TextOptions),
);
const labelText = buildQueries('LabelText', (c, m, o) =>
  within(c).queryAllByLabelText(m as Matcher, o as TextOptions),
);
const placeholderText = buildQueries('PlaceholderText', (c, m, o) =>
  within(c).queryAllByPlaceholderText(m as Matcher, o as TextOptions),
);
const role = buildQueries('Role', (c, r, o) => within(c).queryAllByRole(r as Role, o as RoleOptions));

type Get = (matcher: Matcher, options?: TextOptions) => HTMLElement;
type GetAll = (matcher: Matcher, options?: TextOptions) => HTMLElement[];
type Query = (matcher: Matcher, options?: TextOptions) => HTMLElement | null;
type Find = (matcher: Matcher, options?: TextOptions, waitOptions?: waitForOptions) => Promise<HTMLElement>;
type FindAll = (
  matcher: Matcher,
  options?: TextOptions,
  waitOptions?: waitForOptions,
) => Promise<HTMLElement[]>;
type RoleGet = (role: Role, options?: RoleOptions) => HTMLElement;
type RoleGetAll = (role: Role, options?: RoleOptions) => HTMLElement[];
type RoleQuery = (role: Role, options?: RoleOptions) => HTMLElement | null;
type RoleFind = (role: Role, options?: RoleOptions, waitOptions?: waitForOptions) => Promise<HTMLElement>;

export const frameScreen = {
  getByText: text.get as Get,
  getAllByText: text.getAll as GetAll,
  queryByText: text.query as Query,
  queryAllByText: text.all as GetAll,
  findByText: text.find as Find,
  findAllByText: text.findAll as FindAll,
  getByTestId: testId.get as Get,
  getAllByTestId: testId.getAll as GetAll,
  queryByTestId: testId.query as Query,
  queryAllByTestId: testId.all as GetAll,
  findByTestId: testId.find as Find,
  findAllByTestId: testId.findAll as FindAll,
  getByAltText: altText.get as Get,
  queryByAltText: altText.query as Query,
  findByAltText: altText.find as Find,
  getByLabelText: labelText.get as Get,
  queryByLabelText: labelText.query as Query,
  findByLabelText: labelText.find as Find,
  getByPlaceholderText: placeholderText.get as Get,
  findByPlaceholderText: placeholderText.find as Find,
  getByRole: role.get as RoleGet,
  getAllByRole: role.getAll as RoleGetAll,
  queryByRole: role.query as RoleQuery,
  findByRole: role.find as RoleFind,
};

/** First element matching `selector` under `root`, also looking inside same-origin frames. */
export function querySelectorWithFrames(root: Element, selector: string): Element | null {
  const direct = root.querySelector(selector);
  if (direct) return direct;
  for (const frame of Array.from(root.querySelectorAll('iframe'))) {
    let inner: Document | null = null;
    try {
      inner = frame.contentDocument;
    } catch {
      inner = null;
    }
    const hit = inner?.documentElement ? querySelectorWithFrames(inner.documentElement, selector) : null;
    if (hit) return hit;
  }
  return null;
}

/** Text of `el` together with the text of the same-origin frames inside it. */
export function textWithFrames(el: Element): string {
  let out = '';
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      out += node.textContent ?? '';
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    if (element.tagName === 'STYLE' || element.tagName === 'SCRIPT') return;
    if (element.tagName === 'IFRAME') {
      let inner: Document | null = null;
      try {
        inner = (element as HTMLIFrameElement).contentDocument;
      } catch {
        inner = null;
      }
      if (inner?.body) walk(inner.body);
      return;
    }
    for (const child of Array.from(element.childNodes)) walk(child);
  };
  walk(el);
  return out.replace(/\s+/g, ' ').trim();
}
