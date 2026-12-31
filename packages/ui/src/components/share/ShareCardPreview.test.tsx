/** @vitest-environment jsdom */
import type { ArchiveBundle, ArchiveDataSource, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { ShareInviteModal } from '../ShareInviteModal.js';
import { canNativeSharePngFiles, triggerNativeShare } from '../shareHelpers.js';
import { buildOgCardAltText, buildOgCardDownloadFilename, resolveOgCardImagePath } from './ogCardHelpers.js';
import { useShareCardPreview } from './useShareCardPreview.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const dynamicOgSiteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder Family',
    gedcomSourceName: 'SHARE_CARD_TEST',
  },
  brand: {
    dynamicOg: true,
  },
});

const staticSiteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder Family',
    gedcomSourceName: 'SHARE_CARD_TEST',
  },
  brand: {
    dynamicOg: false,
  },
});

const { bundle: privateBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: dynamicOgSiteConfig,
  mode: 'private',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const { bundle: publicBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: dynamicOgSiteConfig,
  mode: 'public',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const PNG_MAGIC_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makePngResponse(): Response {
  return new Response(PNG_MAGIC_BYTES, {
    status: 200,
    headers: { 'content-type': 'image/png' },
  });
}

const cleanups: Array<() => void> = [];

interface PropertySnapshot {
  readonly target: object;
  readonly prop: PropertyKey;
  readonly existed: boolean;
  readonly descriptor: PropertyDescriptor | undefined;
}

function captureSnapshot(target: object, prop: PropertyKey): PropertySnapshot {
  const existed = Object.hasOwn(target, prop);
  return {
    target,
    prop,
    existed,
    descriptor: existed ? Object.getOwnPropertyDescriptor(target, prop) : undefined,
  };
}

function restoreSnapshot(snapshot: PropertySnapshot): void {
  if (snapshot.existed && snapshot.descriptor) {
    Object.defineProperty(snapshot.target, snapshot.prop, snapshot.descriptor);
  } else if (Object.hasOwn(snapshot.target, snapshot.prop)) {
    Reflect.deleteProperty(snapshot.target, snapshot.prop);
  }
}

const SNAPSHOTS: readonly PropertySnapshot[] = [
  captureSnapshot(navigator, 'share'),
  captureSnapshot(navigator, 'canShare'),
  captureSnapshot(globalThis, 'fetch'),
  captureSnapshot(URL, 'createObjectURL'),
  captureSnapshot(URL, 'revokeObjectURL'),
];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
  for (const snap of SNAPSHOTS) {
    restoreSnapshot(snap);
  }
});

function mountShareModal(options: {
  readonly siteConfig: KinloomSiteConfig;
  readonly bundle: ArchiveBundle;
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string;
  readonly pageTitle?: string;
  readonly isLiving?: boolean;
  readonly baseUrl?: string;
  readonly canCreateInvites?: boolean;
  readonly getOrCreatePersonalShareInvite?: ArchiveDataSource['getOrCreatePersonalShareInvite'];
  readonly mintOgPreviewKey?: ArchiveDataSource['mintOgPreviewKey'];
}): void {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });

  act(() => {
    root.render(
      <MemoryRouter initialEntries={[options.targetPath ?? '/']}>
        <ArchiveProvider
          siteConfig={options.siteConfig}
          initialBundle={options.bundle}
          baseUrl={options.baseUrl}
          dataSource={{
            loadArchive: async () => ({ bundle: options.bundle, etag: '"r1"', notModified: false }),
            loadReadings: async () => null,
            ...(options.getOrCreatePersonalShareInvite
              ? { getOrCreatePersonalShareInvite: options.getOrCreatePersonalShareInvite }
              : {}),
            ...(options.mintOgPreviewKey ? { mintOgPreviewKey: options.mintOgPreviewKey } : {}),
          }}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'editor',
          }}
          capabilities={{
            canEdit: true,
            canUploadMedia: true,
            hasRevisionHistory: true,
            hasTalk: true,
            canManageSite: false,
            canCreateInvites: options.canCreateInvites ?? false,
          }}
        >
          <ShareInviteModal
            open={true}
            onClose={() => {}}
            mode={options.mode}
            targetPath={options.targetPath}
            pageTitle={options.pageTitle}
            isLiving={options.isLiving}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
  });
}

