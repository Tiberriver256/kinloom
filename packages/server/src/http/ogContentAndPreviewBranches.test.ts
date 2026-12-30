import {
  type AssetHandler,
  asRevisionId,
  type Clock,
  type EntityPayload,
  type KinloomSiteConfig,
  type MediaItem,
  type PluginDatabaseFactory,
  type PluginDatabasePort,
  parseKinloomConfig,
  type RawPerson,
  type StoredEntityRecord,
  type StoredEntityRow,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import {
  loadReadingsBundleForOg,
  lookupOgPersonEntity,
  lookupOgPlaceEntity,
  type OgEntityStore,
  resolvePluginOgContentForRoute,
  resolveSafeReadingDocumentForOg,
  resolveSafeStoryForOg,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
  sanitizeOgReadingPage,
  sanitizeOgReadingSourceId,
} from './ogContentResolvers.js';
import {
  createPublicPodcastSeoEpisodeCache,
  renderRouteOgHeadTags,
  resolveRouteHeadTagsBlock,
  rewriteHtmlHeadWithOgTags,
} from './ogHeadRewrite.js';
import {
  appendOgPreviewKeyToUrl,
  isPersonLivingForOg,
  isWellFormedOgPreviewKey,
  type OgPreviewTarget,
  ogPreviewTargetToSearchParams,
  resolveOgMetadataFromPreviewTarget,
  resolveOgPreviewTargetForPath,
  resolveVerifiedOgPreviewMetadata,
  serializeOgPreviewTarget,
  signOgPreviewKey,
  verifyOgPreviewKey,
} from './ogPreviewKey.js';
import type {
  KinloomServerPlugin,
  PluginOgResolveContext,
  ResolvedPluginOgContent,
} from './pluginLifecycle.js';
import {
  authorizePrivateDynamicOgRequest,
  buildPrivateForbiddenOgResponse,
  createOgPreviewRouteHandler,
} from './routes/og/ogAuth.js';

const ORIGIN = 'https://archive.example.com';
const SECRET = 'synthetic-secret-primary-0123456789abcdef';
const PREV_SECRET = 'synthetic-secret-previous-0123456789abcdef';

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: { title: 'Jones Family Archive', familyName: 'Jones', gedcomSourceName: 'JONES_TEST' },
  privacy: { livingCutoffYear: 1920, livingCutoffYears: 101, referenceYear: 2026 },
  branches: [{ id: 'western', label: 'Western Branch', description: 'Western branch' }],
  migrationEras: [
    { id: 'pioneer', label: 'Pioneer Era', startYear: 1850, endYear: 1900, description: 'Pioneer era' },
  ],
});

const CLOCK: Clock = {
  now: () => new Date('2026-12-14T12:00:00Z'),
  nowIso: () => '2026-12-14T12:00:00.000Z',
  currentYear: () => 2026,
};

function makeStoredRow(
  entityType: 'person' | 'place' | 'event' | 'media' | 'narrative' | 'source',
  entityId: string,
  data: EntityPayload,
  deletedAt: string | null = null
): StoredEntityRow {
  const slugVal = data['slug'];
  return {
    entity_type: entityType,
    entity_id: entityId,
    slug: typeof slugVal === 'string' ? slugVal : entityId,
    data,
    current_revision_id: asRevisionId(1),
    has_primary_source: true,
    updated_at: '2026-12-01T00:00:00Z',
    deleted_at: deletedAt,
  };
}

function makePersonData(id: string, fullName: string, overrides: EntityPayload = {}): EntityPayload {
  const parts = fullName.split(' ');
  return {
    id,
    slug: id,
    full_name: fullName,
    given_name: parts[0] ?? fullName,
    surname: parts.slice(1).join(' ') || 'Jones',
    is_living: false,
    birth_edtf: '1880-04-12',
    death_edtf: '1955-11-03',
    lineage_group: 'core',
    alt_names: [],
    sex: 'U',
    portrait_url: null,
    ...overrides,
  };
}

function makePlaceData(id: string, name: string): EntityPayload {
  return {
    id,
    slug: id,
    name,
    full_name: name,
    place_type: 'town',
    parent_id: null,
    lat: 39.7817,
    lng: -89.6501,
  };
}

function makeStoryPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    format: 'scroll',
    id: 'nar-story-1',
    slug: 'harbor-letters',
    title: 'Harbor Letters',
    summary: 'Letters from 1898.',
    personId: 'p-sidney',
    citations: [],
    beats: [
      {
        id: 'beat-1',
        key: 'opening',
        title: 'Opening',
        body: 'First letter.',
        caption: '1898 note',
        citationIds: [],
      },
    ],
    ...overrides,
  };
}

function makeReadingsBundle(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    documents: {
      'src-ledger-1': {
        source_id: 'src-ledger-1',
        title: 'Harbor Ledger 1892',
        author: 'Sidney Jones',
        provenance: 'Archive Box 4',
        pages: [
          {
            page: 1,
            label: 'Page 1',
            file: 'page-1.md',
            text: 'Transcript line by Sidney Jones regarding harbor cargo.',
            image_url: '  /readings/ledger-p1.png  ',
          },
          {
            page: 2,
            label: 'Page 2',
            file: 'page-2.md',
            text: 'Second page transcript notes.',
          },
        ],
      },
    },
    event_page_map: {},
    ...overrides,
  };
}

function makeJsonAssetHandler(routes: Record<string, unknown>): AssetHandler {
  return {
    fetch: async (request) => {
      const pathname = new URL(request.url).pathname;
      if (!(pathname in routes)) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(JSON.stringify(routes[pathname]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  };
}

function makePlugin(
  id: string,
  options: {
    databaseNamespace?: string;
    resolveOgContent?: (ctx: PluginOgResolveContext) => Promise<ResolvedPluginOgContent | null>;
  } = {}
): KinloomServerPlugin {
  return {
    id,
    name: id,
    version: '1.0.0',
    ...(options.databaseNamespace ? { databaseNamespace: options.databaseNamespace } : {}),
    ...(options.resolveOgContent ? { resolveOgContent: options.resolveOgContent } : {}),
  };
}

async function seedStandardPeople(ports: ReturnType<typeof createInMemoryServerPorts>): Promise<{
  sidney: RawPerson;
  zhang: RawPerson;
  alex: RawPerson;
  taylor: RawPerson;
}> {
  const sidney: RawPerson = {
    id: 'p-sidney',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'U',
    birth_edtf: '1880-04-12',
    death_edtf: '1955-11-03',
    is_living: false,
    lineage_group: 'core',
    portrait_url: null,
  };
  const zhang: RawPerson = {
    id: 'p-zhang',
    slug: 'zhang-wei',
    full_name: 'Zhang Wei',
    given_name: 'Zhang',
    surname: 'Wei',
    alt_names: [],
    sex: 'U',
    birth_edtf: '1884-01-10',
    death_edtf: '1962-05-09',
    is_living: false,
    lineage_group: 'core',
    portrait_url: null,
  };
  const alex: RawPerson = {
    id: 'p-alex',
    slug: 'alex-garcia',
    full_name: 'Alex Garcia',
    given_name: 'Alex',
    surname: 'Garcia',
    alt_names: [],
    sex: 'U',
    birth_edtf: '1992-06-15',
    death_edtf: '',
    is_living: true,
    lineage_group: 'core',
    portrait_url: null,
  };
  const taylor: RawPerson = {
    id: 'p-taylor',
    slug: 'taylor-brown',
    full_name: 'Taylor Brown',
    given_name: 'Taylor',
    surname: 'Brown',
    alt_names: [],
    sex: 'U',
    birth_edtf: '1990-02-20',
    death_edtf: '',
    is_living: false,
    lineage_group: 'core',
    portrait_url: null,
  };

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'steward@example.org', author_name: 'Morgan Lee', author_type: 'human' },
    nowIso: CLOCK.nowIso(),
    operations: [sidney, zhang, alex, taylor].map((person) => ({
      action: 'create' as const,
      entity_type: 'person' as const,
      entity_id: person.id,
      slug: person.slug,
      expected_parent_revision_id: null,
      has_primary_source: !person.is_living,
      before_json: null,
      after_json: toEntityPayload(person),
      summary: `Seed ${person.full_name}`,
    })),
  });

  return { sidney, zhang, alex, taylor };
}

