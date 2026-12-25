import {
  asRevisionId,
  extractReadingExcerpt,
  type KinloomSiteConfig,
  parseKinloomConfigYaml,
  type ReadingsBundle,
  ReadingsBundleSchema,
  resolveRouteOgMetadata,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { FixedClock } from '../adapters/systemClock.js';
import type { OgEntityStore } from './ogContentResolvers.js';
import {
  resolveSafeReadingDocumentForOg,
  sanitizeOgReadingPage,
  sanitizeOgReadingSourceId,
} from './ogContentResolvers.js';
import { parseOgHtmlRoute, resolveRouteHeadTagsBlock } from './ogHeadRewrite.js';
import { resolveOgPreviewTargetForPath, signOgPreviewKey } from './ogPreviewKey.js';
import { buildOgCacheKey } from './routes/og/ogPathAndCache.js';
import { handleDynamicOgRequest } from './routes/ogRoutes.js';

const TEST_SITE_CONFIG: KinloomSiteConfig = parseKinloomConfigYaml(`site:
  title: Jones Family Archive
  familyName: Jones
  gedcomSourceName: JONES_ARCHIVE
  canonicalUrl: https://archive.example.com
brand:
  dynamicOg: true
privacy:
  referenceYear: 2026
  livingCutoffYears: 100
`);

const TINY_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
  0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
  0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18,
  0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const SAMPLE_READINGS: ReadingsBundle = {
  version: 1,
  documents: {
    src_census_1850: {
      source_id: 'src_census_1850',
      title: '1850 U.S. Federal Census — Springfield',
      author: 'U.S. Bureau of the Census',
      provenance: 'NARA Microfilm Publication M432, Roll 127 (public domain).',
      pages: [
        {
          page: 1,
          label: 'Sheet 129A — Family 375',
          file: 'census-1850-p1.txt',
          image_url: '/media/scan-census-1850.png',
          text: 'Schedule I — Free Inhabitants in Springfield. Dwelling 375: Alex Garcia, Age 41, Carpenter; Zhang Wei, Age 38.',
        },
        {
          page: 2,
          label: 'Sheet 129B — Enumerator Notes',
          file: 'census-1850-p2.txt',
          text: 'Enumerator notes recording household details and Sid Jones living note: Sidney Jones visited.',
        },
      ],
    },
    src_living_linked: {
      source_id: 'src_living_linked',
      title: 'Modern Vital Record Extract',
      author: 'County Clerk',
      provenance: 'Private family folder.',
      pages: [
        {
          page: 1,
          label: 'Page 1',
          file: 'modern-p1.txt',
          image_url: '/media/scan-living.png',
          text: 'Record referencing a living family member.',
        },
      ],
    },
    src_living_title: {
      source_id: 'src_living_title',
      title: 'Diary of Sidney Jones',
      author: 'Sidney Jones',
      provenance: 'Held by Sidney Jones',
      pages: [
        {
          page: 1,
          label: 'Entry 1',
          file: 'diary-p1.txt',
          text: 'Personal notes.',
        },
      ],
    },
  },
  event_page_map: {
    evt_living_birth: {
      src_living_linked: 1,
    },
  },
};

function createAssetHandler(readings: ReadingsBundle | null) {
  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === '/data/readings.json') {
        if (!readings) {
          return new Response('Not found', { status: 404 });
        }
        return new Response(JSON.stringify(readings), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.pathname.startsWith('/media/scan-')) {
        return new Response(TINY_PNG_BYTES, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    },
  };
}

function createMockEntityStore(options?: {
  readonly livingIds?: readonly string[];
  readonly omitPrivacyContext?: boolean;
  readonly livingMediaUrls?: readonly string[];
}): OgEntityStore {
  const livingSet = new Set(options?.livingIds ?? ['person_living']);
  const livingMedia = new Set(options?.livingMediaUrls ?? ['/media/scan-living.png']);
  const livingPersonData = {
    id: 'person_living',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'U',
    lineage_group: 'descendant',
    is_living: true,
    birth_edtf: '1995-05-01',
    death_edtf: '',
    portrait_url: null,
  };
  const baseStore: OgEntityStore = {
    async getEntity(entityType, entityId) {
      if (entityType === 'person' && entityId === 'person_living') {
        return {
          entity_type: 'person',
          entity_id: 'person_living',
          revision_id: 1,
          data: livingPersonData,
          deleted_at: null,
          updated_at: '2026-01-01T00:00:00Z',
        } as unknown as Awaited<ReturnType<OgEntityStore['getEntity']>>;
      }
      return null;
    },
    async loadActiveEntitiesByTypes(types) {
      const entities: Array<{
        entity_type: string;
        entity_id: string;
        data: Record<string, unknown>;
        deleted_at: string | null;
      }> = [];
      if (types.includes('event')) {
        entities.push({
          entity_type: 'event',
          entity_id: 'evt_living_birth',
          deleted_at: null,
          data: {
            id: 'evt_living_birth',
            title: 'Birth',
            scope: 'family',
            event_kind: 'point_event',
            edtf_date: '1995-05-01',
            place_id: null,
            summary: '',
            participants: [{ person_id: 'person_living', role: 'subject' }],
            sources: [{ source_id: 'src_living_linked', confidence: 'high' }],
          },
        });
      }
      if (types.includes('person')) {
        entities.push({
          entity_type: 'person',
          entity_id: 'person_living',
          deleted_at: null,
          data: {
            id: 'person_living',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            alt_names: [],
            sex: 'U',
            lineage_group: 'descendant',
            is_living: true,
            birth_edtf: '1995-05-01',
            death_edtf: '',
            portrait_url: null,
          },
        });
      }
      return { head_revision_id: 1, entities } as unknown as Awaited<
        ReturnType<NonNullable<OgEntityStore['loadActiveEntitiesByTypes']>>
      >;
    },
  };

  if (options?.omitPrivacyContext) {
    return baseStore;
  }

  return {
    ...baseStore,
    async getLivingPersonIds() {
      return livingSet;
    },
    async isMediaUrlLinkedToLiving(url: string) {
      return livingMedia.has(url);
    },
  };
}

describe('Reading document Open Graph metadata, privacy redaction, and cards', () => {
  it('sanitizes reading source IDs and page numbers and extracts clean excerpts', () => {
    expect(sanitizeOgReadingSourceId('src_census_1850')).toBe('src_census_1850');
    expect(sanitizeOgReadingSourceId('../etc/passwd')).toBeUndefined();
    expect(sanitizeOgReadingPage('2')).toBe(2);
    expect(sanitizeOgReadingPage('0')).toBeUndefined();
    expect(sanitizeOgReadingPage('abc')).toBeUndefined();

    expect(extractReadingExcerpt('Line 1\n\n   Line 2   Line 3', 100)).toBe('Line 1 Line 2 Line 3');
    expect(extractReadingExcerpt('A'.repeat(20) + ' ' + 'B'.repeat(20), 25)).toBe(`${'A'.repeat(20)}…`);

    const meta = resolveRouteOgMetadata({
      siteConfig: TEST_SITE_CONFIG,
      route: { kind: 'evidence', read: 'src_census_1850', page: 1 },
      readingDocument: {
        sourceId: 'src_census_1850',
        title: '1850 U.S. Federal Census — Springfield',
        page: 1,
        pageLabel: 'Sheet 129A',
        excerpt: 'Dwelling 375: Alex Garcia, Age 41.',
      },
    });
    expect(meta.ogType).toBe('article');
    expect(meta.title).toContain('1850 U.S. Federal Census — Springfield — Sheet 129A');
    expect(meta.imagePath).toBe('/og/evidence.png?read=src_census_1850&page=1');
  });

  it('resolves public reading documents and scrubs living names from transcript excerpts', async () => {
    const assetHandler = createAssetHandler(SAMPLE_READINGS);
    const entityStore = createMockEntityStore();

    const page1 = await resolveSafeReadingDocumentForOg({
      sourceId: 'src_census_1850',
      page: 1,
      assetHandler,
      origin: 'https://archive.example.com',
      entityStore,
      siteConfig: TEST_SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(page1.status).toBe('ok');
    if (page1.status === 'ok') {
      expect(page1.document.title).toBe('1850 U.S. Federal Census — Springfield');
      expect(page1.document.pageLabel).toBe('Sheet 129A — Family 375');
      expect(page1.document.imageUrl).toBe('/media/scan-census-1850.png');
    }

    const page2 = await resolveSafeReadingDocumentForOg({
      sourceId: 'src_census_1850',
      page: 2,
      assetHandler,
      origin: 'https://archive.example.com',
      entityStore,
      siteConfig: TEST_SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(page2.status).toBe('ok');
    if (page2.status === 'ok') {
      expect(page2.document.excerpt).not.toContain('Sidney Jones');
    }
  });

  it('fails closed when a document links to a living person, names a living person in title, or lacks privacy context', async () => {
    const assetHandler = createAssetHandler(SAMPLE_READINGS);
    const entityStore = createMockEntityStore();

    const linked = await resolveSafeReadingDocumentForOg({
      sourceId: 'src_living_linked',
      page: 1,
      assetHandler,
      origin: 'https://archive.example.com',
      entityStore,
      siteConfig: TEST_SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(linked.status).toBe('redacted');

    const titled = await resolveSafeReadingDocumentForOg({
      sourceId: 'src_living_title',
      page: 1,
      assetHandler,
      origin: 'https://archive.example.com',
      entityStore,
      siteConfig: TEST_SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(titled.status).toBe('redacted');

    const missingPrivacy = await resolveSafeReadingDocumentForOg({
      sourceId: 'src_census_1850',
      page: 1,
      assetHandler,
      origin: 'https://archive.example.com',
      entityStore: createMockEntityStore({ omitPrivacyContext: true }),
      siteConfig: TEST_SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(missingPrivacy.status).toBe('redacted');
  });

  it('rewrites /evidence?read=...&page=... HTML head tags and falls back cleanly when redacted', async () => {
    const assetHandler = createAssetHandler(SAMPLE_READINGS);
    const entityStore = createMockEntityStore();

    expect(
      parseOgHtmlRoute('/evidence', new URLSearchParams('read=src_census_1850&page=1'), TEST_SITE_CONFIG)
    ).toEqual({
      kind: 'evidence',
      read: 'src_census_1850',
      page: 1,
    });

    const publicHead = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/evidence?read=src_census_1850&page=1'),
      siteConfig: TEST_SITE_CONFIG,
      entityStore,
      assetHandler,
      mode: 'public',
      principal: { kind: 'anonymous' },
    });
    expect(publicHead).toContain('1850 U.S. Federal Census — Springfield');
    expect(publicHead).toContain('og:type" content="article"');
    expect(publicHead).toContain('/og/evidence.png?read=src_census_1850&amp;page=1');

    const redactedHead = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/evidence?read=src_living_linked&page=1'),
      siteConfig: TEST_SITE_CONFIG,
      entityStore,
      assetHandler,
      mode: 'public',
      principal: { kind: 'anonymous' },
    });
    expect(redactedHead).toContain('Evidence Registry | Jones Family Archive');
    expect(redactedHead).not.toContain('Modern Vital Record Extract');
    expect(redactedHead).not.toContain('src_living_linked');
  });

  it('renders document PNG cards with scan vignette and omits living-linked scans', async () => {
    const assetHandler = createAssetHandler(SAMPLE_READINGS);
    const capturedSvgs: string[] = [];
    const rasterizer = {
      async rasterizeSvgToPng(svg: string): Promise<Uint8Array> {
        capturedSvgs.push(svg);
        return TINY_PNG_BYTES;
      },
    };

    const okRes = await handleDynamicOgRequest({
      pathname: '/og/evidence.png',
      searchParams: new URLSearchParams('read=src_census_1850&page=1'),
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin: 'https://archive.example.com',
      siteConfig: TEST_SITE_CONFIG,
      repository: createMockEntityStore(),
      assetHandler,
      ogImageRasterizer: rasterizer,
    });
    expect(okRes?.status).toBe(200);
    expect(capturedSvgs[0]).toContain('1850 U.S. Federal');
    expect(capturedSvgs[0]).toContain('Census — Springfield');
    expect(capturedSvgs[0]).toContain('data:image/png;base64,');

    capturedSvgs.length = 0;
    const blockedScanRes = await handleDynamicOgRequest({
      pathname: '/og/evidence.png',
      searchParams: new URLSearchParams('read=src_census_1850&page=1'),
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin: 'https://archive.example.com',
      siteConfig: TEST_SITE_CONFIG,
      repository: createMockEntityStore({ livingMediaUrls: ['/media/scan-census-1850.png'] }),
      assetHandler,
      ogImageRasterizer: rasterizer,
    });
    expect(blockedScanRes?.status).toBe(200);
    expect(capturedSvgs[0]).toContain('1850 U.S. Federal');
    expect(capturedSvgs[0]).toContain('Census — Springfield');
    expect(capturedSvgs[0]).not.toContain('data:image/png;base64,');
  });

  it('authenticates private document previews with signed ?og= keys and rejects tampered params', async () => {
    const secret = 'test-session-secret-for-reading-og-preview-key';
    const assetHandler = createAssetHandler(SAMPLE_READINGS);
    const entityStore = createMockEntityStore();

    const resolvedTarget = await resolveOgPreviewTargetForPath({
      pathname: '/evidence',
      searchParams: new URLSearchParams('read=src_census_1850&page=1'),
      entityStore,
      siteConfig: TEST_SITE_CONFIG,
      assetHandler,
      origin: 'https://archive.example.com',
    });
    expect(resolvedTarget.status).toBe('eligible');
    if (resolvedTarget.status !== 'eligible') {
      return;
    }

    const livingTarget = await resolveOgPreviewTargetForPath({
      pathname: '/evidence',
      searchParams: new URLSearchParams('read=src_living_linked&page=1'),
      entityStore,
      siteConfig: TEST_SITE_CONFIG,
      assetHandler,
      origin: 'https://archive.example.com',
    });
    expect(livingTarget.status).toBe('living');

    const signedKey = await signOgPreviewKey(resolvedTarget.target, secret);
    const rasterizer = {
      async rasterizeSvgToPng(): Promise<Uint8Array> {
        return TINY_PNG_BYTES;
      },
    };

    const validRes = await handleDynamicOgRequest({
      pathname: '/og/evidence.png',
      searchParams: new URLSearchParams('read=src_census_1850&page=1'),
      ogPreviewKey: signedKey,
      sessionSecret: secret,
      headOnly: false,
      isSecure: true,
      mode: 'private',
      origin: 'https://archive.example.com',
      siteConfig: TEST_SITE_CONFIG,
      repository: entityStore,
      assetHandler,
      ogImageRasterizer: rasterizer,
    });
    expect(validRes?.status).toBe(200);

    const tamperedPageRes = await handleDynamicOgRequest({
      pathname: '/og/evidence.png',
      searchParams: new URLSearchParams('read=src_census_1850&page=2'),
      ogPreviewKey: signedKey,
      sessionSecret: secret,
      headOnly: false,
      isSecure: true,
      mode: 'private',
      origin: 'https://archive.example.com',
      siteConfig: TEST_SITE_CONFIG,
      repository: entityStore,
      assetHandler,
      ogImageRasterizer: rasterizer,
    });
    expect(tamperedPageRes?.status).toBe(403);
  });

  it('rejects forged ?og= keys before fetching readings.json and skips shared cache writes for missing ?read= IDs', async () => {
    const secret = 'test-session-secret-for-reading-og-preview-key';
    const assetFetch = vi.fn(async () => new Response('unexpected', { status: 500 }));
    const assetHandler = { fetch: assetFetch };
    const entityStore = createMockEntityStore();
    const cachePut = vi.fn(async () => undefined);
    const ogImageCache = {
      async get() {
        return null;
      },
      put: cachePut,
    };

    const forgedKey = `v1.${'A'.repeat(43)}`;
    const forgedRes = await handleDynamicOgRequest({
      pathname: '/og/evidence.png',
      searchParams: new URLSearchParams('read=src_census_1850&page=1'),
      ogPreviewKey: forgedKey,
      sessionSecret: secret,
      headOnly: false,
      isSecure: true,
      mode: 'private',
      origin: 'https://archive.example.com',
      siteConfig: TEST_SITE_CONFIG,
      repository: entityStore,
      assetHandler,
      ogImageCache,
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return TINY_PNG_BYTES;
        },
      },
    });
    expect(forgedRes?.status).toBe(403);
    expect(assetFetch).not.toHaveBeenCalled();

    const missingRes = await handleDynamicOgRequest({
      pathname: '/og/evidence.png',
      searchParams: new URLSearchParams('read=nonexistent-source'),
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin: 'https://archive.example.com',
      siteConfig: TEST_SITE_CONFIG,
      repository: entityStore,
      assetHandler: createAssetHandler(SAMPLE_READINGS),
      ogImageCache,
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return TINY_PNG_BYTES;
        },
      },
    });
    expect(missingRes?.status).toBe(200);
    expect(cachePut).not.toHaveBeenCalled();
  });

  it('fails closed on case-insensitive living names in reading source_id/title and malformed event rows', async () => {
    const baseStore = createMockEntityStore();
    const readingsWithLivingName: ReadingsBundle = {
      ...SAMPLE_READINGS,
      documents: {
        ...SAMPLE_READINGS.documents,
        'src-sidney-jones-note': {
          source_id: 'src-sidney-jones-note',
          title: 'Family Letter',
          author: 'Unknown',
          provenance: 'Archive box',
          pages: [{ page: 1, label: 'Page 1', file: 'note-1.md', text: 'Note text' }],
        },
        src_lowercase_title: {
          source_id: 'src_lowercase_title',
          title: 'Letter mentioning sidney jones',
          author: 'Unknown',
          provenance: 'Archive box',
          pages: [{ page: 1, label: 'Page 1', file: 'note-2.md', text: 'Note text' }],
        },
      },
    };
    const assetHandler = createAssetHandler(readingsWithLivingName);

    const sourceIdResult = await resolveSafeReadingDocumentForOg({
      sourceId: 'src-sidney-jones-note',
      page: 1,
      assetHandler,
      origin: 'https://archive.example.com',
      entityStore: baseStore,
      siteConfig: TEST_SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(sourceIdResult.status).toBe('redacted');

    const lowerResult = await resolveSafeReadingDocumentForOg({
      sourceId: 'src_lowercase_title',
      page: 1,
      assetHandler,
      origin: 'https://archive.example.com',
      entityStore: baseStore,
      siteConfig: TEST_SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(lowerResult.status).toBe('redacted');

    const malformedEventStore = {
      ...baseStore,
      async loadActiveEntitiesByTypes() {
        return {
          entities: [
            {
              entity_type: 'event' as const,
              entity_id: 'evt_bad',
              slug: null,
              deleted_at: null,
              data: { bad: true },
              current_revision_id: asRevisionId(1),
              has_primary_source: false,
              updated_at: '2026-06-01T00:00:00.000Z',
            },
          ],
          head_revision_id: asRevisionId(1),
        };
      },
    };
    const malformedResult = await resolveSafeReadingDocumentForOg({
      sourceId: 'src_census_1850',
      page: 1,
      assetHandler,
      origin: 'https://archive.example.com',
      entityStore: malformedEventStore,
      siteConfig: TEST_SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(malformedResult.status).toBe('redacted');
  });

  it('matches /evidence/:sourceId on live server with canonical URLs, DigitalDocument JSON-LD, preview keys, and living redaction', async () => {
    const secret = 'test-session-secret-for-path-reading-og-preview';
    const assetHandler = createAssetHandler(SAMPLE_READINGS);
    const entityStore = createMockEntityStore();

    expect(parseOgHtmlRoute('/evidence/src_census_1850', new URLSearchParams(), TEST_SITE_CONFIG)).toEqual({
      kind: 'evidence',
      read: 'src_census_1850',
    });
    expect(
      parseOgHtmlRoute('/evidence/src_census_1850', new URLSearchParams('page=2'), TEST_SITE_CONFIG)
    ).toEqual({
      kind: 'evidence',
      read: 'src_census_1850',
      page: 2,
    });
    expect(parseOgHtmlRoute('/evidence/has%20space', new URLSearchParams(), TEST_SITE_CONFIG)).toBeNull();

    const pathHead = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/evidence/src_census_1850'),
      siteConfig: TEST_SITE_CONFIG,
      entityStore,
      assetHandler,
      mode: 'public',
      principal: { kind: 'anonymous' },
    });
    expect(pathHead).toContain('1850 U.S. Federal Census — Springfield');
    expect(pathHead).toContain('rel="canonical" href="https://archive.example.com/evidence/src_census_1850"');
    expect(pathHead).toContain(
      'property="og:url" content="https://archive.example.com/evidence/src_census_1850"'
    );
    expect(pathHead).toContain('"@type":"DigitalDocument"');
    expect(pathHead).toContain('"identifier":"src_census_1850"');

    // Legacy /evidence?read=... resolves to the canonical /evidence/<sourceId> URL
    const legacyHead = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/evidence?read=src_census_1850'),
      siteConfig: TEST_SITE_CONFIG,
      entityStore,
      assetHandler,
      mode: 'public',
      principal: { kind: 'anonymous' },
    });
    expect(legacyHead).toContain(
      'rel="canonical" href="https://archive.example.com/evidence/src_census_1850"'
    );
    expect(legacyHead).toContain('"@type":"DigitalDocument"');

    // Living-linked path-based route fails closed without exposing sourceId or title
    const redactedPathHead = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/evidence/src_living_linked'),
      siteConfig: TEST_SITE_CONFIG,
      entityStore,
      assetHandler,
      mode: 'public',
      principal: { kind: 'anonymous' },
    });
    expect(redactedPathHead).toContain('Evidence Registry | Jones Family Archive');
    expect(redactedPathHead).toContain('rel="canonical" href="https://archive.example.com/evidence"');
    expect(redactedPathHead).toContain('"@type":"WebSite"');
    expect(redactedPathHead).not.toContain('src_living_linked');
    expect(redactedPathHead).not.toContain('Modern Vital Record Extract');

    // Preview key target matches identically for /evidence/:sourceId and /evidence?read=
    const pathTarget = await resolveOgPreviewTargetForPath({
      pathname: '/evidence/src_census_1850',
      searchParams: new URLSearchParams('page=1'),
      entityStore,
      siteConfig: TEST_SITE_CONFIG,
      assetHandler,
      origin: 'https://archive.example.com',
    });
    expect(pathTarget.status).toBe('eligible');

    const queryTarget = await resolveOgPreviewTargetForPath({
      pathname: '/evidence',
      searchParams: new URLSearchParams('read=src_census_1850&page=1'),
      entityStore,
      siteConfig: TEST_SITE_CONFIG,
      assetHandler,
      origin: 'https://archive.example.com',
    });
    expect(queryTarget.status).toBe('eligible');
    if (pathTarget.status === 'eligible' && queryTarget.status === 'eligible') {
      expect(await signOgPreviewKey(pathTarget.target, secret)).toBe(
        await signOgPreviewKey(queryTarget.target, secret)
      );
    }

    const livingPathTarget = await resolveOgPreviewTargetForPath({
      pathname: '/evidence/src_living_linked',
      searchParams: new URLSearchParams(),
      entityStore,
      siteConfig: TEST_SITE_CONFIG,
      assetHandler,
      origin: 'https://archive.example.com',
    });
    expect(livingPathTarget.status).toBe('living');
  });

  it('serves cached /og/evidence.png?read= hits without fetching readings.json or querying D1 entities when headRev > 0, and never caches redacted/missing IDs', async () => {
    const cacheStore = new Map<string, Uint8Array>();
    const cacheGet = vi.fn(async (key: string) => cacheStore.get(key) ?? null);
    const cachePut = vi.fn(async (key: string, bytes: Uint8Array) => {
      cacheStore.set(key, bytes);
    });
    const ogImageCache = { get: cacheGet, put: cachePut };

    const baseStore = createMockEntityStore();
    const getLivingSpy = vi.fn(() => baseStore.getLivingPersonIds!());
    const loadActiveSpy = vi.fn(
      (types: readonly ('person' | 'event' | 'place' | 'source' | 'media' | 'narrative')[]) =>
        baseStore.loadActiveEntitiesByTypes!(types)
    );
    const loadTargetedSpy = vi.fn(async () => ({
      head_revision_id: asRevisionId(7),
      entities: [],
      has_malformed_active_event: false,
    }));
    const versionedStore: OgEntityStore = {
      ...baseStore,
      getHeadRevisionId: async () => asRevisionId(7),
      getLivingPersonIds: getLivingSpy,
      loadActiveEntitiesByTypes: loadActiveSpy,
      loadReadingSourceLinkedEntities: loadTargetedSpy,
    };

    const baseAssetHandler = createAssetHandler(SAMPLE_READINGS);
    const assetFetchSpy = vi.fn((request: Request) => baseAssetHandler.fetch(request));
    const assetHandler = { fetch: assetFetchSpy };

    const rasterizeSpy = vi.fn(async () => TINY_PNG_BYTES);
    const rasterizer = { rasterizeSvgToPng: rasterizeSpy };

    // 1. Cold miss: resolves reading document via targeted lookup, rasterizes, and writes shared cache
    const missRes = await handleDynamicOgRequest({
      pathname: '/og/evidence.png',
      searchParams: new URLSearchParams('read=src_census_1850&page=1'),
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin: 'https://archive.example.com',
      siteConfig: TEST_SITE_CONFIG,
      repository: versionedStore,
      assetHandler,
      ogImageCache,
      ogImageRasterizer: rasterizer,
    });
    expect(missRes?.status).toBe(200);
    expect(missRes?.headers.get('x-kinloom-og-cache')).toBe('miss');
    expect(cachePut).toHaveBeenCalledTimes(1);
    expect(loadTargetedSpy).toHaveBeenCalledTimes(1);
    expect(loadActiveSpy).not.toHaveBeenCalled();

    // Reset spies and request the same cached reading card
    assetFetchSpy.mockClear();
    getLivingSpy.mockClear();
    loadTargetedSpy.mockClear();
    loadActiveSpy.mockClear();
    rasterizeSpy.mockClear();

    // 2. Warm cache hit: zero readings.json fetches, zero entity queries, zero rasterization
    const hitRes = await handleDynamicOgRequest({
      pathname: '/og/evidence.png',
      searchParams: new URLSearchParams('read=src_census_1850&page=1'),
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin: 'https://archive.example.com',
      siteConfig: TEST_SITE_CONFIG,
      repository: versionedStore,
      assetHandler,
      ogImageCache,
      ogImageRasterizer: rasterizer,
    });
    expect(hitRes?.status).toBe(200);
    expect(hitRes?.headers.get('x-kinloom-og-cache')).toBe('hit');
    expect(assetFetchSpy).not.toHaveBeenCalled();
    expect(getLivingSpy).not.toHaveBeenCalled();
    expect(loadTargetedSpy).not.toHaveBeenCalled();
    expect(loadActiveSpy).not.toHaveBeenCalled();
    expect(rasterizeSpy).not.toHaveBeenCalled();

    // 3. Redacted reading ID never writes to ogImageCache
    cachePut.mockClear();
    const redactedRes = await handleDynamicOgRequest({
      pathname: '/og/evidence.png',
      searchParams: new URLSearchParams('read=src_living_title&page=1'),
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin: 'https://archive.example.com',
      siteConfig: TEST_SITE_CONFIG,
      repository: versionedStore,
      assetHandler,
      ogImageCache,
      ogImageRasterizer: rasterizer,
    });
    expect(redactedRes?.status).toBe(200);
    expect(redactedRes?.headers.get('x-kinloom-og-cache')).toBe('bypass');
    expect(cachePut).not.toHaveBeenCalled();

    // 4. Unversioned store (headRev = 0) bypasses pre-verification cache read
    const zeroRevCacheKey = buildOgCacheKey({
      parsed: { kind: 'evidence', ext: 'png' },
      headRev: 0,
      siteConfig: TEST_SITE_CONFIG,
      effectiveSearchParams: new URLSearchParams('read=src_living_title&page=1'),
      referenceYear: 2026,
    });
    cacheStore.set(zeroRevCacheKey, TINY_PNG_BYTES);
    const unversionedStore: OgEntityStore = {
      ...baseStore,
      getHeadRevisionId: async () => asRevisionId(0),
      getLivingPersonIds: getLivingSpy,
      loadReadingSourceLinkedEntities: loadTargetedSpy,
    };
    getLivingSpy.mockClear();
    const zeroRevRes = await handleDynamicOgRequest({
      pathname: '/og/evidence.png',
      searchParams: new URLSearchParams('read=src_living_title&page=1'),
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin: 'https://archive.example.com',
      siteConfig: TEST_SITE_CONFIG,
      repository: unversionedStore,
      assetHandler,
      ogImageCache,
      ogImageRasterizer: rasterizer,
    });
    expect(zeroRevRes?.status).toBe(200);
    expect(zeroRevRes?.headers.get('x-kinloom-og-cache')).toBe('bypass');
    expect(getLivingSpy).toHaveBeenCalledTimes(1);
  });

  it('scopes buildOgCacheKey by effective referenceYear when privacy.referenceYear is unset', () => {
    const configWithoutRefYear: KinloomSiteConfig = parseKinloomConfigYaml(`site:
  title: Jones Family Archive
  familyName: Jones
  gedcomSourceName: JONES_ARCHIVE
  canonicalUrl: https://archive.example.com
brand:
  dynamicOg: true
privacy:
  livingCutoffYears: 100
`);
    const key2026 = buildOgCacheKey({
      parsed: { kind: 'evidence', ext: 'png' },
      headRev: 5,
      siteConfig: configWithoutRefYear,
      effectiveSearchParams: new URLSearchParams('read=src_census_1850&page=1'),
      referenceYear: new FixedClock('2026-06-01T00:00:00Z').currentYear(),
    });
    const key2027 = buildOgCacheKey({
      parsed: { kind: 'evidence', ext: 'png' },
      headRev: 5,
      siteConfig: configWithoutRefYear,
      effectiveSearchParams: new URLSearchParams('read=src_census_1850&page=1'),
      referenceYear: new FixedClock('2027-01-01T00:00:00Z').currentYear(),
    });
    expect(key2026).not.toBe(key2027);
  });

  it('reuses cached ReadingsBundle without re-running ReadingsBundleSchema.safeParse until ETag or TTL changes', async () => {
    const safeParseSpy = vi.spyOn(ReadingsBundleSchema, 'safeParse');
    const entityStore = createMockEntityStore({ livingIds: [] });

    try {
      // Case A: ETag validator with 304 Not Modified and then ETag bump
      let currentEtag = '"readings-v1"';
      let currentBundle: ReadingsBundle = SAMPLE_READINGS;
      const etagAssetHandler = {
        fetch: vi.fn(async (request: Request) => {
          if (request.headers.get('if-none-match') === currentEtag) {
            return new Response(null, { status: 304, headers: { etag: currentEtag } });
          }
          return new Response(JSON.stringify(currentBundle), {
            status: 200,
            headers: { 'content-type': 'application/json', etag: currentEtag },
          });
        }),
      };

      const first = await resolveSafeReadingDocumentForOg({
        sourceId: 'src_census_1850',
        page: 1,
        assetHandler: etagAssetHandler,
        origin: 'https://archive.example.com',
        entityStore,
        siteConfig: TEST_SITE_CONFIG,
        referenceYear: 2026,
      });
      expect(first.status).toBe('ok');
      expect(safeParseSpy).toHaveBeenCalledTimes(1);

      const second = await resolveSafeReadingDocumentForOg({
        sourceId: 'src_census_1850',
        page: 2,
        assetHandler: etagAssetHandler,
        origin: 'https://archive.example.com',
        entityStore,
        siteConfig: TEST_SITE_CONFIG,
        referenceYear: 2026,
      });
      expect(second.status).toBe('ok');
      expect(safeParseSpy).toHaveBeenCalledTimes(1);

      // Update ETag and title -> invalidates cache and re-parses once
      currentEtag = '"readings-v2"';
      currentBundle = {
        ...SAMPLE_READINGS,
        documents: {
          ...SAMPLE_READINGS.documents,
          src_census_1850: {
            ...SAMPLE_READINGS.documents['src_census_1850']!,
            title: '1850 U.S. Federal Census — Springfield (Revised)',
          },
        },
      };
      const third = await resolveSafeReadingDocumentForOg({
        sourceId: 'src_census_1850',
        page: 1,
        assetHandler: etagAssetHandler,
        origin: 'https://archive.example.com',
        entityStore,
        siteConfig: TEST_SITE_CONFIG,
        referenceYear: 2026,
      });
      expect(third.status).toBe('ok');
      if (third.status === 'ok') {
        expect(third.document.title).toContain('(Revised)');
      }
      expect(safeParseSpy).toHaveBeenCalledTimes(2);

      // Case B: No validators -> bounded TTL reuses cached bundle with zero re-fetch and zero safeParse
      safeParseSpy.mockClear();
      const nowSpy = vi.spyOn(Date, 'now');
      let fakeNow = 1_700_000_000_000;
      nowSpy.mockImplementation(() => fakeNow);
      try {
        const ttlFetch = vi.fn(async () => {
          return new Response(JSON.stringify(SAMPLE_READINGS), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        });
        const ttlAssetHandler = { fetch: ttlFetch };

        await resolveSafeReadingDocumentForOg({
          sourceId: 'src_census_1850',
          page: 1,
          assetHandler: ttlAssetHandler,
          origin: 'https://archive.example.com',
          entityStore,
          siteConfig: TEST_SITE_CONFIG,
          referenceYear: 2026,
        });
        expect(ttlFetch).toHaveBeenCalledTimes(1);
        expect(safeParseSpy).toHaveBeenCalledTimes(1);

        // Within 30s TTL: zero fetch, zero safeParse
        fakeNow += 10_000;
        await resolveSafeReadingDocumentForOg({
          sourceId: 'src_census_1850',
          page: 2,
          assetHandler: ttlAssetHandler,
          origin: 'https://archive.example.com',
          entityStore,
          siteConfig: TEST_SITE_CONFIG,
          referenceYear: 2026,
        });
        expect(ttlFetch).toHaveBeenCalledTimes(1);
        expect(safeParseSpy).toHaveBeenCalledTimes(1);

        // After 30s TTL: re-fetches and re-parses
        fakeNow += 31_000;
        await resolveSafeReadingDocumentForOg({
          sourceId: 'src_census_1850',
          page: 1,
          assetHandler: ttlAssetHandler,
          origin: 'https://archive.example.com',
          entityStore,
          siteConfig: TEST_SITE_CONFIG,
          referenceYear: 2026,
        });
        expect(ttlFetch).toHaveBeenCalledTimes(2);
        expect(safeParseSpy).toHaveBeenCalledTimes(2);
      } finally {
        nowSpy.mockRestore();
      }
    } finally {
      safeParseSpy.mockRestore();
    }
  });

  it('fails closed when loadReadingSourceLinkedEntities reports has_malformed_active_event', async () => {
    const baseStore = createMockEntityStore();
    const targetedMalformedStore: OgEntityStore = {
      ...baseStore,
      async loadReadingSourceLinkedEntities() {
        return {
          head_revision_id: asRevisionId(2),
          entities: [],
          has_malformed_active_event: true,
        };
      },
    };
    const result = await resolveSafeReadingDocumentForOg({
      sourceId: 'src_census_1850',
      page: 1,
      assetHandler: createAssetHandler(SAMPLE_READINGS),
      origin: 'https://archive.example.com',
      entityStore: targetedMalformedStore,
      siteConfig: TEST_SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(result.status).toBe('redacted');
  });

  it('busts R2 OG cache on readings.json takedowns or living-event mapping updates without bumping D1 headRev', async () => {
    const cacheStore = new Map<string, Uint8Array>();
    const cacheGet = vi.fn(async (key: string) => cacheStore.get(key) ?? null);
    const cachePut = vi.fn(async (key: string, bytes: Uint8Array) => {
      cacheStore.set(key, bytes);
    });
    const ogImageCache = { get: cacheGet, put: cachePut };

    let currentEtag = '"readings-deploy-1"';
    let currentBundle: ReadingsBundle = SAMPLE_READINGS;
    const assetFetch = vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname === '/data/readings.json') {
        if (request.headers.get('if-none-match') === currentEtag) {
          return new Response(null, { status: 304, headers: { etag: currentEtag } });
        }
        return new Response(JSON.stringify(currentBundle), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: currentEtag },
        });
      }
      if (url.pathname.startsWith('/media/scan-')) {
        return new Response(TINY_PNG_BYTES, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    });
    const assetHandler = { fetch: assetFetch };

    const baseStore = createMockEntityStore();
    const getLivingSpy = vi.fn(() => baseStore.getLivingPersonIds!());
    const loadTargetedSpy = vi.fn(async (_sourceId: string, mappedEventIds?: readonly string[]) => {
      if (mappedEventIds?.includes('evt_living_birth')) {
        return {
          head_revision_id: asRevisionId(7),
          entities: [
            {
              entity_type: 'event' as const,
              entity_id: 'evt_living_birth',
              slug: null,
              deleted_at: null,
              current_revision_id: asRevisionId(1),
              has_primary_source: false,
              updated_at: '2026-01-01T00:00:00Z',
              data: {
                id: 'evt_living_birth',
                title: 'Birth',
                scope: 'family',
                event_kind: 'point_event',
                edtf_date: '1995-05-01',
                place_id: null,
                summary: '',
                participants: [{ person_id: 'person_living', role: 'subject' }],
                sources: [{ source_id: 'src_living_linked', confidence: 'high' }],
              },
            },
          ],
          has_malformed_active_event: false,
        };
      }
      return {
        head_revision_id: asRevisionId(7),
        entities: [],
        has_malformed_active_event: false,
      };
    });
    const versionedStore: OgEntityStore = {
      ...baseStore,
      // headRev stays constant at 7 across all static readings.json redeploys
      getHeadRevisionId: async () => asRevisionId(7),
      getLivingPersonIds: getLivingSpy,
      loadReadingSourceLinkedEntities: loadTargetedSpy,
    };

    const capturedSvgs: string[] = [];
    const rasterizeSpy = vi.fn(async (svg: string) => {
      capturedSvgs.push(svg);
      return TINY_PNG_BYTES;
    });
    const rasterizer = { rasterizeSvgToPng: rasterizeSpy };

    const safeParseSpy = vi.spyOn(ReadingsBundleSchema, 'safeParse');
    try {
      // 1. Cold miss populates R2 cache for deploy 1
      const missRes = await handleDynamicOgRequest({
        pathname: '/og/evidence.png',
        searchParams: new URLSearchParams('read=src_census_1850&page=1'),
        headOnly: false,
        isSecure: true,
        mode: 'public',
        origin: 'https://archive.example.com',
        siteConfig: TEST_SITE_CONFIG,
        repository: versionedStore,
        assetHandler,
        ogImageCache,
        ogImageRasterizer: rasterizer,
      });
      expect(missRes?.status).toBe(200);
      expect(missRes?.headers.get('x-kinloom-og-cache')).toBe('miss');
      expect(cachePut).toHaveBeenCalledTimes(1);
      expect(safeParseSpy).toHaveBeenCalledTimes(1);

      // 2. Warm hit with matching ETag (304): zero safeParse, zero D1 entity queries, zero rasterization
      getLivingSpy.mockClear();
      loadTargetedSpy.mockClear();
      rasterizeSpy.mockClear();
      safeParseSpy.mockClear();
      const warmHitRes = await handleDynamicOgRequest({
        pathname: '/og/evidence.png',
        searchParams: new URLSearchParams('read=src_census_1850&page=1'),
        headOnly: false,
        isSecure: true,
        mode: 'public',
        origin: 'https://archive.example.com',
        siteConfig: TEST_SITE_CONFIG,
        repository: versionedStore,
        assetHandler,
        ogImageCache,
        ogImageRasterizer: rasterizer,
      });
      expect(warmHitRes?.status).toBe(200);
      expect(warmHitRes?.headers.get('x-kinloom-og-cache')).toBe('hit');
      expect(safeParseSpy).not.toHaveBeenCalled();
      expect(getLivingSpy).not.toHaveBeenCalled();
      expect(loadTargetedSpy).not.toHaveBeenCalled();
      expect(rasterizeSpy).not.toHaveBeenCalled();

      // 3. Redeploy readings.json mapping a living person's event to src_census_1850 (same headRev = 7)
      currentEtag = '"readings-deploy-2"';
      currentBundle = {
        ...SAMPLE_READINGS,
        event_page_map: {
          ...SAMPLE_READINGS.event_page_map,
          evt_living_birth: {
            src_living_linked: 1,
            src_census_1850: 1,
          },
        },
      };
      cachePut.mockClear();
      capturedSvgs.length = 0;
      const livingMappedRes = await handleDynamicOgRequest({
        pathname: '/og/evidence.png',
        searchParams: new URLSearchParams('read=src_census_1850&page=1'),
        headOnly: false,
        isSecure: true,
        mode: 'public',
        origin: 'https://archive.example.com',
        siteConfig: TEST_SITE_CONFIG,
        repository: versionedStore,
        assetHandler,
        ogImageCache,
        ogImageRasterizer: rasterizer,
      });
      expect(livingMappedRes?.status).toBe(200);
      expect(livingMappedRes?.headers.get('x-kinloom-og-cache')).toBe('bypass');
      expect(cachePut).not.toHaveBeenCalled();
      expect(capturedSvgs[0]).not.toContain('1850 U.S. Federal');

      // 4. Redeploy readings.json removing src_census_1850 completely (privacy takedown, same headRev = 7)
      currentEtag = '"readings-deploy-3"';
      const { src_census_1850: _removed, ...remainingDocs } = SAMPLE_READINGS.documents;
      currentBundle = {
        ...SAMPLE_READINGS,
        documents: remainingDocs,
      };
      cacheGet.mockClear();
      cachePut.mockClear();
      capturedSvgs.length = 0;
      const takedownRes = await handleDynamicOgRequest({
        pathname: '/og/evidence.png',
        searchParams: new URLSearchParams('read=src_census_1850&page=1'),
        headOnly: false,
        isSecure: true,
        mode: 'public',
        origin: 'https://archive.example.com',
        siteConfig: TEST_SITE_CONFIG,
        repository: versionedStore,
        assetHandler,
        ogImageCache,
        ogImageRasterizer: rasterizer,
      });
      expect(takedownRes?.status).toBe(200);
      expect(takedownRes?.headers.get('x-kinloom-og-cache')).toBe('bypass');
      expect(cacheGet).not.toHaveBeenCalled();
      expect(cachePut).not.toHaveBeenCalled();
      expect(capturedSvgs[0]).not.toContain('1850 U.S. Federal');
    } finally {
      safeParseSpy.mockRestore();
    }
  });

  it('defaults effectiveRefYear to current UTC year when both privacy.referenceYear and clock are omitted', async () => {
    const configWithoutRefYear: KinloomSiteConfig = parseKinloomConfigYaml(`site:
  title: Jones Family Archive
  familyName: Jones
  gedcomSourceName: JONES_ARCHIVE
  canonicalUrl: https://archive.example.com
brand:
  dynamicOg: true
privacy:
  livingCutoffYears: 100
`);
    const capturedKeys: string[] = [];
    const ogImageCache = {
      async get(key: string) {
        capturedKeys.push(key);
        return null;
      },
      async put() {},
    };
    const baseStore = createMockEntityStore({ livingIds: [] });
    const res = await handleDynamicOgRequest({
      pathname: '/og/evidence.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin: 'https://archive.example.com',
      siteConfig: configWithoutRefYear,
      repository: {
        ...baseStore,
        getHeadRevisionId: async () => asRevisionId(3),
      },
      ogImageCache,
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return TINY_PNG_BYTES;
        },
      },
    });
    expect(res?.status).toBe(200);
    const expectedKey = buildOgCacheKey({
      parsed: { kind: 'evidence', ext: 'png' },
      headRev: 3,
      siteConfig: configWithoutRefYear,
      referenceYear: new Date().getUTCFullYear(),
    });
    expect(capturedKeys[0]).toBe(expectedKey);
  });
});
