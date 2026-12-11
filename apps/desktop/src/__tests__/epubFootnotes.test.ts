import { describe, expect, it } from 'vitest';
import {
  findNoteReference,
  findPopupFootnoteContainer,
  isPopupFootnoteContainer,
} from '../components/epub/epubFootnotes';
import { wrapEpubChapterHtml } from '../components/epub/epubRoot';

function fragment(html: string): HTMLElement {
  const root = document.createElement('article');
  root.innerHTML = html;
  return root;
}

describe('EPUB pop-up footnotes', () => {
  it('treats linkable note asides and doc-footnote elements as pop-up notes', () => {
    const root = fragment(`
      <aside id="a" epub:type="footnote"><p>a</p></aside>
      <aside epub:type="endnote"><p id="b">b</p></aside>
      <aside id="c" epub:type="rearnote note"><p>c</p></aside>
      <aside id="d" role="doc-endnote"><p>d</p></aside>
      <div id="e" role="doc-footnote"><p>e</p></div>
      <aside id="f" epub:type="sidebar"><p>f</p></aside>
      <aside epub:type="footnote"><p>no id, nothing links here</p></aside>
      <section id="g" epub:type="endnotes"><ol><li id="g1">g</li></ol></section>
      <aside id="h" epub:type="note"><p>callout</p></aside>
    `);
    const byId = (id: string) => root.querySelector(`#${id}`) as Element;
    expect(isPopupFootnoteContainer(byId('a'))).toBe(true);
    expect(isPopupFootnoteContainer(byId('b').parentElement as Element)).toBe(true);
    expect(isPopupFootnoteContainer(byId('c'))).toBe(true);
    expect(isPopupFootnoteContainer(byId('d'))).toBe(true);
    expect(isPopupFootnoteContainer(byId('e'))).toBe(true);
    expect(isPopupFootnoteContainer(byId('f'))).toBe(false);
    // The deprecated generic `note` type is also used for callouts, so it stays visible.
    expect(isPopupFootnoteContainer(byId('h'))).toBe(false);
    expect(isPopupFootnoteContainer(root.querySelectorAll('aside')[5])).toBe(false);
    // Endnote lists stay in the flow: hiding them would empty a notes chapter.
    expect(findPopupFootnoteContainer(byId('g1'))).toBeNull();
    expect(findPopupFootnoteContainer(byId('b'))).toBe(byId('b').parentElement);
    expect(findPopupFootnoteContainer(null)).toBeNull();
  });

  it('finds the reference that links to a note or an id inside it', () => {
    const root = fragment(`
      <p>Text<a id="ref" href="#ov-epub-link:OEBPS/c1.xhtml#note-inner">1</a>
        <a href="#ov-epub-link:OEBPS/c2.xhtml">Chapter 2</a></p>
      <aside id="note" epub:type="footnote"><a href="#ref">↩</a><p id="note-inner">Body</p></aside>
    `);
    const note = root.querySelector('#note') as Element;
    expect(findNoteReference(root, note)).toBe(root.querySelector('#ref'));
    const orphan = fragment('<aside id="x" epub:type="footnote"><p>Orphan</p></aside>');
    expect(findNoteReference(orphan, orphan.firstElementChild as Element)).toBeNull();
  });
});

describe('EPUB root wrappers', () => {
  it('wraps chapter HTML and escapes root attribute values', () => {
    expect(wrapEpubChapterHtml('<p>x</p>', null)).toBe(
      '<ov-html data-ov-root=""><ov-body><p>x</p></ov-body></ov-html>',
    );
    expect(
      wrapEpubChapterHtml('<p>x</p>', {
        html: { class: 'vrtl', lang: 'ja', dir: 'rtl', style: null },
        body: { class: 'a"b<c>&', style: 'line-height: 1.8;' },
      }),
    ).toBe(
      '<ov-html data-ov-root="" class="vrtl" lang="ja" dir="rtl"><ov-body class="a&quot;b&lt;c&gt;&amp;" style="line-height: 1.8;"><p>x</p></ov-body></ov-html>',
    );
  });
});