describe('ogContentResolvers sanitizers, re-exports, and entity lookups', () => {
  it('validates sanitizeOgBookFormat and sanitizeOgBookVolume bounds and edge inputs', () => {
    expect(sanitizeOgBookFormat(undefined)).toBeUndefined();
    expect(sanitizeOgBookFormat(null)).toBeUndefined();
    expect(sanitizeOgBookFormat('   ')).toBeUndefined();
    expect(sanitizeOgBookFormat('docx')).toBeUndefined();
    expect(sanitizeOgBookFormat('pdf')).toBeUndefined();
    expect(sanitizeOgBookFormat('portrait-pdf')).toBe('portrait-pdf');
    expect(sanitizeOgBookFormat('  LANDSCAPE-PDF  ')).toBe('landscape-pdf');
    expect(sanitizeOgBookFormat('Epub')).toBe('epub');

    expect(sanitizeOgBookVolume(undefined)).toBeUndefined();
    expect(sanitizeOgBookVolume(null)).toBeUndefined();
    expect(sanitizeOgBookVolume(Number.NaN)).toBeUndefined();
    expect(sanitizeOgBookVolume(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(sanitizeOgBookVolume(-1)).toBeUndefined();
    expect(sanitizeOgBookVolume(0)).toBeUndefined();
    expect(sanitizeOgBookVolume(1.5)).toBeUndefined();
    expect(sanitizeOgBookVolume(1000)).toBeUndefined();
    expect(sanitizeOgBookVolume('0')).toBeUndefined();
    expect(sanitizeOgBookVolume('-2')).toBeUndefined();
    expect(sanitizeOgBookVolume('1.5')).toBeUndefined();
    expect(sanitizeOgBookVolume('1000')).toBeUndefined();
    expect(sanitizeOgBookVolume('10000')).toBeUndefined();
    expect(sanitizeOgBookVolume('abc')).toBeUndefined();
    expect(sanitizeOgBookVolume(1)).toBe(1);
    expect(sanitizeOgBookVolume(' 42 ')).toBe(42);
    expect(sanitizeOgBookVolume(999)).toBe(999);
    expect(sanitizeOgBookVolume(5, 3)).toBeUndefined();
    expect(sanitizeOgBookVolume('3', 3)).toBe(3);
    expect(sanitizeOgBookVolume(1500, 2000)).toBeUndefined();
    expect(sanitizeOgBookVolume(12, 0)).toBe(12);
  });

  it('validates sanitizeOgReadingSourceId and sanitizeOgReadingPage edge cases', () => {
    expect(sanitizeOgReadingSourceId(null)).toBeUndefined();
    expect(sanitizeOgReadingSourceId('')).toBeUndefined();
    expect(sanitizeOgReadingSourceId('-leading-dash')).toBeUndefined();
    expect(sanitizeOgReadingSourceId('.leading-dot')).toBeUndefined();
    expect(sanitizeOgReadingSourceId('has/slash')).toBeUndefined();
    expect(sanitizeOgReadingSourceId('has space')).toBeUndefined();
    expect(sanitizeOgReadingSourceId(`s${'a'.repeat(128)}`)).toBeUndefined();
    expect(sanitizeOgReadingSourceId('  src-1.2_a:b  ')).toBe('src-1.2_a:b');

    expect(sanitizeOgReadingPage(null)).toBeUndefined();
    expect(sanitizeOgReadingPage(0)).toBeUndefined();
    expect(sanitizeOgReadingPage(-3)).toBeUndefined();
    expect(sanitizeOgReadingPage(1.2)).toBeUndefined();
    expect(sanitizeOgReadingPage(Number.NaN)).toBeUndefined();
    expect(sanitizeOgReadingPage(10000)).toBeUndefined();
    expect(sanitizeOgReadingPage(1)).toBe(1);
    expect(sanitizeOgReadingPage(9999)).toBe(9999);
    expect(sanitizeOgReadingPage('0')).toBeUndefined();
    expect(sanitizeOgReadingPage('01')).toBeUndefined();
    expect(sanitizeOgReadingPage('10000')).toBeUndefined();
    expect(sanitizeOgReadingPage('abc')).toBeUndefined();
    expect(sanitizeOgReadingPage('  17  ')).toBe(17);
  });

  it('handles deleted, malformed, missing, and fallback paths in lookupOgPersonEntity and lookupOgPlaceEntity', async () => {
    const malformedStore: OgEntityStore = {
      getEntity: async (type, id) =>
        type === 'person'
          ? makeStoredRow('person', id, { broken: true })
          : makeStoredRow('place', id, { broken: true }),
    };
    await expect(lookupOgPersonEntity(malformedStore, 'bad')).rejects.toThrow();
    await expect(lookupOgPlaceEntity(malformedStore, 'bad')).rejects.toThrow();

    const deletedViaSlugStore: OgEntityStore = {
      getEntity: async (type, id) =>
        type === 'person'
          ? makeStoredRow('person', id, makePersonData(id, 'Sidney Jones'))
          : makeStoredRow('place', id, makePlaceData(id, 'Harbor Town')),
      getEntityBySlug: async (type) =>
        type === 'person'
          ? makeStoredRow('person', 'p-1', makePersonData('p-1', 'Sidney Jones'), '2026-12-01T00:00:00Z')
          : makeStoredRow('place', 'pl-1', makePlaceData('pl-1', 'Harbor Town'), '2026-12-01T00:00:00Z'),
    };
    expect(await lookupOgPersonEntity(deletedViaSlugStore, 'p-1')).toBeNull();
    expect(await lookupOgPlaceEntity(deletedViaSlugStore, 'pl-1')).toBeNull();

    const deletedFallbackStore: OgEntityStore = {
      getEntity: async (type, id) =>
        type === 'person'
          ? makeStoredRow('person', id, makePersonData(id, 'Sidney Jones'), '2026-12-01T00:00:00Z')
          : makeStoredRow('place', id, makePlaceData(id, 'Harbor Town'), '2026-12-01T00:00:00Z'),
    };
    expect(await lookupOgPersonEntity(deletedFallbackStore, 'p-1')).toBeNull();
    expect(await lookupOgPlaceEntity(deletedFallbackStore, 'pl-1')).toBeNull();

    const missingSlugDoesNotFallback: OgEntityStore = {
      getEntity: vi.fn(async () => makeStoredRow('person', 'p-1', makePersonData('p-1', 'Sidney Jones'))),
      getEntityBySlug: async () => null,
    };
    expect(await lookupOgPersonEntity(missingSlugDoesNotFallback, 'p-1')).toBeNull();
    expect(missingSlugDoesNotFallback.getEntity).not.toHaveBeenCalled();
  });
});

describe('loadReadingsBundleForOg and resolveSafeReadingDocumentForOg', () => {
  it('returns null when readings bundle assetHandler is missing, non-OK, malformed, or throws', async () => {
    expect(await loadReadingsBundleForOg({ origin: ORIGIN })).toBeNull();

    const cancelSpy = vi.fn(async () => undefined);
    expect(
      await loadReadingsBundleForOg({
        origin: ORIGIN,
        assetHandler: {
          fetch: async () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('missing'));
                  controller.close();
                },
                cancel: cancelSpy,
              }),
              { status: 404 }
            ),
        },
      })
    ).toBeNull();
    expect(cancelSpy).toHaveBeenCalledOnce();

    expect(
      await loadReadingsBundleForOg({
        origin: ORIGIN,
        assetHandler: makeJsonAssetHandler({ '/data/readings.json': { bad: true } }),
      })
    ).toBeNull();

    expect(
      await loadReadingsBundleForOg({
        origin: ORIGIN,
        assetHandler: {
          fetch: async () => {
            throw new Error('readings fetch failed');
          },
        },
      })
    ).toBeNull();

    const loaded = await loadReadingsBundleForOg({
      origin: ORIGIN,
      assetHandler: makeJsonAssetHandler({ '/data/readings.json': makeReadingsBundle() }),
    });
    expect(loaded?.documents['src-ledger-1']?.title).toBe('Harbor Ledger 1892');
  });

  it('enforces missing/fail-closed/soft-delete/privacy checks across events, media, narratives, and text', async () => {
    const bundle = makeReadingsBundle();
    const assetHandler = makeJsonAssetHandler({ '/data/readings.json': bundle });

    // Invalid sourceId
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: '../escape',
        assetHandler,
        origin: ORIGIN,
        entityStore: { getEntity: async () => null },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // Missing bundle
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-ledger-1',
        origin: ORIGIN,
        entityStore: { getEntity: async () => null },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // Unknown doc, empty pages, and missing requested page
    const emptyPagesHandler = makeJsonAssetHandler({
      '/data/readings.json': makeReadingsBundle({
        documents: {
          'src-empty': {
            source_id: 'src-empty',
            title: 'Empty',
            author: '',
            provenance: '',
            pages: [],
          },
        },
      }),
    });
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-unknown',
        assetHandler,
        origin: ORIGIN,
        entityStore: { getEntity: async () => null, getLivingPersonIds: async () => new Set() },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-empty',
        assetHandler: emptyPagesHandler,
        origin: ORIGIN,
        entityStore: { getEntity: async () => null, getLivingPersonIds: async () => new Set() },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-ledger-1',
        page: 9,
        assetHandler,
        origin: ORIGIN,
        entityStore: { getEntity: async () => null, getLivingPersonIds: async () => new Set() },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // Missing getLivingPersonIds -> fail closed
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-ledger-1',
        assetHandler,
        origin: ORIGIN,
        entityStore: { getEntity: async () => null },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    // Soft-deleted source -> missing
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-ledger-1',
        assetHandler,
        origin: ORIGIN,
        entityStore: {
          getLivingPersonIds: async () => new Set(),
          getEntity: async (type, id) =>
            type === 'source' && id === 'src-ledger-1'
              ? makeStoredRow(
                  'source',
                  'src-ledger-1',
                  { id: 'src-ledger-1', title: 'Harbor Ledger 1892' },
                  '2026-12-01T00:00:00Z'
                )
              : null,
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // Living IDs exist, neither loadActiveEntitiesByTypes nor loadActiveSnapshot available -> fail closed
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-ledger-1',
        assetHandler,
        origin: ORIGIN,
        entityStore: {
          getLivingPersonIds: async () => new Set(['p-alex']),
          getEntity: async () => null,
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    // Fallback to loadActiveSnapshot + malformed event row -> fail closed
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-ledger-1',
        assetHandler,
        origin: ORIGIN,
        entityStore: {
          getLivingPersonIds: async () => new Set(['p-alex']),
          getEntity: async () => null,
          loadActiveSnapshot: async () => ({
            entities: [makeStoredRow('event', 'ev-bad', { malformed: true })],
            kinship: [],
            head_revision_id: asRevisionId(1),
          }),
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    // Active event mapped via event_page_map with living participant -> redacted
    const mappedHandler = makeJsonAssetHandler({
      '/data/readings.json': makeReadingsBundle({
        event_page_map: { 'ev-mapped': { 'src-ledger-1': 1 } },
      }),
    });
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-ledger-1',
        assetHandler: mappedHandler,
        origin: ORIGIN,
        entityStore: {
          getLivingPersonIds: async () => new Set(['p-alex']),
          getEntity: async () => null,
          loadActiveEntitiesByTypes: async () => ({
            entities: [
              makeStoredRow('event', 'ev-mapped', {
                id: 'ev-mapped',
                type: 'custom',
                title: 'Harbor Event',
                participants: [{ person_id: 'p-alex', role: 'witness' }],
                sources: [],
              }),
            ],
            revisions_count: 1,
            head_revision_id: asRevisionId(1),
          }),
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    // Active event citing source_id directly with living participant -> redacted
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-ledger-1',
        assetHandler,
        origin: ORIGIN,
        entityStore: {
          getLivingPersonIds: async () => new Set(['p-alex']),
          getEntity: async () => null,
          loadActiveEntitiesByTypes: async () => ({
            entities: [
              makeStoredRow('event', 'ev-cite', {
                id: 'ev-cite',
                type: 'custom',
                title: 'Cited Event',
                participants: [{ person_id: 'p-alex', role: 'subject' }],
                sources: [{ source_id: 'src-ledger-1', citation: 'p. 1' }],
              }),
            ],
            revisions_count: 1,
            head_revision_id: asRevisionId(1),
          }),
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    // Active media referencing source_id with living person_ids -> redacted
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-ledger-1',
        assetHandler,
        origin: ORIGIN,
        entityStore: {
          getLivingPersonIds: async () => new Set(['p-alex']),
          getEntity: async () => null,
          loadActiveEntitiesByTypes: async () => ({
            entities: [
              makeStoredRow('media', 'm-bad', { broken: true }),
              makeStoredRow('media', 'm-other', {
                id: 'm-other',
                file: '/media/other.png',
                kind: 'document_scan',
                caption: 'Other',
                source_id: 'src-other',
                person_ids: ['p-alex'],
              }),
              makeStoredRow('media', 'm-living', {
                id: 'm-living',
                file: '/media/scan.png',
                kind: 'document_scan',
                caption: 'Scan',
                source_id: 'src-ledger-1',
                person_ids: ['p-alex'],
              }),
            ],
            revisions_count: 1,
            head_revision_id: asRevisionId(1),
          }),
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    // Active narrative referencing source_id with living person_ids -> redacted
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-ledger-1',
        assetHandler,
        origin: ORIGIN,
        entityStore: {
          getLivingPersonIds: async () => new Set(['p-alex']),
          getEntity: async () => null,
          loadActiveEntitiesByTypes: async () => ({
            entities: [
              makeStoredRow('narrative', 'nar-bad', { broken: true }),
              makeStoredRow('narrative', 'nar-living', {
                id: 'nar-living',
                slug: 'nar-living',
                title: 'Living Note',
                summary: 'S',
                body_md: 'B',
                person_ids: ['p-alex'],
                place_ids: [],
                source_ids: ['src-ledger-1'],
              }),
            ],
            revisions_count: 1,
            head_revision_id: asRevisionId(1),
          }),
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    // Living author literal "Living" is cleared; deleted rows are skipped; image_url trimmed
    const literalLivingAuthor = await resolveSafeReadingDocumentForOg({
      sourceId: 'src-ledger-1',
      assetHandler: makeJsonAssetHandler({
        '/data/readings.json': makeReadingsBundle({
          documents: {
            'src-ledger-1': {
              source_id: 'src-ledger-1',
              title: 'Harbor Ledger 1892',
              author: '  Living  ',
              provenance: 'Archive Box 4',
              pages: [
                {
                  page: 1,
                  label: 'Page 1',
                  file: 'page-1.md',
                  text: 'Safe historical entry.',
                  image_url: '  /readings/ledger-p1.png  ',
                },
              ],
            },
          },
        }),
      }),
      origin: ORIGIN,
      entityStore: {
        getLivingPersonIds: async () => new Set(['p-alex']),
        getEntity: async () => null,
        loadActiveEntitiesByTypes: async () => ({
          entities: [
            makeStoredRow('event', 'ev-del', { broken: true }, '2026-12-01T00:00:00Z'),
            makeStoredRow('narrative', 'nar-other', {
              id: 'nar-other',
              slug: 'nar-other',
              title: 'Unrelated',
              summary: 'S',
              body_md: 'B',
              person_ids: ['p-alex'],
              place_ids: [],
              source_ids: ['src-unrelated'],
            }),
          ],
          revisions_count: 1,
          head_revision_id: asRevisionId(1),
        }),
        getEntitiesBatch: async () => new Map<string, StoredEntityRecord | null>(),
      },
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(literalLivingAuthor).toEqual({
      status: 'ok',
      document: {
        sourceId: 'src-ledger-1',
        title: 'Harbor Ledger 1892',
        author: null,
        provenance: 'Archive Box 4',
        page: 1,
        pageLabel: 'Page 1',
        totalPages: 1,
        excerpt: 'Safe historical entry.',
        imageUrl: '/readings/ledger-p1.png',
      },
    });
  });

  it('redacts readings whose source_id, title, or page label contains a living name and scrubs author, provenance, and excerpt', async () => {
    const livingRow = makeStoredRow(
      'person',
      'p-alex',
      makePersonData('p-alex', 'Alex Garcia', {
        is_living: true,
        birth_edtf: '1992-06-15',
        death_edtf: '',
      })
    );
    const livingStore: OgEntityStore = {
      getLivingPersonIds: async () => new Set(['p-alex']),
      getEntity: async (type, id) => (type === 'person' && id === 'p-alex' ? livingRow : null),
      loadActiveEntitiesByTypes: async () => ({
        entities: [],
        revisions_count: 1,
        head_revision_id: asRevisionId(1),
      }),
      getEntitiesBatch: async (keys) => {
        const out = new Map<string, StoredEntityRecord | null>();
        for (const k of keys) {
          out.set(`${k.entityType}:${k.entityId}`, k.entityId === 'p-alex' ? livingRow : null);
        }
        return out;
      },
    };

    const livingSourceIdHandler = makeJsonAssetHandler({
      '/data/readings.json': makeReadingsBundle({
        documents: {
          'alex-garcia-diary': {
            source_id: 'alex-garcia-diary',
            title: 'Field Notes',
            author: '',
            provenance: '',
            pages: [{ page: 1, label: 'Page 1', file: 'page-1.md', text: 'Notes.' }],
          },
        },
      }),
    });
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'alex-garcia-diary',
        assetHandler: livingSourceIdHandler,
        origin: ORIGIN,
        entityStore: livingStore,
        siteConfig: SITE_CONFIG,
        referenceYear: 2026,
      })
    ).toEqual({ status: 'redacted' });

    const livingPageLabelHandler = makeJsonAssetHandler({
      '/data/readings.json': makeReadingsBundle({
        documents: {
          'src-ledger-1': {
            source_id: 'src-ledger-1',
            title: 'Harbor Ledger 1892',
            author: '',
            provenance: '',
            pages: [{ page: 1, label: 'Margin note by Alex Garcia', file: 'page-1.md', text: 'Notes.' }],
          },
        },
      }),
    });
    expect(
      await resolveSafeReadingDocumentForOg({
        sourceId: 'src-ledger-1',
        assetHandler: livingPageLabelHandler,
        origin: ORIGIN,
        entityStore: livingStore,
        siteConfig: SITE_CONFIG,
        referenceYear: 2026,
      })
    ).toEqual({ status: 'redacted' });

    const scrubbedHandler = makeJsonAssetHandler({
      '/data/readings.json': makeReadingsBundle({
        documents: {
          'src-ledger-1': {
            source_id: 'src-ledger-1',
            title: 'Harbor Ledger 1892',
            author: 'Transcribed by Alex Garcia',
            provenance: 'Lent by Alex Garcia',
            pages: [
              {
                page: 1,
                label: 'Page 1',
                file: 'page-1.md',
                text: 'Scanned for archive by Alex Garcia in 2025.',
              },
            ],
          },
        },
      }),
    });
    const scrubbed = await resolveSafeReadingDocumentForOg({
      sourceId: 'src-ledger-1',
      assetHandler: scrubbedHandler,
      origin: ORIGIN,
      entityStore: livingStore,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(scrubbed.status).toBe('ok');
    if (scrubbed.status === 'ok') {
      expect(scrubbed.document.author).toBeNull();
      expect(scrubbed.document.provenance).toBeNull();
      expect(scrubbed.document.excerpt).not.toContain('Alex Garcia');
    }
  });
});

describe('resolveSafeStoryForOg and resolvePluginOgContentForRoute edge branches', () => {
  it('handles literal Living author, missing personId in livingIds, cutoff-window redaction, and no personId', async () => {
    const assetFor = (payload: Record<string, unknown>) =>
      makeJsonAssetHandler({ '/stories/harbor-letters.story.json': payload });

    const missingButLiving = await resolveSafeStoryForOg({
      slug: 'harbor-letters',
      assetHandler: assetFor(makeStoryPayload({ personId: 'p-alex' })),
      origin: ORIGIN,
      entityStore: {
        getLivingPersonIds: async () => new Set(['p-alex']),
        getEntity: async () => null,
      },
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(missingButLiving).toEqual({ status: 'redacted' });

    // Not flagged is_living: true, yet birth_edtf 1990 with no death_edtf hits cutoff window
    const cutoffPerson = await resolveSafeStoryForOg({
      slug: 'harbor-letters',
      assetHandler: assetFor(makeStoryPayload({ personId: 'p-taylor' })),
      origin: ORIGIN,
      entityStore: {
        getLivingPersonIds: async () => new Set(),
        getEntity: async (type, id) =>
          type === 'person' && id === 'p-taylor'
            ? makeStoredRow(
                'person',
                'p-taylor',
                makePersonData('p-taylor', 'Taylor Brown', {
                  is_living: false,
                  birth_edtf: '1990-02-20',
                  death_edtf: '',
                })
              )
            : null,
      },
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(cutoffPerson).toEqual({ status: 'redacted' });

    // Unresolved personId + author literal "Living" + blank beat asset ignored
    const noPerson = await resolveSafeStoryForOg({
      slug: 'harbor-letters',
      assetHandler: assetFor(
        makeStoryPayload({
          personId: 'p-not-in-store',
          author: 'Living',
          beats: [
            {
              id: 'b-1',
              key: 'open',
              title: 'Open',
              body: 'Text',
              caption: 'Cap',
              citationIds: [],
            },
          ],
        })
      ),
      origin: ORIGIN,
      entityStore: { getEntity: async () => null },
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(noPerson.status).toBe('ok');
    if (noPerson.status === 'ok') {
      expect(noPerson.story.person).toBeNull();
      expect(noPerson.story.author).toBeNull();
      expect(noPerson.story.coverMediaCandidates).toEqual([]);
    }
  });

  it('handles missing plugins/ports, books empty slug, getLivingPersonIds error, pluginDb, recipeJsonLd scrubbing, and coverPreviewUrl validation', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    const { sidney, taylor } = await seedStandardPeople(ports);

    // Missing plugins or ports
    expect(
      await resolvePluginOgContentForRoute({
        kind: 'recipe',
        slug: 'pie',
        siteConfig: SITE_CONFIG,
        mode: 'public',
      })
    ).toBeNull();
    expect(
      await resolvePluginOgContentForRoute({
        kind: 'recipe',
        slug: 'pie',
        plugins: [makePlugin('p')],
        siteConfig: SITE_CONFIG,
        mode: 'public',
      })
    ).toBeNull();

    // Only plugins without resolveOgContent
    expect(
      await resolvePluginOgContentForRoute({
        kind: 'recipe',
        slug: 'pie',
        plugins: [makePlugin('no-resolver')],
        ports,
        siteConfig: SITE_CONFIG,
        mode: 'public',
        clock: CLOCK,
      })
    ).toBeNull();

    // getLivingPersonIds throws -> fail closed (null)
    const throwingRepoPorts = {
      ...ports,
      repository: {
        ...ports.repository,
        getLivingPersonIds: async () => {
          throw new Error('d1 down');
        },
      },
    };
    expect(
      await resolvePluginOgContentForRoute({
        kind: 'books',
        slug: '',
        plugins: [
          makePlugin('books', {
            resolveOgContent: async () => ({ kind: 'books', slug: 'books', title: 'Should Not Run' }),
          }),
        ],
        ports: throwingRepoPorts,
        siteConfig: SITE_CONFIG,
        mode: 'public',
        clock: CLOCK,
      })
    ).toBeNull();

    // pluginDatabaseFactory wired and format/volume/canonicalUrl forwarded for kind="books" with empty slug
    const fakePluginDb = { query: vi.fn() } as unknown as PluginDatabasePort;
    const pluginDbFactory: PluginDatabaseFactory = {
      adapterKind: 'memory',
      forPlugin: vi.fn(() => fakePluginDb),
    };
    const capturedCtx: PluginOgResolveContext[] = [];
    const booksResult = await resolvePluginOgContentForRoute({
      kind: 'books',
      slug: '',
      format: 'epub',
      volume: 2,
      canonicalUrl: `${ORIGIN}/books`,
      plugins: [
        makePlugin('books', {
          databaseNamespace: 'book_ns',
          resolveOgContent: async (ctx) => {
            capturedCtx.push(ctx);
            return {
              title: 'Jones Family Book',
              summary: 'Public edition.',
              coverPreviewUrl: '/books/cover-v2.png',
            };
          },
        }),
      ],
      ports: { ...ports, pluginDatabaseFactory: pluginDbFactory },
      siteConfig: SITE_CONFIG,
      mode: 'public',
      clock: CLOCK,
    });
    expect(pluginDbFactory.forPlugin).toHaveBeenCalledWith('books', 'book_ns');
    expect(capturedCtx[0]?.pluginDb).toBe(fakePluginDb);
    expect(capturedCtx[0]?.format).toBe('epub');
    expect(capturedCtx[0]?.volume).toBe(2);
    expect(capturedCtx[0]?.canonicalUrl).toBe(`${ORIGIN}/books`);
    expect(booksResult?.coverPreviewUrl).toBe('/books/cover-v2.png');

    // Unsafe coverPreviewUrl is stripped to null
    const unsafeCover = await resolvePluginOgContentForRoute({
      kind: 'books',
      slug: '',
      plugins: [
        makePlugin('books', {
          resolveOgContent: async () => ({
            title: 'Jones Family Book',
            coverPreviewUrl: 'https://evil.example.com/pixel.png',
          }),
        }),
      ],
      ports,
      siteConfig: SITE_CONFIG,
      mode: 'public',
      clock: CLOCK,
    });
    expect(unsafeCover?.coverPreviewUrl).toBeNull();

    // Cutoff-redacted attributedPerson provided inline skips getEntity and redacts attribution
    const getEntitySpy = vi.spyOn(ports.repository, 'getEntity');
    const inlineRedacted = await resolvePluginOgContentForRoute({
      kind: 'recipe',
      slug: 'tart',
      plugins: [
        makePlugin('recipes', {
          resolveOgContent: async () => ({
            title: 'Berry Tart',
            attributedPersonId: taylor.id,
            attributedPerson: taylor,
            attributedPersonName: taylor.full_name,
            coverPreviewUrl: '/api/recipes/tart.png',
          }),
        }),
      ],
      ports,
      siteConfig: SITE_CONFIG,
      mode: 'public',
      clock: CLOCK,
    });
    expect(getEntitySpy).not.toHaveBeenCalledWith('person', taylor.id);
    expect(inlineRedacted?.attributedPersonRedacted).toBe(true);
    expect(inlineRedacted?.coverPreviewUrl).toBeNull();

    // recipeJsonLd scrubbing: string & object ingredients/steps, tags, servings, and authorRedacted flag
    const scrubbedRecipe = await resolvePluginOgContentForRoute({
      kind: 'recipe',
      slug: 'chowder',
      plugins: [
        makePlugin('recipes', {
          resolveOgContent: async () => ({
            title: 'Clam Chowder',
            summary: 'Made with Alex Garcia.',
            attributedPersonId: sidney.id,
            attributedPerson: sidney,
            attributedPersonName: sidney.full_name,
            recipeJsonLd: {
              slug: 'chowder',
              title: 'Fallback Title',
              description: 'Fallback description',
              ingredients: [
                '2 cups clams',
                '   ',
                'Alex Garcia',
                { quantity: '1', unit: 'cup', item: 'cream', note: 'from Alex Garcia', group: 'Base' },
                { quantity: '1', unit: 'pinch', item: '   ', note: '', group: '' },
              ],
              steps: [
                'Simmer gently.',
                '   ',
                'Alex Garcia',
                { instruction: 'Stir with Alex Garcia spoon.', note: 'Note for Alex Garcia' },
                { instruction: '   ', note: '' },
              ],
              servings: 'Serves 4',
              tags: ['heirloom', 'Alex Garcia', '  '],
              authorRedacted: true,
            },
          }),
        }),
      ],
      ports,
      siteConfig: SITE_CONFIG,
      mode: 'public',
      clock: CLOCK,
    });
    const ld = scrubbedRecipe?.recipeJsonLd;
    expect(ld?.authorRedacted).toBe(true);
    expect(ld?.authorPerson).toBeNull();
    expect(ld?.authorName).toBeNull();
    expect(ld?.servings).toBe('Serves 4');
    expect(ld?.tags).toEqual(['heirloom', 'Living']);
    expect(ld?.ingredients).toEqual([
      '2 cups clams',
      'Living',
      { quantity: '1', unit: 'cup', item: 'cream', note: 'from Living', group: 'Base' },
    ]);
    expect(ld?.steps).toEqual([
      'Simmer gently.',
      'Living',
      { instruction: 'Stir with Living spoon.', note: 'Note for Living' },
    ]);
    expect(JSON.stringify(ld)).not.toContain('Alex Garcia');
  });
});

describe('ogPreviewKey helpers, serialization, signing, and verification', () => {
  it('validates preview key shape and appends ?og= with proper separator and encoding', () => {
    const validKey = `v1.${'A'.repeat(43)}`;
    expect(isWellFormedOgPreviewKey(null)).toBe(false);
    expect(isWellFormedOgPreviewKey(undefined)).toBe(false);
    expect(isWellFormedOgPreviewKey(`v2.${'A'.repeat(43)}`)).toBe(false);
    expect(isWellFormedOgPreviewKey(`v1.${'A'.repeat(42)}`)).toBe(false);
    expect(isWellFormedOgPreviewKey(`v1.${'!'.repeat(43)}`)).toBe(false);
    expect(isWellFormedOgPreviewKey(validKey)).toBe(true);

    expect(appendOgPreviewKeyToUrl('/person/p-sidney', validKey)).toBe(
      `/person/p-sidney?og=${encodeURIComponent(validKey)}`
    );
    expect(appendOgPreviewKeyToUrl('/map?year=1890', 'v1.a+b/c=')).toBe('/map?year=1890&og=v1.a%2Bb%2Fc%3D');
  });

  it('serializes canonical targets and filters invalid or conflicting query parameters', () => {
    const bareTargets: readonly [OgPreviewTarget, string][] = [
      [{ kind: 'person', id: '  p-sidney  ' }, 'person:p-sidney'],
      [{ kind: 'place', id: '  pl-1  ' }, 'place:pl-1'],
      [{ kind: 'story', slug: '  harbor-letters  ' }, 'story:harbor-letters'],
      [{ kind: 'recipe', slug: '  chowder  ' }, 'recipe:chowder'],
      [{ kind: 'stories' }, 'stories'],
      [{ kind: 'recipes' }, 'recipes'],
      [{ kind: 'podcast' }, 'podcast'],
      [{ kind: 'places' }, 'places'],
    ];
    for (const [target, expected] of bareTargets) {
      expect(ogPreviewTargetToSearchParams(target)).toBeUndefined();
      expect(serializeOgPreviewTarget(target)).toBe(expected);
    }

    expect(serializeOgPreviewTarget({ kind: 'tree', focus: 'p-sidney', branch: 'western' })).toBe(
      'tree?branch=western&focus=p-sidney'
    );
    expect(
      serializeOgPreviewTarget({
        kind: 'map',
        year: '1892',
        era: 'pioneer',
        place: 'pl-1',
        person: 'p-sidney',
      })
    ).toBe('map?era=pioneer&person=p-sidney&place=pl-1&year=1892');
    expect(serializeOgPreviewTarget({ kind: 'map', year: '9999' })).toBe('map');
    expect(serializeOgPreviewTarget({ kind: 'kinship', from: 'p-sidney', to: 'p-zhang' })).toBe(
      'kinship?from=p-sidney&to=p-zhang'
    );
    expect(serializeOgPreviewTarget({ kind: 'time', year: '1888', era: 'pioneer' })).toBe(
      'time?era=pioneer&year=1888'
    );
    // Evidence: valid read drops tab; invalid read drops page and preserves valid tab
    expect(serializeOgPreviewTarget({ kind: 'evidence', read: 'src-1', page: 3, tab: 'sources' })).toBe(
      'evidence?page=3&read=src-1'
    );
    expect(serializeOgPreviewTarget({ kind: 'evidence', read: 'src-1', page: 0 })).toBe(
      'evidence?read=src-1'
    );
    expect(serializeOgPreviewTarget({ kind: 'evidence', read: '../bad', page: 3, tab: 'sources' })).toBe(
      'evidence?tab=sources'
    );
    expect(serializeOgPreviewTarget({ kind: 'evidence', tab: 'not-a-tab' })).toBe('evidence');
    expect(serializeOgPreviewTarget({ kind: 'media', id: ' m-1 ', callout: ' top ' })).toBe(
      'media:m-1?callout=top'
    );
    expect(serializeOgPreviewTarget({ kind: 'books', format: 'epub', volume: 2 })).toBe(
      'books?format=epub&volume=2'
    );
    expect(serializeOgPreviewTarget({ kind: 'books', volume: 0 })).toBe('books');
  });

  it('signs, verifies, rejects tampering/wrong targets, and rotates secrets via previousSessionSecret', async () => {
    const target: OgPreviewTarget = { kind: 'person', id: 'p-sidney' };
    const key = await signOgPreviewKey(target, SECRET);
    expect(isWellFormedOgPreviewKey(key)).toBe(true);

    expect(await verifyOgPreviewKey({ key, target, sessionSecret: SECRET })).toBe(true);
    expect(await verifyOgPreviewKey({ key: 'bad-key', target, sessionSecret: SECRET })).toBe(false);
    expect(
      await verifyOgPreviewKey({
        key,
        target: { kind: 'person', id: 'p-zhang' },
        sessionSecret: SECRET,
      })
    ).toBe(false);

    // Tamper last character (handle edge case where last char is already 'A')
    const last = key.slice(-1);
    const tampered = `${key.slice(0, -1)}${last === 'A' ? 'B' : 'A'}`;
    expect(await verifyOgPreviewKey({ key: tampered, target, sessionSecret: SECRET })).toBe(false);

    // Secret rotation
    const prevKey = await signOgPreviewKey(target, PREV_SECRET);
    expect(await verifyOgPreviewKey({ key: prevKey, target, sessionSecret: SECRET })).toBe(false);
    expect(
      await verifyOgPreviewKey({
        key: prevKey,
        target,
        sessionSecret: SECRET,
        previousSessionSecret: '',
      })
    ).toBe(false);
    expect(
      await verifyOgPreviewKey({
        key: prevKey,
        target,
        sessionSecret: SECRET,
        previousSessionSecret: PREV_SECRET,
      })
    ).toBe(true);
  });

  it('evaluates isPersonLivingForOg with explicit and fallback referenceYear', () => {
    expect(
      isPersonLivingForOg({ is_living: true, birth_edtf: '1880', death_edtf: '1950' }, SITE_CONFIG, CLOCK)
    ).toBe(true);
    expect(
      isPersonLivingForOg({ is_living: false, birth_edtf: '1990', death_edtf: '' }, SITE_CONFIG, CLOCK)
    ).toBe(true);
    expect(
      isPersonLivingForOg({ is_living: false, birth_edtf: '1880', death_edtf: '1950' }, SITE_CONFIG, CLOCK)
    ).toBe(false);

    const noRefYearConfig: KinloomSiteConfig = {
      ...SITE_CONFIG,
      privacy: { ...SITE_CONFIG.privacy, referenceYear: undefined },
    };
    expect(
      isPersonLivingForOg({ is_living: false, birth_edtf: '1995', death_edtf: '' }, noRefYearConfig, CLOCK)
    ).toBe(true);
  });

  it('assembles metadata via resolveOgMetadataFromPreviewTarget with optional referenceYear, redaction, and kinship overrides', () => {
    const historicalPerson = makePersonData('p-sidney', 'Sidney Jones') as unknown as RawPerson;
    const borderlinePerson = makePersonData('p-alex', 'Alex Garcia', {
      is_living: false,
      birth_edtf: '1925',
      death_edtf: '',
    }) as unknown as RawPerson;
    const livingPerson = makePersonData('p-zhang', 'Zhang Wei', {
      is_living: true,
      birth_edtf: '1995',
      death_edtf: '',
    }) as unknown as RawPerson;

    const historicalMeta = resolveOgMetadataFromPreviewTarget({
      resolved: {
        status: 'eligible',
        target: { kind: 'person', id: historicalPerson.id },
        person: historicalPerson,
      },
      siteConfig: SITE_CONFIG,
    });
    expect(historicalMeta.redacted).toBe(false);
    expect(historicalMeta.title).toContain('Sidney Jones');

    const redactedMeta = resolveOgMetadataFromPreviewTarget({
      resolved: {
        status: 'eligible',
        target: { kind: 'person', id: livingPerson.id },
        person: livingPerson,
      },
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(redactedMeta.redacted).toBe(true);
    expect(redactedMeta.title).not.toContain('Zhang Wei');

    const noRefYearConfig: KinloomSiteConfig = {
      ...SITE_CONFIG,
      privacy: { ...SITE_CONFIG.privacy, referenceYear: undefined },
    };
    const redactedAt2025 = resolveOgMetadataFromPreviewTarget({
      resolved: {
        status: 'eligible',
        target: { kind: 'person', id: borderlinePerson.id },
        person: borderlinePerson,
      },
      siteConfig: noRefYearConfig,
      referenceYear: 2025,
    });
    expect(redactedAt2025.redacted).toBe(true);

    const unredactedAt2030 = resolveOgMetadataFromPreviewTarget({
      resolved: {
        status: 'eligible',
        target: { kind: 'person', id: borderlinePerson.id },
        person: borderlinePerson,
      },
      siteConfig: noRefYearConfig,
      referenceYear: 2030,
    });
    expect(unredactedAt2030.redacted).toBe(false);
    expect(unredactedAt2030.title).toContain('Alex Garcia');

    const kinshipOverrideMeta = resolveOgMetadataFromPreviewTarget({
      resolved: {
        status: 'eligible',
        target: { kind: 'kinship', from: historicalPerson.id, to: borderlinePerson.id },
        fromPerson: historicalPerson,
        toPerson: borderlinePerson,
        kinship: {
          connected: false,
          stepCount: 0,
        },
      },
      siteConfig: SITE_CONFIG,
      kinship: {
        connected: true,
        stepCount: 1,
        headline: 'Sidney Jones is the parent of Alex Garcia',
        relationshipLabel: 'parent',
      },
      referenceYear: 2030,
    });
    expect(kinshipOverrideMeta.redacted).toBe(false);
    expect(kinshipOverrideMeta.title).toContain('Sidney Jones is the parent of Alex Garcia');
    expect(kinshipOverrideMeta.description).toContain('1 step');
  });

  it('conditionally enriches kinship metadata in resolveVerifiedOgPreviewMetadata', async () => {
    const parentPerson = makePersonData('p-sidney', 'Sidney Jones', {
      birth_edtf: '1870',
      death_edtf: '1940',
    }) as unknown as RawPerson;
    const childPerson = makePersonData('p-alex', 'Alex Garcia', {
      birth_edtf: '1898',
      death_edtf: '1970',
    }) as unknown as RawPerson;

    const loadActiveKinshipEdges = vi.fn(async () => ({
      head_revision_id: asRevisionId(1),
      edges: [
        {
          from: parentPerson.id,
          to: childPerson.id,
          relation: 'child' as const,
        },
        {
          from: childPerson.id,
          to: parentPerson.id,
          relation: 'parent' as const,
        },
      ],
    }));
    const kinshipStore: OgEntityStore = {
      getEntity: async () => null,
      loadActiveKinshipEdges,
      getLivingPersonIds: async () => new Set<string>(),
    };

    const enrichedMeta = await resolveVerifiedOgPreviewMetadata({
      resolved: {
        status: 'eligible',
        target: { kind: 'kinship', from: parentPerson.id, to: childPerson.id },
        fromPerson: parentPerson,
        toPerson: childPerson,
      },
      entityStore: kinshipStore,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(loadActiveKinshipEdges).toHaveBeenCalledTimes(1);
    expect(enrichedMeta.redacted).toBe(false);
    expect(enrichedMeta.title).toContain('Sidney Jones');
    expect(enrichedMeta.title).toContain('Alex Garcia');
    expect(enrichedMeta.description).toContain('1 step');

    loadActiveKinshipEdges.mockClear();

    const nonKinshipMeta = await resolveVerifiedOgPreviewMetadata({
      resolved: {
        status: 'eligible',
        target: { kind: 'person', id: parentPerson.id },
        person: parentPerson,
      },
      entityStore: kinshipStore,
      siteConfig: SITE_CONFIG,
    });
    expect(loadActiveKinshipEdges).not.toHaveBeenCalled();
    expect(nonKinshipMeta.redacted).toBe(false);
    expect(nonKinshipMeta.title).toContain('Sidney Jones');

    const incompleteKinshipMeta = await resolveVerifiedOgPreviewMetadata({
      resolved: {
        status: 'eligible',
        target: { kind: 'kinship' },
      },
      entityStore: kinshipStore,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(loadActiveKinshipEdges).not.toHaveBeenCalled();
    expect(incompleteKinshipMeta.redacted).toBe(false);
  });
});

describe('resolveOgPreviewTargetForPath route validation, privacy, and plugin branches', () => {
  it('rejects unsafe pathnames and malformed/traversal path segments', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    const unsafePaths = [
      'no-leading-slash',
      '/tree//extra',
      '/tree\\bad',
      '/tree\u0007',
      '/./tree',
      '/../tree',
      '/person/%E0%A4%A',
      '/person/%20%20',
      `/person/${'a'.repeat(129)}`,
      '/person/%2e',
      '/person/%2e%2e',
      '/person/a%2fb',
      '/person/a%5cb',
      '/person/a%3fb',
      '/person/a%23b',
      '/person/a%07b',
      '/place/%E0%A4%A',
      '/media/%E0%A4%A',
      '/stories/%E0%A4%A',
      '/recipes/%E0%A4%A',
      '/unknown/route',
    ];
    for (const pathname of unsafePaths) {
      const res = await resolveOgPreviewTargetForPath({
        pathname,
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      });
      expect(res, pathname).toEqual({ status: 'ineligible' });
    }
  });

  it('resolves /tree, /map, /kinship, /time, /stories, /recipes, /podcast, /places with living refusal', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    const { sidney, zhang, alex } = await seedStandardPeople(ports);
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Morgan Lee', author_type: 'human' },
      nowIso: CLOCK.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-harbor',
          slug: 'harbor-town',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: makePlaceData('pl-harbor', 'Harbor Town'),
          summary: 'Seed place',
        },
      ],
    });

    // Trailing slash normalized
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/stories/',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'eligible', target: { kind: 'stories' } });
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/recipes',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'eligible', target: { kind: 'recipes' } });
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/podcast',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'eligible', target: { kind: 'podcast' } });
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/places',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'eligible', target: { kind: 'places' } });

    // /tree
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/tree',
        searchParams: new URLSearchParams({ focus: alex.slug, branch: 'western' }),
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'living' });
    const treeOk = await resolveOgPreviewTargetForPath({
      pathname: '/tree',
      searchParams: new URLSearchParams({ focus: sidney.slug, branch: 'western' }),
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
    });
    expect(treeOk.status).toBe('eligible');
    if (treeOk.status === 'eligible') {
      expect(treeOk.target).toEqual({ kind: 'tree', focus: sidney.id, branch: 'western' });
      expect(treeOk.focusPerson?.id).toBe(sidney.id);
    }

    // /map
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/map',
        searchParams: new URLSearchParams({ person: alex.id }),
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'living' });
    const mapOk = await resolveOgPreviewTargetForPath({
      pathname: '/map',
      searchParams: new URLSearchParams({
        person: sidney.slug,
        place: 'harbor-town',
        era: 'pioneer',
        year: '1888',
      }),
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
    });
    expect(mapOk.status).toBe('eligible');
    if (mapOk.status === 'eligible') {
      expect(mapOk.target).toEqual({
        kind: 'map',
        person: sidney.id,
        place: 'pl-harbor',
        era: 'pioneer',
        year: '1888',
      });
    }

    // /kinship
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/kinship',
        searchParams: new URLSearchParams({ from: sidney.id, to: alex.id }),
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'living' });
    const kinshipOneSide = await resolveOgPreviewTargetForPath({
      pathname: '/kinship',
      searchParams: new URLSearchParams({ from: sidney.id, to: 'missing' }),
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
    });
    expect(kinshipOneSide).toEqual({ status: 'eligible', target: { kind: 'kinship' } });
    const kinshipSkipped = await resolveOgPreviewTargetForPath({
      pathname: '/kinship',
      searchParams: new URLSearchParams({ from: sidney.id, to: zhang.id }),
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
      skipExpensiveEnrichment: true,
    });
    expect(kinshipSkipped.status).toBe('eligible');
    if (kinshipSkipped.status === 'eligible') {
      expect(kinshipSkipped.target).toEqual({ kind: 'kinship', from: sidney.id, to: zhang.id });
      expect(kinshipSkipped.kinship).toBeUndefined();
    }

    // /time
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/time',
        searchParams: new URLSearchParams({ year: '1892', era: 'pioneer' }),
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'eligible', target: { kind: 'time', year: '1892', era: 'pioneer' } });
  });

  it('resolves /evidence, /books, /media, /person, /place, /stories/:slug, and /recipes/:slug branches', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    const { sidney, alex } = await seedStandardPeople(ports);
    const safeMedia: MediaItem = {
      id: 'm-safe',
      file: '/media/safe.png',
      kind: 'document_scan',
      caption: 'Harbor map scan',
      person_id: sidney.id,
      callouts: [{ id: 'north-dock', label: 'North Dock', bbox: [0.1, 0.1, 0.3, 0.2] }],
    };
    const livingMedia: MediaItem = {
      id: 'm-living',
      file: '/media/living.png',
      kind: 'portrait',
      caption: 'Living photo',
      person_id: alex.id,
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Morgan Lee', author_type: 'human' },
      nowIso: CLOCK.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'media',
          entity_id: safeMedia.id,
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(safeMedia),
          summary: 'Seed safe media',
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: livingMedia.id,
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(livingMedia),
          summary: 'Seed living media',
        },
      ],
    });

    const assetHandler = makeJsonAssetHandler({
      '/data/readings.json': makeReadingsBundle(),
      '/stories/harbor-letters.story.json': makeStoryPayload(),
      '/stories/living-story.story.json': makeStoryPayload({
        id: 'nar-living',
        slug: 'living-story',
        personId: alex.id,
      }),
    });

    // /evidence with read validation and tab fallback
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/evidence',
        searchParams: new URLSearchParams({ read: '../bad' }),
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        assetHandler,
        origin: ORIGIN,
      })
    ).toEqual({ status: 'ineligible' });
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/evidence',
        searchParams: new URLSearchParams({ read: 'src-ledger-1', page: 'abc' }),
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        assetHandler,
        origin: ORIGIN,
      })
    ).toEqual({ status: 'ineligible' });
    const evidenceRead = await resolveOgPreviewTargetForPath({
      pathname: '/evidence',
      searchParams: new URLSearchParams({ read: 'src-ledger-1', page: '2' }),
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
      assetHandler,
      origin: ORIGIN,
    });
    expect(evidenceRead.status).toBe('eligible');
    if (evidenceRead.status === 'eligible') {
      expect(evidenceRead.target).toEqual({ kind: 'evidence', read: 'src-ledger-1', page: 2 });
      expect(evidenceRead.readingDocument?.page).toBe(2);
    }
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/evidence',
        searchParams: new URLSearchParams({ tab: 'sources' }),
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'eligible', target: { kind: 'evidence', tab: 'sources' } });

    // /books in private mode ignores plugin; public mode clamps volume against epubTotalVolumes
    const bookPlugin = makePlugin('books', {
      resolveOgContent: async () => ({
        title: 'Jones Book',
        bookMetadata: {
          edition: 'public',
          totalVolumes: 5,
          epubTotalVolumes: 2,
          totalPeople: 10,
        },
      }),
    });
    const booksPrivate = await resolveOgPreviewTargetForPath({
      pathname: '/books',
      searchParams: new URLSearchParams({ format: 'epub', volume: '4' }),
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
      mode: 'private',
      plugins: [bookPlugin],
      ports,
    });
    expect(booksPrivate).toEqual({
      status: 'eligible',
      target: { kind: 'books', format: 'epub', volume: 4 },
    });
    const booksPublicClamped = await resolveOgPreviewTargetForPath({
      pathname: '/books',
      searchParams: new URLSearchParams({ format: 'epub', volume: '4' }),
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
      mode: 'public',
      origin: ORIGIN,
      plugins: [bookPlugin],
      ports,
    });
    expect(booksPublicClamped.status).toBe('eligible');
    if (booksPublicClamped.status === 'eligible') {
      expect(booksPublicClamped.target).toEqual({ kind: 'books', format: 'epub' });
      expect(booksPublicClamped.book?.totalVolumes).toBe(5);
    }

    // /media/:id
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/media/m-living',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'living' });
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/media/m-missing',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'ineligible' });
    const mediaOk = await resolveOgPreviewTargetForPath({
      pathname: '/media/m-safe',
      searchParams: new URLSearchParams({ callout: 'north-dock' }),
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
    });
    expect(mediaOk.status).toBe('eligible');
    if (mediaOk.status === 'eligible') {
      expect(mediaOk.target).toEqual({ kind: 'media', id: 'm-safe', callout: 'north-dock' });
    }

    // /person/:id (missing, living, deceased + living item, deceased + safe item)
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/person/missing',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'ineligible' });
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: `/person/${alex.slug}`,
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'living' });
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: `/person/${sidney.slug}`,
        searchParams: new URLSearchParams({ item: 'm-living' }),
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'living' });
    const personWithMedia = await resolveOgPreviewTargetForPath({
      pathname: `/person/${sidney.slug}`,
      searchParams: new URLSearchParams({ item: 'm-safe' }),
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
    });
    expect(personWithMedia.status).toBe('eligible');
    if (personWithMedia.status === 'eligible') {
      expect(personWithMedia.target).toEqual({ kind: 'media', id: 'm-safe' });
      expect(personWithMedia.person?.id).toBe(sidney.id);
    }

    // /place/:id missing
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/place/missing',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
      })
    ).toEqual({ status: 'ineligible' });

    // /stories/:slug (missing, redacted, ok)
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/stories/missing-story',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        assetHandler,
        origin: ORIGIN,
      })
    ).toEqual({ status: 'ineligible' });
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/stories/living-story',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        assetHandler,
        origin: ORIGIN,
      })
    ).toEqual({ status: 'living' });
    const storyOk = await resolveOgPreviewTargetForPath({
      pathname: '/stories/harbor-letters',
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
      assetHandler,
      origin: ORIGIN,
    });
    expect(storyOk.status).toBe('eligible');
    if (storyOk.status === 'eligible') {
      expect(storyOk.target).toEqual({ kind: 'story', slug: 'harbor-letters' });
    }

    // /recipes/:slug (no plugin, redacted flag, living attribution, ok, living item)
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/recipes/chowder',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        plugins: [],
        ports,
      })
    ).toEqual({ status: 'ineligible' });
    const redactedRecipePlugin = makePlugin('recipes', {
      resolveOgContent: async ({ slug }) =>
        slug === 'redacted-flag'
          ? { title: 'Hidden', attributedPersonRedacted: true }
          : {
              title: 'Harbor Chowder',
              summary: 'Warm bowl.',
              attributedPersonId: sidney.id,
              sourceEra: '1892',
              course: 'soup',
            },
    });
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/recipes/redacted-flag',
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        plugins: [redactedRecipePlugin],
        ports,
      })
    ).toEqual({ status: 'living' });
    expect(
      await resolveOgPreviewTargetForPath({
        pathname: '/recipes/chowder',
        searchParams: new URLSearchParams({ item: 'm-living' }),
        entityStore: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        plugins: [redactedRecipePlugin],
        ports,
      })
    ).toEqual({ status: 'living' });
    const recipeOk = await resolveOgPreviewTargetForPath({
      pathname: '/recipes/chowder',
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
      plugins: [redactedRecipePlugin],
      ports,
    });
    expect(recipeOk.status).toBe('eligible');
    if (recipeOk.status === 'eligible') {
      expect(recipeOk.target).toEqual({ kind: 'recipe', slug: 'chowder' });
      expect(recipeOk.recipe?.attributedPersonName).toBeNull();
    }
  });

  it('strips malformed/unclosed head tags and parameterized RSS/JSON-LD tags in rewriteHtmlHeadWithOgTags', () => {
    const replacement = '<title>Replaced</title>';
    const htmlWithParameterizedTags = [
      '<html><head>',
      '<link rel="alternate" type="application/rss+xml; charset=utf-8" href="/feed.xml">',
      '<link rel="stylesheet" href="/app.css">',
      '<link href="/bare.css">',
      '<script type="application/ld+json; charset=utf-8">{"@type":"WebSite"}</script>',
      '<script type="text/javascript">window.x=1;</script>',
      '<script>window.y=2;</script>',
      '<meta =bad name="description" content="old">',
      '</head><body></body></html>',
    ].join('\n');
    const rewritten = rewriteHtmlHeadWithOgTags(htmlWithParameterizedTags, replacement);
    expect(rewritten).toContain('<title>Replaced</title>');
    expect(rewritten).toContain('<link rel="stylesheet" href="/app.css">');
    expect(rewritten).toContain('<script type="text/javascript">window.x=1;</script>');
    expect(rewritten).not.toContain('application/rss+xml');
    expect(rewritten).not.toContain('application/ld+json');

    const unclosedHead =
      '<html><head><title unclosed<link rel="canonical"<script type="application/ld+json"<meta name="x"</head></html>';
    const rewrittenUnclosed = rewriteHtmlHeadWithOgTags(unclosedHead, replacement);
    expect(rewrittenUnclosed).toContain('<title>Replaced</title>');

    const unclosedClosingTags =
      '<html><head><title>No Close<script type="application/ld+json">{"a":1}</head></html>';
    expect(rewriteHtmlHeadWithOgTags(unclosedClosingTags, replacement)).toContain('<title>Replaced</title>');
  });

  it('covers canonical query and route branches in resolveRouteHeadTagsBlock', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Morgan Lee', author_type: 'human' },
      nowIso: CLOCK.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-sidney',
          slug: 'sidney-jones',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: makePersonData('p-sidney', 'Sidney Jones'),
          summary: 'Seed person',
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'm-harbor',
          slug: 'm-harbor',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'm-harbor',
            slug: 'm-harbor',
            title: 'Harbor Pier',
            media_type: 'photo',
            url: '/media/harbor.jpg',
            person_ids: ['p-sidney'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
            tags: [],
          },
          summary: 'Seed media',
        },
      ],
    });

    for (const urlPath of [
      '/kinship',
      '/media/m-harbor',
      '/books?format=pdf',
      '/podcast',
      '/evidence?tab=sources',
    ]) {
      const tags = await resolveRouteHeadTagsBlock({
        url: new URL(urlPath, ORIGIN),
        siteConfig: SITE_CONFIG,
        entityStore: ports.repository,
        clock: CLOCK,
        mode: 'public',
        principal: { kind: 'anonymous' },
      });
      expect(tags).toContain('<title>');
    }

    for (const skippedPath of ['/privacy', '/invite', '/invite/token/extra']) {
      expect(
        await resolveRouteHeadTagsBlock({
          url: new URL(skippedPath, ORIGIN),
          siteConfig: SITE_CONFIG,
          entityStore: ports.repository,
          clock: CLOCK,
          mode: 'public',
          principal: { kind: 'anonymous' },
        })
      ).toBeNull();
    }

    // Exercise createPublicPodcastSeoEpisodeCache edge branches (headRevisionId <= 0, cache hit, reset, eviction)
    let mockHeadRev = 0;
    const mockRepo = {
      ...ports.repository,
      getHeadRevisionId: async () => asRevisionId(mockHeadRev),
      loadActiveEntitiesByTypes: async () => ({
        head_revision_id: asRevisionId(mockHeadRev),
        entities: [],
      }),
    };
    const cache = createPublicPodcastSeoEpisodeCache({
      repository: mockRepo,
      siteConfig: SITE_CONFIG,
    });
    expect(await cache.load(2026)).toEqual([]);
    mockHeadRev = 2;
    expect(await cache.load(2026)).toEqual([]);
    // Warm cache hit
    expect(await cache.load(2026)).toEqual([]);
    // Regressing headRevisionId exercises stale-write guard in cacheStore.set
    mockHeadRev = 1;
    expect(await cache.load(2026)).toEqual([]);
    // Reset to 0 clears cached entry
    mockHeadRev = 0;
    expect(await cache.load(2026)).toEqual([]);
    // Fill beyond MAX_LOCAL_PODCAST_SEO_CACHE_ENTRIES to exercise eviction
    mockHeadRev = 3;
    for (let year = 2006; year <= 2025; year += 1) {
      expect(await cache.load(year)).toEqual([]);
    }

    // Exercise podcastEpisodesCache and undefined refYear branches
    const noRefYearConfig: KinloomSiteConfig = {
      ...SITE_CONFIG,
      privacy: { ...SITE_CONFIG.privacy, referenceYear: undefined },
    };
    const podcastWithCacheTags = await resolveRouteHeadTagsBlock({
      url: new URL('/podcast', ORIGIN),
      siteConfig: noRefYearConfig,
      entityStore: ports.repository,
      mode: 'public',
      principal: { kind: 'anonymous' },
      podcastEpisodesCache: cache,
    });
    expect(podcastWithCacheTags).toContain('<title>');

    // Exercise redacted story early return in resolveRouteHeadTagsBlock
    const redactedStoryAssetHandler: AssetHandler = {
      fetch: async () =>
        new Response(
          JSON.stringify(
            makeStoryPayload({
              author: 'Living',
              personId: undefined,
            })
          ),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
    };
    const redactedStoryTags = await resolveRouteHeadTagsBlock({
      url: new URL('/stories/harbor-letters', ORIGIN),
      siteConfig: SITE_CONFIG,
      entityStore: ports.repository,
      clock: CLOCK,
      assetHandler: redactedStoryAssetHandler,
      mode: 'public',
      principal: { kind: 'anonymous' },
    });
    expect(redactedStoryTags).not.toContain('Harbor Letters');

    // Exercise invite preview & verified ?og= branches in resolveRouteHeadTagsBlock
    const inviteTags = await resolveRouteHeadTagsBlock({
      url: new URL('/invite/tok-1?next=%2Fperson%2Fp-sidney', ORIGIN),
      siteConfig: SITE_CONFIG,
      entityStore: ports.repository,
      clock: CLOCK,
      mode: 'private',
      principal: { kind: 'anonymous' },
      sessionSecret: SECRET,
      previewInvite: async () => ({ status: 'active' }),
    });
    expect(inviteTags).toContain('Sidney Jones');

    const personKey = await signOgPreviewKey({ kind: 'person', id: 'p-sidney' }, SECRET);
    const verifiedTags = await resolveRouteHeadTagsBlock({
      url: new URL(`/person/p-sidney?og=${encodeURIComponent(personKey)}`, ORIGIN),
      siteConfig: SITE_CONFIG,
      entityStore: ports.repository,
      clock: CLOCK,
      mode: 'private',
      principal: { kind: 'anonymous' },
      sessionSecret: SECRET,
    });
    expect(verifiedTags).toContain('Sidney Jones');

    const renderedWithRssFallback = renderRouteOgHeadTags({
      metadata: {
        title: 'Podcast',
        description: 'Archive audio',
        imagePath: '/og/podcast.png',
        imageAlt: 'Podcast',
        ogType: 'website',
        redacted: false,
      },
      siteName: 'Jones Family Archive',
      canonicalUrl: `${ORIGIN}/podcast`,
      absoluteImageUrl: `${ORIGIN}/og/podcast.png`,
      rssFeed: { href: `${ORIGIN}/podcast/feed.xml`, title: '   ' },
      prerenderedStaticOg: true,
    });
    expect(renderedWithRssFallback).toContain('Jones Family Archive Podcast');
    expect(renderedWithRssFallback).toContain('kinloom-prerendered-og');

    // Invite with revoked status falls back to generic invite head tags
    const revokedInviteTags = await resolveRouteHeadTagsBlock({
      url: new URL('/invite/tok-revoked?next=%2Fperson%2Fp-sidney', ORIGIN),
      siteConfig: SITE_CONFIG,
      entityStore: ports.repository,
      clock: CLOCK,
      mode: 'private',
      principal: { kind: 'anonymous' },
      sessionSecret: SECRET,
      previewInvite: async () => ({ status: 'revoked' }),
    });
    expect(revokedInviteTags).toContain('You&#39;re invited to Jones Family Archive');

    // Private unauthenticated route without ?og= falls back to generic site metadata
    const privateNoKeyTags = await resolveRouteHeadTagsBlock({
      url: new URL('/person/p-sidney', ORIGIN),
      siteConfig: SITE_CONFIG,
      entityStore: ports.repository,
      clock: CLOCK,
      mode: 'private',
      principal: { kind: 'anonymous' },
      sessionSecret: SECRET,
    });
    expect(privateNoKeyTags).not.toContain('Sidney Jones');

    // Unmapped public SPA route falls back to generic site metadata
    const unmappedTags = await resolveRouteHeadTagsBlock({
      url: new URL('/unmapped-route/foo', ORIGIN),
      siteConfig: SITE_CONFIG,
      entityStore: ports.repository,
      clock: CLOCK,
      mode: 'public',
      principal: { kind: 'anonymous' },
    });
    expect(unmappedTags).toContain('Jones Family Archive');

    // Public route with malformed canonicalUrl falls back to request origin
    const malformedOriginConfig: KinloomSiteConfig = {
      ...SITE_CONFIG,
      site: { ...SITE_CONFIG.site, canonicalUrl: 'not-a-valid-url' },
    };
    const malformedOriginTags = await resolveRouteHeadTagsBlock({
      url: new URL('/places', ORIGIN),
      siteConfig: malformedOriginConfig,
      entityStore: ports.repository,
      clock: CLOCK,
      mode: 'public',
      principal: { kind: 'anonymous' },
    });
    expect(malformedOriginTags).toContain(ORIGIN);
  });

  it('covers HEAD forbidden response and private dynamic OG pre-verification edge branches in ogAuth', async () => {
    const headForbidden = buildPrivateForbiddenOgResponse(true, true);
    expect(headForbidden.status).toBe(403);
    expect(await headForbidden.text()).toBe('');

    const ports = createInMemoryServerPorts(SITE_CONFIG);
    const validMediaCalloutKey = await signOgPreviewKey(
      { kind: 'media', id: 'm-1', callout: 'face-1' },
      SECRET
    );
    const badMediaRes = await authorizePrivateDynamicOgRequest({
      parsed: { kind: 'media', id: 'm-1', ext: 'png' },
      options: {
        pathname: '/og/media/m-1.png',
        repository: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        sessionSecret: SECRET,
        ogPreviewKey: validMediaCalloutKey,
        searchParams: new URLSearchParams({ callout: 'wrong-callout' }),
        headOnly: true,
        isSecure: true,
      },
      mode: 'private',
      origin: ORIGIN,
    });
    expect(badMediaRes.ok).toBe(false);

    const noCalloutMediaRes = await authorizePrivateDynamicOgRequest({
      parsed: { kind: 'media', id: 'm-1', ext: 'png' },
      options: {
        pathname: '/og/media/m-1.png',
        repository: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        sessionSecret: SECRET,
        ogPreviewKey: validMediaCalloutKey,
        headOnly: false,
        isSecure: true,
      },
      mode: 'private',
      origin: ORIGIN,
    });
    expect(noCalloutMediaRes.ok).toBe(false);

    const evidenceKeyWithPage = await signOgPreviewKey({ kind: 'evidence', read: 'doc-1', page: 2 }, SECRET);
    const invalidPageRes = await authorizePrivateDynamicOgRequest({
      parsed: { kind: 'evidence', ext: 'png' },
      options: {
        pathname: '/og/evidence.png',
        repository: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        sessionSecret: SECRET,
        ogPreviewKey: evidenceKeyWithPage,
        searchParams: new URLSearchParams({ read: 'doc-1', page: 'not-a-page' }),
        headOnly: false,
        isSecure: true,
      },
      mode: 'private',
      origin: ORIGIN,
    });
    expect(invalidPageRes.ok).toBe(false);

    const wrongPageRes = await authorizePrivateDynamicOgRequest({
      parsed: { kind: 'evidence', ext: 'png' },
      options: {
        pathname: '/og/evidence.png',
        repository: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        sessionSecret: SECRET,
        ogPreviewKey: evidenceKeyWithPage,
        searchParams: new URLSearchParams({ read: 'doc-1', page: '3' }),
        headOnly: false,
        isSecure: true,
      },
      mode: 'private',
      origin: ORIGIN,
    });
    expect(wrongPageRes.ok).toBe(false);

    const noPageEvidenceRes = await authorizePrivateDynamicOgRequest({
      parsed: { kind: 'evidence', ext: 'png' },
      options: {
        pathname: '/og/evidence.png',
        repository: ports.repository,
        siteConfig: SITE_CONFIG,
        clock: CLOCK,
        sessionSecret: SECRET,
        ogPreviewKey: evidenceKeyWithPage,
        searchParams: new URLSearchParams({ read: 'doc-1' }),
        headOnly: false,
        isSecure: true,
      },
      mode: 'private',
      origin: ORIGIN,
    });
    expect(noPageEvidenceRes.ok).toBe(false);

    const emptyTitleConfig: KinloomSiteConfig = {
      ...SITE_CONFIG,
      site: { ...SITE_CONFIG.site, title: '   ' },
    };
    const previewHandler = createOgPreviewRouteHandler({
      entityStore: ports.repository,
      siteConfig: emptyTitleConfig,
      clock: CLOCK,
      sessionSecret: SECRET,
      mode: 'private',
    });
    const booksKey = await signOgPreviewKey({ kind: 'books' }, SECRET);
    const makeCtx = (url: URL) => ({
      request: new Request(url.toString()),
      url,
      pathname: url.pathname,
      method: 'GET',
      isSecure: true,
      segments: url.pathname.split('/').filter(Boolean),
      auth: { principal: { kind: 'anonymous' as const }, authMethod: 'none' as const, inviteToken: null },
    });
    const booksUrl = new URL(
      `/api/og/preview?path=${encodeURIComponent('/books')}&og=${encodeURIComponent(booksKey)}`,
      ORIGIN
    );
    const booksRes = await previewHandler(makeCtx(booksUrl));
    expect(booksRes?.status).toBe(200);
    const booksBody = (await booksRes?.json()) as { destination: { kind: string } | null };
    expect(booksBody.destination?.kind).toBe('book');

    for (const rawPath of ['/media/..', '/media/bad id', '/media/m-1/', '/evidence?read=doc-1']) {
      const badUrl = new URL(
        `/api/og/preview?path=${encodeURIComponent(rawPath)}&og=${encodeURIComponent(booksKey)}`,
        ORIGIN
      );
      const res = await previewHandler(makeCtx(badUrl));
      expect(res?.status).toBe(200);
      expect(await res?.json()).toEqual({ destination: null });
    }
  });
});