function ShareCardPreviewHookProbe({
  open,
  observed,
  ogImagePath = '/og/site.png',
}: {
  readonly open: boolean;
  readonly observed: Array<{ status: string; previewUrl: string | null }>;
  readonly ogImagePath?: string | null | undefined;
}) {
  const state = useShareCardPreview({ open, ogImagePath });
  observed.push({ status: state.status, previewUrl: state.previewUrl });
  return (
    <div data-status={state.status} data-url={state.previewUrl ?? ''}>
      <button type="button" data-testid="hook-probe-mark-error" onClick={state.markError} />
    </div>
  );
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('ogCardHelpers', () => {
  it('maps all 11 static routes and 5 entity routes (plus ?item= lightbox links) when dynamicOg is true', () => {
    expect(resolveOgCardImagePath({ mode: 'archive', dynamicOg: true })).toBe('/og/site.png');
    expect(resolveOgCardImagePath({ mode: 'page', targetPath: '/', dynamicOg: true })).toBe('/og/site.png');

    const staticSections = [
      'tree',
      'map',
      'kinship',
      'time',
      'evidence',
      'places',
      'stories',
      'recipes',
      'books',
      'podcast',
    ];
    for (const section of staticSections) {
      expect(resolveOgCardImagePath({ mode: 'page', targetPath: `/${section}`, dynamicOg: true })).toBe(
        `/og/${section}.png`
      );
    }

    expect(
      resolveOgCardImagePath({ mode: 'page', targetPath: '/person/arthur-alder', dynamicOg: true })
    ).toBe('/og/person/arthur-alder.png');
    expect(resolveOgCardImagePath({ mode: 'page', targetPath: '/place/harbor-ohio/', dynamicOg: true })).toBe(
      '/og/place/harbor-ohio.png'
    );
    expect(
      resolveOgCardImagePath({ mode: 'page', targetPath: '/stories/harbor-crossing', dynamicOg: true })
    ).toBe('/og/story/harbor-crossing.png');
    expect(
      resolveOgCardImagePath({ mode: 'page', targetPath: '/story/harbor-crossing', dynamicOg: true })
    ).toBe('/og/story/harbor-crossing.png');
    expect(
      resolveOgCardImagePath({ mode: 'page', targetPath: '/recipes/cardamom-rolls/', dynamicOg: true })
    ).toBe('/og/recipe/cardamom-rolls.png');
    expect(
      resolveOgCardImagePath({ mode: 'page', targetPath: '/media/m-letter-1892', dynamicOg: true })
    ).toBe('/og/media/m-letter-1892.png');
    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/person/arthur-alder?item=m-letter-1892&callout=sig-top',
        dynamicOg: true,
      })
    ).toBe('/og/media/m-letter-1892.png?callout=sig-top');
    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/person/sidney-jones?item=m-letter-1892&callout=sig-top',
        dynamicOg: true,
        isLiving: true,
      })
    ).toBe('/og/site.png');
  });

  it('forwards allowlisted query parameters, respects baseUrl, and strips non-allowlisted params', () => {
    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/tree?branch=alder&focus=arthur-alder&og=secret&utm=1',
        dynamicOg: true,
      })
    ).toBe('/og/tree.png?branch=alder&focus=arthur-alder');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/map?era=1900s&person=arthur-alder&place=portland&year=1912&extra=ignore',
        dynamicOg: true,
      })
    ).toBe('/og/map.png?era=1900s&person=arthur-alder&place=portland&year=1912');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/kinship?from=arthur-alder&to=clara-alder',
        dynamicOg: true,
      })
    ).toBe('/og/kinship.png?from=arthur-alder&to=clara-alder');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/time?era=1920s&year=1924',
        dynamicOg: true,
      })
    ).toBe('/og/time.png?era=1920s&year=1924');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/evidence?read=src-ledger&page=3&tab=sources',
        dynamicOg: true,
      })
    ).toBe('/og/evidence.png?read=src-ledger&page=3&tab=sources');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/books?format=epub&volume=2',
        dynamicOg: true,
      })
    ).toBe('/og/books.png?format=epub&volume=2');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/media/m-letter-1892?callout=sig-top&og=dropme',
        baseUrl: '/kinloom/',
        dynamicOg: true,
      })
    ).toBe('/kinloom/og/media/m-letter-1892.png?callout=sig-top');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/kinloom/demo/person/arthur-alder',
        baseUrl: '/kinloom/demo/',
        dynamicOg: true,
      })
    ).toBe('/kinloom/demo/og/person/arthur-alder.png');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/kinloom/demo/',
        baseUrl: '/kinloom/demo/',
        dynamicOg: true,
      })
    ).toBe('/kinloom/demo/og/site.png');
  });

  it('returns null when dynamicOg is false or when the route is unsupported or malformed', () => {
    expect(
      resolveOgCardImagePath({ mode: 'page', targetPath: '/person/arthur-alder', dynamicOg: false })
    ).toBeNull();
    expect(resolveOgCardImagePath({ mode: 'archive', dynamicOg: undefined })).toBeNull();
    expect(resolveOgCardImagePath({ mode: 'page', targetPath: '/admin', dynamicOg: true })).toBeNull();
    expect(resolveOgCardImagePath({ mode: 'page', targetPath: '/person/a/b', dynamicOg: true })).toBeNull();
    expect(resolveOgCardImagePath({ mode: 'page', targetPath: '//person/a', dynamicOg: true })).toBeNull();
    expect(resolveOgCardImagePath({ mode: 'page', targetPath: '/person/..', dynamicOg: true })).toBeNull();
    expect(resolveOgCardImagePath({ mode: 'page', targetPath: '/person/a\\b', dynamicOg: true })).toBeNull();
  });

  it('builds privacy-safe filenames and alt text, redacting living person names', () => {
    expect(
      buildOgCardDownloadFilename({
        mode: 'page',
        pageTitle: 'Arthur Alder',
        archiveTitle: 'Alder Family Archive',
        isLiving: false,
      })
    ).toBe('arthur-alder-card.png');

    expect(
      buildOgCardDownloadFilename({
        mode: 'page',
        pageTitle: 'Sidney Jones',
        archiveTitle: 'Alder Family Archive',
        isLiving: true,
      })
    ).toBe('alder-family-archive-card.png');

    expect(
      buildOgCardAltText({
        mode: 'page',
        pageTitle: 'Arthur Alder',
        archiveTitle: 'Alder Family Archive',
        isLiving: false,
      })
    ).toBe('Archival link preview card for Arthur Alder');

    expect(
      buildOgCardAltText({
        mode: 'page',
        pageTitle: 'Sidney Jones',
        archiveTitle: 'Alder Family Archive',
        isLiving: true,
      })
    ).toBe('Archive link preview card for Alder Family Archive (living family details hidden)');
  });
});

