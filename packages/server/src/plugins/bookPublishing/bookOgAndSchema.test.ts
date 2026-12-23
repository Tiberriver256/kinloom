import { type BookPublishedManifest, type MediaStore, parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { parseOgHtmlRoute, resolveRouteHeadTagsBlock } from '../../http/ogHeadRewrite.js';
import {
  OG_PREVIEW_QUERY_PARAM,
  resolveOgPreviewTargetForPath,
  signOgPreviewKey,
  verifyOgPreviewKey,
} from '../../http/ogPreviewKey.js';
import type { KinloomServerPorts, OgImageRasterizer } from '../../http/pluginLifecycle.js';
import { handleDynamicOgRequest } from '../../http/routes/ogRoutes.js';
import { createBookPublishingServerPlugin } from './serverPlugin.js';
import { InMemoryBookPublishingStateStore } from './stateStore.js';

const TINY_VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

function makeSiteConfig() {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      canonicalUrl: 'https://archive.example.com',
      description: 'Five generations of the Alder family.',
    },
    brand: {
      dynamicOg: true,
    },
  });
}

function makeManifest(overrides: Partial<BookPublishedManifest> = {}): BookPublishedManifest {
  return {
    contentHash: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    engineVersion: 'typst-0.15.1',
    irSchemaVersion: '1.0.0',
    edition: 'public',
    publishedAt: '2026-12-10T12:00:00Z',
    publishedBy: 'github-actions',
    backendKind: 'github-actions',
    totalPeople: 42,
    totalVolumes: 2,
    epubTotalVolumes: 2,
    artifacts: [
      {
        artifactId: 'portrait-v1-interior',
        format: 'portrait-pdf',
        kind: 'interior',
        volumeNumber: 1,
        totalVolumes: 2,
        volumeTitle: 'Volume I: Early Generations',
        filename: 'alder-portrait-v1.pdf',
        contentType: 'application/pdf',
        byteLength: 8_000_000,
        pageCount: 120,
        coverPreviewUrl: '/books/cover-v1.png',
        sha256: 'sha256:1111',
        r2Key: 'books/portrait-v1.pdf',
      },
      {
        artifactId: 'portrait-v2-interior',
        format: 'portrait-pdf',
        kind: 'interior',
        volumeNumber: 2,
        totalVolumes: 2,
        volumeTitle: 'Volume II: Pacific Northwest',
        filename: 'alder-portrait-v2.pdf',
        contentType: 'application/pdf',
        byteLength: 7_200_000,
        pageCount: 115,
        coverPreviewUrl: '/books/cover-v2.png',
        sha256: 'sha256:2222',
        r2Key: 'books/portrait-v2.pdf',
      },
      {
        artifactId: 'epub-v1',
        format: 'epub',
        kind: 'epub',
        volumeNumber: 1,
        totalVolumes: 2,
        volumeTitle: 'E-Book Volume 1',
        filename: 'alder-v1.epub',
        contentType: 'application/epub+zip',
        byteLength: 4_000_000,
        sha256: 'sha256:3333',
        r2Key: 'books/epub-v1.epub',
      },
      {
        artifactId: 'epub-v2',
        format: 'epub',
        kind: 'epub',
        volumeNumber: 2,
        totalVolumes: 2,
        volumeTitle: 'E-Book Volume 2',
        filename: 'alder-v2.epub',
        contentType: 'application/epub+zip',
        byteLength: 3_800_000,
        sha256: 'sha256:4444',
        r2Key: 'books/epub-v2.epub',
      },
    ],
    ...overrides,
  };
}

function makeStubPorts(
  stateStore: InMemoryBookPublishingStateStore,
  mediaStore?: MediaStore
): KinloomServerPorts {
  const repository = {
    getEntity: async () => null,
    getEntityBySlug: async () => null,
    getLivingPersonIds: async () => new Set<string>(),
    getHeadRevisionId: async () => 5,
  };
  const pluginDb = {
    query: async <T>(
      sql: string,
      _params?: readonly unknown[],
      mapper?: (row: Record<string, unknown>) => T
    ) => {
      if (sql.includes('plugin_book_publishing_state')) {
        const st = await stateStore.getState();
        if (!st) {
          return [];
        }
        const rawRow: Record<string, unknown> = {
          singleton_key: 'default',
          published_content_hash: st.publishedContentHash,
          published_engine_version: st.publishedEngineVersion,
          synced_plugin_version: st.syncedPluginVersion,
          last_build_status: st.lastBuildStatus,
          last_build_at: st.lastBuildAt,
          manifest_json: st.manifest ? JSON.stringify(st.manifest) : null,
          cached_content_hashes_json: JSON.stringify(st.cachedContentHashes),
          updated_at: st.updatedAt,
        };
        return [mapper ? mapper(rawRow) : rawRow];
      }
      return [];
    },
    execute: async () => ({ changes: 0 }),
  };

  return {
    repository,
    mediaStore,
    clock: { nowIso: () => '2026-12-23T12:00:00Z', currentYear: () => 2026 },
    pluginDatabaseFactory: {
      forPlugin: () => pluginDb,
    },
  } as unknown as KinloomServerPorts;
}

