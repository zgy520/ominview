import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { initI18nWithManifest } from '../i18n';
import { MarkdownViewerPane } from '../components/text/MarkdownViewerPane';
import { resolveMarkdownAnchor } from '../components/text/utils/markdownAnchors';
import {
  isLoadableRemoteImage,
  remoteImageHost,
  resetRemoteImageConsent,
} from '../components/text/utils/remoteImages';

/** Remote images as the Rust renderer writes them: no `src`, URL in `data-md-remote-src`. */
const REMOTE_HTML = [
  '<h1 id="ov-md-h-0" data-md-slug="readme" data-source-line="0">Readme</h1>',
  '<p data-source-line="2"><a href="https://github.com/acme/ci">',
  '<img data-md-remote-src="https://img.shields.io/badge/ci-passing-green.svg" alt=""></a> ',
  '<img data-md-remote-src="https://cdn.example/shot.png" alt="Screenshot" title="Main window"> ',
  '<img data-md-remote-src="http://old.example/logo.png" alt="Logo"></p>',
  '<p data-source-line="4"><img src="omniview-md-rel://docs/local.png" alt="local"></p>',
].join('');

async function renderPane(docId = 960, html = REMOTE_HTML) {
  const i18n = await initI18nWithManifest(undefined, undefined, 'en');
  return render(
    <I18nextProvider i18n={i18n}>
      <MarkdownViewerPane
        docId={docId}
        html={html}
        fontSize={14}
        widthMode="standard"
        tocOpen={false}
        onTocChange={vi.fn()}
        onAdjustFontSize={vi.fn()}
      />
    </I18nextProvider>,
  );
}

function remoteImages(): HTMLImageElement[] {
  return Array.from(
    screen.getByTestId('md-article').querySelectorAll<HTMLImageElement>('img[data-md-remote-src]'),
  );
}

describe('Markdown reader remote images', () => {
  beforeEach(() => {
    resetRemoteImageConsent();
  });

  it('blocks remote images behind placeholders and a privacy banner by default', async () => {
    await renderPane();

    expect(await screen.findByTestId('md-remote-images-banner')).toHaveTextContent(
      '3 remote images were blocked to protect your privacy',
    );
    const placeholders = screen.getAllByTestId('md-remote-image');
    expect(placeholders.map((p) => p.textContent)).toEqual(['img.shields.io', 'Screenshot', 'Logo']);
    expect(placeholders.map((p) => p.dataset.state)).toEqual(['blocked', 'blocked', 'blocked']);
    expect(placeholders[1]).toHaveAttribute('title', 'Remote image not loaded: cdn.example');
    // The badge placeholder stays inside its link.
    expect(placeholders[0].closest('a')).toHaveAttribute('href', 'https://github.com/acme/ci');
    for (const img of remoteImages()) {
      expect(img).not.toHaveAttribute('src');
      expect(img).toHaveAttribute('data-md-remote-state', 'blocked');
    }
    // Local images are untouched.
    expect(screen.getByAltText('local').getAttribute('src')).toContain('omniview-asset');
  });

  it('loads https images after opting in and reports loaded, failed and insecure images', async () => {
    await renderPane();
    fireEvent.click(await screen.findByRole('button', { name: 'Load remote images' }));

    expect(screen.queryByTestId('md-remote-images-banner')).not.toBeInTheDocument();
    const [badge, shot, insecure] = remoteImages();
    expect(badge).toHaveAttribute('src', 'https://img.shields.io/badge/ci-passing-green.svg');
    expect(shot).toHaveAttribute('src', 'https://cdn.example/shot.png');
    expect(insecure).not.toHaveAttribute('src');

    const placeholders = screen.getAllByTestId('md-remote-image');
    expect(placeholders.map((p) => p.dataset.state)).toEqual(['loading', 'loading', 'insecure']);
    expect(placeholders[2]).toHaveAttribute('title', 'Insecure (HTTP) image not loaded: old.example');

    act(() => {
      badge.dispatchEvent(new Event('load'));
      shot.dispatchEvent(new Event('error'));
    });
    expect(badge).toHaveAttribute('data-md-remote-state', 'loaded');
    expect(placeholders[0].dataset.state).toBe('loaded');
    expect(shot).not.toHaveAttribute('src');
    expect(placeholders[1].dataset.state).toBe('failed');
    expect(placeholders[1]).toHaveAttribute('title', 'Remote image failed to load: cdn.example');

    // A loaded remote image opens in the lightbox like a local one.
    fireEvent.click(badge);
    expect(screen.getByTestId('md-image-lightbox')).toBeInTheDocument();
  });

  it('remembers the choice for this opening of the document only', async () => {
    const first = await renderPane(961);
    fireEvent.click(await screen.findByRole('button', { name: 'Load remote images' }));
    first.unmount();

    // The same document (e.g. after switching tabs) keeps loading remote images ...
    const again = await renderPane(961);
    expect(screen.queryByTestId('md-remote-images-banner')).not.toBeInTheDocument();
    expect(remoteImages()[0]).toHaveAttribute('src');
    again.unmount();

    // ... while another document (a new opening gets a new id) asks again.
    await renderPane(962);
    expect(await screen.findByTestId('md-remote-images-banner')).toBeInTheDocument();
    expect(remoteImages()[0]).not.toHaveAttribute('src');
  });

  it('shows no banner for documents without remote images', async () => {
    await renderPane(963, '<p data-source-line="0">Plain text</p>');
    expect(screen.getByTestId('md-article')).toHaveTextContent('Plain text');
    expect(screen.queryByTestId('md-remote-images-banner')).not.toBeInTheDocument();
  });

  it('accepts only https URLs as loadable and shows a host for others', () => {
    expect(isLoadableRemoteImage('https://a.example/x.png')).toBe(true);
    for (const url of ['http://a.example/x.png', 'javascript:alert(1)', 'data:image/png;base64,AA', 'nope']) {
      expect(isLoadableRemoteImage(url)).toBe(false);
    }
    expect(remoteImageHost('https://a.example:8443/x.png')).toBe('a.example:8443');
    expect(remoteImageHost('nope')).toBe('nope');
  });
});

describe('author anchors from raw HTML', () => {
  it('resolves #fragment links to namespaced ids and anchor names', () => {
    const article = document.createElement('article');
    article.innerHTML = [
      '<a name="ov-md-user-install"></a>',
      '<div id="ov-md-user-faq">FAQ</div>',
      '<h2 id="ov-md-h-0" data-md-slug="usage">Usage</h2>',
    ].join('');
    expect(resolveMarkdownAnchor(article, '#install')?.getAttribute('name')).toBe('ov-md-user-install');
    expect(resolveMarkdownAnchor(article, '#faq')?.id).toBe('ov-md-user-faq');
    expect(resolveMarkdownAnchor(article, '#user-content-faq')?.id).toBe('ov-md-user-faq');
    expect(resolveMarkdownAnchor(article, '#usage')?.id).toBe('ov-md-h-0');
    expect(resolveMarkdownAnchor(article, '#missing')).toBeNull();
  });
});