describe('ShareInviteModal inline card preview and PNG export', () => {
  it('shows loading placeholder then live 1200x630 card on desktop, fetches with same-origin session, and saves PNG with status feedback', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });

    let resolveFetch: ((res: Response) => void) | undefined;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: fetchMock });

    const createObjectUrlMock = vi.fn(() => 'blob:https://archive.example.com/card-1');
    const revokeObjectUrlMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrlMock });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrlMock });

    const clickedDownloads: string[] = [];
    const origClick = HTMLAnchorElement.prototype.click;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedDownloads.push(this.download);
      void origClick;
    });

    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: privateBundle,
      mode: 'page',
      targetPath: '/person/arthur-alder',
      pageTitle: 'Arthur Alder',
      isLiving: false,
      mintOgPreviewKey: async () => ({ key: 'og_test_preview_key', query_param: 'og', ttl_seconds: 604800 }),
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/og/person/arthur-alder.png',
      expect.objectContaining({ credentials: 'same-origin' })
    );
    const loadingEl = document.body.querySelector('[data-testid="share-card-loading"]');
    expect(loadingEl).not.toBeNull();
    expect(loadingEl?.getAttribute('role')).toBeNull();
    expect(document.body.querySelector('[data-testid="share-save-card-btn"]')).toBeNull();

    resolveFetch?.(makePngResponse());
    await flushMicrotasks();

    const img = document.body.querySelector<HTMLImageElement>('[data-testid="share-card-image"]');
    expect(img).not.toBeNull();
    expect(img?.src).toBe('blob:https://archive.example.com/card-1');
    expect(img?.alt).toBe('Archival link preview card for Arthur Alder');
    expect(img?.width).toBe(1200);
    expect(img?.height).toBe(630);
    expect(document.body.querySelector('[data-testid="share-card-caption"]')?.textContent).toContain(
      'Shown when this link is shared in messages.'
    );

    const saveBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="share-save-card-btn"]');
    expect(saveBtn).not.toBeNull();
    act(() => {
      saveBtn?.click();
    });

    expect(clickedDownloads).toEqual(['arthur-alder-card.png']);
    expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlMock).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe('Card image saved.');
  });

  it('shows living-person privacy caption and redacted filename without leaking living names', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: vi.fn(async () => makePngResponse()),
    });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:https://archive.example.com/living-card'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    const clickedDownloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedDownloads.push(this.download);
    });

    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: privateBundle,
      mode: 'page',
      targetPath: '/person/sidney-jones',
      pageTitle: 'Sidney Jones',
      isLiving: true,
    });

    await flushMicrotasks();

    const img = document.body.querySelector<HTMLImageElement>('[data-testid="share-card-image"]');
    expect(img?.alt).not.toContain('Sidney Jones');
    expect(document.body.querySelector('[data-testid="share-card-caption"]')?.textContent).toContain(
      'Living family details and portraits stay hidden in link previews.'
    );

    const saveBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="share-save-card-btn"]');
    act(() => {
      saveBtn?.click();
    });
    expect(clickedDownloads).toEqual(['alder-family-archive-card.png']);
  });

  it('renders inline card preview and Share Image action when native PNG file sharing is supported', async () => {
    const shareMock = vi.fn().mockResolvedValue(undefined);
    const canShareMock = vi.fn((data?: ShareData) => Boolean(data?.files?.length || data?.url));
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: canShareMock });
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: vi.fn(async () => makePngResponse()),
    });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:https://archive.example.com/mobile-card'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    expect(canNativeSharePngFiles()).toBe(true);

    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: publicBundle,
      mode: 'page',
      targetPath: '/stories/harbor-crossing',
      pageTitle: 'Harbor Crossing',
    });

    await flushMicrotasks();

    expect(document.body.querySelector('[data-testid="share-card-image"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="share-save-card-btn"]')).not.toBeNull();
    const shareImgBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="share-card-image-btn"]'
    );
    expect(shareImgBtn).not.toBeNull();

    await act(async () => {
      shareImgBtn?.click();
      await Promise.resolve();
    });

    expect(shareMock).toHaveBeenCalledTimes(1);
    const sharedArg = shareMock.mock.calls[0]?.[0] as ShareData | undefined;
    expect(sharedArg?.files).toHaveLength(1);
    expect(sharedArg?.files?.[0]?.name).toBe('harbor-crossing-card.png');
    expect(sharedArg?.files?.[0]?.type).toBe('image/png');
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe('Card image shared.');
  });

  it('supports files in triggerNativeShare and handles non-image or disabled dynamicOg gracefully', async () => {
    const file = new File([PNG_MAGIC_BYTES], 'test-card.png', { type: 'image/png' });
    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: vi.fn(() => true) });
    expect(await triggerNativeShare({ title: 'Test Card', files: [file] })).toBe('shared');

    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    const fetchMock = vi.fn(
      async () =>
        new Response('<html>not an image</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })
    );
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: fetchMock });

    mountShareModal({
      siteConfig: staticSiteConfig,
      bundle: publicBundle,
      mode: 'page',
      targetPath: '/person/arthur-alder',
      pageTitle: 'Arthur Alder',
    });
    await flushMicrotasks();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.body.querySelector('[data-testid="share-card-preview"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="share-save-card-btn"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="share-copy-link-btn"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="qr-code-disclosure"]')).not.toBeNull();
  });

  it('gracefully collapses preview and image actions when /og/*.png returns non-image HTML or errors', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: vi.fn(
        async () =>
          new Response('<!doctype html><p>SPA fallback</p>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          })
      ),
    });

    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: publicBundle,
      mode: 'page',
      targetPath: '/tree?branch=alder',
      pageTitle: 'Family Tree',
    });

    await flushMicrotasks();

    expect(document.body.querySelector('[data-testid="share-card-preview"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="share-save-card-btn"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="share-copy-link-btn"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="qr-code-disclosure"]')).not.toBeNull();
  });

  it('handles fetch rejection, empty blob, img onError, native share fallback, and segment edge cases', async () => {
    expect(
      resolveOgCardImagePath({ mode: 'page', targetPath: '/person/bad%2fseg', dynamicOg: true })
    ).toBeNull();
    expect(
      resolveOgCardImagePath({ mode: 'page', targetPath: '/person/bad%00seg', dynamicOg: true })
    ).toBeNull();
    expect(resolveOgCardImagePath({ mode: 'page', targetPath: '/tree?branch=a%07b', dynamicOg: true })).toBe(
      '/og/tree.png'
    );
    expect(buildOgCardDownloadFilename({ mode: 'archive', archiveTitle: 'Alder Family Archive' })).toBe(
      'alder-family-archive-card.png'
    );
    expect(buildOgCardAltText({ mode: 'archive', archiveTitle: 'Alder Family Archive' })).toBe(
      'Archival link preview card for Alder Family Archive'
    );

    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn().mockRejectedValue(new Error('not supported')),
    });
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: vi.fn(() => {
        throw new Error('bad probe');
      }),
    });
    expect(canNativeSharePngFiles()).toBe(false);

    // 1. Fetch rejection collapses preview cleanly
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: vi.fn().mockRejectedValue(new Error('offline')),
    });
    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: publicBundle,
      mode: 'archive',
    });
    await flushMicrotasks();
    expect(document.body.querySelector('[data-testid="share-card-preview"]')).toBeNull();

    // 2. img onError collapses preview cleanly
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: vi.fn(async () => makePngResponse()),
    });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:https://archive.example.com/corrupt'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: publicBundle,
      mode: 'archive',
    });
    await flushMicrotasks();
    const img = document.body.querySelector<HTMLImageElement>('[data-testid="share-card-image"]');
    expect(img).not.toBeNull();
    act(() => {
      img?.dispatchEvent(new Event('error'));
    });
    expect(document.body.querySelector('[data-testid="share-card-preview"]')).toBeNull();

    // 3. Share Image falls back to download when navigator.share rejects with non-AbortError
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn().mockRejectedValue(new Error('NotAllowedError')),
    });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: vi.fn(() => true) });
    const clickedDownloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedDownloads.push(this.download);
    });
    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: publicBundle,
      mode: 'archive',
    });
    await flushMicrotasks();
    const shareImgBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="share-card-image-btn"]'
    );
    await act(async () => {
      shareImgBtn?.click();
      await Promise.resolve();
    });
    expect(clickedDownloads).toEqual(['alder-family-archive-card.png']);
    expect(document.body.querySelector('[role="status"]')?.textContent).toContain('Card image saved');
  });

  it('previews /og/site.png for living ?item= routes and private plain links without an ?og= preview key', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    const fetchMock = vi.fn(async () => makePngResponse());
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: fetchMock });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:https://archive.example.com/site-card'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    // Living person with ?item= media param redacts to /og/site.png
    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: privateBundle,
      mode: 'page',
      targetPath: '/person/sidney-jones?item=m-letter-1892',
      pageTitle: 'Sidney Jones',
      isLiving: true,
    });
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenLastCalledWith('/og/site.png', expect.anything());

    // Private non-previewable route (/media/:id) without invite link previews /og/site.png
    // and explains that private links to this page keep chat previews generic
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    fetchMock.mockClear();
    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: privateBundle,
      mode: 'page',
      targetPath: '/media/m-letter-1892',
      pageTitle: 'Harbor Letter (1892)',
      mintOgPreviewKey: async () => ({ key: 'unused', query_param: 'og', ttl_seconds: 604800 }),
    });
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenLastCalledWith('/og/site.png', expect.anything());
    expect(document.body.querySelector('[data-testid="share-card-caption"]')?.textContent).toBe(
      'This private link shows the generic archive preview in chat apps so page details stay private.'
    );

    // Private archive invite link keeps crawler previews generic and explains direct image attachment
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    fetchMock.mockClear();
    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: privateBundle,
      mode: 'page',
      targetPath: '/person/arthur-alder',
      pageTitle: 'Arthur Alder',
      canCreateInvites: true,
      getOrCreatePersonalShareInvite: async () => ({
        invite: {
          token: 'inv_tok123',
          label: 'Shared by Editor',
          created_by: 'editor@example.com',
          created_at: '2026-12-25T00:00:00Z',
          expires_at: '2027-01-25T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: 'https://archive.example.com/invite/inv_tok123',
        share_url: 'https://archive.example.com/invite/inv_tok123?next=%2Fperson%2Farthur-alder',
        reused: false,
      }),
    });
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenLastCalledWith('/og/person/arthur-alder.png', expect.anything());
    expect(document.body.querySelector('[data-testid="share-card-caption"]')?.textContent).toBe(
      'Shown when this active invite link is shared in messages. Living family pages still keep previews generic.'
    );
  });

  it('guards async handleShareCardImage completion when modal unmounts while native share is pending', async () => {
    let rejectShare: ((err: Error) => void) | undefined;
    const shareMock = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectShare = reject;
        })
    );
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: vi.fn(() => true) });
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: vi.fn(async () => makePngResponse()),
    });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:https://archive.example.com/unmount-guard'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    const clickedDownloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedDownloads.push(this.download);
    });

    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: publicBundle,
      mode: 'archive',
    });
    await flushMicrotasks();

    const shareImgBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="share-card-image-btn"]'
    );
    expect(shareImgBtn).not.toBeNull();
    act(() => {
      shareImgBtn?.click();
    });

    // Unmount modal while navigator.share is still pending
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }

    rejectShare?.(new Error('NotAllowedError'));
    await flushMicrotasks();

    expect(clickedDownloads).toEqual([]);
  });

  it('rejects non-PNG image responses (e.g. image/svg+xml, image/webp) and clears stale record when open toggles without unmount', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: vi.fn(
        async () =>
          new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
            status: 200,
            headers: { 'content-type': 'image/svg+xml' },
          })
      ),
    });

    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: publicBundle,
      mode: 'page',
      targetPath: '/tree',
      pageTitle: 'Family Tree',
    });
    await flushMicrotasks();
    expect(document.body.querySelector('[data-testid="share-card-preview"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="share-save-card-btn"]')).toBeNull();

    // Toggling open false -> true without unmounting must not return a revoked blob URL
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    let urlCounter = 0;
    let resolveSecondFetch: ((res: Response) => void) | undefined;
    const toggleFetchMock = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(makePngResponse())
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveSecondFetch = resolve;
          })
      );
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: toggleFetchMock });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => {
        urlCounter += 1;
        return `blob:https://archive.example.com/toggle-${urlCounter}`;
      }),
    });
    const revokeMock = vi.fn();
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeMock });

    const observed: Array<{ status: string; previewUrl: string | null }> = [];

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    act(() => {
      root.render(<ShareCardPreviewHookProbe open={true} observed={observed} />);
    });
    await flushMicrotasks();
    expect(container.firstElementChild?.getAttribute('data-status')).toBe('ready');
    expect(container.firstElementChild?.getAttribute('data-url')).toBe(
      'blob:https://archive.example.com/toggle-1'
    );

    vi.useFakeTimers();
    try {
      act(() => {
        root.render(<ShareCardPreviewHookProbe open={false} observed={observed} />);
      });
      expect(revokeMock).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(revokeMock).toHaveBeenCalledWith('blob:https://archive.example.com/toggle-1');
    } finally {
      vi.useRealTimers();
    }

    observed.length = 0;
    act(() => {
      root.render(<ShareCardPreviewHookProbe open={true} observed={observed} />);
    });
    // Must transition to loading (never returning the revoked toggle-1 URL)
    expect(observed.every((entry) => entry.previewUrl !== 'blob:https://archive.example.com/toggle-1')).toBe(
      true
    );
    expect(container.firstElementChild?.getAttribute('data-status')).toBe('loading');

    resolveSecondFetch?.(makePngResponse());
    await flushMicrotasks();
    expect(container.firstElementChild?.getAttribute('data-status')).toBe('ready');
    expect(container.firstElementChild?.getAttribute('data-url')).toBe(
      'blob:https://archive.example.com/toggle-2'
    );
  });

  it('previews and updates audio episode cards on timestamp toggle and shows episode hint on public archives', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    const fetchMock = vi.fn(async () => makePngResponse());
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: fetchMock });
    let urlIdx = 0;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => `blob:https://archive.example.com/audio-${++urlIdx}`),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: publicBundle,
      mode: 'page',
      targetPath: '/person/clara-alder?audio=clara-alder-biography&t=134',
      pageTitle: 'Life of Clara Alder',
      isLiving: false,
    });
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenLastCalledWith(
      '/og/podcast.png?audio=clara-alder-biography&t=134',
      expect.anything()
    );
    expect(document.body.textContent).toContain('Includes episode preview card');

    const toggle = document.body.querySelector<HTMLInputElement>(
      '[data-testid="share-audio-timestamp-toggle"]'
    );
    expect(toggle?.checked).toBe(true);
    act(() => {
      toggle?.click();
    });
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenLastCalledWith(
      '/og/podcast.png?audio=clara-alder-biography',
      expect.anything()
    );

    // Prerendered static build falls back to parent person card and hides the episode preview card hint
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    fetchMock.mockClear();
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'kinloom-prerendered-og');
    meta.setAttribute('content', 'static');
    document.head.append(meta);
    try {
      mountShareModal({
        siteConfig: staticSiteConfig,
        bundle: publicBundle,
        mode: 'page',
        targetPath: '/person/clara-alder?audio=clara-alder-biography&t=134',
        pageTitle: 'Life of Clara Alder',
        isLiving: false,
      });
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenLastCalledWith('/og/person/clara-alder.png', expect.anything());
      expect(document.body.textContent).not.toContain('Includes episode preview card');
    } finally {
      meta.remove();
    }
  });

  it('previews Source Reader /evidence/:sourceId cards in dynamic mode and via prerendered static meta signal', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    const fetchMock = vi.fn(async () => makePngResponse());
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: fetchMock });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:https://archive.example.com/evidence-card'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    // 1. Dynamic server mode resolves /evidence/:sourceId?page=2 -> /og/evidence.png?read=...&page=2
    mountShareModal({
      siteConfig: dynamicOgSiteConfig,
      bundle: publicBundle,
      mode: 'page',
      targetPath: '/evidence/src_census_1850?page=2',
      pageTitle: '1850 Census Record',
      isLiving: false,
    });
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/og/evidence.png?read=src_census_1850&page=2',
      expect.anything()
    );
    expect(document.body.querySelector('[data-testid="share-save-card-btn"]')).not.toBeNull();

    // 2. Default static build (dynamicOg: false) WITH prerendered static OG head meta tag
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    fetchMock.mockClear();
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'kinloom-prerendered-og');
    meta.setAttribute('content', 'static');
    document.head.append(meta);
    try {
      mountShareModal({
        siteConfig: staticSiteConfig,
        bundle: publicBundle,
        mode: 'page',
        targetPath: '/evidence/src_census_1850?page=2',
        pageTitle: '1850 Census Record',
        isLiving: false,
      });
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenLastCalledWith('/og/evidence-src_census_1850.png', expect.anything());
      expect(document.body.querySelector('[data-testid="share-card-image"]')).not.toBeNull();
      expect(document.body.querySelector('[data-testid="share-save-card-btn"]')).not.toBeNull();
    } finally {
      meta.remove();
    }

    // 3. Non-prerendered static build (dynamicOg: false, no meta tag) keeps preview hidden with 0 fetches
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    fetchMock.mockClear();
    mountShareModal({
      siteConfig: staticSiteConfig,
      bundle: publicBundle,
      mode: 'page',
      targetPath: '/evidence/src_census_1850?page=2',
      pageTitle: '1850 Census Record',
      isLiving: false,
    });
    await flushMicrotasks();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.body.querySelector('[data-testid="share-card-preview"]')).toBeNull();
  });

  it('cancels discarded response bodies on non-PNG responses, handles empty blobs, and exposes markError safely', async () => {
    const cancelSpy = vi.fn(async () => {
      throw new Error('stream already closed');
    });
    const nonPngRes = {
      ok: false,
      status: 500,
      headers: new Headers({ 'content-type': 'text/html' }),
      body: { cancel: cancelSpy },
    } as unknown as Response;
    const emptyPngRes = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      blob: async () => new Blob([], { type: 'image/png' }),
    } as unknown as Response;
    const fetchMock = vi.fn().mockResolvedValueOnce(nonPngRes).mockResolvedValueOnce(emptyPngRes);
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: fetchMock });

    const observed: Array<{ status: string; previewUrl: string | null }> = [];

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    // markError when ogImagePath is null is a no-op
    act(() => {
      root.render(<ShareCardPreviewHookProbe open={true} ogImagePath={null} observed={observed} />);
    });
    expect(container.firstElementChild?.getAttribute('data-status')).toBe('idle');
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="hook-probe-mark-error"]')?.click();
    });
    expect(container.firstElementChild?.getAttribute('data-status')).toBe('idle');

    // Non-PNG response cancels response body stream (and swallows cancel rejections)
    act(() => {
      root.render(<ShareCardPreviewHookProbe open={true} ogImagePath="/og/error.png" observed={observed} />);
    });
    await flushMicrotasks();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(container.firstElementChild?.getAttribute('data-status')).toBe('error');

    // Empty 0-byte PNG blob transitions to error
    act(() => {
      root.render(<ShareCardPreviewHookProbe open={true} ogImagePath="/og/empty.png" observed={observed} />);
    });
    await flushMicrotasks();
    expect(container.firstElementChild?.getAttribute('data-status')).toBe('error');

    // Unmounting while res.blob() is in flight does not create an object URL or update state
    let resolveBlob: ((blob: Blob) => void) | undefined;
    const slowBlobRes = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      blob: () =>
        new Promise<Blob>((resolve) => {
          resolveBlob = resolve;
        }),
    } as unknown as Response;
    fetchMock.mockResolvedValueOnce(slowBlobRes);
    const createUrlSpy = vi.fn(() => 'blob:https://archive.example.com/never-used');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrlSpy });

    act(() => {
      root.render(
        <ShareCardPreviewHookProbe open={true} ogImagePath="/og/slow-blob.png" observed={observed} />
      );
    });
    await flushMicrotasks();
    act(() => {
      root.render(
        <ShareCardPreviewHookProbe open={false} ogImagePath="/og/slow-blob.png" observed={observed} />
      );
    });
    resolveBlob?.(new Blob(['png'], { type: 'image/png' }));
    await flushMicrotasks();
    expect(createUrlSpy).not.toHaveBeenCalled();

    // Non-ok response when already unmounted skips setRecord and still cancels stream
    let resolveLateErr: ((res: Response) => void) | undefined;
    const lateCancelSpy = vi.fn(async () => {});
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveLateErr = resolve;
        })
    );
    act(() => {
      root.render(
        <ShareCardPreviewHookProbe open={true} ogImagePath="/og/late-err.png" observed={observed} />
      );
    });
    act(() => {
      root.render(
        <ShareCardPreviewHookProbe open={false} ogImagePath="/og/late-err.png" observed={observed} />
      );
    });
    resolveLateErr?.({
      ok: false,
      status: 404,
      headers: new Headers(),
      body: { cancel: lateCancelSpy },
    } as unknown as Response);
    await flushMicrotasks();
    expect(lateCancelSpy).toHaveBeenCalledTimes(1);
  });
});