describe('Book Publishing OG metadata, schema.org/Book JSON-LD, and privacy gating', () => {
  it('parses sanitized format and volume query params for /books and drops invalid values', () => {
    expect(parseOgHtmlRoute('/books', new URLSearchParams('format=epub'))).toEqual({
      kind: 'books',
      format: 'epub',
    });
    expect(parseOgHtmlRoute('/books', new URLSearchParams('format=portrait-pdf&volume=2'))).toEqual({
      kind: 'books',
      format: 'portrait-pdf',
      volume: 2,
    });
    expect(parseOgHtmlRoute('/books', new URLSearchParams('format=exe&volume=-3'))).toEqual({
      kind: 'books',
    });
  });

  it('emits edition-specific og:title, og:description, og:type="book", and schema.org/Book JSON-LD on public /books routes', async () => {
    const siteConfig = makeSiteConfig();
    const stateStore = new InMemoryBookPublishingStateStore();
    await stateStore.saveState({
      manifest: makeManifest(),
      updatedAt: '2026-12-10T12:00:00Z',
    });
    const ports = makeStubPorts(stateStore);
    const plugin = createBookPublishingServerPlugin({ enabled: true });

    const headBase = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/books'),
      mode: 'public',
      principal: { kind: 'anonymous' },
      siteConfig,
      entityStore: ports.repository,
      plugins: [plugin],
      ports,
    });
    expect(headBase).toContain('<meta property="og:type" content="book" />');
    expect(headBase).toContain('2 volumes, 42 ancestors, 235 pages');
    expect(headBase).toContain('"@type":"Book"');
    expect(headBase).toContain('"workExample"');
    expect(headBase).toContain('"datePublished":"2026-12-10T12:00:00Z"');

    const headEdition = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/books?format=portrait-pdf&volume=2'),
      mode: 'public',
      principal: { kind: 'anonymous' },
      siteConfig,
      entityStore: ports.repository,
      plugins: [plugin],
      ports,
    });
    expect(headEdition).toContain('Volume 2 — Portrait Print PDF — Family Book | Alder Family Archive');
    expect(headEdition).toContain('<meta property="og:type" content="book" />');
    expect(headEdition).toContain(
      '<meta property="og:image" content="https://archive.example.com/og/books.png?format=portrait-pdf&amp;volume=2" />'
    );
    expect(headEdition).toContain(
      '<link rel="canonical" href="https://archive.example.com/books?format=portrait-pdf&amp;volume=2" />'
    );

    // Out-of-bounds volume is stripped from canonical URL and OG image URL
    const headOob = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/books?format=epub&volume=99'),
      mode: 'public',
      principal: { kind: 'anonymous' },
      siteConfig,
      entityStore: ports.repository,
      plugins: [plugin],
      ports,
    });
    expect(headOob).toContain(
      '<link rel="canonical" href="https://archive.example.com/books?format=epub" />'
    );
    expect(headOob).toContain(
      '<meta property="og:image" content="https://archive.example.com/og/books.png?format=epub" />'
    );
  });

  it('renders live /og/books.png with cover vignette and manifest counts, and falls back cleanly when cover art is absent', async () => {
    const siteConfig = makeSiteConfig();
    const stateStore = new InMemoryBookPublishingStateStore();
    await stateStore.saveState({
      manifest: makeManifest(),
      updatedAt: '2026-12-10T12:00:00Z',
    });
    const mediaStore: MediaStore = {
      get: async (key: string) =>
        key === 'books/cover-v2.png'
          ? {
              key,
              contentType: 'image/png',
              sizeBytes: TINY_VALID_PNG_BYTES.byteLength,
              body: new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new Uint8Array(TINY_VALID_PNG_BYTES));
                  controller.close();
                },
              }),
            }
          : null,
      head: async () => ({ exists: false }),
      put: async () => undefined,
      delete: async () => undefined,
    };
    const ports = makeStubPorts(stateStore, mediaStore);
    const plugin = createBookPublishingServerPlugin({ enabled: true });

    const capturedSvgs: string[] = [];
    const rasterizer: OgImageRasterizer = {
      rasterizeSvgToPng: async (svg) => {
        capturedSvgs.push(svg);
        return new Uint8Array(TINY_VALID_PNG_BYTES);
      },
    };

    const resWithCover = await handleDynamicOgRequest({
      pathname: '/og/books.png',
      searchParams: new URLSearchParams('format=portrait-pdf&volume=2'),
      origin: 'https://archive.example.com',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      mediaStore,
      ogImageRasterizer: rasterizer,
      plugins: [plugin],
      ports,
    });
    expect(resWithCover?.status).toBe(200);
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain('data:image/png;base64,');
    expect(capturedSvgs[0]).toContain('2 VOLUMES · 42 ANCESTORS · 115 PAGES');
    expect(capturedSvgs[0]).toContain('Family Book · Volume 2');

    // Missing cover art degrades cleanly to typographic card without image data URI
    const resWithoutCover = await handleDynamicOgRequest({
      pathname: '/og/books.png',
      searchParams: new URLSearchParams('format=portrait-pdf&volume=1'),
      origin: 'https://archive.example.com',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      mediaStore,
      ogImageRasterizer: rasterizer,
      plugins: [plugin],
      ports,
    });
    expect(resWithoutCover?.status).toBe(200);
    expect(capturedSvgs).toHaveLength(2);
    expect(capturedSvgs[1]).not.toContain('data:image/');
    expect(capturedSvgs[1]).toContain('2 VOLUMES · 42 ANCESTORS · 120 PAGES');
  });

  it('enforces privacy gating for private archives and edition:private manifests while supporting signed ?og= edition previews', async () => {
    const siteConfig = makeSiteConfig();
    const stateStore = new InMemoryBookPublishingStateStore();
    await stateStore.saveState({
      manifest: makeManifest({ edition: 'private', totalPeople: 123, totalVolumes: 5 }),
      updatedAt: '2026-12-10T12:00:00Z',
    });
    const ports = makeStubPorts(stateStore);
    const plugin = createBookPublishingServerPlugin({ enabled: true });

    // Even in public mode, edition:'private' manifest never leaks counts or cover art
    const publicHeadWithPrivateManifest = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/books'),
      mode: 'public',
      principal: { kind: 'anonymous' },
      siteConfig,
      entityStore: ports.repository,
      plugins: [plugin],
      ports,
    });
    expect(publicHeadWithPrivateManifest).not.toContain('123 ancestors');
    expect(publicHeadWithPrivateManifest).not.toContain('5 volumes');
    expect(publicHeadWithPrivateManifest).toContain('<meta property="og:type" content="book" />');

    // In private mode, signed ?og= key authorizes edition-specific generic metadata without leaking private manifest details
    const sessionSecret = 'test-session-secret-0123456789abcdef';
    const resolvedTarget = await resolveOgPreviewTargetForPath({
      pathname: '/books',
      searchParams: new URLSearchParams('format=portrait-pdf&volume=2'),
      entityStore: ports.repository,
      siteConfig,
      plugins: [plugin],
      ports,
      mode: 'private',
    });
    expect(resolvedTarget).toEqual({
      status: 'eligible',
      target: { kind: 'books', format: 'portrait-pdf', volume: 2 },
    });
    if (resolvedTarget.status !== 'eligible') {
      throw new Error('Expected eligible target');
    }
    const ogKey = await signOgPreviewKey(resolvedTarget.target, sessionSecret);
    expect(
      await verifyOgPreviewKey({
        key: ogKey,
        target: { kind: 'books', format: 'portrait-pdf', volume: 2 },
        sessionSecret,
      })
    ).toBe(true);
    expect(
      await verifyOgPreviewKey({
        key: ogKey,
        target: { kind: 'books', format: 'epub', volume: 2 },
        sessionSecret,
      })
    ).toBe(false);

    const signedPrivateHead = await resolveRouteHeadTagsBlock({
      url: new URL(
        `https://archive.example.com/books?format=portrait-pdf&volume=2&${OG_PREVIEW_QUERY_PARAM}=${encodeURIComponent(ogKey)}`
      ),
      mode: 'private',
      principal: { kind: 'anonymous' },
      siteConfig,
      entityStore: ports.repository,
      plugins: [plugin],
      ports,
      sessionSecret,
    });
    expect(signedPrivateHead).toContain('Volume 2 — Portrait Print PDF — Family Book | Alder Family Archive');
    expect(signedPrivateHead).toContain('<meta property="og:type" content="book" />');
    expect(signedPrivateHead).toContain(
      `/og/books.png?format=portrait-pdf&amp;volume=2&amp;og=${encodeURIComponent(ogKey)}`
    );
    expect(signedPrivateHead).not.toContain('123');
  });
});
